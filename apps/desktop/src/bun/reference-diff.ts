// Element-by-element advice notes for a draft against a reference (docs/research/detail.md, DETAIL-2).
// Both sides are tracked with the reference's colours and cuts (measureElements); this file only compares.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inputPath, sourceFilter } from "@ummea/core";
import { JPEG_COLOUR, type Runner } from "./analyse";
import { runFfmpeg, type Log } from "./ffmpeg";
import {
  progressAt,
  type Box,
  type Element,
  type Motion,
  type ShotElements,
  withoutFaint,
} from "./reference-elements";

// Only each shot's biggest reference shapes are fully reported (smaller ones only for lost motion);
// matching reads every draft track.
const PER_SHOT = 8;
const MAX_CHARS = 2500;
// A match: peaks no further apart than this (permille of the frame), box areas within this factor.
const MAX_DISTANCE = 150;
const MAX_AREA_RATIO = 3;
// Timing differences under this many samples are sampling noise.
const LATE_SAMPLES = 2;
// Smallest reference change worth a "still" note: permille, permille, degrees, share of opacity.
const WORTH: Record<Motion["channel"], number> = {
  position: 20,
  size: 20,
  rotation: 15,
  opacity: 0.3,
};
// Travel or size change "clearly different": by this factor and this many permille.
const RANGE_RATIO = 1.5;
const RANGE_PERMILLE = 40;
// An easing or travel read from fewer samples than this is a guess.
const MOTION_SAMPLES = 4;
// Permille.
const SLIVER = 10;
// A start offset is real only if the earlier side had moved this far by the later start (permille or degrees).
const SEEN = 4;
// A fill and its outline: every box edge this close (permille).
const SAME_EDGE = 30;

const STILL: Record<Motion["channel"], string> = {
  position: "moves in the reference, ours holds its place",
  size: "scales in the reference, ours keeps its size",
  rotation: "rotates in the reference, ours doesn't",
  opacity: "fades in the reference, ours doesn't",
};
const FAMILY = {
  linear: "linear",
  "ease-in": "eased",
  "ease-out": "eased",
  "ease-in-out": "eased",
  "back-out": "overshoot",
  bounce: "bounce",
} as const;

export type NotedShape = { ref: Element; draft?: Element };

type Options = {
  // Timeline frames per second, and the rate both sides were sampled at.
  fps: number;
  rate: number;
  // The compared span of the reference, in seconds.
  window: { startS: number; endS: number };
};

const area = (b: Box) => (b[2] - b[0] + 1) * (b[3] - b[1] + 1);
const centre = (b: Box): [number, number] => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const distance = (a: Box, b: Box) => {
  const [p, q] = [centre(a), centre(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
};
const touches = (a: Box, b: Box) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const together = (a: Element, b: Element) => a.fromS <= b.toS && b.fromS <= a.toS;

// The element's box at time t, between its keys.
function boxAt(e: Element, t: number): Box {
  const after = e.keys.findIndex((k) => k.t >= t);
  if (after < 0) return e.keys.at(-1)?.box ?? e.box;
  const b = e.keys[after]!;
  const a = e.keys[after - 1];
  if (!a) return b.box;
  const u = (t - a.t) / (b.t - a.t || 1);
  return a.box.map((v, i) => v + (b.box[i]! - v) * u) as Box;
}

// A dot grid gains and loses dots, so its box moving says nothing about motion.
const isGrid = (e: Element) => (e.count ?? 0) > 0;
const long = (m: Motion, rate: number) => m.toS - m.fromS >= (MOTION_SAMPLES - 1.5) / rate;
// A sliver on the frame edge is the anti-aliased rim of a wipe, not a shape.
const sliver = ({ box: [x0, y0, x1, y1] }: Element) =>
  (x1 - x0 <= SLIVER && (x0 === 0 || x1 >= 1000 - SLIVER)) ||
  (y1 - y0 <= SLIVER && (y0 === 0 || y1 >= 1000 - SLIVER));

// A line drawing on turns its long axis without rotating; its box diagonal gives that away.
function grows(e: Element): boolean {
  const size = e.motions?.find((m) => m.channel === "size");
  if (!size || typeof size.from === "number" || typeof size.to === "number") return false;
  const [a, b] = [Math.hypot(...size.from), Math.hypot(...size.to)];
  return Math.max(a, b) > RANGE_RATIO * Math.min(a, b);
}

// A scale keeps proportions; a size change that doesn't is parts drawing on or merging, not a bounce.
function reshapes({ channel, from, to }: Motion): boolean {
  if (channel !== "size" || typeof from === "number" || typeof to === "number") return false;
  const [a, b] = [from[0] * to[1], from[1] * to[0]];
  return Math.max(a, b) > RANGE_RATIO * Math.min(a, b);
}

// Bigger mid-track than at either end: parts draw on and leave, so start to end is not its motion.
function swells(e: Element): boolean {
  const size = e.motions?.find((m) => m.channel === "size");
  if (!size || typeof size.from === "number" || typeof size.to === "number") return false;
  const peak = Math.hypot(e.box[2] - e.box[0], e.box[3] - e.box[1]);
  return peak > RANGE_RATIO * Math.max(Math.hypot(...size.from), Math.hypot(...size.to));
}

// A gentle ease-in creeps at first, so a pixel of render noise moves its measured start by frames.
function seen(a: Motion, b: Motion): boolean {
  const [first, then] = a.fromS <= b.fromS ? [a, b] : [b, a];
  const u = (then.fromS - first.fromS) / (first.toS - first.fromS || 1);
  return change(first) * Math.abs(progressAt(first.easing, u)) >= SEEN;
}

// Part of a shape covered or cut off changes its box's proportions.
function cropped(r: Element, d: Element, t: number): boolean {
  const [p, q] = [boxAt(r, t), boxAt(d, t)];
  const [a, b] = [(p[2] - p[0]) * (q[3] - q[1]), (p[3] - p[1]) * (q[2] - q[0])];
  return Math.max(a, b) > RANGE_RATIO * Math.min(a, b);
}

// How far (permille) covering alone can shift a box centre over a motion: half the hidden size at each end.
function coverShift(r: Element, d: Element, m: Motion): number {
  if (m.channel !== "position") return 0;
  const at = (t: number) => {
    if (!cropped(r, d, t)) return 0;
    const [p, q] = [boxAt(r, t), boxAt(d, t)];
    return Math.hypot(p[2] - p[0] - (q[2] - q[0]), p[3] - p[1] - (q[3] - q[1])) / 2;
  };
  return at(m.fromS) + at(m.toS);
}

// Two tracks that come, go and sit together: a shape's fill and its outline.
function coincide(a: Element, b: Element, rate: number): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= (LATE_SAMPLES + 0.5) / rate;
  if (!near(a.fromS, b.fromS) || !near(a.toS, b.toS)) return false;
  // Mid-way, when an outline has drawn on and neither is leaving the frame.
  const t = (Math.max(a.fromS, b.fromS) + Math.min(a.toS, b.toS)) / 2;
  const q = boxAt(b, t);
  return boxAt(a, t).every((v, i) => Math.abs(v - q[i]!) <= SAME_EDGE);
}

// A grid takes its commonest dot's colour, which flips between near-equal mixes, so grids match on any.
const sameKind = (a: Element, b: Element) =>
  isGrid(a) ? isGrid(b) : !isGrid(b) && a.colour === b.colour;

// Grid tracks break up as dots come and go; only the same grid's appear time means anything.
function sameGrid(a: Element, b: Element): boolean {
  const overlap = [0, 1].map((i) =>
    Math.max(0, Math.min(a.box[i + 2]!, b.box[i + 2]!) - Math.max(a.box[i]!, b.box[i]!)),
  );
  const shared = overlap[0]! * overlap[1]!;
  const ratio = a.count! / b.count!;
  return Math.max(ratio, 1 / ratio) <= 1.25 && shared >= (area(a.box) + area(b.box) - shared) / 2;
}

// How unlike two same-colour tracks are, or null when they can't be the same shape.
function cost(r: Element, d: Element): number | null {
  if (!sameKind(r, d) || !together(r, d)) return null;
  // Two tracks that barely share any time are one shape followed by another.
  const shared = Math.min(r.toS, d.toS) - Math.max(r.fromS, d.fromS);
  if (shared < Math.min(r.toS - r.fromS, d.toS - d.fromS) / 2) return null;
  const t = (Math.max(r.fromS, d.fromS) + Math.min(r.toS, d.toS)) / 2;
  const [p, q] = [boxAt(r, t), boxAt(d, t)];
  if (!touches(r.box, d.box) && !touches(p, q)) return null;
  const far = Math.min(distance(r.box, d.box), distance(p, q));
  const ratio = area(r.box) / area(d.box);
  if (far > MAX_DISTANCE || Math.max(ratio, 1 / ratio) > MAX_AREA_RATIO) return null;
  // Appear time only separates tracks that are otherwise alike (a shape that blinks twice).
  return far + 100 * Math.abs(Math.log(ratio)) + 5 * Math.abs(r.fromS - d.fromS);
}

// Cheapest pairs first, each track used once.
function match(refs: Element[], drafts: Element[]): Map<Element, Element> {
  const pairs = refs.flatMap((r, i) =>
    drafts.flatMap((d, j) => {
      const c = cost(r, d);
      return c === null ? [] : [{ r, d, c, i, j }];
    }),
  );
  pairs.sort((a, b) => a.c - b.c || a.i - b.i || a.j - b.j);
  const out = new Map<Element, Element>();
  const used = new Set<Element>();
  for (const { r, d } of pairs) {
    if (out.has(r) || used.has(d)) continue;
    out.set(r, d);
    used.add(d);
  }
  return out;
}

// How far a channel travels from start to end (permille, degrees or opacity).
function change(m: Motion): number {
  const [a, b] = [m.from, m.to];
  if (typeof a === "number" || typeof b === "number") return Math.abs(Number(b) - Number(a));
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

type Window = Options["window"];
type Pair = { m: Motion; o: Motion; shift: number };

const ours = (d: Element, m: Motion) => d.motions?.find((x) => x.channel === m.channel);

// A motion the range cuts into reads differently on the draft side, so only whole ones are compared.
const whole = (m: Motion, { startS, endS }: Window) =>
  (startS === 0 || m.fromS > startS) && m.toS <= endS;

function offsetNote(rs: number, ds: number, what: string, options: Options): string | null {
  const { fps, rate, window } = options;
  // A start cut off by the range says nothing about timing.
  const cut = (t: number) => window.startS > 0 && t <= window.startS + 1 / rate;
  if (cut(rs) || cut(ds) || Math.abs(ds - rs) < (LATE_SAMPLES - 0.5) / rate) return null;
  const frames = Math.round(Math.abs(ds - rs) * fps);
  return `${what} ${frames} frames ${ds > rs ? "late" : "early"}`;
}

// A late appearance explains late motion, so at most one timing note is given.
function timingNotes(r: Element, d: Element, pairs: Pair[], options: Options): string[] {
  const appears = offsetNote(r.fromS, d.fromS, "appears", options);
  if (appears) return [appears];
  for (const { m, o } of pairs) {
    const starts = offsetNote(m.fromS, o.fromS, "starts moving", options);
    if (starts) return [starts];
  }
  return [];
}

const bothLong = ({ m, o }: Pair, rate: number) => long(m, rate) && long(o, rate);

function curveReadable(r: Element, d: Element, pair: Pair, rate: number, small: boolean) {
  const { m, o } = pair;
  if (m.channel === "rotation" || !bothLong(pair, rate)) return false;
  // Filtered here, so an earlier channel's difference can't hide a small shape's lost overshoot.
  const springs = FAMILY[m.easing] === "overshoot" || FAMILY[m.easing] === "bounce";
  if (small && (!springs || reshapes(m))) return false;
  // Only at the end: a track still arriving differs in proportions at its start.
  return !cropped(r, d, Math.min(m.toS, o.toS)) && change(o) >= WORTH[o.channel];
}

type Evidence = { still: Motion[]; starts: Pair[]; curves: Pair[]; ranges: Pair[] };

// The one place that decides what a matched pair's tracks can prove; the notes only compare and word it.
// A small shape's track is too rough for timing or scale: only motion ours lacks counts.
function evidence(r: Element, d: Element, { rate, window }: Options, small: boolean): Evidence {
  const still: Motion[] = [];
  const shared: Pair[] = [];
  for (const m of r.motions ?? []) {
    const shift = coverShift(r, d, m);
    if (!whole(m, window) || change(m) - shift < WORTH[m.channel]) continue;
    const o = ours(d, m);
    if (o) {
      if (m.channel !== "opacity") shared.push({ m, o, shift });
    } else if (m.channel === "rotation" ? !grows(r) : !small || m.channel === "position")
      still.push(m);
  }
  // A shape that swells mid-track has no start-to-end motion to compare.
  const steady = swells(r) || swells(d) ? [] : shared;
  return {
    still,
    starts: small ? [] : shared.filter(({ m, o }) => seen(m, o)),
    curves: steady.filter((pair) => curveReadable(r, d, pair, rate, small)),
    ranges: steady.filter(
      (pair) =>
        bothLong(pair, rate) &&
        (!small || (pair.m.channel === "position" && change(pair.m) > change(pair.o))),
    ),
  };
}

function easingNotes(pairs: Pair[]): string[] {
  const found = pairs.find(({ m, o }) => FAMILY[m.easing] !== FAMILY[o.easing]);
  return found
    ? [`easing: reference ${FAMILY[found.m.easing]}, ours ${FAMILY[found.o.easing]}`]
    : [];
}

// Rotation has no range note.
const RANGE_VERB: Partial<Record<Motion["channel"], string>> = {
  position: "travels",
  size: "scales by",
};

function rangeNote({ m, o, shift }: Pair): string | null {
  const verb = RANGE_VERB[m.channel];
  if (!verb) return null;
  const [want, got] = [change(m), change(o)];
  // Ours as close to the reference as covering could explain.
  const near = got + Math.max(-shift, Math.min(shift, want - got));
  if (Math.abs(want - near) < RANGE_PERMILLE) return null;
  if (Math.max(want, near) < RANGE_RATIO * Math.min(want, near)) return null;
  return `${verb} ${Math.round(want / 10)}% of the frame in the reference, ours ${Math.round(got / 10)}%`;
}

// What differs between a matched pair, worst kind first.
function differences(r: Element, d: Element, options: Options, small = false): string[] {
  if (isGrid(r)) {
    if (small) return [];
    if (!sameGrid(r, d)) return ["differs, check frames"];
    // A grid's box moving says nothing about motion, so only its appear time is compared.
    return timingNotes(r, d, [], options);
  }
  const { still, starts, curves, ranges } = evidence(r, d, options, small);
  return [
    ...still.map((m) => STILL[m.channel]),
    ...(small ? [] : timingNotes(r, d, starts, options)),
    ...easingNotes(curves),
    ...ranges.flatMap((pair) => rangeNote(pair) ?? []),
  ];
}

function describe(e: Element): string {
  const [x, y] = centre(e.box).map((v) => Math.round(v / 10));
  const [w, h] = [e.box[2] - e.box[0], e.box[3] - e.box[1]].map((v) => Math.round(v / 10));
  const what = e.count ? `grid of ${e.count} dots` : `${w}x${h}% shape`;
  return `${e.role ?? ""} ${e.colour} ${what} at ${x},${y}%`.trim();
}

export function diffElements(
  allReference: ShotElements[],
  allDraft: ShotElements[],
  options: Options,
): { text: string; noted: NotedShape[] } {
  // Faint shapes include false finds, which would become false notes.
  const [reference, draft] = [allReference, allDraft].map(withoutFaint) as [
    ShotElements[],
    ShotElements[],
  ];
  const { startS, endS } = options.window;
  const lines: string[] = [];
  const noted: NotedShape[] = [];
  // Each noted line's differences, to spot one shape reported twice.
  const said: string[] = [];
  let dropped = 0;
  let chars = 0;
  const add = (r: Element, d: Element | undefined, found: string[], shot: { count: number }) => {
    if (!found.length) return;
    const why = found.join("; ");
    const line = `${Math.max(r.fromS, startS).toFixed(1)} s: ${describe(r)}: ${why}`;
    const note = { ref: r, ...(d && { draft: d }) };
    const twin = noted.findIndex(
      ({ ref, draft }, i) =>
        said[i] === why &&
        ref.colour !== r.colour &&
        !isGrid(ref) &&
        !isGrid(r) &&
        coincide(ref, r, options.rate) &&
        (draft && d ? coincide(draft, d, options.rate) : !draft && !d),
    );
    if (twin >= 0) {
      // The fill, not its outline, names the shape.
      if (r.area > noted[twin]!.ref.area) [lines[twin], noted[twin]] = [line, note];
      return;
    }
    if (shot.count >= PER_SHOT || chars + line.length > MAX_CHARS) {
      dropped++;
      return;
    }
    shot.count++;
    chars += line.length + 1;
    lines.push(line);
    noted.push(note);
    said.push(why);
  };
  // Small shapes wait for every shot's big ones, so they only take leftover room and strips.
  const later: (() => void)[] = [];
  for (const shot of reference) {
    const seen = shot.elements.filter((e) => {
      // The draft only tracks a shape seen 3 times, so the range must hold that many samples of it.
      const held = Math.min(e.toS, endS - 1 / options.rate) - Math.max(e.fromS, startS);
      return held >= 1.5 / options.rate && !sliver(e);
    });
    const refs = seen.slice(0, PER_SHOT);
    const drafts = draft.find((s) => s.shot === shot.shot)?.elements ?? [];
    const pairs = match(refs, drafts);
    // Smaller shapes, thin outlines among them, are matched against what the big ones left over.
    const used = new Set(pairs.values());
    const small = match(
      seen.slice(PER_SHOT),
      drafts.filter((d) => !used.has(d)),
    );
    const byStart = (a: Element, b: Element) => a.fromS - b.fromS;
    const taken = { count: 0 };
    for (const r of [...refs].sort(byStart)) {
      const d = pairs.get(r);
      let found: string[];
      if (d) found = differences(r, d, options);
      else if (
        drafts.some(
          (x) => (isGrid(r) || x.colour === r.colour) && together(r, x) && touches(r.box, x.box),
        )
      )
        found = ["differs, check frames"];
      else found = ["missing from the draft"];
      add(r, d, found, taken);
    }
    for (const r of [...small.keys()].sort(byStart)) {
      const d = small.get(r)!;
      later.push(() => add(r, d, differences(r, d, options, true), taken));
    }
  }
  for (const note of later) note();
  if (dropped) lines.push(`+${dropped} more; pass a narrower range`);
  return { text: lines.join("\n"), noted };
}

// Strips: this many noted shapes, each a tile this wide at three times.
const STRIPS = 4;
const TILE_WIDTH = 240;
// Room around the shape and the smallest crop, in permille of the frame.
const PAD = 40;
const MIN_CROP = 120;

const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));

// The part of the frame holding both tracks, no narrower than 1:2 and no flatter than 2:1.
function stripCrop({ ref, draft }: NotedShape, frame: { width: number; height: number }) {
  const boxes = [ref, ...(draft ? [draft] : [])].flatMap((e) => [
    e.box,
    ...e.keys.map((k) => k.box),
  ]);
  const span = (lo: number, hi: number, least: number) => {
    const size = Math.min(1000, Math.max(hi - lo + 2 * PAD, least));
    return [Math.min(1000 - size, Math.max(0, (lo + hi - size) / 2)), size] as const;
  };
  const xs = [Math.min(...boxes.map((b) => b[0])), Math.max(...boxes.map((b) => b[2]))] as const;
  const ys = [Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[3]))] as const;
  const [, w0] = span(...xs, MIN_CROP);
  const [, h0] = span(...ys, MIN_CROP);
  const perX = frame.width / 1000;
  const perY = frame.height / 1000;
  const [x, w] = span(...xs, Math.max(MIN_CROP, (h0 * perY) / 2 / perX));
  const [y, h] = span(...ys, Math.max(MIN_CROP, (w0 * perX) / 2 / perY));
  return { x, y, w, h, tile: even((TILE_WIDTH * h * perY) / (w * perX)) };
}

// One JPEG per noted shape (the first few): reference row over draft row at its start, middle and end.
export async function diffStrips(
  ffmpeg: string,
  reference: string,
  draft: string,
  noted: NotedShape[],
  options: {
    window: { startS: number; endS: number };
    // The reference's elements frame, for its aspect.
    frame: { width: number; height: number };
    rate: number;
    tmpDir: string;
    run?: Runner;
    signal?: AbortSignal;
    log?: Log;
    limit?: number;
    // The reference's MediaInfo.video.assumeBt709; ummea's own drafts are always tagged.
    assumeBt709?: boolean;
  },
): Promise<Buffer[]> {
  const { window, frame, rate, tmpDir, run = runFfmpeg, signal, log, limit = STRIPS } = options;
  const { assumeBt709 } = options;
  const shapes = noted.slice(0, Math.min(STRIPS, limit));
  if (!shapes.length) return [];
  const work = mkdtempSync(join(tmpDir, "strips-"));
  try {
    // One at a time: four at once peaked at 2.4 GB to save about a second.
    const out: Buffer[] = [];
    for (const [n, shape] of shapes.entries()) {
      const from = Math.max(shape.ref.fromS, window.startS);
      const to = Math.max(from, Math.min(shape.ref.toS, window.endS - 1 / rate));
      const times = [from, (from + to) / 2, to];
      const inputs = [
        ...times.map((t) => [t, reference] as const),
        // The draft file starts at the window's start.
        ...times.map((t) => [t - window.startS, draft] as const),
      ].flatMap(([t, path]) => ["-ss", t.toFixed(3), "-i", inputPath(path)]);
      const c = stripCrop(shape, frame);
      const part = (v: number) => (v / 1000).toFixed(4);
      const tiles = [0, 1, 2, 3, 4, 5].map(
        (i) =>
          `[${i}:V:0]` +
          sourceFilter(
            i < 3 && assumeBt709,
            `crop=w=iw*${part(c.w)}:h=ih*${part(c.h)}:x=iw*${part(c.x)}:y=ih*${part(c.y)},`,
          ) +
          `scale=${TILE_WIDTH}:${c.tile}:${JPEG_COLOUR},setsar=1,pad=iw+4:ih+4:2:2:gray[v${i}]`,
      );
      const graph = `${tiles.join(";")};[v0][v1][v2]hstack=3[a];[v3][v4][v5]hstack=3[b];[a][b]vstack`;
      const file = join(work, `${n}.jpg`);
      await run(
        ffmpeg,
        [...inputs, "-filter_complex", graph, "-frames:v", "1", "-q:v", "3", "-y", file],
        { label: "element strip", signal, log },
      );
      out.push(readFileSync(file));
    }
    return out;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
