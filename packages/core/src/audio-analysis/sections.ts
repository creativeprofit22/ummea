// Music section boundaries (intro → build → drop) (supa sections.rs): msaf's Foote segmenter
// (MIT, commit ee0dae1) with diffusion-studio-2 foote_params; no msaf code copied. A 12-bin STFT
// chroma (55 Hz–5 kHz, 93 ms hop) instead of msaf's CQT; min-max normalised, median filtered;
// Gaussian checkerboard kernel M on the banded standardized-Euclidean distance; peaks of the
// σ=4 smoothed novelty above its M-frame median plus mean/20. A peak is kept only when the mean
// chroma 2 s either side differs by MIN_SECTION_CONTRAST; first or last slivers under 0.5 s merge.
import { RealFft } from "./fft";
import { finite, roundHalfAway } from "./spectrum";

// Bump when any boundary the segmenter gives can change.
export const SECTIONS_VERSION = "foote-v1";
// The segmenter's input rate (mono).
export const SECTION_SAMPLE_RATE = 22_050;
// At most this many boundaries are kept (the strongest by novelty).
export const MAX_SECTION_BOUNDARIES = 256;
// A track with less sound than this has no sections.
const SECTION_MIN_SECONDS = 2;
// diffusion-studio-2 EDGE_SLIVER: a first or last section this short is merged.
export const EDGE_SLIVER_US = 500_000;
// Smallest chroma change across a boundary that counts as a new section.
const MIN_SECTION_CONTRAST = 0.5;
// The contrast compares this much audio on each side (at most half the kernel).
const CONTRAST_SECONDS = 2;

const FRAME_SIZE = 4_096;
const HALF = FRAME_SIZE / 2;
const HOP = 2_048;
const CHROMA_LOW_HZ = 55;
const CHROMA_HIGH_HZ = 5_000;
// Kernel length bounds in seconds (foote_params).
const KERNEL_MAX_SECONDS = 28;
const KERNEL_MIN_SECONDS = 1;
const PEAK_SIGMA = 4;
// A track whose peak is under this (about −100 dBFS) is silent.
const SILENCE_PEAK = Math.fround(1e-5);
const CANCEL_EVERY_ROWS = 256;
const DRAIN_BLOCK = 1 << 16;

type Chroma = Float64Array;

// Streams mono audio at SECTION_SAMPLE_RATE into per-frame chroma, then finds the section
// boundaries once the whole track is in.
export class FooteSegmenter {
  private readonly fft = new RealFft(FRAME_SIZE);
  private readonly window = new Float64Array(FRAME_SIZE);
  // Pitch class of each FFT bin in the chroma band, -1 outside it.
  private readonly binClass = new Int8Array(FRAME_SIZE / 2 + 1);
  private buffer = new Float32Array(DRAIN_BLOCK * 2);
  private length = 0;
  // Absolute index of buffer[0].
  private bufferStart = 0;
  private total = 0;
  private nextFrame = 0;
  private peak = 0;
  private chroma: Chroma[] = [];
  private readonly frame = new Float64Array(FRAME_SIZE);
  private readonly re = new Float64Array(FRAME_SIZE / 2 + 1);
  private readonly im = new Float64Array(FRAME_SIZE / 2 + 1);

  constructor() {
    for (let i = 0; i < FRAME_SIZE; i++)
      this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME_SIZE);
    for (let bin = 0; bin <= FRAME_SIZE / 2; bin++) {
      const hz = (bin * SECTION_SAMPLE_RATE) / FRAME_SIZE;
      const inBand = hz >= CHROMA_LOW_HZ && hz <= CHROMA_HIGH_HZ;
      const midi = 69 + 12 * Math.log2(hz / 440);
      this.binClass[bin] = inBand ? ((roundHalfAway(midi) % 12) + 12) % 12 : -1;
    }
  }

  // Adds mono samples; NaN or infinite samples read as 0.
  push(samples: ArrayLike<number>): void {
    if (this.length + samples.length > this.buffer.length) {
      const grown = new Float32Array(
        Math.max(this.buffer.length * 2, this.length + samples.length),
      );
      grown.set(this.buffer.subarray(0, this.length));
      this.buffer = grown;
    }
    for (let i = 0; i < samples.length; i++) {
      const value = Math.fround(finite(samples[i]!));
      this.peak = Math.max(this.peak, Math.abs(value));
      this.buffer[this.length + i] = value;
    }
    this.length += samples.length;
    this.total += samples.length;
    while (this.nextFrame * HOP + HALF <= this.total) this.analyseFrame();
    const keepFrom = Math.max(0, this.nextFrame * HOP - HALF);
    if (keepFrom >= this.bufferStart + DRAIN_BLOCK) {
      const drop = keepFrom - this.bufferStart;
      this.buffer.copyWithin(0, drop, this.length);
      this.length -= drop;
      this.bufferStart = keepFrom;
    }
  }

  private analyseFrame(): void {
    const first = this.nextFrame * HOP - HALF - this.bufferStart;
    const { frame, re, im, window, buffer } = this;
    for (let i = 0; i < FRAME_SIZE; i++) {
      const index = first + i;
      frame[i] = (index >= 0 && index < this.length ? buffer[index]! : 0) * window[i]!;
    }
    this.fft.forward(frame, re, im);
    const chroma = new Float64Array(12);
    for (let bin = 0; bin <= FRAME_SIZE / 2; bin++) {
      const pc = this.binClass[bin]!;
      if (pc >= 0) chroma[pc] = chroma[pc]! + re[bin]! * re[bin]! + im[bin]! * im[bin]!;
    }
    // librosa chroma normalises each frame by its maximum.
    let max = 0;
    for (const v of chroma) max = Math.max(max, v);
    if (max > 0) for (let pc = 0; pc < 12; pc++) chroma[pc] = chroma[pc]! / max;
    this.chroma.push(chroma);
    this.nextFrame++;
  }

  // Interior boundaries in microseconds, sorted; null when cancelled.
  finish(isCancelled: () => boolean): number[] | null {
    while (this.nextFrame <= Math.floor(this.total / HOP)) this.analyseFrame();
    const duration = this.total / SECTION_SAMPLE_RATE;
    if (duration < SECTION_MIN_SECONDS || this.peak < SILENCE_PEAK) return [];
    const hopSeconds = HOP / SECTION_SAMPLE_RATE;
    const kernel = kernelSize(duration, hopSeconds);
    const chroma = this.chroma;
    const contrastFrames = Math.min(
      Math.round(CONTRAST_SECONDS / hopSeconds),
      Math.floor(kernel / 2),
    );
    const features = medianFilterColumns(normalize(chroma), Math.max(1, Math.floor(kernel / 6)));
    const nc = novelty(features, kernel, isCancelled);
    if (!nc) return null;
    const durationUs = Math.round(duration * 1e6);
    const frameUs = (frame: number) => Math.round(frame * hopSeconds * 1e6);
    const { smoothed, peaks: picked } = pickPeaks(nc, kernel);
    let peaks = picked.filter(
      (p) =>
        frameUs(p) > 0 &&
        frameUs(p) < durationUs &&
        contrast(chroma, p, contrastFrames) >= MIN_SECTION_CONTRAST,
    );
    if (peaks.length > MAX_SECTION_BOUNDARIES) {
      peaks.sort((a, b) => smoothed[b]! - smoothed[a]! || a - b);
      peaks = peaks.slice(0, MAX_SECTION_BOUNDARIES).sort((a, b) => a - b);
    }
    const times: number[] = [];
    for (const p of peaks) {
      const t = frameUs(p);
      if (times.at(-1) !== t) times.push(t);
    }
    mergeEdgeSlivers(times, durationUs);
    return times;
  }
}

// Euclidean distance between the mean chroma of the `half` frames before `frame` and of the
// `half` frames from it, clamped to the track.
function contrast(chroma: Chroma[], frame: number, half: number): number {
  const mean = (start: number, end: number) => {
    const sum = new Float64Array(12);
    const count = Math.max(1, end - start);
    for (let f = start; f < end; f++)
      for (let pc = 0; pc < 12; pc++) sum[pc] = sum[pc]! + chroma[f]![pc]!;
    return sum.map((v) => v / count);
  };
  const before = mean(Math.max(0, frame - half), frame);
  const after = mean(frame, Math.min(frame + half, chroma.length));
  let total = 0;
  for (let pc = 0; pc < 12; pc++) total += (before[pc]! - after[pc]!) ** 2;
  return Math.sqrt(total);
}

// foote_params: M = 2·max(2, round(min(28, max(1, dur/3)) / hop / 2)).
export function kernelSize(duration: number, hopSeconds: number): number {
  const seconds = Math.min(KERNEL_MAX_SECONDS, Math.max(KERNEL_MIN_SECONDS, duration / 3));
  return 2 * Math.max(2, Math.round(seconds / hopSeconds / 2));
}

// msaf min_max_normalize(floor=0): shift by the global minimum, then divide each dimension by
// its maximum (a zero dimension stays zero).
function normalize(features: Chroma[]): Chroma[] {
  let min = Infinity;
  for (const frame of features) for (const v of frame) min = Math.min(min, v);
  const max = new Float64Array(12);
  const out = features.map((frame) => {
    const shifted = frame.map((v) => v - min);
    for (let d = 0; d < 12; d++) max[d] = Math.max(max[d]!, shifted[d]!);
    return shifted;
  });
  for (const frame of out)
    for (let d = 0; d < 12; d++) if (max[d]! > 0) frame[d] = frame[d]! / max[d]!;
  return out;
}

// scipy.ndimage mode "reflect" (d c b a | a b c d | d c b a).
function reflect(index: number, len: number): number {
  const period = 2 * len;
  let i = ((index % period) + period) % period;
  if (i >= len) i = period - 1 - i;
  return i;
}

// scipy.ndimage.median_filter(x, size): the element of rank size // 2 in the window starting
// size / 2 before i (scipy centring), edges reflected.
export function medianFilter(values: ArrayLike<number>, size: number): Float64Array {
  if (size <= 1 || values.length === 0) return Float64Array.from(values);
  const left = Math.floor(size / 2);
  const window = new Float64Array(size);
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    for (let k = 0; k < size; k++) window[k] = values[reflect(i + k - left, values.length)]!;
    window.sort();
    out[i] = window[Math.floor(size / 2)]!;
  }
  return out;
}

function medianFilterColumns(features: Chroma[], size: number): Chroma[] {
  const out = features.map((frame) => Float64Array.from(frame));
  const column = new Float64Array(features.length);
  for (let d = 0; d < 12; d++) {
    for (let f = 0; f < features.length; f++) column[f] = features[f]![d]!;
    const filtered = medianFilter(column, size);
    for (let f = 0; f < features.length; f++) out[f]![d] = filtered[f]!;
  }
  return out;
}

// scipy.signal.windows.gaussian(M, M // 3, sym=True).
export function gaussianWindow(size: number): Float64Array {
  const std = Math.floor(size / 3);
  const centre = (size - 1) / 2;
  return Float64Array.from({ length: size }, (_, n) => Math.exp(-0.5 * ((n - centre) / std) ** 2));
}

// scipy pdist "seuclidean": per-dimension variance with ddof = 1.
function inverseVariances(features: Chroma[]): Float64Array {
  const frames = features.length;
  const inverse = new Float64Array(12);
  for (let d = 0; d < 12; d++) {
    let mean = 0;
    for (const f of features) mean += f[d]!;
    mean /= frames;
    let variance = 0;
    for (const f of features) variance += (f[d]! - mean) ** 2;
    variance /= Math.max(1, frames - 1);
    // A constant dimension adds no distance (scipy would divide by 0).
    inverse[d] = variance > 0 ? 1 / variance : 0;
  }
  return inverse;
}

function weightedDistance(x: Chroma, y: Chroma, inverseVariance: Float64Array): number {
  let distance = 0;
  for (let d = 0; d < 12; d++) distance += (x[d]! - y[d]!) ** 2 * inverseVariance[d]!;
  return Math.sqrt(distance);
}

// band[a * kernel + k] = D(a, a + k) for k < kernel, kept as f32 like the Rust. null when cancelled.
function bandDistances(
  features: Chroma[],
  kernel: number,
  isCancelled: () => boolean,
): Float32Array | null {
  const frames = features.length;
  const inverseVariance = inverseVariances(features);
  const band = new Float32Array(frames * kernel);
  for (let a = 0; a < frames; a++) {
    if (a % CANCEL_EVERY_ROWS === 0 && isCancelled()) return null;
    const reach = Math.min(kernel, frames - a);
    for (let k = 1; k < reach; k++)
      band[a * kernel + k] = weightedDistance(features[a]!, features[a + k]!, inverseVariance);
  }
  return band;
}

// G[r][c] = g[r]·g[c], negated when r and c are on different halves.
function checkerboardWeights(kernel: number): Float64Array {
  const half = Math.floor(kernel / 2);
  const g = gaussianWindow(kernel);
  const weights = new Float64Array(kernel * kernel);
  for (let r = 0; r < kernel; r++)
    for (let c = 0; c < kernel; c++)
      weights[r * kernel + c] = (r < half === c < half ? 1 : -1) * g[r]! * g[c]!;
  return weights;
}

// D is symmetric with a zero diagonal: the kernel over the window is twice the upper triangle.
function windowScore(
  band: Float32Array,
  weights: Float64Array,
  kernel: number,
  start: number,
  rows: number,
): number {
  let sum = 0;
  for (let r = 0; r < rows; r++) {
    const row = (start + r) * kernel - r;
    const w = r * kernel;
    for (let c = r + 1; c < rows; c++) sum += band[row + c]! * weights[w + c]!;
  }
  return -2 * sum;
}

function kernelScores(
  band: Float32Array,
  frames: number,
  kernel: number,
  isCancelled: () => boolean,
): Float64Array | null {
  const half = Math.floor(kernel / 2);
  const weights = checkerboardWeights(kernel);
  const nc = new Float64Array(frames);
  for (let i = half; i <= frames - half; i++) {
    if (i % CANCEL_EVERY_ROWS === 0 && isCancelled()) return null;
    const start = i - half;
    nc[i] = windowScore(band, weights, kernel, start, Math.min(kernel, frames - start));
  }
  return nc;
}

// nc += min; nc /= max. All zeros when max is 0 or not finite.
function shiftAndScale(nc: Float64Array): Float64Array {
  let min = Infinity;
  for (const v of nc) min = Math.min(min, v);
  for (let i = 0; i < nc.length; i++) nc[i] = nc[i]! + min;
  let max = -Infinity;
  for (const v of nc) max = Math.max(max, v);
  if (!(Number.isFinite(max) && max !== 0)) return new Float64Array(nc.length);
  for (let i = 0; i < nc.length; i++) nc[i] = nc[i]! / max;
  return nc;
}

// msaf compute_nc on the banded distance matrix, unnormalised by Dmax (the kernel sums to 0, so
// that scale is cancelled by the normalisation). null when cancelled.
export function novelty(
  features: Chroma[],
  kernel: number,
  isCancelled: () => boolean,
): Float64Array | null {
  if (features.length < kernel) return new Float64Array(features.length);
  const band = bandDistances(features, kernel, isCancelled);
  if (!band) return null;
  const nc = kernelScores(band, features.length, kernel, isCancelled);
  return nc && shiftAndScale(nc);
}

// scipy.ndimage.gaussian_filter1d(x, sigma) (truncate 4, mode reflect).
export function gaussianFilter(values: ArrayLike<number>, sigma: number): Float64Array {
  const radius = Math.trunc(4 * sigma + 0.5);
  const taps = Float64Array.from({ length: 2 * radius + 1 }, (_, k) =>
    Math.exp(-0.5 * ((k - radius) / sigma) ** 2),
  );
  const total = taps.reduce((a, b) => a + b, 0);
  for (let k = 0; k < taps.length; k++) taps[k] = taps[k]! / total;
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    let sum = 0;
    for (let k = 0; k < taps.length; k++)
      sum += taps[k]! * values[reflect(i + k - radius, values.length)]!;
    out[i] = sum;
  }
  return out;
}

// msaf pick_peaks: local maxima of the smoothed curve above its median (window `size`) plus
// mean/20 of the raw curve. Returns the smoothed curve too.
function pickPeaks(nc: Float64Array, size: number): { smoothed: Float64Array; peaks: number[] } {
  if (nc.length < 3) return { smoothed: nc, peaks: [] };
  const offset = nc.reduce((a, b) => a + b, 0) / nc.length / 20;
  const smoothed = gaussianFilter(nc, PEAK_SIGMA);
  const threshold = medianFilter(smoothed, size);
  const peaks: number[] = [];
  for (let i = 1; i < smoothed.length - 1; i++)
    if (
      smoothed[i - 1]! < smoothed[i]! &&
      smoothed[i]! > smoothed[i + 1]! &&
      smoothed[i]! > threshold[i]! + offset
    )
      peaks.push(i);
  return { smoothed, peaks };
}

// diffusion-studio-2 merge_edge_slivers on boundary times.
export function mergeEdgeSlivers(times: number[], durationUs: number): void {
  if (times.length && times[0]! < EDGE_SLIVER_US) times.shift();
  if (times.length && durationUs - times.at(-1)! < EDGE_SLIVER_US) times.pop();
}
