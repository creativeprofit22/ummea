// Flat-colour elements per reference shot (LOOK-17, decision (a) in docs/research/reference-motion.md):
// each small frame is labelled with the measure's colours, cut into connected regions, nearby
// same-colour regions grouped, and groups linked frame to frame by nearest centroid inside a shot.
// Shapes that match their background are read apart from these, by shadow or line (reference-shading.ts).
// Regions, shape readings, surface, tracks and element motion each live in their own reference-*.ts file.
import { round, type Lab } from "./reference-colour";
import {
  createElementBuilder,
  MAX_KEYS,
  refineKeys,
  type THRESHOLD,
} from "./reference-element-motion";
import type { Move } from "./reference-moves";
import { colourTable, createRegionFinder, root, type Region } from "./reference-regions";
import { createShadingReader } from "./reference-shading";
import { createShapeReader } from "./reference-shape";
import { createSurfaceSampler, GRAIN_EVERY } from "./reference-surface";
import { createTrackLinker, type Sample, type Track } from "./reference-tracks";

export { fitEasing, progressAt } from "./reference-element-motion";

// Long side of the frames the elements pass reads.
const ELEMENT_SIDE = 480;

// Rotation: smallest box side measured (px), the axis elongation needed, and the share of frames that must read.
const ROTATE_SIDE = 10;

const MIN_FRAMES = 3;
// Faint bands flicker more, so they must last longer.
const FAINT_FRAMES = 5;
// What the agent is shown: shapes per stretch of a shot, seconds per stretch, and shapes in total.
const PER_STRETCH = 8;
// Faint shapes are thin, so by area they would never be listed: they get their own places, and at most this
// share of a list that is too long.
const FAINT_PER_STRETCH = 4;
const FAINT_SHARE = 0.25;
const STRETCH_S = 5;
const MAX_LISTED = 480;
// Longest and shortest stretch named for a closer read, in seconds.
const BUSY_S = 1;
const MIN_BUSY_S = 0.2;
// Characters of shape JSON. Claude Code cuts or withholds a tool reply over 25,000 tokens; this text runs
// about 0.6 tokens a character; the rest is left for camera moves, style, notes and the contact sheet.
export const MAX_LISTED_CHARS = 28_000;

export type Easing = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "back-out" | "bounce";
export type Box = [number, number, number, number];
export type ElementKey = { t: number; box: Box };
// One channel's change: position is the box centre [x, y] and size [w, h] in permille; rotation in degrees
// (clockwise positive, unwrapped); opacity 0 to 1 of the element's strongest frame.
export type Motion = {
  channel: keyof typeof THRESHOLD;
  fromS: number;
  toS: number;
  from: number | [number, number];
  to: number | [number, number];
  easing: Easing;
};
// Whether a faint shape's band is darker or lighter than the background.
export type Faint = "darker" | "lighter";
export type Element = {
  colour: string;
  role?: string;
  // Only on shapes that match their background, seen by a soft shadow or thin line; the box and colour are that mark's.
  faint?: Faint;
  // Box [x0, y0, x1, y1], centroid and area in permille of the frame, at the track's largest frame (atS).
  box: Box;
  centroid: [number, number];
  area: number;
  atS: number;
  fromS: number;
  toS: number;
  keys: ElementKey[];
  easing?: Easing;
  // Dots in a grid element (most seen at once).
  count?: number;
  // Degrees at atS, from an off-centre mark (360) or the long axis (180); absent = not measured.
  rotation?: number;
  motions?: Motion[];
  // Close readings only: each separate move and its speed curve.
  moves?: Move[];
};
export type ShotElements = { shot: number; startS: number; endS: number; elements: Element[] };
export type ElementColour = { hex: string; lab: Lab; role?: string };
// Present only when measured: typical stroke width, and fine grain on the background.
export type SurfaceReading = { strokeWidthPermille?: number; grain?: true };

// What the agent reads: `shots` without the tracking detail, and how many of `total` were left out.
export type ShapeList = { shots: ShotElements[]; total: number; leftOut: number };
// A ranged list also carries moves; `movesLeftOut` counts the listed shapes whose moves did not fit.
export type RangeList = ShapeList & { movesLeftOut: number };

const visibleIn = (startS: number, endS: number) => (e: Element) =>
  e.toS >= startS && e.fromS < endS;

const countElements = (shots: ShotElements[]) => shots.reduce((n, s) => n + s.elements.length, 0);

// The biggest `n` in each stretch of the shot, each once, biggest first. Under 10 s is one stretch.
function perStretch(shot: ShotElements, n: number): ShotElements {
  const { startS, endS, elements } = shot;
  const count = Math.max(1, Math.floor((endS - startS) / STRETCH_S));
  if (count === 1) return { ...shot, elements: elements.slice(0, n) };
  const step = (endS - startS) / count;
  const kept = new Set<Element>();
  for (let i = 0; i < count; i++) {
    const from = startS + i * step;
    for (const e of elements.filter(visibleIn(from, from + step)).slice(0, n)) kept.add(e);
  }
  return { ...shot, elements: elements.filter((e) => kept.has(e)) };
}

const compact = (shots: ShotElements[]): ShotElements[] =>
  shots.map((s) => ({
    ...s,
    elements: s.elements.map(
      ({ rotation: _rotation, motions: _motions, moves: _moves, ...e }) => e,
    ),
  }));

type Limits = { count: number; chars: number };
const LIMITS: Limits = { count: MAX_LISTED, chars: MAX_LISTED_CHARS };

const charsOf = (shots: ShotElements[]) => (shots.length ? JSON.stringify(shots).length : 0);

const fits = (shots: ShotElements[], limits = LIMITS) =>
  countElements(shots) <= limits.count && charsOf(shots) <= limits.chars;

const onlyThose = (shots: ShotElements[], keep: (e: Element) => boolean) =>
  shots.flatMap((s) => {
    const elements = s.elements.filter(keep);
    return elements.length ? [{ ...s, elements }] : [];
  });

// For readers that only trust coloured shapes.
export const withoutFaint = (shots: ShotElements[]) => onlyThose(shots, (e) => !e.faint);

// The biggest shapes that fit both limits, whatever shot they are in.
function biggestThatFit(shots: ShotElements[], limits: Limits): ShotElements[] {
  const all = shots
    .flatMap((shot) => shot.elements.map((e) => ({ shot, e })))
    .sort((a, b) => b.e.area - a.e.area)
    .slice(0, limits.count);
  const kept = new Set<Element>();
  const opened = new Set<ShotElements>();
  // Exact JSON length: 1, plus each shot with an empty list, plus each shape and one separator.
  let chars = 1;
  for (const { shot, e } of all) {
    if (!opened.has(shot)) chars += JSON.stringify({ ...shot, elements: [] }).length;
    chars += JSON.stringify(e).length + 1;
    if (chars > limits.chars) break;
    opened.add(shot);
    kept.add(e);
  }
  return onlyThose(shots, (e) => kept.has(e));
}

// Up to `most` per stretch, fewer when that is too long; the biggest that fit when even one each is.
function fewerPerStretch(shots: ShotElements[], most: number, limits: Limits): ShotElements[] {
  let n = most;
  let picked = shots.map((s) => perStretch(s, n));
  while (n > 1 && !fits(picked, limits)) {
    n--;
    picked = shots.map((s) => perStretch(s, n));
  }
  return fits(picked, limits) ? picked : biggestThatFit(picked, limits);
}

// Coloured shapes picked by `pick` with room kept for the faint ones; faint shapes follow in each shot.
function shapeList(
  shots: ShotElements[],
  pick: (shots: ShotElements[], faint: boolean, limits: Limits) => ShotElements[],
): ShapeList {
  const colour = onlyThose(shots, (e) => !e.faint);
  const faint = onlyThose(shots, (e) => !!e.faint);
  const kept = new Set<Element>();
  const keep = (some: ShotElements[]) =>
    some.forEach((s) => s.elements.forEach((e) => kept.add(e)));
  const everything = { count: Infinity, chars: Infinity };
  keep(pick(colour, false, everything));
  keep(pick(faint, true, everything));
  let picked = onlyThose(shots, (e) => kept.has(e));
  if (!fits(picked)) {
    kept.clear();
    const few = pick(faint, true, {
      count: MAX_LISTED * FAINT_SHARE,
      chars: MAX_LISTED_CHARS * FAINT_SHARE,
    });
    keep(few);
    keep(
      pick(colour, false, {
        count: MAX_LISTED - countElements(few),
        chars: MAX_LISTED_CHARS - charsOf(few),
      }),
    );
    picked = onlyThose(shots, (e) => kept.has(e));
  }
  const total = countElements(shots);
  return { shots: picked, total, leftOut: total - countElements(picked) };
}

// The biggest shapes from every part of the film; fewer per stretch when the film has too many.
export function topElements(shots: ShotElements[]): ShapeList {
  return shapeList(compact(shots), (some, faint, limits) =>
    fewerPerStretch(some, faint ? FAINT_PER_STRETCH : PER_STRETCH, limits),
  );
}

// At most MAX_KEYS keys a shape: the first, the last and those furthest from a straight line.
const fewerKeys = (shots: ShotElements[]): ShotElements[] =>
  shots.map((s) => ({
    ...s,
    elements: s.elements.map((e) =>
      e.keys.length <= MAX_KEYS
        ? e
        : {
            ...e,
            keys: refineKeys(e.keys, [0, e.keys.length - 1], MAX_KEYS, 0).map((i) => e.keys[i]!),
          },
    ),
  }));

// Every shape visible from startS to endS inclusive (measureRange reads a frame at endS), up to the limits; a list too long loses keys before shapes.
// Moves then take only the room that is left, biggest shapes first, so they never cost a shape its place.
export function rangeElements(shots: ShotElements[], startS: number, endS: number): RangeList {
  const inside = onlyThose(shots, (e) => e.toS >= startS && e.fromS <= endS);
  const visible = compact(inside);
  const short = fits(visible) ? visible : fewerKeys(visible);
  const list = shapeList(short, (some, _faint, limits) =>
    fits(some, limits) ? some : biggestThatFit(some, limits),
  );
  const measured = inside.flatMap((s) => s.elements);
  const movesOf = new Map(short.flatMap((s) => s.elements).map((e, i) => [e, measured[i]!.moves]));
  const moving = list.shots
    .flatMap((s) => s.elements)
    .filter((e) => movesOf.get(e))
    .sort((a, b) => b.area - a.area);
  const kept = new Set<Element>();
  let room = MAX_LISTED_CHARS - charsOf(list.shots);
  for (const e of moving) {
    const chars = `,"moves":${JSON.stringify(movesOf.get(e))}`.length;
    if (chars > room) continue;
    room -= chars;
    kept.add(e);
  }
  return {
    ...list,
    shots: list.shots.map((s) => ({
      ...s,
      elements: s.elements.map((e) => (kept.has(e) ? { ...e, moves: movesOf.get(e)! } : e)),
    })),
    movesLeftOut: moving.length - kept.size,
  };
}

// The short stretch most shapes live in, for the agent to read next: up to BUSY_S, or half the span. Each
// shape adds the share of its life inside, so brief ones outweigh those that stay. None when the span is short.
export function busiestStretch(
  shots: ShotElements[],
  startS: number,
  endS: number,
): { startS: number; endS: number } | undefined {
  const span = endS - startS;
  // 0.8 - 0.6 is a hair over 0.2.
  if (span <= MIN_BUSY_S + 1e-6) return undefined;
  const length = Math.max(MIN_BUSY_S, Math.min(BUSY_S, span / 2));
  const shapes = shots.flatMap((s) => s.elements);
  const score = (from: number) => {
    const to = from + length;
    let sum = 0;
    for (const { fromS, toS } of shapes) {
      if (toS < from || fromS > to) continue;
      sum += toS > fromS ? (Math.min(to, toS) - Math.max(from, fromS)) / (toS - fromS) : 1;
    }
    return sum;
  };
  const last = endS - length;
  let best = startS;
  let most = score(startS);
  for (let i = 1, from = startS; from < last; i++) {
    from = Math.min(last, startS + (i * length) / 4);
    const now = score(from);
    // Rounding noise must not beat an earlier tie.
    if (now <= most + 1e-6) continue;
    best = from;
    most = now;
  }
  const inside = (t: number) => Math.min(endS, Math.max(startS, round(t, 2)));
  return { startS: inside(best), endS: inside(best + length) };
}

// Elements visible between startS and endS (times stay absolute); shots left with none are dropped.
export function elementsInRange(
  shots: ShotElements[],
  startS: number,
  endS: number,
): ShotElements[] {
  return onlyThose(shots, visibleIn(startS, endS));
}

// Frame size for the elements decode: long side ELEMENT_SIDE (or `side`), short side even, aspect kept.
export function elementsSize(
  width: number,
  height: number,
  side = ELEMENT_SIDE,
): { width: number; height: number } {
  const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));
  return width >= height
    ? { width: side, height: even((side * height) / width) }
    : { width: even((side * width) / height), height: side };
}

export function createElementTracker(options: {
  width: number;
  height: number;
  rate: number;
  durationS: number;
  cutsS: number[];
  colours: ElementColour[];
  // Shots to also search for shapes that match their background; none without it.
  faint?: (shot: number) => boolean;
  // Close reading of a short range: big shapes and brief ones are kept, with more keys.
  close?: boolean;
}) {
  const { width: w, height: h, rate, durationS, cutsS, colours, faint, close } = options;
  const px = w * h;
  const table = colourTable(colours);
  const finder = createRegionFinder({
    width: w,
    height: h,
    table,
    colourCount: colours.length,
    close,
  });
  const shapes = createShapeReader({ width: w, height: h, colours, runs: finder.runs });
  const sampler = createSurfaceSampler({ width: w, height: h, table });
  const linker = createTrackLinker(Math.max(w, h));
  const shading = faint && createShadingReader({ width: w, height: h });
  const faintLinker = createTrackLinker(Math.max(w, h));
  const element = createElementBuilder({ width: w, height: h, rate, colours, close });
  const owner = new Uint16Array(px);
  // Frames read per shot.
  const seen: number[] = [];
  let frame = 0;
  let shot = 0;

  // Bands linked by darker or lighter (0 or 1), each noting the coloured shape that covers most of it, if any.
  function pushFaint(
    rgb: Uint8Array,
    f: number,
    list: Region[],
    count: number,
    shapesNow: Sample[],
  ) {
    const bands = shading!.read(rgb);
    if (!bands.length) return;
    // Which coloured shape each pixel belongs to: its place in `list` plus one.
    owner.fill(0);
    const { start, end, row, parent } = finder.runs;
    const byRoot = new Map(list.flatMap((g, i) => g.roots.map((k) => [k, i + 1] as const)));
    for (let k = 0; k < count; k++) {
      const at = byRoot.get(root(parent, k));
      if (at) owner.fill(at, row[k]! * w + start[k]!, row[k]! * w + end[k]!);
    }
    const found = bands.map((band) => {
      const hits = new Uint32Array(list.length + 1);
      for (const i of band.px) hits[owner[i]!]!++;
      const most = hits.findIndex((n, i) => i > 0 && n > band.px.length / 2);
      const sample: Sample = {
        f,
        area: band.px.length,
        cx: band.cx,
        cy: band.cy,
        box: band.box,
        opacity: 1,
        hex: band.hex,
        ...(most > 0 && { under: shapesNow[most - 1]! }),
      };
      return { colour: band.lighter ? 1 : 0, sample };
    });
    faintLinker.link(found, f, shot);
  }

  function push(rgb: Uint8Array) {
    const f = frame++;
    const t = f / rate;
    let now = 0;
    // Cuts are rounded to 3 dp, so a frame on a cut may sit a hair before it.
    while (now < cutsS.length && cutsS[now]! <= t + 0.0005) now++;
    const cut = now !== shot;
    shot = now;
    seen[shot] = (seen[shot] ?? 0) + 1;
    linker.prune(f, cut);
    faintLinker.prune(f, cut);
    const { list, found: regions, ground, count } = finder.find(rgb);
    sampler.sampleStrokes(shot, regions);
    if (f % GRAIN_EVERY === 0) sampler.sampleGrain(shot, rgb, ground);
    const alpha = shapes.opacities(rgb, list, ground, count);
    const found = list.map((g, i) => {
      const sample: Sample = {
        f,
        area: g.area,
        cx: g.sx / g.area + 0.5,
        cy: g.sy / g.area + 0.5,
        box: [g.x0, g.y0, g.x1, g.y1],
        opacity: alpha[i]!,
        ...(g.count && { count: g.count }),
      };
      if (g.roots.length === 1 && Math.min(g.x1 - g.x0, g.y1 - g.y0) >= ROTATE_SIDE) {
        const mark = shapes.enclosedMark(g, i + 1);
        const axis = shapes.longAxis(g);
        if (mark) sample.mark = mark;
        if (axis !== undefined) sample.axis = axis;
      }
      return { colour: g.colour, sample };
    });
    linker.link(found, f, shot);
    if (faint?.(shot))
      pushFaint(
        rgb,
        f,
        list,
        count,
        found.map((x) => x.sample),
      );
  }

  // A shot's tracks of at least `frames`, biggest first; earlier start, then lower colour index, break ties.
  const biggest = (tracks: Track[], k: number, frames: number) =>
    tracks
      .filter((tr) => tr.shot === k && tr.samples.length >= frames)
      .map((tr) => ({ tr, peak: Math.max(...tr.samples.map((x) => x.area)) }))
      .sort(
        (a, b) =>
          b.peak - a.peak || a.tr.samples[0]!.f - b.tr.samples[0]!.f || a.tr.colour - b.tr.colour,
      )
      .map(({ tr }) => tr);

  function finish(): ShotElements[] {
    const edges = [0, ...cutsS, durationS];
    const out: ShotElements[] = [];
    const joined = linker.joined();
    const faintJoined = faintLinker.joined();
    for (let k = 0; k + 1 < edges.length; k++) {
      const least = (frames: number) => (close ? Math.min(frames, seen[k] ?? 0) : frames);
      const kept = biggest(joined, k, least(MIN_FRAMES));
      const listed = new Set(kept.flatMap((tr) => tr.samples));
      // A band a listed coloured shape covers in most frames is that shape again.
      const faintKept = biggest(faintJoined, k, least(FAINT_FRAMES)).filter(
        ({ samples }) =>
          samples.filter((x) => x.under && listed.has(x.under)).length <= samples.length / 2,
      );
      if (kept.length + faintKept.length === 0) continue;
      out.push({
        shot: k,
        startS: round(edges[k]!, 3),
        endS: round(edges[k + 1]!, 3),
        elements: [
          ...kept.map((tr) => element(tr)),
          ...faintKept.map((tr) => element(tr, tr.colour ? "lighter" : "darker")),
        ],
      });
    }
    return out;
  }

  return {
    size: { width: w, height: h },
    frameBytes: px * 3,
    push,
    finish,
    // Coloured shapes' boxes frame by frame; faint ones are left out.
    tracks: linker.joined,
    surface: sampler.surface,
  };
}
