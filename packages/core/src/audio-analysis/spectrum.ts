// Mono mixdown, decimation to about 12 kHz and Hann-windowed power spectra (supa spectrum.rs).
import { RealFft } from "./fft";

// Rate the analysis runs at (exact for multiples of 12 kHz).
const TARGET_RATE = 12_000;
// Only the first two minutes of a sound are read.
export const TONE_MAX_SECONDS = 120;
// A sound whose peak is under this (about −100 dBFS) is silent.
const SILENCE_PEAK = 1e-5;
const FILTER_TAPS_PER_FACTOR = 16;

export type MonoSignal = { samples: Float64Array; rate: number };

// Rust f64::round: halves away from zero.
export const roundHalfAway = (x: number) => Math.sign(x) * Math.round(Math.abs(x));

// A NaN or infinite decoded sample reads as silence.
export const finite = (sample: number) => (Number.isFinite(sample) ? sample : 0);

// Mixes interleaved audio to mono, normalises its peak to 1 and decimates it to about 12 kHz.
export function prepare(
  samples: Float32Array,
  channels: number,
  sampleRate: number,
): MonoSignal | null {
  if (channels === 0 || sampleRate === 0) return null;
  const frames = Math.min(Math.floor(samples.length / channels), TONE_MAX_SECONDS * sampleRate);
  const mono = new Float64Array(frames);
  let peak = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += finite(samples[f * channels + c]!);
    const value = sum / channels;
    mono[f] = value;
    peak = Math.max(peak, Math.abs(value));
  }
  if (peak < SILENCE_PEAK) return null;
  // Readings must not depend on how loud the file is.
  for (let f = 0; f < frames; f++) mono[f] = mono[f]! / peak;
  const factor = Math.max(1, Math.floor(sampleRate / TARGET_RATE));
  return { samples: decimate(mono, factor), rate: sampleRate / factor };
}

function decimate(signal: Float64Array, factor: number): Float64Array {
  if (factor === 1) return signal;
  const taps = lowpassTaps(factor);
  const half = Math.floor(taps.length / 2);
  const out = new Float64Array(Math.ceil(signal.length / factor));
  for (let o = 0; o < out.length; o++) {
    const centre = o * factor;
    const first = Math.max(0, half - centre);
    const last = Math.min(taps.length, signal.length + half - centre);
    let sum = 0;
    for (let tap = first; tap < last; tap++) sum += taps[tap]! * signal[centre + tap - half]!;
    out[o] = sum;
  }
  return out;
}

// Blackman-windowed sinc low-pass at 90 % of the new Nyquist, unity gain.
function lowpassTaps(factor: number): Float64Array {
  const len = FILTER_TAPS_PER_FACTOR * factor + 1;
  const cutoff = 0.45 / factor;
  const mid = Math.floor(len / 2);
  const span = len - 1;
  const taps = new Float64Array(len);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const phase = (2 * Math.PI * i) / span;
    taps[i] = sinc * (0.42 - 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase));
    sum += taps[i]!;
  }
  for (let i = 0; i < len; i++) taps[i] = taps[i]! / sum;
  return taps;
}

// The FFT bin nearest `hz`, clamped to the spectrum.
export const binOf = (hz: number, size: number, rate: number) =>
  Math.min(roundHalfAway((hz * size) / rate), size / 2);

// Calls `visit` with the Hann-windowed power spectrum (bins 0..=size/2) and the mean square of
// each frame. Frames are centred every `hop` samples from the first sample to the last,
// zero-padded at both ends. `power` is reused between calls.
export function forEachPowerFrame(
  signal: Float64Array,
  size: number,
  hop: number,
  visit: (power: Float64Array, energy: number) => void,
): void {
  const fft = new RealFft(size);
  const window = new Float64Array(size);
  for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  const frameBuf = new Float64Array(size);
  const re = new Float64Array(size / 2 + 1);
  const im = new Float64Array(size / 2 + 1);
  const power = new Float64Array(size / 2 + 1);
  const half = size / 2;
  const frames = Math.floor(signal.length / hop);
  for (let frame = 0; frame <= frames; frame++) {
    const start = frame * hop - half;
    let energy = 0;
    for (let i = 0; i < size; i++) {
      const index = start + i;
      const x = index >= 0 && index < signal.length ? signal[index]! : 0;
      energy += x * x;
      frameBuf[i] = x * window[i]!;
    }
    fft.forward(frameBuf, re, im);
    for (let bin = 0; bin <= half; bin++) power[bin] = re[bin]! * re[bin]! + im[bin]! * im[bin]!;
    visit(power, energy / size);
  }
}
