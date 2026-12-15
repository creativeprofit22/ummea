// Sound onsets (hits, words, drums) in a mono mix (supa onsets.rs): a streaming port of
// diffusion-studio-2 onsets.py, itself a numpy port of madmom's SuperFlux (Böck & Widmer, DAFx
// 2013) with bin/SuperFlux defaults. Mono 44.1 kHz; 2048-sample Hann frames at 200 fps, frame i
// centred on sample floor(i * 220.5); 24 bands per octave log filterbank (30..17 000 Hz);
// log10(1 + x); positive difference to the 3-band max-filtered frame 2 back; peak picking.
// Values Rust keeps as f32 are rounded with Math.fround so the Python parity fixture holds.
import { RealFft } from "./fft";

// Bump when any onset time this detector gives can change.
export const ONSET_DETECTOR_VERSION = "superflux-v1";
export const ONSET_SAMPLE_RATE = 44_100;
// Activation frames per second; onset times are multiples of 1/200 s.
export const ONSET_FPS = 200;
export const ONSET_FRAME_US = 5_000;

const FRAME_SIZE = 2_048;
const HALF = FRAME_SIZE / 2;
const NUM_BINS = FRAME_SIZE / 2;
// The hop is 220.5 samples: frame i starts at (i * HOP_TWICE) / 2.
const HOP_TWICE = 441;
const BANDS_PER_OCTAVE = 24;
const FMIN = 30;
const FMAX = 17_000;
const FREF = 440;
const DIFF_RATIO = 0.5;
const THRESHOLD = 1.1;
// round(0.15 * 200), round(0.01 * 200), round(0.05 * 200), 0.03 * 200.
const PRE_AVG = 30;
const PRE_MAX = 2;
const POST_MAX = 10;
const COMBINE_FRAMES = 6;
// Consumed samples are dropped from the buffer in blocks of at least this size.
const DRAIN_BLOCK = 65_536;

const f32 = Math.fround;

// np.hanning(FRAME_SIZE).
export function hann(): Float64Array {
  const span = FRAME_SIZE - 1;
  return Float64Array.from(
    { length: FRAME_SIZE },
    (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / span),
  );
}

// madmom log_frequencies trimmed to [FMIN, FMAX].
function logFrequencies(): number[] {
  const left = Math.floor(Math.log2(FMIN / FREF) * BANDS_PER_OCTAVE);
  const right = Math.ceil(Math.log2(FMAX / FREF) * BANDS_PER_OCTAVE);
  const out: number[] = [];
  for (let k = left; k < right; k++) {
    const f = FREF * 2 ** (k / BANDS_PER_OCTAVE);
    if (f >= FMIN && f <= FMAX) out.push(f);
  }
  return out;
}

// madmom frequencies2bins with unique bins.
function frequencyBins(freqs: number[]): number[] {
  const binFreq = (k: number) => (k * ONSET_SAMPLE_RATE) / FRAME_SIZE;
  const bins = freqs.map((f) => {
    let leftIndex = NUM_BINS;
    for (let k = 0; k < NUM_BINS; k++)
      if (binFreq(k) >= f) {
        leftIndex = k;
        break;
      }
    const idx = Math.min(NUM_BINS - 1, Math.max(1, leftIndex));
    return f - binFreq(idx - 1) < binFreq(idx) - f ? idx - 1 : idx;
  });
  return [...new Set(bins)].sort((a, b) => a - b);
}

// One triangular band: its first bin and its (f32) weights.
export type Band = { start: number; weights: Float32Array };

// madmom LogarithmicFilterbank (overlapping triangles, unnormalised).
export function filterbank(): Band[] {
  const bins = frequencyBins(logFrequencies());
  const bands: Band[] = [];
  for (let w = 0; w + 2 < bins.length; w++) {
    const start = bins[w]!;
    let center = bins[w + 1]!;
    let stop = bins[w + 2]!;
    if (stop - start < 2) {
      center = start;
      stop = start + 1;
    }
    const c = center - start;
    const s = stop - start;
    const data = new Float64Array(s);
    for (let j = 0; j < c; j++) data[j] = j * (1 / c);
    const fall = s - c;
    for (let j = 0; j < fall; j++) data[c + j] = j * (-1 / fall) + 1;
    const len = Math.min(s, NUM_BINS - start);
    bands.push({ start, weights: Float32Array.from(data.subarray(0, len)) });
  }
  return bands;
}

// madmom _diff_frames: frames back to where the window first exceeds half its peak.
export function diffFrames(window: Float64Array): number {
  let peak = -Number.MAX_VALUE;
  for (const v of window) peak = Math.max(peak, v);
  let sample = window.findIndex((v) => v > DIFF_RATIO * peak);
  if (sample < 0) sample = 0;
  return Math.max(1, Math.round((HALF - sample) / (HOP_TWICE / 2)));
}

const frameCentre = (index: number) => Math.floor((index * HOP_TWICE) / 2);

// Push mono f32 samples at ONSET_SAMPLE_RATE, then finish(). Keeps one activation value per
// frame, so memory stays small on long inputs.
export class SuperFluxDetector {
  private readonly window: Float32Array;
  private readonly bands = filterbank();
  private readonly diff: number;
  private readonly fft = new RealFft(FRAME_SIZE);
  private readonly frame = new Float64Array(FRAME_SIZE);
  private readonly re = new Float64Array(NUM_BINS + 1);
  private readonly im = new Float64Array(NUM_BINS + 1);
  private readonly magnitude = new Float32Array(NUM_BINS);
  // Samples not yet consumed; samples[0] is absolute sample bufferStart.
  private samples = new Float32Array(DRAIN_BLOCK * 2);
  private length = 0;
  private bufferStart = 0;
  private pushed = 0;
  private nextFrame = 0;
  // The last `diff` max-filtered spectra, oldest first.
  private history: Float32Array[] = [];
  private activation: number[] = [];

  constructor() {
    const window = hann();
    this.diff = diffFrames(window);
    this.window = Float32Array.from(window);
  }

  // Appends samples; a NaN or infinite sample reads as silence.
  push(samples: ArrayLike<number>): void {
    if (this.length + samples.length > this.samples.length) {
      const grown = new Float32Array(
        Math.max(this.samples.length * 2, this.length + samples.length),
      );
      grown.set(this.samples.subarray(0, this.length));
      this.samples = grown;
    }
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]!;
      this.samples[this.length + i] = Number.isFinite(s) ? s : 0;
    }
    this.length += samples.length;
    this.pushed += samples.length;
    while (frameCentre(this.nextFrame) + HALF <= this.pushed) this.processFrame();
    const keepFrom = Math.max(0, frameCentre(this.nextFrame) - HALF);
    const drop = keepFrom - this.bufferStart;
    if (drop >= DRAIN_BLOCK) {
      this.samples.copyWithin(0, drop, this.length);
      this.length -= drop;
      this.bufferStart = keepFrom;
    }
  }

  // Onset times in microseconds, sorted, each a multiple of ONSET_FRAME_US.
  finish(): number[] {
    const len = this.pushed;
    const frames = Math.ceil((2 * len) / HOP_TWICE);
    while (this.nextFrame < frames) this.processFrame();
    return peakPick(this.activation)
      .filter((frame) => {
        // edge <= t <= duration - edge, in units of half a sample.
        const twice = frame * HOP_TWICE;
        return twice >= 2 * HALF && twice + 2 * HALF <= 2 * len;
      })
      .map((frame) => frame * ONSET_FRAME_US);
  }

  private processFrame(): void {
    const first = frameCentre(this.nextFrame) - HALF - this.bufferStart;
    const { frame, re, im, window, samples, magnitude } = this;
    for (let n = 0; n < FRAME_SIZE; n++) {
      const i = first + n;
      const s = i >= 0 && i < this.length ? samples[i]! : 0;
      frame[n] = f32(s * window[n]!);
    }
    this.fft.forward(frame, re, im);
    for (let k = 0; k < NUM_BINS; k++) magnitude[k] = Math.sqrt(re[k]! * re[k]! + im[k]! * im[k]!);
    const count = this.bands.length;
    const spectrum = new Float32Array(count);
    for (let b = 0; b < count; b++) {
      const { start, weights } = this.bands[b]!;
      let sum = 0;
      for (let j = 0; j < weights.length; j++) sum += weights[j]! * magnitude[start + j]!;
      spectrum[b] = Math.log10(f32(1 + f32(sum)));
    }
    let value = 0;
    if (this.history.length === this.diff) {
      const back = this.history[0]!;
      for (let b = 0; b < count; b++) value += Math.max(0, f32(spectrum[b]! - back[b]!));
    }
    this.activation.push(f32(value));
    const widened = new Float32Array(count);
    for (let b = 0; b < count; b++) {
      const low = Math.max(0, b - 1);
      const high = Math.min(b + 1, count - 1);
      let m = -3.4028234663852886e38;
      for (let j = low; j <= high; j++) m = Math.max(m, spectrum[j]!);
      widened[b] = m;
    }
    if (this.history.length === this.diff) this.history.shift();
    this.history.push(widened);
    this.nextFrame++;
  }
}

// madmom OnsetPeakPickingProcessor (offline, SuperFlux defaults): onset frames.
export function peakPick(act: number[]): number[] {
  const len = act.length;
  let running = 0;
  const detection = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    running += act[i]!;
    if (i > PRE_AVG) running -= act[i - PRE_AVG - 1]!;
    const average = running / (PRE_AVG + 1);
    if (act[i]! >= average + THRESHOLD) detection[i] = act[i]!;
  }
  const peaks: number[] = [];
  for (let i = 0; i < len; i++) {
    if (detection[i]! <= 0) continue;
    const high = Math.min(i + POST_MAX, len - 1);
    let local = 0;
    for (let j = Math.max(0, i - PRE_MAX); j <= high; j++) local = Math.max(local, detection[j]!);
    if (detection[i] === local) peaks.push(i);
  }
  const kept: number[] = [];
  for (const frame of peaks) {
    const last = kept.at(-1);
    if (last === undefined || frame - last > COMBINE_FRAMES) kept.push(frame);
  }
  return kept;
}

// Onsets of a whole mono signal at ONSET_SAMPLE_RATE, in microseconds.
export function detectOnsets(samples: ArrayLike<number>): number[] {
  const detector = new SuperFluxDetector();
  detector.push(samples);
  return detector.finish();
}
