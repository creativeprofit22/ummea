// Measures a reference video (docs/research/look.md "Reading a reference video into a preset draft"):
// shot lengths, six colour swatches, grade hints and motion energy, from one FFmpeg decode plus TS maths.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inputPath } from "@ummea/core";
import type { Runner } from "./analyse";
import { runFfmpeg, type Log } from "./ffmpeg";

// Part of the reference cache name: bump when the filter, sampling or any maths below changes.
export const REFERENCE_VERSION = 1;
const SCENE_THRESHOLD = 0.3;
// Cuts closer than this are one flash or fade, not two shots (docs/research/look.md).
const MIN_CUT_GAP_S = 0.2;
const FRAME_SIDE = 64;
const FRAME_BYTES = FRAME_SIDE * FRAME_SIDE * 3;
const MAX_RATE = 4;
const MAX_FRAMES = 1200;
const MAX_PIXELS = 60_000;
const SWATCHES = 6;
const KMEANS_ITERATIONS = 20;
const KMEANS_SEED = 0x7e7e;
// ummea defaults for mean |ΔL*| between sampled frames: taste, not standards; overridable later.
export const CALM_MAX = 3;
export const HIGH_MIN = 12;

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
  swatches: Swatch[];
  grade: GradeHints;
  energy: Energy;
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

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

const dist2 = (lab: Float64Array, i: number, c: Float64Array, j: number) => {
  const dL = lab[i * 3]! - c[j * 3]!;
  const da = lab[i * 3 + 1]! - c[j * 3 + 1]!;
  const db = lab[i * 3 + 2]! - c[j * 3 + 2]!;
  return dL * dL + da * da + db * db;
};

const hex = (n: number) => Math.round(n).toString(16).padStart(2, "0");

// k-means++: each next centre is a pixel picked with odds proportional to its squared distance.
function seedCentres(lab: Float64Array, count: number, k: number, rand: () => number) {
  const centres = new Float64Array(k * 3);
  const near = new Float64Array(count).fill(Infinity);
  let used = 0;
  let pick = Math.floor(rand() * count);
  while (used < k) {
    centres.set(lab.subarray(pick * 3, pick * 3 + 3), used * 3);
    used++;
    const sum = updateNearest(lab, count, centres, used - 1, near);
    // Every pixel already sits on a centre: fewer colours than k.
    if (sum === 0 || used === k) break;
    pick = weightedPick(near, rand() * sum);
  }
  return { centres, used };
}

function updateNearest(
  lab: Float64Array,
  count: number,
  centres: Float64Array,
  j: number,
  near: Float64Array,
) {
  let sum = 0;
  for (let i = 0; i < count; i++) {
    near[i] = Math.min(near[i]!, dist2(lab, i, centres, j));
    sum += near[i]!;
  }
  return sum;
}

function weightedPick(near: Float64Array, target: number) {
  for (let i = 0; i < near.length; i++) {
    target -= near[i]!;
    if (target < 0 && near[i]! > 0) return i;
  }
  return near.length - 1;
}

function nearestCentre(lab: Float64Array, i: number, centres: Float64Array, used: number) {
  let best = 0;
  let bestD = Infinity;
  for (let j = 0; j < used; j++) {
    const d = dist2(lab, i, centres, j);
    if (d < bestD) {
      bestD = d;
      best = j;
    }
  }
  return best;
}

// Per cluster: Lab sums in slots 0-2, sRGB sums in slots 3-5, plus pixel counts.
type Clusters = { sums: Float64Array; sizes: Int32Array };

function assignAndSum(
  { lab, rgb, count }: Pixels,
  centres: Float64Array,
  used: number,
  out: Clusters,
) {
  const { sums, sizes } = out;
  sums.fill(0);
  sizes.fill(0);
  for (let i = 0; i < count; i++) {
    const j = nearestCentre(lab, i, centres, used);
    sizes[j]!++;
    for (let c = 0; c < 3; c++) {
      sums[j * 6 + c]! += lab[i * 3 + c]!;
      sums[j * 6 + 3 + c]! += rgb[i * 3 + c]!;
    }
  }
}

// Empty clusters keep their old centre.
function moveCentres(centres: Float64Array, { sums, sizes }: Clusters) {
  for (let j = 0; j < sizes.length; j++) {
    if (sizes[j]! === 0) continue;
    for (let c = 0; c < 3; c++) centres[j * 3 + c] = sums[j * 6 + c]! / sizes[j]!;
  }
}

function toSwatch({ sums, sizes }: Clusters, j: number, count: number): Swatch {
  const n = sizes[j]!;
  const mean = (c: number) => sums[j * 6 + c]! / n;
  return {
    hex: `#${hex(mean(3))}${hex(mean(4))}${hex(mean(5))}`,
    share: round(n / count, 3),
    lab: [round(mean(0), 1), round(mean(1), 1), round(mean(2), 1)],
  };
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Biggest share first; ties by hex so the order never depends on cluster numbering.
const bySwatchOrder = (a: Swatch, b: Swatch) => b.share - a.share || compareText(a.hex, b.hex);

// k-means in Lab with k-means++ seeding from a fixed seed and a fixed iteration count.
export function kmeansLab(pixels: Pixels, k = SWATCHES): Swatch[] {
  if (pixels.count === 0) return [];
  const { centres, used } = seedCentres(pixels.lab, pixels.count, k, mulberry32(KMEANS_SEED));
  const clusters: Clusters = { sums: new Float64Array(used * 6), sizes: new Int32Array(used) };
  assignAndSum(pixels, centres, used, clusters);
  for (let iter = 0; iter < KMEANS_ITERATIONS; iter++) {
    moveCentres(centres, clusters);
    assignAndSum(pixels, centres, used, clusters);
  }
  const swatches: Swatch[] = [];
  for (let j = 0; j < used; j++) {
    if (clusters.sizes[j]! > 0) swatches.push(toSwatch(clusters, j, pixels.count));
  }
  return swatches.sort(bySwatchOrder);
}

export function gradeHints({ lab, count }: Pixels): GradeHints {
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

// Mean |ΔL*| between consecutive sampled frames; pairs that straddle a cut measure the edit, not motion.
export function motionEnergy(rgb: Uint8Array, rate: number, cuts: number[]): Energy {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const px = FRAME_SIDE * FRAME_SIDE;
  let prev = new Float32Array(px);
  let cur = new Float32Array(px);
  let total = 0;
  let pairs = 0;
  const pad = 0.5 / rate;
  for (let f = 0; f < frames; f++) {
    const base = f * FRAME_BYTES;
    for (let p = 0; p < px; p++)
      cur[p] = lightness(rgb[base + p * 3]!, rgb[base + p * 3 + 1]!, rgb[base + p * 3 + 2]!);
    const t0 = (f - 1) / rate;
    const t1 = f / rate;
    if (f > 0 && !cuts.some((c) => c > t0 - pad && c <= t1 + pad)) {
      let sum = 0;
      for (let p = 0; p < px; p++) sum += Math.abs(cur[p]! - prev[p]!);
      total += sum / px;
      pairs++;
    }
    [prev, cur] = [cur, prev];
  }
  const meanDiff = round(pairs ? total / pairs : 0, 2);
  const level = meanDiff < CALM_MAX ? "calm" : meanDiff > HIGH_MIN ? "high" : "medium";
  return { level, meanDiff };
}

export const sampleRate = (durationS: number) =>
  Math.min(MAX_RATE, MAX_FRAMES / Math.max(durationS, 0.001));

// One decode, two outputs: scene cuts logged on stderr, small RGB frames written to `frames`.
export function referenceArgs(source: string, durationS: number, frames: string): string[] {
  const rate = sampleRate(durationS).toFixed(6);
  const filter =
    "[0:V:0]split=2[a][b];" +
    // Frame 0 always passes so a clip with no cuts still feeds the null output; mergeCuts drops it.
    `[a]scale=160:-2,select='gt(scene\\,${SCENE_THRESHOLD})+eq(n\\,0)',metadata=print[c];` +
    `[b]fps=${rate},scale=${FRAME_SIDE}:${FRAME_SIDE}:flags=area,format=rgb24[d]`;
  return [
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

export async function measureReference(
  ffmpeg: string,
  source: string,
  options: { durationS: number; tmpDir: string; run?: Runner; signal?: AbortSignal; log?: Log },
): Promise<ReferenceMeasure> {
  const { durationS, tmpDir, run = runFfmpeg, signal, log } = options;
  const work = mkdtempSync(join(tmpDir, "reference-"));
  try {
    const frames = join(work, "frames.rgb");
    let stderr = "";
    await run(ffmpeg, referenceArgs(source, durationS, frames), {
      label: "reference",
      logLevel: "info",
      onStderr: (text) => (stderr += text),
      signal,
      log,
    });
    const rgb = new Uint8Array(readFileSync(frames));
    const cutsS = mergeCuts(parseMetadataCuts(stderr), durationS);
    const shotsS = shotLengths(cutsS, round(durationS, 3));
    const pixels = samplePixels(rgb);
    return {
      durationS: round(durationS, 3),
      cutsS,
      shotsS,
      shotS: shotStats(shotsS),
      swatches: kmeansLab(pixels),
      grade: gradeHints(pixels),
      energy: motionEnergy(rgb, sampleRate(durationS), cutsS),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
