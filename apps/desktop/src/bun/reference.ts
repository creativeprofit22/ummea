// Measures a reference video (docs/research/look.md "Reading a reference video into a preset draft"):
// shot lengths, six colour swatches, grade hints and motion energy, from one FFmpeg decode plus TS maths.
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  filterPath,
  inputPath,
  type ReadonlyStylePreset,
  type StylePresetOverrides,
} from "@ummea/core";
import type { Runner } from "./analyse";
import { FfmpegError, runFfmpeg, type Log } from "./ffmpeg";
import { cameraMoves, fitSimilarity, parseTrf, type ShotCamera } from "./reference-camera";
import { createElementTracker, elementsSize, type ShotElements } from "./reference-elements";

// Part of the reference cache name: bump when the filter, sampling or any maths below changes.
export const REFERENCE_VERSION = 9;
const SCENE_THRESHOLD = 0.3;
// Cuts closer than this are one flash or fade, not two shots (docs/research/look.md).
const MIN_CUT_GAP_S = 0.2;
const FRAME_SIDE = 64;
const FRAME_BYTES = FRAME_SIDE * FRAME_SIDE * 3;
const MAX_RATE = 4;
const MAX_FRAMES = 1200;
const MAX_PIXELS = 60_000;
const SWATCHES = 6;
const KMEANS_MAX_ROUNDS = 30;
// Extra accents (LOOK-12): small vivid colours the six share-sorted swatches absorb. Lab chroma that
// reads as vivid, ΔE76 from every kept colour, gather radius, mean-shift rounds and minimum share.
const VIVID_CHROMA = 45;
const ACCENT_MIN_DE = 25;
const ACCENT_RADIUS = 15;
const ACCENT_ROUNDS = 3;
const ACCENT_MIN_SHARE = 0.01;
const MAX_ACCENTS = 2;
// Accent shares this close are a tie; the colour furthest from every main swatch goes first.
const ACCENT_TIE = 0.002;
// Seeds tried per accent: the fullest 5-bit RGB cells, so the cost stays bounded on busy footage.
const ACCENT_SEEDS = 64;
// Wu histogram: 5 bits per channel, plus a zero row so prefix sums need no bounds checks.
const WU_SIDE = 33;
// ummea defaults for mean |ΔL*| between sampled frames: taste, not standards; overridable later.
const CALM_MAX = 3;
const HIGH_MIN = 12;
// A cuda run with no progress for this long is treated as failed and retried on the CPU.
const CUDA_STALL_MS = 15_000;
// Gradual scene changes (wipes, slides, dissolves), ideas from rea-video find_gradual (LOOK-11):
// window lengths tried, how still the picture must be outside a window (share of the change across it),
// share of grid blocks that must change, and grey-level floors for "changed".
const GRADUAL_S = [0.35, 0.6, 1.0, 1.5];
const PLATEAU = 0.3;
const MIN_CHANGED = 0.5;
const MIN_END_DIFF = 10;
const MIN_BLOCK_DIFF = 10;
const GRID = 8;
const CELLS = GRID * GRID;
// Best of small shifts, so ordinary motion between the window ends doesn't read as a change.
const SHIFT = 2;
const SHIFTS = [
  [0, 0],
  [SHIFT, 0],
  [-SHIFT, 0],
  [0, SHIFT],
  [0, -SHIFT],
] as const;
const INNER = FRAME_SIDE - 2 * SHIFT;
// Animation beats inside shots (LOOK-14): a finer grey block grid so thin strokes register, grey-level
// steps that count as still or moving, how long a block must hold still, how many blocks must start at
// once, the not-still share before (already busy) and at the onset (whole-frame zoom or pan) that rule a
// beat out, and the gaps around cuts and between beats.
const BEAT_GRID = 16;
const BEAT_CELLS = BEAT_GRID * BEAT_GRID;
const BEAT_STILL = 1;
const BEAT_MOVE = 3;
const BEAT_HOLD_S = 0.5;
const BEAT_MIN_BLOCKS = 16;
const BEAT_MAX_BUSY = 0.25;
const BEAT_MAX_AREA = 0.6;
const BEAT_CUT_PAD_S = 0.75;
const BEAT_MERGE_S = 0.5;
// In a shot that is already busy (a moving collage), a beat is a burst: mean block change at least this, and
const BEAT_SPIKE_MIN = 20;
// at least this many times the step before it.
const BEAT_SPIKE_RATIO = 2;
// A frame pair crosses a cut only when the cut lies inside it, give or take one source frame.
const CUT_MARGIN_S = 0.05;

export type Lab = [number, number, number];
export type Swatch = { hex: string; share: number; lab: Lab };
export type GradeHints = {
  meanL: number;
  spreadL: number;
  meanChroma: number;
  tintA: number;
  warmthB: number;
};
export type Energy = { level: "calm" | "medium" | "high"; meanDiff: number };
export type ShotStats = { p10: number; median: number; p90: number };
export type ReferenceMeasure = {
  durationS: number;
  cutsS: number[];
  shotsS: number[];
  shotS: ShotStats;
  // Moments inside a shot where something new starts moving; spacing is time since the shot start or last beat.
  beatsS: number[];
  beatS: ShotStats;
  swatches: Swatch[];
  // 0-2 small vivid colours far from every swatch, by share.
  accents: Swatch[];
  grade: GradeHints;
  energy: Energy;
  // Only when asked for (MeasureOptions.elements); shots with no elements are left out.
  elements?: ShotElements[];
  // With elements: whole-frame moves of footage and textured shots; flat and still shots are left out.
  camera?: ShotCamera[];
};

const round = (n: number, places: number) => {
  const f = 10 ** places;
  return Math.round(n * f) / f + 0;
};

// pts_time of each frame metadata=print reports (pattern after capcut-cli src/scenes.ts, MIT).
export function parseMetadataCuts(stderr: string): number[] {
  const out: number[] = [];
  for (const line of stderr.split(/\r?\n/)) {
    const m = line.match(/\[Parsed_metadata[^\]]*\].*?pts_time:\s*(-?[\d.]+)/);
    if (m) out.push(Number(m[1]));
  }
  return out;
}

export function mergeCuts(cuts: number[], durationS: number): number[] {
  const out: number[] = [];
  for (const t of [...cuts].sort((a, b) => a - b)) {
    const last = out.at(-1) ?? 0;
    if (t - last >= MIN_CUT_GAP_S && durationS - t >= MIN_CUT_GAP_S) out.push(round(t, 3));
  }
  return out;
}

export function shotLengths(cuts: number[], durationS: number): number[] {
  const edges = [0, ...cuts, durationS];
  return edges.slice(1).map((t, i) => round(t - edges[i]!, 3));
}

const percentile = (sorted: number[], p: number) => {
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
};

export function shotStats(shots: number[]): ShotStats {
  if (shots.length === 0) return { p10: 0, median: 0, p90: 0 };
  const sorted = [...shots].sort((a, b) => a - b);
  return {
    p10: round(percentile(sorted, 0.1), 3),
    median: round(percentile(sorted, 0.5), 3),
    p90: round(percentile(sorted, 0.9), 3),
  };
}

const LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const labF = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 16 / 116);

// sRGB (8-bit) to CIE Lab, D65 white.
export function rgbToLab(r: number, g: number, b: number): Lab {
  const R = LINEAR[r]!;
  const G = LINEAR[g]!;
  const B = LINEAR[b]!;
  const x = labF((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const y = labF(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const z = labF((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const lightness = (r: number, g: number, b: number) =>
  116 * labF(0.2126729 * LINEAR[r]! + 0.7151522 * LINEAR[g]! + 0.072175 * LINEAR[b]!) - 16;

// Sampled pixels: Lab triples plus their sRGB bytes, in a fixed stride order.
export type Pixels = { lab: Float64Array; rgb: Uint8Array; count: number };

export function samplePixels(rgb: Uint8Array, max = MAX_PIXELS): Pixels {
  const total = Math.floor(rgb.length / 3);
  const step = Math.max(1, Math.ceil(total / max));
  const count = Math.ceil(total / step);
  const lab = new Float64Array(count * 3);
  const out = new Uint8Array(count * 3);
  for (let i = 0, p = 0; p < total; i++, p += step) {
    const [L, a, b] = rgbToLab(rgb[p * 3]!, rgb[p * 3 + 1]!, rgb[p * 3 + 2]!);
    lab.set([L, a, b], i * 3);
    out.set(rgb.subarray(p * 3, p * 3 + 3), i * 3);
  }
  return { lab, rgb: out, count };
}

const hex = (n: number) => Math.round(n).toString(16).padStart(2, "0");

// Unique sRGB colours sorted by packed value, with pixel counts and Lab.
type Histogram = { rgb: Uint8Array; lab: Float64Array; counts: Float64Array; size: number };

function colourHistogram({ rgb, count }: Pixels): Histogram {
  const keys = new Uint32Array(count);
  for (let i = 0; i < count; i++)
    keys[i] = (rgb[i * 3]! << 16) | (rgb[i * 3 + 1]! << 8) | rgb[i * 3 + 2]!;
  keys.sort();
  const out = {
    rgb: new Uint8Array(count * 3),
    lab: new Float64Array(count * 3),
    counts: new Float64Array(count),
    size: 0,
  };
  for (let i = 0; i < count; i++) {
    if (i > 0 && keys[i] === keys[i - 1]) {
      out.counts[out.size - 1]!++;
      continue;
    }
    const key = keys[i]!;
    const r = key >>> 16;
    const g = (key >>> 8) & 255;
    const b = key & 255;
    out.rgb.set([r, g, b], out.size * 3);
    out.lab.set(rgbToLab(r, g, b), out.size * 3);
    out.counts[out.size++] = 1;
  }
  return out;
}

// Wu (1991) colour quantiser, written from the paper: cumulative moments over a 32³ grid,
// then repeatedly split the box with the largest variance at the cut that lowers it most.
// Box: [r0, r1, g0, g1, b0, b1], lower bounds exclusive, upper inclusive, in grid units.
type Box = number[];
type Moments = Float64Array[]; // weight, r, g, b sums, sum of squares

const wuIndex = (r: number, g: number, b: number) => (r * WU_SIDE + g) * WU_SIDE + b;

function wuMoments(hist: Histogram): Moments {
  const m = Array.from({ length: 5 }, () => new Float64Array(WU_SIDE ** 3));
  for (let i = 0; i < hist.size; i++) {
    const [r, g, b] = [hist.rgb[i * 3]!, hist.rgb[i * 3 + 1]!, hist.rgb[i * 3 + 2]!];
    const at = wuIndex((r >> 3) + 1, (g >> 3) + 1, (b >> 3) + 1);
    const w = hist.counts[i]!;
    m[0]![at]! += w;
    m[1]![at]! += w * r;
    m[2]![at]! += w * g;
    m[3]![at]! += w * b;
    m[4]![at]! += w * (r * r + g * g + b * b);
  }
  // 3D prefix sums: one pass per axis.
  const step = [WU_SIDE * WU_SIDE, WU_SIDE, 1];
  for (const arr of m) {
    for (const s of step) {
      for (let i = 0; i < arr.length; i++)
        if (Math.floor(i / s) % WU_SIDE > 0) arr[i]! += arr[i - s]!;
    }
  }
  return m;
}

// Sum of one moment inside a box, by inclusion-exclusion on the prefix sums.
function boxSum(box: Box, m: Float64Array) {
  const [r0, r1, g0, g1, b0, b1] = box as [number, number, number, number, number, number];
  return (
    m[wuIndex(r1, g1, b1)]! -
    m[wuIndex(r1, g1, b0)]! -
    m[wuIndex(r1, g0, b1)]! +
    m[wuIndex(r1, g0, b0)]! -
    m[wuIndex(r0, g1, b1)]! +
    m[wuIndex(r0, g1, b0)]! +
    m[wuIndex(r0, g0, b1)]! -
    m[wuIndex(r0, g0, b0)]!
  );
}

const boxStats = (box: Box, m: Moments) => m.map((arr) => boxSum(box, arr));

// Weighted squared distance of a box's colours to their mean; single-cell boxes can't split.
function boxVariance(box: Box, m: Moments) {
  if (box[1]! - box[0]! + box[3]! - box[2]! + box[5]! - box[4]! <= 3) return 0;
  const [w, r, g, b, sq] = boxStats(box, m) as [number, number, number, number, number];
  return w > 0 ? sq - (r * r + g * g + b * b) / w : 0;
}

// Best cut over all three axes, or null when every cut leaves one side empty. Ties: lower axis, lower cut.
function bestCut(box: Box, m: Moments): [Box, Box] | null {
  const whole = boxStats(box, m);
  let best = 0;
  let split: [Box, Box] | null = null;
  for (let axis = 0; axis < 3; axis++) {
    for (let cut = box[axis * 2]! + 1; cut < box[axis * 2 + 1]!; cut++) {
      const low = [...box];
      low[axis * 2 + 1] = cut;
      const [w, r, g, b] = boxStats(low, m) as [number, number, number, number];
      const ow = whole[0]! - w;
      if (w === 0 || ow === 0) continue;
      const or = whole[1]! - r;
      const og = whole[2]! - g;
      const ob = whole[3]! - b;
      const score = (r * r + g * g + b * b) / w + (or * or + og * og + ob * ob) / ow;
      if (score > best) {
        best = score;
        const high = [...box];
        high[axis * 2] = cut;
        split = [low, high];
      }
    }
  }
  return split;
}

function wuBoxes(hist: Histogram, k: number): Lab[] {
  const m = wuMoments(hist);
  const boxes: Box[] = [[0, 32, 0, 32, 0, 32]];
  const variance = [boxVariance(boxes[0]!, m)];
  while (boxes.length < k) {
    let next = -1;
    for (let j = 0; j < boxes.length; j++)
      if (variance[j]! > 0 && (next < 0 || variance[j]! > variance[next]!)) next = j;
    if (next < 0) break;
    const split = bestCut(boxes[next]!, m);
    if (!split) {
      variance[next] = 0;
      continue;
    }
    boxes[next] = split[0];
    boxes.push(split[1]);
    variance[next] = boxVariance(split[0], m);
    variance.push(boxVariance(split[1], m));
  }
  return boxes.map((box) => {
    const [w, r, g, b] = boxStats(box, m) as [number, number, number, number];
    return rgbToLab(Math.round(r / w), Math.round(g / w), Math.round(b / w));
  });
}

function nearestCentre(lab: Float64Array, i: number, centres: Lab[]) {
  let best = 0;
  let bestD = Infinity;
  for (let j = 0; j < centres.length; j++) {
    const c = centres[j]!;
    const d =
      (lab[i * 3]! - c[0]) ** 2 + (lab[i * 3 + 1]! - c[1]) ** 2 + (lab[i * 3 + 2]! - c[2]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = j;
    }
  }
  return best;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Biggest share first; ties by hex so the order never depends on cluster numbering.
const bySwatchOrder = (a: Swatch, b: Swatch) => b.share - a.share || compareText(a.hex, b.hex);

// Accents on near-equal shares: larger ΔE76 to the nearest main swatch first, so decode noise can't flip them.
const byAccentTie = (main: Swatch[]) => {
  const distance = (s: Swatch) =>
    Math.min(Infinity, ...main.map((m) => Math.hypot(...s.lab.map((v, i) => v - m.lab[i]!))));
  return (a: Swatch, b: Swatch) =>
    Math.abs(a.share - b.share) <= ACCENT_TIE + 1e-9 ? distance(b) - distance(a) : 0;
};
export const byAccentRank = (main: Swatch[]) => {
  const tie = byAccentTie(main);
  return (a: Swatch, b: Swatch) => tie(a, b) || bySwatchOrder(a, b);
};

// Swatches (docs/research/look.md "Stable swatches"): Wu boxes as seeds, then weighted k-means
// in Lab over unique colours until nothing moves or 30 rounds. No random numbers.
export function kmeansLab(pixels: Pixels, k = SWATCHES): Swatch[] {
  if (pixels.count === 0) return [];
  const hist = colourHistogram(pixels);
  const centres = wuBoxes(hist, k);
  const owner = new Int32Array(hist.size).fill(-1);
  // Per cluster: Lab sums in slots 0-2, sRGB sums in slots 3-5, then weight.
  const sums = new Float64Array(centres.length * 7);
  for (let round = 0; round < KMEANS_MAX_ROUNDS; round++) {
    let moved = false;
    sums.fill(0);
    for (let i = 0; i < hist.size; i++) {
      const j = nearestCentre(hist.lab, i, centres);
      if (j !== owner[i]) moved = true;
      owner[i] = j;
      const w = hist.counts[i]!;
      for (let c = 0; c < 3; c++) {
        sums[j * 7 + c]! += w * hist.lab[i * 3 + c]!;
        sums[j * 7 + 3 + c]! += w * hist.rgb[i * 3 + c]!;
      }
      sums[j * 7 + 6]! += w;
    }
    if (!moved) break;
    // Empty clusters keep their old centre; they are dropped below.
    centres.forEach((centre, j) => {
      const n = sums[j * 7 + 6]!;
      if (n > 0) for (let c = 0; c < 3; c++) centre[c] = sums[j * 7 + c]! / n;
    });
  }
  const swatches: Swatch[] = [];
  for (let j = 0; j < centres.length; j++) {
    const n = sums[j * 7 + 6]!;
    if (n === 0) continue;
    const mean = (c: number) => sums[j * 7 + c]! / n;
    swatches.push({
      hex: `#${hex(mean(3))}${hex(mean(4))}${hex(mean(5))}`,
      share: round(n / pixels.count, 3),
      lab: [round(mean(0), 1), round(mean(1), 1), round(mean(2), 1)],
    });
  }
  return swatches.sort(bySwatchOrder);
}

// Squared ΔE76: this runs over every vivid pixel per seed, and Math.hypot is slow.
const labDistance2 = (lab: Float64Array, i: number, c: Lab) =>
  (lab[i * 3]! - c[0]) ** 2 + (lab[i * 3 + 1]! - c[1]) ** 2 + (lab[i * 3 + 2]! - c[2]) ** 2;

// Up to two vivid colours with a small share that no main swatch is near (docs/research/look.md
// "Stable swatches"): seed at the densest of the fullest 5-bit RGB cells of the vivid leftovers,
// then a few fixed mean-shift rounds in Lab. No random numbers, so it is as stable as kmeansLab.
export function accentSwatches(pixels: Pixels, main: Swatch[]): Swatch[] {
  const { lab, rgb, count } = pixels;
  const kept = main.map((s) => s.lab);
  const minDe2 = ACCENT_MIN_DE ** 2;
  const radius2 = ACCENT_RADIUS ** 2;
  let candidates: number[] = [];
  for (let i = 0; i < count; i++) {
    if (lab[i * 3 + 1]! ** 2 + lab[i * 3 + 2]! ** 2 < VIVID_CHROMA ** 2) continue;
    if (kept.every((c) => labDistance2(lab, i, c) >= minDe2)) candidates.push(i);
  }
  const out: Swatch[] = [];
  const cell = (i: number) =>
    ((rgb[i * 3]! >> 3) << 10) | ((rgb[i * 3 + 1]! >> 3) << 5) | (rgb[i * 3 + 2]! >> 3);
  const meanOf = (idx: number[], arr: ArrayLike<number>) =>
    [0, 1, 2].map((c) => idx.reduce((sum, i) => sum + arr[i * 3 + c]!, 0) / idx.length);
  const near = (centre: Lab) => candidates.filter((i) => labDistance2(lab, i, centre) < radius2);
  const countNear = (centre: Lab) => {
    let n = 0;
    for (const i of candidates) if (labDistance2(lab, i, centre) < radius2) n++;
    return n;
  };
  while (out.length < MAX_ACCENTS && candidates.length > 0) {
    const groups = new Map<number, number[]>();
    for (const i of candidates) {
      const at = cell(i);
      const group = groups.get(at);
      if (group) group.push(i);
      else groups.set(at, [i]);
    }
    // A spread-out colour (a lit gradient) fills many cells thinly, so rank seeds by neighbours.
    const seeds = [...groups]
      .sort((x, y) => y[1].length - x[1].length || x[0] - y[0])
      .slice(0, ACCENT_SEEDS);
    let best = seeds[0]![1];
    let bestCount = 0;
    for (const [, group] of seeds) {
      const n = countNear(meanOf(group, lab) as Lab);
      if (n > bestCount) [best, bestCount] = [group, n];
    }
    let gathered = near(meanOf(best, lab) as Lab);
    for (let round = 0; round < ACCENT_ROUNDS; round++) {
      const next = near(meanOf(gathered, lab) as Lab);
      if (next.length === 0) break;
      gathered = next;
    }
    if (gathered.length / count < ACCENT_MIN_SHARE) break;
    const [L, a, b] = meanOf(gathered, lab) as Lab;
    const [r, g, bl] = meanOf(gathered, rgb);
    const accent: Lab = [round(L, 1), round(a, 1), round(b, 1)];
    out.push({
      hex: `#${hex(r!)}${hex(g!)}${hex(bl!)}`,
      share: round(gathered.length / count, 3),
      lab: accent,
    });
    const taken = new Set(gathered);
    candidates = candidates.filter((i) => !taken.has(i) && labDistance2(lab, i, accent) >= minDe2);
  }
  return out.sort(byAccentRank(main));
}

function gradeHints({ lab, count }: Pixels): GradeHints {
  if (count === 0) return { meanL: 0, spreadL: 0, meanChroma: 0, tintA: 0, warmthB: 0 };
  let L = 0;
  let L2 = 0;
  let chroma = 0;
  let a = 0;
  let b = 0;
  for (let i = 0; i < count; i++) {
    const l = lab[i * 3]!;
    L += l;
    L2 += l * l;
    a += lab[i * 3 + 1]!;
    b += lab[i * 3 + 2]!;
    chroma += Math.hypot(lab[i * 3 + 1]!, lab[i * 3 + 2]!);
  }
  const meanL = L / count;
  return {
    meanL: round(meanL, 1),
    spreadL: round(Math.sqrt(Math.max(0, L2 / count - meanL * meanL)), 1),
    meanChroma: round(chroma / count, 1),
    tintA: round(a / count, 1),
    warmthB: round(b / count, 1),
  };
}

// Does a cut fall between sampled times t0 and t1 (give or take one source frame)?
const crossesCut = (cuts: number[], t0: number, t1: number) =>
  cuts.some((c) => c > t0 - CUT_MARGIN_S && c <= t1 + CUT_MARGIN_S);

// Mean |ΔL*| per frame pair, averaged per shot then over shots, so one long slow card can't outweigh many fast shots;
// pairs that cross a cut measure the edit, not motion.
export function motionEnergy(rgb: Uint8Array, rate: number, cuts: number[]): Energy {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const px = FRAME_SIDE * FRAME_SIDE;
  let prev = new Float32Array(px);
  let cur = new Float32Array(px);
  const shots = new Map<number, { total: number; pairs: number }>();
  for (let f = 0; f < frames; f++) {
    const base = f * FRAME_BYTES;
    for (let p = 0; p < px; p++)
      cur[p] = lightness(rgb[base + p * 3]!, rgb[base + p * 3 + 1]!, rgb[base + p * 3 + 2]!);
    const t0 = (f - 1) / rate;
    const t1 = f / rate;
    if (f > 0 && !crossesCut(cuts, t0, t1)) {
      let sum = 0;
      for (let p = 0; p < px; p++) sum += Math.abs(cur[p]! - prev[p]!);
      const shot = cuts.filter((c) => c <= t0).length;
      const acc = shots.get(shot) ?? { total: 0, pairs: 0 };
      acc.total += sum / px;
      acc.pairs++;
      shots.set(shot, acc);
    }
    [prev, cur] = [cur, prev];
  }
  let total = 0;
  for (const { total: t, pairs } of shots.values()) total += t / pairs;
  const meanDiff = round(shots.size ? total / shots.size : 0, 2);
  const level = meanDiff < CALM_MAX ? "calm" : meanDiff > HIGH_MIN ? "high" : "medium";
  return { level, meanDiff };
}

const INNER_CELL = Int32Array.from({ length: FRAME_SIDE }, (_, x) =>
  Math.min(GRID - 1, Math.max(0, Math.floor(((x - SHIFT) * GRID) / INNER))),
);
const INNER_COUNT = (() => {
  const n = new Float64Array(CELLS);
  for (let y = SHIFT; y < FRAME_SIDE - SHIFT; y++)
    for (let x = SHIFT; x < FRAME_SIDE - SHIFT; x++) n[INNER_CELL[y]! * GRID + INNER_CELL[x]!]!++;
  return n;
})();

// Share of grid blocks whose mean |Δgrey| between frames a and b stays high at every small shift.
function blockDiff(grey: Uint8Array, a: number, b: number): number {
  const px = FRAME_SIDE * FRAME_SIDE;
  const best = new Float64Array(CELLS).fill(Infinity);
  const sums = new Float64Array(CELLS);
  for (const [dx, dy] of SHIFTS) {
    sums.fill(0);
    for (let y = SHIFT; y < FRAME_SIDE - SHIFT; y++) {
      const rowA = a * px + y * FRAME_SIDE;
      const rowB = b * px + (y + dy) * FRAME_SIDE + dx;
      const cellRow = INNER_CELL[y]! * GRID;
      for (let x = SHIFT; x < FRAME_SIDE - SHIFT; x++)
        sums[cellRow + INNER_CELL[x]!]! += Math.abs(grey[rowA + x]! - grey[rowB + x]!);
    }
    for (let c = 0; c < CELLS; c++) best[c] = Math.min(best[c]!, sums[c]! / INNER_COUNT[c]!);
  }
  let changed = 0;
  for (let c = 0; c < CELLS; c++) if (best[c]! > MIN_BLOCK_DIFF) changed++;
  return changed / CELLS;
}

// Gradual boundaries (seconds) in sampled 64x64 frames: a window whose ends differ over most blocks,
// with the picture steady just outside it. Windows near a `taken` cut or an earlier find are skipped.
export function findGradual(rgb: Uint8Array, rate: number, taken: number[]): number[] {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const px = FRAME_SIDE * FRAME_SIDE;
  const cellSide = FRAME_SIDE / GRID;
  const grey = new Uint8Array(frames * px);
  const small = new Float32Array(frames * CELLS);
  for (let f = 0; f < frames; f++) {
    for (let p = 0; p < px; p++) {
      const i = (f * px + p) * 3;
      const g = Math.round(0.299 * rgb[i]! + 0.587 * rgb[i + 1]! + 0.114 * rgb[i + 2]!);
      grey[f * px + p] = g;
      const cell =
        Math.floor(p / FRAME_SIDE / cellSide) * GRID + Math.floor((p % FRAME_SIDE) / cellSide);
      small[f * CELLS + cell]! += g;
    }
    for (let c = 0; c < CELLS; c++) small[f * CELLS + c]! /= cellSide * cellSide;
  }
  const smallDiff = (a: number, b: number) => {
    let sum = 0;
    for (let c = 0; c < CELLS; c++) sum += Math.abs(small[a * CELLS + c]! - small[b * CELLS + c]!);
    return sum / CELLS;
  };
  const found: number[] = [];
  const near = (lo: number, hi: number) =>
    taken.some((t) => t >= lo && t <= hi) || found.some((t) => t >= lo && t <= hi);
  const lengths = [...new Set(GRADUAL_S.map((sec) => Math.max(1, Math.round(sec * rate))))];
  for (const len of lengths) {
    const pad = Math.max(1, Math.ceil(len / 2));
    for (let s = pad; s + len + pad < frames; s++) {
      const e = s + len;
      const ends = smallDiff(s, e);
      if (ends < MIN_END_DIFF) continue;
      if (smallDiff(s - pad, s) > PLATEAU * ends || smallDiff(e, e + pad) > PLATEAU * ends)
        continue;
      if (near((s - pad) / rate, (e + pad) / rate)) continue;
      if (blockDiff(grey, s, e) < MIN_CHANGED) continue;
      let f = s + 1;
      for (; f < e; f++) {
        const da = smallDiff(f, s);
        if (da / (da + smallDiff(f, e)) >= 0.5) break;
      }
      found.push(round((f - 0.5) / rate, 3));
    }
  }
  return found.sort((a, b) => a - b);
}

// Animation beats (seconds): steps where blocks that held still for BEAT_HOLD_S start moving together,
// in a local area while most of the frame was not already moving (a pan or zoom moves most blocks a little). Onsets in a run merge into the first.
// Hold and cut gap shrink to a quarter of short shots; each shot after a cut starts fresh from its first frame.
// Where most of the frame already moves, a sudden burst of change (a flash, a title slamming in) counts instead.
export function findBeats(rgb: Uint8Array, rate: number, cuts: number[]): number[] {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const px = FRAME_SIDE * FRAME_SIDE;
  const side = FRAME_SIDE / BEAT_GRID;
  const means = new Float32Array(frames * BEAT_CELLS);
  for (let f = 0; f < frames; f++) {
    for (let p = 0; p < px; p++) {
      const i = (f * px + p) * 3;
      const cell =
        Math.floor(p / FRAME_SIDE / side) * BEAT_GRID + Math.floor((p % FRAME_SIDE) / side);
      means[f * BEAT_CELLS + cell]! += 0.299 * rgb[i]! + 0.587 * rgb[i + 1]! + 0.114 * rgb[i + 2]!;
    }
    for (let c = 0; c < BEAT_CELLS; c++) means[f * BEAT_CELLS + c]! /= side * side;
  }
  const endS = frames / rate;
  const stillRun = new Int32Array(BEAT_CELLS);
  const out: number[] = [];
  let busyBefore = 1;
  let lastOnset = -Infinity;
  let changeBefore = Infinity;
  for (let f = 0; f + 1 < frames; f++) {
    const t = (f + 0.5) / rate;
    if (crossesCut(cuts, f / rate, (f + 1) / rate)) {
      stillRun.fill(1);
      busyBefore = 0;
      lastOnset = -Infinity;
      changeBefore = Infinity;
      continue;
    }
    const shotS = (cuts.find((c) => c > t) ?? endS) - (cuts.filter((c) => c <= t).at(-1) ?? 0);
    const hold = Math.max(1, Math.ceil(Math.min(BEAT_HOLD_S, shotS / 4) * rate));
    const gap = Math.min(BEAT_CUT_PAD_S, shotS / 4);
    let moving = 0;
    let active = 0;
    let onsets = 0;
    let change = 0;
    for (let c = 0; c < BEAT_CELLS; c++) {
      const d = Math.abs(means[(f + 1) * BEAT_CELLS + c]! - means[f * BEAT_CELLS + c]!);
      change += d / BEAT_CELLS;
      if (d > BEAT_MOVE) {
        moving++;
        if (stillRun[c]! >= hold) onsets++;
        stillRun[c] = 0;
      } else if (d <= BEAT_STILL) stillRun[c]!++;
      if (d > BEAT_STILL) active++;
    }
    const fromStill =
      onsets >= BEAT_MIN_BLOCKS &&
      busyBefore < BEAT_MAX_BUSY &&
      moving / BEAT_CELLS < BEAT_MAX_AREA;
    const burst =
      busyBefore >= BEAT_MAX_BUSY &&
      change >= BEAT_SPIKE_MIN &&
      change >= BEAT_SPIKE_RATIO * changeBefore;
    if ((fromStill || burst) && !cuts.some((c) => Math.abs(c - t) < gap)) {
      if (t - lastOnset >= BEAT_MERGE_S) out.push(round(t, 3));
      lastOnset = t;
    }
    busyBefore = active / BEAT_CELLS;
    changeBefore = change;
  }
  return out;
}

// Per beat, seconds since the start of its shot or the beat before it in the same shot.
export function beatSpacing(beats: number[], cuts: number[]): number[] {
  return beats.map((t, i) => {
    const shotStart = cuts.filter((c) => c <= t).at(-1) ?? 0;
    return round(t - Math.max(shotStart, i > 0 ? beats[i - 1]! : 0), 3);
  });
}

export const sampleRate = (durationS: number) =>
  Math.min(MAX_RATE, MAX_FRAMES / Math.max(durationS, 0.001));

export type Decode = "cpu" | "cuda";

// Which frames the cuda path measures. "shrink" (default): shrink to 320 wide on the GPU before both branches;
// fastest, but beats and swatches can differ a little from cpu. "exact": the measure branch downloads full
// frames at the sample rate, so it matches cpu byte for byte at about cpu wall time (render.md, LOOK-14 cuda).
export type CudaFrames = "shrink" | "exact";
export const CUDA_FRAMES: CudaFrames = "shrink";

// The small-frame branch shared with the measure tool's video pass (analyse.ts), so both find the same boundaries.
export const framesFilter = (durationS: number, afterFps = "") =>
  `fps=${sampleRate(durationS).toFixed(6)},${afterFps}scale=${FRAME_SIDE}:${FRAME_SIDE}:flags=area,format=rgb24`;

// One decode, two outputs: scene cuts logged on stderr, small RGB frames written to `frames`.
// cuda decodes with NVDEC; cudaFrames picks where the GPU shrink goes (see CUDA_FRAMES).
export function referenceArgs(
  source: string,
  durationS: number,
  frames: string,
  decode: Decode = "cpu",
  cudaFrames: CudaFrames = CUDA_FRAMES,
): string[] {
  const gpu = decode === "cuda";
  const exact = gpu && cudaFrames === "exact";
  const download = "hwdownload,format=nv12,";
  const shrink = `scale_cuda=320:-2,${download}`;
  const filter =
    `[0:V:0]${gpu && !exact ? shrink : ""}split=2[a][b];[a]${exact ? shrink : ""}` +
    // Frame 0 always passes so a clip with no cuts still feeds the null output; mergeCuts drops it.
    `scale=160:-2,select='gt(scene\\,${SCENE_THRESHOLD})+eq(n\\,0)',metadata=print[c];` +
    `[b]${framesFilter(durationS, exact ? download : "")}[d]`;
  return [
    ...(gpu ? ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"] : []),
    "-i",
    inputPath(source),
    "-filter_complex",
    filter,
    "-map",
    "[c]",
    "-f",
    "null",
    "-",
    "-map",
    "[d]",
    "-f",
    "rawvideo",
    "-y",
    frames,
  ];
}

// One cuda failure sends every later reference to the CPU for the rest of the launch.
let cudaFailed = false;

export const referenceDecode = (platform: string = process.platform): Decode =>
  platform === "win32" && !cudaFailed ? "cuda" : "cpu";

export function resetReferenceDecode() {
  cudaFailed = false;
}

// The elements pass (LOOK-17) reads at most this many frames per second, and this many in all.
const ELEMENT_RATE = 15;
const ELEMENT_FRAMES = 900;
export const elementsRate = (durationS: number) =>
  Math.min(ELEMENT_RATE, ELEMENT_FRAMES / Math.max(durationS, 0.001));

// The elements pass decodes on the CPU on every path, so cpu and cuda runs give the same elements.
// With `camera`, the same decode also feeds the camera pass (one decode is faster than two, render.md LOOK-18).
export function elementsArgs(
  source: string,
  durationS: number,
  frames: string,
  size: { width: number; height: number },
  camera?: CameraPass,
): string[] {
  const filter = `fps=${elementsRate(durationS).toFixed(6)},scale=${size.width}:${size.height}:flags=area,format=rgb24`;
  const out = ["-f", "rawvideo", "-y", frames];
  if (!camera) return ["-i", inputPath(source), "-vf", filter, ...out];
  const graph = `[0:V:0]split=2[a][b];[a]${filter}[e];[b]${cameraFilter(durationS, camera)}[c]`;
  const tail = ["-map", "[c]", "-f", "null", "-", "-map", "[e]", ...out];
  return ["-i", inputPath(source), "-an", "-filter_complex", graph, ...tail];
}

// The camera pass (LOOK-18) reads at most this many frames per second, about this many in all, this wide.
// vidstab vectors are whole pixels, so a lower rate lets slow drift add up past 1 px a step.
const CAMERA_RATE = 6;
const CAMERA_FRAMES = 360;
const CAMERA_SIDE = 640;
export const cameraRate = (durationS: number) =>
  Math.min(CAMERA_RATE, CAMERA_FRAMES / Math.max(durationS, 0.001));
export const cameraSize = (width: number, height: number) =>
  elementsSize(width, height, CAMERA_SIDE);

export type CameraPass = {
  result: string;
  size: { width: number; height: number };
  // Older vid.stab (1.1.0) has no fileformat option and writes text anyway.
  fileformat: boolean;
};

// vidstabdetect's motion fields, written as text to `result`.
export function cameraFilter(durationS: number, { result, size, fileformat }: CameraPass): string {
  const detect = `vidstabdetect=result=${filterPath(result)}${fileformat ? ":fileformat=1" : ""}:shakiness=10:accuracy=15`;
  return `fps=${cameraRate(durationS).toFixed(6)},scale=${size.width}:${size.height}:flags=area,${detect}`;
}

// A shot is flat graphics when this share of its sampled pixels sits within this ΔE76 of a swatch or accent.
const FLAT_SHARE = 0.85;
const FLAT_DE = 10;
// Every this-many pixels of each small frame is tested.
const FLAT_STRIDE = 4;

export function flatShots(rgb: Uint8Array, rate: number, cutsS: number[], colours: Swatch[]) {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const near = new Float64Array(cutsS.length + 1);
  const seen = new Float64Array(cutsS.length + 1);
  const de2 = FLAT_DE ** 2;
  for (let f = 0; f < frames; f++) {
    const shot = cutsS.filter((c) => c <= f / rate + 0.0005).length;
    for (let p = 0; p < FRAME_SIDE * FRAME_SIDE; p += FLAT_STRIDE) {
      const i = f * FRAME_BYTES + p * 3;
      const [L, a, b] = rgbToLab(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!);
      seen[shot]!++;
      if (
        colours.some((c) => (L - c.lab[0]) ** 2 + (a - c.lab[1]) ** 2 + (b - c.lab[2]) ** 2 <= de2)
      )
        near[shot]!++;
    }
  }
  return [...seen].map((n, k) => n > 0 && near[k]! / n >= FLAT_SHARE);
}

type MeasureOptions = {
  durationS: number;
  // Upright source size; when set, the measure also lists each shot's flat-colour elements and camera moves.
  elements?: { width: number; height: number };
  tmpDir: string;
  run?: Runner;
  signal?: AbortSignal;
  log?: Log;
  // The path to try first; cuda falls back to cpu once on failure.
  decode?: Decode;
};

export async function measureReference(
  ffmpeg: string,
  source: string,
  options: MeasureOptions,
): Promise<{ measure: ReferenceMeasure; decode: Decode }> {
  const first = options.decode ?? referenceDecode();
  if (first === "cpu")
    return { measure: await measureOnce(ffmpeg, source, options, "cpu"), decode: "cpu" };
  try {
    return { measure: await measureOnce(ffmpeg, source, options, "cuda"), decode: "cuda" };
  } catch (error) {
    if (!(error instanceof FfmpegError) || error.code !== "failed") throw error;
    cudaFailed = true;
    options.log?.(`reference cuda decode failed, retrying on cpu: ${error.message}`);
    return { measure: await measureOnce(ffmpeg, source, options, "cpu"), decode: "cpu" };
  }
}

async function measureOnce(
  ffmpeg: string,
  source: string,
  options: MeasureOptions,
  decode: Decode,
): Promise<ReferenceMeasure> {
  const { durationS, tmpDir, run = runFfmpeg, signal, log } = options;
  const work = mkdtempSync(join(tmpDir, "reference-"));
  try {
    const frames = join(work, "frames.rgb");
    const elementFrames = join(work, "elements.rgb");
    const trf = join(work, "camera.trf");
    const size = options.elements && elementsSize(options.elements.width, options.elements.height);
    const camSize = options.elements && cameraSize(options.elements.width, options.elements.height);
    let stderr = "";
    const gpu = decode === "cuda";
    // Both decodes finish before anything throws, so the work folder is never removed under a running FFmpeg.
    const [main, side] = await Promise.allSettled([
      run(ffmpeg, referenceArgs(source, durationS, frames, decode), {
        label: "reference",
        logLevel: "info",
        onStderr: (text) => (stderr += text),
        // Progress events re-arm the stall timer, so this catches a hung GPU, not a long clip.
        ...(gpu && { stallMs: CUDA_STALL_MS, onProgress: () => {} }),
        signal,
        log,
      }),
      size &&
        camSize &&
        runElements(ffmpeg, source, durationS, elementFrames, size, trf, camSize, run, signal, log),
    ]);
    if (main.status === "rejected") throw main.reason;
    if (side.status === "rejected") {
      const error = side.reason as Error;
      // Not a decode-path failure: a plain error so it never sends later references to the CPU.
      throw error instanceof FfmpegError && error.code === "failed"
        ? new Error(error.message)
        : error;
    }
    const cam = side.value;
    const rgb = new Uint8Array(readFileSync(frames));
    const rate = sampleRate(durationS);
    const hard = mergeCuts(parseMetadataCuts(stderr), durationS);
    const cutsS = mergeCuts([...hard, ...findGradual(rgb, rate, hard)], durationS);
    const shotsS = shotLengths(cutsS, round(durationS, 3));
    const beatsS = findBeats(rgb, rate, cutsS);
    const pixels = samplePixels(rgb);
    const swatches = kmeansLab(pixels);
    const accents = accentSwatches(pixels, swatches);
    return {
      durationS: round(durationS, 3),
      cutsS,
      shotsS,
      shotS: shotStats(shotsS),
      beatsS,
      beatS: shotStats(beatSpacing(beatsS, cutsS)),
      swatches,
      accents,
      grade: gradeHints(pixels),
      energy: motionEnergy(rgb, rate, cutsS),
      ...(size && {
        elements: trackElements(elementFrames, size, durationS, cutsS, swatches, accents),
      }),
      ...(camSize &&
        typeof cam === "string" && {
          camera: cameraMoves({
            steps: parseTrf(cam)
              .slice(1)
              .map((fields) => fitSimilarity(fields, camSize.width / 2, camSize.height / 2)),
            rate: cameraRate(durationS),
            ...camSize,
            cutsS,
            durationS: round(durationS, 3),
            flat: flatShots(rgb, rate, cutsS, [...swatches, ...accents]),
          }),
        }),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// The elements decode with the camera pass on it. Returns the vidstab result text, or null (logged) when this
// FFmpeg can't give it; then elements are decoded alone, so they still return.
async function runElements(
  ffmpeg: string,
  source: string,
  durationS: number,
  frames: string,
  size: { width: number; height: number },
  result: string,
  camSize: { width: number; height: number },
  run: Runner,
  signal: AbortSignal | undefined,
  log: Log | undefined,
): Promise<string | null> {
  const attempt = (camera?: CameraPass) =>
    run(ffmpeg, elementsArgs(source, durationS, frames, size, camera), {
      label: "reference elements",
      signal,
      log,
    });
  const skip = (reason: string) => {
    log?.(`reference camera skipped: ${reason}`);
    return null;
  };
  const stderrOf = (error: unknown) =>
    error instanceof FfmpegError && error.code === "failed" ? error.stderr : "";
  const camera = { result, size: camSize, fileformat: true };
  try {
    await attempt(camera).catch((error: unknown) => {
      if (!/fileformat/i.test(stderrOf(error))) throw error;
      return attempt({ ...camera, fileformat: false });
    });
  } catch (error) {
    if (!/no such filter/i.test(stderrOf(error))) throw error;
    await attempt();
    return skip("no vidstabdetect in this FFmpeg");
  }
  const text = readFileSync(result, "latin1");
  return text.startsWith("VID.STAB") ? text : skip("vidstab result is not text");
}

// Streams the elements frames from disk one at a time, so a long clip never sits in memory whole.
function trackElements(
  path: string,
  size: { width: number; height: number },
  durationS: number,
  cutsS: number[],
  swatches: Swatch[],
  accents: Swatch[],
): ShotElements[] {
  const roles = new Map<string, string>();
  for (const [role, hex] of Object.entries(draftPalette(swatches, accents)))
    if (!roles.has(hex)) roles.set(hex, role);
  const tracker = createElementTracker({
    ...size,
    rate: elementsRate(durationS),
    durationS: round(durationS, 3),
    cutsS,
    colours: [...swatches, ...accents].map((s) => ({
      hex: s.hex,
      lab: s.lab,
      ...(roles.has(s.hex) && { role: roles.get(s.hex) }),
    })),
  });
  const frame = new Uint8Array(tracker.frameBytes);
  const fd = openSync(path, "r");
  try {
    for (let at = 0; readSync(fd, frame, 0, frame.length, at) === frame.length; at += frame.length)
      tracker.push(frame);
  } finally {
    closeSync(fd);
  }
  return tracker.finish();
}

// Reference → preset draft. Neutral points and scales are ummea taste defaults, not standards.
const NEUTRAL = { chroma: 20, spreadL: 22, meanL: 50 };
// Below this Lab chroma a swatch reads as grey, so it never becomes an accent.
const ACCENT_MIN_CHROMA = 10;
const clampRound = (n: number, lo: number, hi: number) => {
  const v = round(Math.min(hi, Math.max(lo, n)), 2);
  return Math.abs(v) < 0.05 ? 0 : v;
};
const chroma = (s: Swatch) => Math.hypot(s.lab[1], s.lab[2]);

export function draftPalette(swatches: Swatch[], accents: Swatch[]): Record<string, string> {
  const [bg, ...rest] = swatches;
  if (!bg) return {};
  const take = (pick: (s: Swatch) => number, keep: (s: Swatch) => boolean = () => true) => {
    let best = -1;
    rest.forEach((s, i) => {
      if (keep(s) && (best < 0 || pick(s) > pick(rest[best]!))) best = i;
    });
    return best < 0 ? undefined : rest.splice(best, 1)[0];
  };
  const out: Record<string, string> = { bg: bg.hex };
  const ink = take((s) => Math.abs(s.lab[0] - bg.lab[0]));
  if (ink) out.ink = ink.hex;
  // Accent slots: vivid main swatches first, then extra accents in order (near ties: most distinct first), then any coloured swatch.
  const extra = [...accents].sort(byAccentTie(swatches));
  const pickAccent = () =>
    take(chroma, (s) => chroma(s) >= VIVID_CHROMA) ??
    extra.shift() ??
    take(chroma, (s) => chroma(s) >= ACCENT_MIN_CHROMA);
  const accent = pickAccent();
  if (accent) out.accent = accent.hex;
  const accent2 = pickAccent();
  if (accent2) out.accent2 = accent2.hex;
  const surface = take((s) => -Math.abs(s.lab[0] - bg.lab[0]));
  if (surface) out.surface = surface.hex;
  if (ink) {
    const [lo, hi] = [Math.min(bg.lab[0], ink.lab[0]), Math.max(bg.lab[0], ink.lab[0])];
    const mid = (lo + hi) / 2;
    const sub = take(
      (s) => -Math.abs(s.lab[0] - mid),
      (s) => s.lab[0] > lo && s.lab[0] < hi,
    );
    if (sub) out.sub = sub.hex;
  }
  return out;
}

// Preset fields a reference suggests, before diffing against the current preset.
export function lookDraft(measure: ReferenceMeasure): {
  style: StylePresetOverrides;
  notes: string[];
} {
  const notes: string[] = [];
  const style: StylePresetOverrides = {};
  if (measure.shotsS.length >= 3) {
    const { p10, median, p90 } = measure.shotS;
    style.pacing = {
      shotMinS: round(p10, 2),
      shotDefaultS: round(Math.max(median, p10), 2),
      shotMaxS: round(Math.max(p90, median, p10), 2),
      hookFirstCutS: round(measure.cutsS[0]!, 2),
    };
  } else notes.push(`pacing unchanged: ${measure.shotsS.length} shot(s) is too few to read`);
  const g = measure.grade;
  const palette = draftPalette(measure.swatches, measure.accents);
  style.colour = {
    palette,
    grade: {
      exposure: clampRound((g.meanL - NEUTRAL.meanL) / 50, -1, 1),
      contrast: clampRound((g.spreadL - NEUTRAL.spreadL) / 40, -0.5, 0.5),
      saturation: clampRound((g.meanChroma - NEUTRAL.chroma) / 40, -0.6, 0.6),
      temperature: clampRound(g.warmthB / 30, -0.5, 0.5),
      tint: clampRound(g.tintA / 30, -0.5, 0.5),
    },
  };
  const missing = ["surface", "ink", "sub", "accent", "accent2"].filter((k) => !(k in palette));
  if (missing.length > 0) notes.push(`palette keeps current ${missing.join(", ")}`);
  const entrance = { high: "slam", medium: "pop", calm: "tiltIn" } as const;
  style.motion = { entrance: entrance[measure.energy.level] };
  if (measure.beatsS.length > 0) {
    const { p10, median, p90 } = measure.beatS;
    const n = measure.beatsS.length;
    notes.push(
      `new element about every ${round(median, 1)} s inside shots (${round(p10, 1)}-${round(p90, 1)} s, ${n} beat${n === 1 ? "" : "s"})`,
    );
  }
  return { style, notes };
}

type Tree = { [key: string]: unknown };
const isTree = (v: unknown): v is Tree => typeof v === "object" && v !== null && !Array.isArray(v);

// Only the leaves that differ from the current resolved preset; empty groups drop out.
export function diffStyle(draft: Tree, current: Tree | ReadonlyStylePreset): Tree {
  const out: Tree = {};
  for (const [key, value] of Object.entries(draft)) {
    const now = (current as Tree)[key];
    if (isTree(value)) {
      const inner = diffStyle(value, isTree(now) ? now : {});
      if (Object.keys(inner).length > 0) out[key] = inner;
    } else if (value !== now) out[key] = value;
  }
  return out;
}

// Deep merge for layering a draft over a project's saved style; b wins.
export function mergeStyle(a: Tree, b: Tree): Tree {
  const out: Tree = { ...a };
  for (const [key, value] of Object.entries(b))
    out[key] = isTree(value) && isTree(out[key]) ? mergeStyle(out[key] as Tree, value) : value;
  return out;
}
