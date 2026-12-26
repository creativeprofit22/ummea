// Whether a reference's fast moves have sharp or motion-blurred edges (LOOK-25, docs/research/detail.md):
// a moving edge's width against the same edge at rest, as a share of its travel per frame.
import type { Box, ElementColour } from "./reference-elements";
import { round } from "./reference-element-motion";
import { colourTable, createRegionFinder } from "./reference-regions";
import { createTrackLinker, type Sample, type Track } from "./reference-tracks";

// Long side of the frames read here, fine enough to see a few pixels of blur.
export const EDGE_SIDE = 960;
const MAX_WINDOWS = 8;
// Around a move's fastest frame: long enough to catch the shape at rest on one side.
const BEFORE_S = 0.3;
const AFTER_S = 0.4;
// Slowest step (px between frames of the coarse pass) worth reading again.
const MIN_STEP = 4;

// Steps per frame in px: below SLOW an edge is at rest, from FAST blur is wide enough to measure.
const SLOW = 1.5;
const FAST = 8;
// A picture held this many frames is at rest; a shorter hold is animation on twos or threes.
const REST_FRAMES = 4;
const MAX_SHAPES = 40;
// Share of sampled pixels that may differ between repeats of a held frame.
const REPEAT_SHARE = 0.0002;
const REPEAT_STRIDE = 7;
const REPEAT_RGB = 24;

// An edge needs this RGB contrast, flat colour on both sides, and this many scanlines that agree.
const CONTRAST = 60;
const OWN_RGB = 40;
const FLAT = 0.12;
const OFF_LINE = 0.2;
const SCANLINES = 60;
const MIN_LINES = 5;

// Extra width per px of travel: a half-frame shutter gives about 0.4, a sharp edge about 0.
const SHARP_BELOW = 0.1;
const BLURRED_ABOVE = 0.15;
// Calling a blurred clip sharp changes the export, so sharp needs far more agreement than blurred.
const SHARP = { moves: 5, windows: 3, share: 0.85 };
const BLURRED = { moves: 3, share: 0.6 };

export type EdgeWindow = { startS: number; endS: number };
export type EdgeReading = {
  track: number;
  across: boolean;
  // Px per frame; 0 at rest.
  travel: number;
  width: number;
};
// `moves`: shapes measured at speed, one per shape and window.
export type FastEdges = { verdict: "sharp" | "blurred" | "unclear"; moves: number };

type Size = { width: number; height: number };

const median = (values: number[]): number | undefined =>
  [...values].sort((a, b) => a - b)[values.length >> 1];

// Stretches around the fastest moves of a coarse pass's tracks, one from each part of the film before a second
// from any; none crosses a cut.
export function edgeWindows(
  tracks: Track[],
  film: { rate: number; cutsS: number[]; durationS: number },
): EdgeWindow[] {
  const { rate, cutsS, durationS } = film;
  const edges = [0, ...cutsS, durationS];
  const moves = tracks
    .flatMap(({ shot, samples }) =>
      samples.slice(1, -1).map((s, i) => {
        const [from, to] = [samples[i]!, samples[i + 2]!];
        // The slower of two steps the same way, so a box that jumps once is not a move.
        const speeds = s.box.map((v, k) => {
          const before = (v - from.box[k]!) / (s.f - from.f);
          const after = (to.box[k]! - v) / (to.f - s.f);
          return before * after > 0 ? Math.min(Math.abs(before), Math.abs(after)) : 0;
        });
        return { shot, t: s.f / rate, speed: Math.max(...speeds) };
      }),
    )
    .filter((m) => m.speed >= MIN_STEP)
    .sort((a, b) => b.speed - a.speed || a.t - b.t);
  const out: EdgeWindow[] = [];
  const parts = new Set<number>();
  for (const spread of [true, false])
    for (const { shot, t } of moves) {
      if (out.length >= MAX_WINDOWS) break;
      const part = Math.floor((t / durationS) * MAX_WINDOWS);
      if (spread && parts.has(part)) continue;
      const startS = Math.max(edges[shot]!, t - BEFORE_S);
      const endS = Math.min(edges[shot + 1]!, t + AFTER_S);
      if (out.some((w) => startS < w.endS && endS > w.startS)) continue;
      out.push({ startS: round(startS, 3), endS: round(endS, 3) });
      parts.add(part);
    }
  return out.sort((a, b) => a.startS - b.startS);
}

function repeats(a: Uint8Array, b: Uint8Array): boolean {
  const step = REPEAT_STRIDE * 3;
  const most = (a.length / step) * REPEAT_SHARE;
  let n = 0;
  for (let i = 0; i + 2 < a.length; i += step) {
    const off =
      Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
    if (off > REPEAT_RGB && ++n > most) return false;
  }
  return true;
}

// Edge widths of every shape in one window's frames (RGB, source rate), at speed and at rest.
export function readEdges(
  frames: Uint8Array[],
  size: Size,
  colours: ElementColour[],
): EdgeReading[] {
  const { width: w, height: h } = size;
  const finder = createRegionFinder({
    ...size,
    table: colourTable(colours),
    colourCount: colours.length,
    close: true,
  });
  const linker = createTrackLinker(Math.max(w, h));
  const own = colours.map((c) => [1, 3, 5].map((i) => Number.parseInt(c.hex.slice(i, i + 2), 16)));
  // Repeats are dropped, or animation held for two frames would look like a stop at full blur.
  const pictures: { rgb: Uint8Array; held: number }[] = [];
  for (const rgb of frames) {
    const last = pictures.at(-1);
    if (last && repeats(last.rgb, rgb)) last.held++;
    else pictures.push({ rgb, held: 1 });
  }
  pictures.forEach(({ rgb }, f) => {
    linker.prune(f, false);
    const found = finder
      .find(rgb)
      .list.filter((g) => !g.count)
      .slice(0, MAX_SHAPES)
      .map((g) => {
        const sample: Sample = {
          f,
          area: g.area,
          cx: g.sx / g.area + 0.5,
          cy: g.sy / g.area + 0.5,
          box: [g.x0, g.y0, g.x1, g.y1],
          opacity: 1,
        };
        return { colour: g.colour, sample };
      });
    linker.link(found, f, 0);
  });
  const out: EdgeReading[] = [];
  linker.joined().forEach(({ colour, samples }, track) =>
    samples.forEach((s, i) => {
      const { rgb, held } = pictures[s.f]!;
      const near = [samples[i - 1], samples[i + 1]].filter(
        (x) => x && Math.abs(x.f - s.f) === 1,
      ) as Sample[];
      for (let side = 0; side < 4; side++) {
        const steps = near.map((x) => (x.box[side]! - s.box[side]!) * (x.f - s.f));
        const travel = travelOf(steps, held);
        if (travel === undefined) continue;
        const width = edgeWidth(rgb, size, s.box, side, travel, own[colour]!);
        if (width !== undefined) out.push({ track, across: side % 2 === 0, travel, width });
      }
    }),
  );
  return out;
}

// 0 at rest; at speed the smaller step, so an error leans towards blurred; undefined when neither.
function travelOf(steps: number[], held: number): number | undefined {
  const sizes = steps.map(Math.abs);
  if (held >= REST_FRAMES || (steps.length === 2 && Math.max(...sizes) <= SLOW)) return 0;
  if (steps.length < 2 || steps[0]! * steps[1]! <= 0) return undefined;
  const least = Math.min(...sizes);
  return least >= FAST ? least : undefined;
}

// Where one side of a box is read: scanline `k` of `lo`..`hi` crosses it at byte `origin + k * along`, and
// `pitch` bytes lead one pixel outwards. Undefined when the picture or the box is too small for `reach`.
function sideLines({ width: w, height: h }: Size, box: Box, side: number, reach: number) {
  const across = side % 2 === 0;
  const out = side < 2 ? -1 : 1;
  const at = side < 2 ? box[side]! : box[side]! - 1;
  if (at - reach < 0 || at + reach >= (across ? w : h)) return;
  if (box[across ? 2 : 3] - box[across ? 0 : 1] < reach + 2) return;
  const [pixel, row] = [3, w * 3];
  return across
    ? { lo: box[1], hi: box[3], origin: at * pixel, along: row, pitch: out * pixel }
    : { lo: box[0], hi: box[2], origin: at * row, along: pixel, pitch: out * row };
}

type Scanline = { rgb: Uint8Array; mid: number; pitch: number; reach: number };
// The shape's colour, the way from it to the background's, and that way's squared length.
type Blend = { inner: number[]; step: number[]; length: number };

// Undefined when the inside is not the shape's own colour or the background is too close to it.
function endColours({ rgb, mid, pitch, reach }: Scanline, own: number[]): Blend | undefined {
  const flat = (d: number, c: number) =>
    (rgb[mid + (d - 1) * pitch + c]! +
      rgb[mid + d * pitch + c]! +
      rgb[mid + (d + 1) * pitch + c]!) /
    3;
  const inner = [0, 1, 2].map((c) => flat(1 - reach, c));
  if (inner.some((v, c) => Math.abs(v - own[c]!) > OWN_RGB)) return;
  const step = inner.map((v, c) => flat(reach - 1, c) - v);
  const length = step[0]! ** 2 + step[1]! ** 2 + step[2]! ** 2;
  return length < CONTRAST ** 2 ? undefined : { inner, step, length };
}

// Fills `mix` with each pixel's share of the way to the background; false when a third colour is on the way.
function fillMix(
  { rgb, mid, pitch, reach }: Scanline,
  { inner, step, length }: Blend,
  mix: Float64Array,
): boolean {
  for (let d = -reach; d <= reach; d++) {
    const p = mid + d * pitch;
    const [r, g, b] = [rgb[p]! - inner[0]!, rgb[p + 1]! - inner[1]!, rgb[p + 2]! - inner[2]!];
    const u = (r * step[0]! + g * step[1]! + b * step[2]!) / length;
    const off = r * r + g * g + b * b - u * u * length;
    const clean = off <= OFF_LINE ** 2 * length && u >= -FLAT && u <= 1 + FLAT;
    if (!clean) return false;
    mix[d + reach] = u;
  }
  return true;
}

// Pixels one side of a box (0 left, 1 top, 2 right, 3 bottom) takes from 10% to 90% of the way from the shape's
// colour to the background's; undefined when too few scanlines cross a clean edge there.
export function edgeWidth(
  rgb: Uint8Array,
  size: Size,
  box: Box,
  side: number,
  travel: number,
  own: number[],
): number | undefined {
  // Far enough either way to pass a blur one whole step long.
  const reach = Math.ceil(0.6 * travel) + 6;
  const lines = sideLines(size, box, side, reach);
  if (!lines) return;
  const { lo, hi, origin, along, pitch } = lines;
  const slack = Math.max(2, 0.3 * travel);
  const mix = new Float64Array(2 * reach + 1);
  const widths: number[] = [];
  for (let k = lo; k < hi; k += Math.max(1, Math.floor((hi - lo) / SCANLINES))) {
    const line = { rgb, mid: origin + k * along, pitch, reach };
    const blend = endColours(line, own);
    if (!blend || !fillMix(line, blend, mix)) continue;
    const width = riseWidth(mix, reach, slack);
    if (width !== undefined) widths.push(width);
  }
  return widths.length < MIN_LINES ? undefined : median(widths);
}

// 10-90% width of one rise from 0 to 1 whose middle lies within `slack` of `centre`.
function riseWidth(mix: Float64Array, centre: number, slack: number): number | undefined {
  let i = 0;
  while (mix[i]! < 0.1) i++;
  let j = mix.length - 1;
  while (mix[j]! > 0.9) j--;
  if (i < 2 || j > mix.length - 3) return;
  let half = i;
  while (mix[half]! < 0.5) half++;
  if (Math.abs(half - centre - 0.5) > slack) return;
  for (let k = i; k <= j; k++) if (mix[k + 1]! < mix[k]! - FLAT) return;
  const from = i - (mix[i]! - 0.1) / (mix[i]! - mix[i - 1]!);
  const to = j + (0.9 - mix[j]!) / (mix[j + 1]! - mix[j]!);
  return to - from;
}

// Extra width per px of travel for each shape at speed, one value per shape in each window.
function edgeRatios(windows: EdgeReading[][]): number[][] {
  const rest = median(windows.flat().flatMap((r) => (r.travel === 0 ? [r.width] : [])));
  if (rest === undefined) return windows.map(() => []);
  return windows.map((readings) => {
    return [...new Set(readings.map((r) => r.track))].flatMap((track) => {
      const shape = readings.filter((r) => r.track === track);
      const still = (across: boolean) =>
        median(shape.flatMap((r) => (r.travel === 0 && r.across === across ? [r.width] : []))) ??
        rest;
      const base = { x: still(true), y: still(false) };
      const ratio = median(
        shape
          .filter((r) => r.travel > 0)
          .map((r) => (r.width - (r.across ? base.x : base.y)) / r.travel),
      );
      return ratio === undefined ? [] : [ratio];
    });
  });
}

export function edgeVerdict(windows: EdgeReading[][]): FastEdges {
  const ratios = edgeRatios(windows);
  const all = ratios.flat();
  const moves = all.length;
  const sharp = all.filter((r) => r < SHARP_BELOW).length;
  const blurred = all.filter((r) => r > BLURRED_ABOVE).length;
  const seen = ratios.filter((r) => r.length > 0).length;
  if (moves >= SHARP.moves && seen >= SHARP.windows && sharp >= SHARP.share * moves)
    return { verdict: "sharp", moves };
  if (moves >= BLURRED.moves && blurred >= BLURRED.share * moves)
    return { verdict: "blurred", moves };
  return { verdict: "unclear", moves };
}
