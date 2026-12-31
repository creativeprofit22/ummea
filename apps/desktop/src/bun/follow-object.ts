// Follows one object of a given colour through every frame of a range, for trace_shape's `range`.
// Positions come from the pixels only; where the object can't be told apart it is reported as not found.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { sourceFilter } from "@ummea/core";
import { videoInput, type Region, type Runner } from "./analyse";
import { runFfmpeg, type Log } from "./ffmpeg";
import { rgbToLab } from "./reference-colour";
import { createRegionFinder } from "./reference-regions";

export const MAX_FOLLOW_FRAMES = 240;
// The area is read at full size up to this many pixels, then shrunk.
const MAX_AREA_PX = 1_000_000;
const MIN_PX = 8;
const MAX_BLOBS = 64;

export type Blob = {
  x: number;
  y: number;
  w: number;
  h: number;
  area: number;
  x0: number;
  y0: number;
  // Touches the edge of the area, so part of it may be hidden.
  cut: boolean;
};
type Track = Blob & { vx: number; vy: number };

// 5-bit RGB cells within `tolerance` (Lab ΔE) of the colour are 1.
export function matchTable(rgb: readonly [number, number, number], tolerance: number): Uint8Array {
  const [L, a, b] = rgbToLab(...rgb);
  const table = new Uint8Array(32768);
  for (let i = 0; i < table.length; i++) {
    const lab = rgbToLab(((i >> 10) << 3) + 4, (((i >> 5) & 31) << 3) + 4, ((i & 31) << 3) + 4);
    if (Math.hypot(lab[0] - L, lab[1] - a, lab[2] - b) <= tolerance) table[i] = 1;
  }
  table[((rgb[0] >> 3) << 10) | ((rgb[1] >> 3) << 5) | (rgb[2] >> 3)] = 1;
  return table;
}

const side = (b: Blob) => Math.max(b.w, b.h);
const ratio = (a: Blob, b: Blob) => a.area / b.area;
const holds = (b: Blob, x: number, y: number, slack: number) =>
  x >= b.x0 - slack && x <= b.x0 + b.w + slack && y >= b.y0 - slack && y <= b.y0 + b.h + slack;

export function createFollower(options: { width: number; height: number; table: Uint8Array }) {
  const { width, height, table } = options;
  const finder = createRegionFinder({
    width,
    height,
    table,
    colourCount: 2,
    close: true,
    background: 0,
    smallest: MIN_PX,
  });
  const seen: (Blob | null)[] = [];
  const merged: number[] = [];
  let object: Track | null = null;
  let others: Track[] = [];
  let gap = 0;
  // The object it ran into; set while the two can't be told apart.
  let partner: Blob | null = null;
  let alone = 0;
  let rivalAt: number | null = null;
  let resumedAt: number | null = null;

  const ahead = (t: Track, frames: number) => ({ x: t.x + t.vx * frames, y: t.y + t.vy * frames });
  const reach = (t: Track, frames: number) =>
    (4 * side(t) + 2 * Math.hypot(t.vx, t.vy) + 0.03 * Math.max(width, height)) *
    Math.min(5, frames);
  const distance = (t: Track, b: Blob, frames: number) => {
    const p = ahead(t, frames);
    return Math.hypot(b.x - p.x, b.y - p.y);
  };

  function blobsOf(rgb: Uint8Array): Blob[] {
    const blobs = finder.find(rgb).found.map((r) => ({
      x: r.sx / r.area + 0.5,
      y: r.sy / r.area + 0.5,
      w: r.x1 - r.x0,
      h: r.y1 - r.y0,
      area: r.area,
      x0: r.x0,
      y0: r.y0,
      cut: r.x0 === 0 || r.y0 === 0 || r.x1 === width || r.y1 === height,
    }));
    if (blobs.length <= MAX_BLOBS) return blobs;
    const like = object?.area ?? Infinity;
    const unlike = (b: Blob) => (like === Infinity ? -b.area : Math.abs(Math.log(b.area / like)));
    return blobs.sort((a, b) => unlike(a) - unlike(b)).slice(0, MAX_BLOBS);
  }

  const track = (b: Blob, from: Track | null, frames: number): Track => ({
    ...b,
    vx: from ? (b.x - from.x) / frames : 0,
    vy: from ? (b.y - from.y) / frames : 0,
  });

  function begin(blobs: Blob[]): Blob | null {
    const [first, second] = [...blobs].sort((a, b) => b.area - a.area);
    if (!first) return null;
    rivalAt = second && second.area >= 0.5 * first.area ? seen.length : null;
    others = blobs.filter((b) => b !== first).map((b) => track(b, null, 1));
    object = track(first, null, 1);
    return first;
  }

  // Gives every known object at most one blob, closest in place and size first.
  function assign(target: Track, blobs: Blob[], frames: number) {
    const pairs: { t: Track; b: Blob; cost: number }[] = [];
    for (const t of [target, ...others]) {
      const n = t === target ? frames : 1;
      for (const b of blobs) {
        const r = ratio(b, t);
        const grown = t.area < 100 ? 16 : 4;
        const d = distance(t, b, n);
        if (r < 0.25 || r > grown || d > reach(t, n)) continue;
        pairs.push({ t, b, cost: d / side(t) + Math.abs(Math.log(r)) });
      }
    }
    pairs.sort((p, q) => p.cost - q.cost);
    const taken = new Map<Track, Blob>();
    const used = new Set<Blob>();
    for (const { t, b } of pairs) {
      if (taken.has(t) || used.has(b)) continue;
      taken.set(t, b);
      used.add(b);
    }
    return taken;
  }

  // Another object that now shares one blob with the target.
  function mergedWith(target: Track, blobs: Blob[], taken: Map<Track, Blob>, frames: number) {
    const own = taken.get(target);
    const at = ahead(target, frames);
    for (const other of others) {
      if (other.area < 0.2 * target.area) continue;
      const theirs = taken.get(other);
      if (own && theirs) continue;
      const shared = own ?? theirs ?? blobs.find((b) => holds(b, at.x, at.y, 1));
      if (!shared) continue;
      const p = ahead(other, 1);
      const touched = holds(shared, p.x, p.y, 1) || holds(shared, other.x, other.y, 1);
      const inside = holds(shared, at.x, at.y, 1) || holds(shared, target.x, target.y, 1);
      if (touched && inside) return other;
    }
    return null;
  }

  // After a merge: the one blob that clearly is the object again, or null.
  function separated(target: Track, blobs: Blob[], frames: number, lostTo: Blob): Blob | null {
    const fits = blobs
      .filter((b) => ratio(b, target) >= 0.6 && ratio(b, target) <= 1.6)
      .map((b) => ({ b, d: distance(target, b, frames) }))
      .filter(({ d }) => d <= reach(target, frames))
      .sort((p, q) => p.d - q.d);
    const [first, second] = fits;
    if (second) {
      alone = 0;
      return first!.d < 0.5 * second.d ? first!.b : null;
    }
    if (!first) {
      alone = 0;
      return null;
    }
    if (blobs.some((b) => b !== first.b && b.area >= 0.5 * lostTo.area)) return first.b;
    // On its own it may still be both objects, one in front of the other.
    const same = Math.abs(ratio(first.b, target) - 1) <= 0.15;
    alone = same ? alone + 1 : 0;
    return alone >= 3 ? first.b : null;
  }

  function next(target: Track, blobs: Blob[]): Blob | null {
    const frames = gap + 1;
    if (partner) {
      const found = separated(target, blobs, frames, partner);
      if (!found) {
        merged.push(seen.length);
        return null;
      }
      partner = null;
      alone = 0;
      resumedAt = seen.length;
      others = blobs.filter((b) => b !== found).map((b) => track(b, null, 1));
      return found;
    }
    const taken = assign(target, blobs, frames);
    partner = mergedWith(target, blobs, taken, frames);
    if (partner) {
      merged.push(seen.length);
      return null;
    }
    const owner = new Map([...taken].map(([t, b]) => [b, t]));
    const found = taken.get(target) ?? null;
    others = blobs.filter((b) => b !== found).map((b) => track(b, owner.get(b) ?? null, 1));
    return found;
  }

  function push(rgb: Uint8Array) {
    const blobs = blobsOf(rgb);
    let found: Blob | null = null;
    if (object) {
      found = next(object, blobs);
      // A match gone after a frame or two was a stray mark, so start again on what is there now.
      if (!found && !partner && seen.filter(Boolean).length <= 2 && blobs.length) {
        seen.fill(null);
        gap = 0;
        found = begin(blobs);
      } else if (found) {
        object = track(found, object, gap + 1);
        gap = 0;
      } else gap++;
    } else found = begin(blobs);
    seen.push(found);
  }

  return { push, result: () => ({ seen, merged, rivalAt, resumedAt }) };
}
export type Followed = ReturnType<ReturnType<typeof createFollower>["result"]>;

// Positions in px of a 1080 px frame. `pixel` is the size of one measured pixel in the same unit.
export type Sample = { frame: number; x: number; y: number };
export type Turn = { frame: number; name: string };

const TURN_PX = 2;
const FLAT_PX = 0.75;
const REST_FRAMES = 6;
// A fall that still has this share of its top speed on arrival is a landing, not a slow-down.
const LANDING_SPEED = 0.6;

type Extreme = { i: number; from: number; high: boolean; last: boolean };

// Peaks and troughs that differ by more than `least`; the last one has no way back yet.
function extremes(v: readonly number[], least: number): Extreme[] {
  const out: Extreme[] = [];
  let hi = 0;
  let lo = 0;
  let dir = 0;
  const add = (i: number, high: boolean, last = false) =>
    out.push({ i, from: out.at(-1)?.i ?? 0, high, last });
  for (let i = 1; i < v.length; i++) {
    if (v[i]! > v[hi]!) hi = i;
    if (v[i]! < v[lo]!) lo = i;
    if (dir >= 0 && v[hi]! - v[i]! > least) {
      if (dir > 0) add(hi, true);
      dir = -1;
      lo = i;
    } else if (dir <= 0 && v[i]! - v[lo]! > least) {
      if (dir < 0) add(lo, false);
      dir = 1;
      hi = i;
    }
  }
  if (dir !== 0) add(dir > 0 ? hi : lo, dir > 0, true);
  return out;
}

// Stretches where the object stays put, as sample indexes [first, last].
function rests(s: readonly Sample[], flat: number): [number, number][] {
  const out: [number, number][] = [];
  const still = (from: number, key: "x" | "y") => {
    const v = s.slice(from, from + REST_FRAMES).map((p) => p[key]);
    return Math.max(...v) - Math.min(...v) <= flat && Math.abs(v.at(-1)! - v[0]!) <= flat / 3;
  };
  for (let i = 0; i + REST_FRAMES <= s.length; i++) {
    const end = i + REST_FRAMES - 1;
    if (s[end]!.frame - s[i]!.frame !== REST_FRAMES - 1 || !still(i, "x") || !still(i, "y"))
      continue;
    const last = out.at(-1);
    if (last && i <= last[1]) last[1] = end;
    else out.push([i, end]);
  }
  return out;
}

// Height change per frame on the way into sample i.
function fallSpeed(s: readonly Sample[], i: number): number {
  if (i < 1) return 0;
  return Math.abs(s[i]!.y - s[i - 1]!.y) / (s[i]!.frame - s[i - 1]!.frame);
}

// When the object reaches an extreme's height, and whether it is still moving fast then.
function arrival(s: readonly Sample[], { i, from }: Extreme, flat: number) {
  // The first frame at that height, so a landing isn't dated by noise while lying still.
  let first = i;
  while (first > from + 1 && Math.abs(s[first - 1]!.y - s[i]!.y) <= flat) first--;
  let peak = 0;
  for (let k = from + 1; k <= first; k++) peak = Math.max(peak, fallSpeed(s, k));
  const before = first - 1 > from ? fallSpeed(s, first - 1) : 0;
  return { first, fast: Math.max(fallSpeed(s, first), before) >= LANDING_SPEED * peak };
}

// The range may end soon after a landing, before it counts as a rest.
function staysLevel(s: readonly Sample[], first: number, level: number, flat: number): boolean {
  return s.length - first > 2 && s.slice(first).every((p) => Math.abs(p.y - level) <= flat);
}

function heightName(high: boolean, lands: boolean): string {
  if (lands) return "lands";
  return high ? "bottom" : "top";
}

// Tops, bottoms and landings; `rested` collects the rests they already name.
function heightTurns(
  s: readonly Sample[],
  still: readonly [number, number][],
  rested: Set<number>,
  least: number,
  flat: number,
): Turn[] {
  const turns: Turn[] = [];
  const heights = s.map((p) => p.y);
  for (const extreme of extremes(heights, least)) {
    const { i, high, last } = extreme;
    const { first, fast } = arrival(s, extreme, flat);
    const lands = high && fast;
    const name = heightName(high, lands);
    const rest = still.findIndex(([a, b], n) => !rested.has(n) && first >= a - 2 && first <= b);
    if (rest >= 0) {
      rested.add(rest);
      const settles = name === "bottom" && last;
      turns.push({ frame: s[first]!.frame, name: settles ? "rests" : `${name} and rests` });
      continue;
    }
    if (last && !(lands && staysLevel(s, first, s[i]!.y, flat))) continue;
    turns.push({ frame: s[lands ? first : i]!.frame, name });
  }
  return turns;
}

function sidewaysTurns(s: readonly Sample[], least: number): Turn[] {
  const across = s.map((p) => p.x);
  return extremes(across, least)
    .filter(({ last }) => !last)
    .map(({ i, high }) => ({ frame: s[i]!.frame, name: high ? "rightmost" : "leftmost" }));
}

function restTurns(
  s: readonly Sample[],
  still: readonly [number, number][],
  rested: ReadonlySet<number>,
): Turn[] {
  const turns: Turn[] = [];
  still.forEach(([a, b], n) => {
    if (!rested.has(n)) turns.push({ frame: s[a]!.frame, name: "rests" });
    if (b < s.length - 1) turns.push({ frame: s[b]!.frame, name: "moves off" });
  });
  return turns;
}

export function turningPoints(s: readonly Sample[], pixel = 1): Turn[] {
  const flat = Math.max(FLAT_PX, 0.3 * pixel);
  const least = Math.max(TURN_PX, 0.6 * pixel);
  const still = rests(s, flat);
  const rested = new Set<number>();
  // Heights go first: they fill `rested`, which restTurns reads.
  const heights = heightTurns(s, still, rested, least, flat);
  const turns = [...heights, ...sidewaysTurns(s, least), ...restTurns(s, still, rested)];
  return turns.sort((p, q) => p.frame - q.frame);
}

// "3, 7-9"
export function frameList(frames: readonly number[]): string {
  const runs: [number, number][] = [];
  for (const f of frames) {
    const last = runs.at(-1);
    if (last && f === last[1] + 1) last[1] = f;
    else runs.push([f, f]);
  }
  const shown = runs.slice(0, 20).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`));
  return shown.join(", ") + (runs.length > 20 ? ` and ${runs.length - 20} more stretches` : "");
}

export type FollowSource = {
  path: string;
  name: string;
  size: { width: number; height: number };
  fps: number;
  assumeBt709?: boolean | undefined;
  // The timeline frame the file starts at (a range draft).
  offset?: number;
  // The sequence's frame rate, when the file has its own.
  timelineFps?: number;
};
type FollowOptions = {
  ffmpeg: string;
  source: FollowSource;
  range: { inFrame: number; outFrame: number };
  // Whole pixels inside the source's frame.
  region: Region;
  colour: string;
  rgb: readonly [number, number, number];
  tolerance: number;
  tmpDir: string;
  run?: Runner | undefined;
  log?: Log | undefined;
  signal?: AbortSignal | undefined;
};

export function checkFollowRange({ inFrame, outFrame }: FollowOptions["range"]) {
  const count = outFrame - inFrame;
  if (count < 2)
    throw new Error(`range ${inFrame}-${outFrame} is too short. Pass at least 2 frames.`);
  if (count > MAX_FOLLOW_FRAMES)
    throw new Error(
      `range holds ${count} frames; the limit is ${MAX_FOLLOW_FRAMES}. Pass a shorter range.`,
    );
}

function readSize({ width, height }: Region) {
  const scale = Math.min(1, Math.sqrt(MAX_AREA_PX / (width * height)));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// Decodes the area once and hands over one RGB frame at a time; returns how many there were.
async function eachFrame(options: FollowOptions, use: (rgb: Uint8Array) => void): Promise<number> {
  const { ffmpeg, source, range, region, tmpDir, signal, log } = options;
  const size = readSize(region);
  const count = range.outFrame - range.inFrame;
  const startS = (range.inFrame - (source.offset ?? 0)) / source.fps;
  const { x, y, width: w, height: h } = region;
  const shrink = size.width < w ? `scale=${size.width}:${size.height}:flags=area,` : "";
  const filter = sourceFilter(
    source.assumeBt709,
    `fps=${source.fps.toFixed(6)}:start_time=0,crop=${w}:${h}:${x}:${y}:exact=1,${shrink}format=rgb24`,
  );
  mkdirSync(tmpDir, { recursive: true });
  const dir = mkdtempSync(join(tmpDir, "follow-"));
  try {
    const out = join(dir, "frames.rgb");
    await (options.run ?? runFfmpeg)(
      ffmpeg,
      [
        "-ss",
        // Floored to the millisecond so the seek never lands past the first frame.
        (Math.floor(startS * 1000 + 1e-6) / 1000).toFixed(3),
        ...videoInput(source.path, filter),
        "-frames:v",
        String(count),
        "-f",
        "rawvideo",
        "-y",
        out,
      ],
      { label: "follow object", signal, log },
    );
    const file = await open(out, "r").catch((error: NodeJS.ErrnoException) => {
      // FFmpeg writes no file past the end; anything else is a real read failure.
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!file) return 0;
    try {
      const rgb = new Uint8Array(size.width * size.height * 3);
      let n = 0;
      while (n < count) {
        signal?.throwIfAborted();
        const { bytesRead } = await file.read(rgb, 0, rgb.length, n * rgb.length);
        if (bytesRead < rgb.length) break;
        use(rgb);
        n++;
      }
      return n;
    } finally {
      await file.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const tenth = (n: number) => String(Math.round(n * 10) / 10);
export const rateText = (n: number) => String(Math.round(n * 1000) / 1000);

type Row = { frame: number; x: number; y: number; w: number; h: number };

// Blobs in the area as read, to permille of the source's frame.
function permilleRows(
  seen: Followed["seen"],
  { source, range, region }: FollowOptions,
  px: number,
  py: number,
): Row[] {
  const { size } = source;
  return seen.flatMap((b, i) => {
    if (!b) return [];
    return [
      {
        frame: range.inFrame + i,
        x: ((region.x + b.x * px) / size.width) * 1000,
        y: ((region.y + b.y * py) / size.height) * 1000,
        w: ((b.w * px) / size.width) * 1000,
        h: ((b.h * py) / size.height) * 1000,
      },
    ];
  });
}

function missText({ colour, tolerance, range }: FollowOptions, lastFrame: number, px: number) {
  const shrunk =
    px > 1
      ? " The region was shrunk for reading, so a small object can be lost: try a smaller region."
      : "";
  return `No ${colour} object in the region on frames ${range.inFrame}-${lastFrame}. Try the exact colour (view_frames, zoomed) or a larger tolerance (now ${tolerance}).${shrunk}`;
}

function turnsLine(rows: readonly Row[], { width, height }: FollowSource["size"], px: number) {
  // One unit for both axes, so a wobble counts the same sideways as up.
  const unit = 1080 / Math.min(width, height);
  const samples = rows.map((r) => ({
    frame: r.frame,
    x: (r.x / 1000) * width * unit,
    y: (r.y / 1000) * height * unit,
  }));
  const turns = turningPoints(samples, px * unit);
  if (!turns.length) return "Turns: none.";
  const shown = turns.slice(0, 40).map((t) => `${t.name} ${t.frame}`);
  const more = turns.length > 40 ? ` and ${turns.length - 40} more` : "";
  return `Turns: ${shown.join(", ")}${more}.`;
}

// How following went on after the object touched another of its colour.
function afterMerge({ seen, merged, resumedAt }: Followed): string {
  if (seen.at(-1) === null && merged.at(-1) === seen.length - 1)
    return " It could not be told apart again, so following stopped there.";
  if (resumedAt === null) return "";
  return " Picked up again by size and direction; check with view_frames that it is the same one.";
}

// What to know about the object itself: frames without it, cut or shared with another.
function objectNotes(followed: Followed, inFrame: number): string[] {
  const { seen, merged, rivalAt } = followed;
  const at = (i: number) => inFrame + i;
  const missing = seen.flatMap((b, i) => (b ? [] : [at(i)]));
  const cut = seen.flatMap((b, i) => (b?.cut ? [at(i)] : []));
  const notes: string[] = [];
  if (missing.length) notes.push(`Not found: ${frameList(missing)}.`);
  if (merged.length)
    notes.push(
      `Not found because it touched another object of the same colour: ${frameList(merged.map(at))}.${afterMerge(followed)}`,
    );
  if (cut.length)
    notes.push(
      `Cut by the region's edge, so the centre and size cover only the visible part: ${frameList(cut)}.`,
    );
  if (rivalAt !== null)
    notes.push(
      `Frame ${at(rivalAt)} has another object of this colour about as large; the largest was followed. Narrow the region to pick the other.`,
    );
  return notes;
}

// What to know about the file and how it was read.
function sourceNotes(
  { source, range }: FollowOptions,
  read: { width: number; height: number },
  lastFrame: number,
  px: number,
): string[] {
  const { name, fps, timelineFps } = source;
  const notes: string[] = [];
  if (lastFrame < range.outFrame - 1) notes.push(`${name} ends at frame ${lastFrame}.`);
  if (px > 1)
    notes.push(
      `The region was read at ${read.width}x${read.height}; a smaller region is more exact.`,
    );
  if (timelineFps && Math.abs(timelineFps - fps) > 0.001)
    notes.push(
      `The sequence runs at ${rateText(timelineFps)} fps: multiply frame counts by ${rateText(timelineFps / fps)} for its keys.`,
    );
  return notes;
}

function rowLine(r: Row, end: Row): string {
  const place = [r.x, r.y, r.w, r.h].map(tenth);
  return [r.frame, ...place, Math.round(r.x - end.x), Math.round(r.y - end.y)].join(" ");
}

export async function followObject(options: FollowOptions): Promise<string> {
  const { source, range, region, rgb, tolerance } = options;
  checkFollowRange(range);
  const { inFrame } = range;
  const read = readSize(region);
  const follower = createFollower({ ...read, table: matchTable(rgb, tolerance) });
  const count = await eachFrame(options, follower.push);
  if (count === 0)
    throw new Error(`No frame ${inFrame} in ${source.name}. Pick a range before its last frame.`);
  const lastFrame = inFrame + count - 1;
  const followed = follower.result();
  const px = region.width / read.width;
  const py = region.height / read.height;
  const rows = permilleRows(followed.seen, options, px, py);
  const end = rows.at(-1);
  if (!end) throw new Error(missText(options, lastFrame, px));
  return [
    `${source.name} frames ${inFrame}-${lastFrame} at ${rateText(source.fps)} fps. Permille of the frame: x y centre, w h size; dx dy from the last frame seen.`,
    turnsLine(rows, source.size, px),
    ...objectNotes(followed, inFrame),
    ...sourceNotes(options, read, lastFrame, px),
    "frame x y w h dx dy",
    ...rows.map((r) => rowLine(r, end)),
  ].join("\n");
}
