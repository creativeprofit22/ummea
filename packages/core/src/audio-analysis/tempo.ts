// Tempo (supa tempo.rs): a spectral-flux onset envelope (1024-point frames, 256 hop), its slow
// trend removed, autocorrelated over the lags of 40–200 BPM. The lag picked is the strongest local
// peak after a mild preference for tempos near 120 BPM, refined by a parabola. The confidence is
// that lag's autocorrelation over the zero-lag one.
import { forEachPowerFrame } from "./spectrum";

export const MIN_TEMPO_BPM = 40;
export const MAX_TEMPO_BPM = 200;
// A sound needs this much voiced audio for a tempo.
export const TEMPO_MIN_SECONDS = 4;
// A weaker beat than this reads as no tempo.
export const TEMPO_MIN_CONFIDENCE = 0.1;
const ONSET_FRAME = 1_024;
const ONSET_HOP = 256;
// Half-width, in envelope frames, of the moving mean taken off the envelope.
const TREND_HALF_WIDTH = 8;
const PREFERRED_BPM = 120;
const PREFERENCE_OCTAVES = 1;

// bpm rounded to 0.1, confidence 0..1 rounded to 0.01.
export type TempoReading = { bpm: number; confidence: number };

// Positive change of log magnitude between consecutive frames, summed over bins.
function onsetEnvelope(signal: Float64Array): number[] {
  let previous: Float64Array | null = null;
  const envelope: number[] = [];
  forEachPowerFrame(signal, ONSET_FRAME, ONSET_HOP, (power) => {
    const level = new Float64Array(power.length);
    for (let i = 0; i < power.length; i++) level[i] = Math.log(1 + Math.sqrt(power[i]!));
    let flux = 0;
    if (previous)
      for (let i = 0; i < level.length; i++) flux += Math.max(0, level[i]! - previous[i]!);
    envelope.push(flux);
    previous = level;
  });
  return envelope;
}

// The envelope minus its moving mean, negative parts dropped.
function detrend(envelope: number[]): Float64Array {
  const sums = new Float64Array(envelope.length + 1);
  for (let i = 0; i < envelope.length; i++) sums[i + 1] = sums[i]! + envelope[i]!;
  const out = new Float64Array(envelope.length);
  for (let i = 0; i < envelope.length; i++) {
    const start = Math.max(0, i - TREND_HALF_WIDTH);
    const end = Math.min(i + TREND_HALF_WIDTH + 1, envelope.length);
    const mean = (sums[end]! - sums[start]!) / (end - start);
    out[i] = Math.max(0, envelope[i]! - mean);
  }
  return out;
}

function autocorrelation(values: Float64Array, maxLag: number): Float64Array {
  const out = new Float64Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < values.length; i++) sum += values[i]! * values[i + lag]!;
    out[lag] = sum;
  }
  return out;
}

// The tempo of `signal` (mono at `rate`); null without a clear beat.
export function detectTempo(signal: Float64Array, rate: number): TempoReading | null {
  const frameRate = rate / ONSET_HOP;
  const envelope = detrend(onsetEnvelope(signal));
  const minLag = Math.max(1, Math.floor((60 * frameRate) / MAX_TEMPO_BPM));
  const maxLag = Math.ceil((60 * frameRate) / MIN_TEMPO_BPM);
  if (envelope.length <= maxLag + 1) return null;
  const acf = autocorrelation(envelope, maxLag + 1);
  if (acf[0]! <= 0) return null;
  const strength = acf.map((value) => value / acf[0]!);
  const preference = (lag: number) => {
    const octaves = Math.log2((60 * frameRate) / lag / PREFERRED_BPM);
    return Math.exp(-0.5 * (octaves / PREFERENCE_OCTAVES) ** 2);
  };
  let lag = -1;
  let bestScore = -Infinity;
  for (let l = minLag; l <= maxLag; l++) {
    if (strength[l]! < strength[l - 1]! || strength[l]! < strength[l + 1]!) continue;
    // Rust max_by keeps the last of equal maxima.
    const score = strength[l]! * preference(l);
    if (score >= bestScore) {
      bestScore = score;
      lag = l;
    }
  }
  if (lag < 0) return null;
  const confidence = Math.min(1, Math.max(0, strength[lag]!));
  if (confidence < TEMPO_MIN_CONFIDENCE) return null;
  const a = strength[lag - 1]!;
  const b = strength[lag]!;
  const c = strength[lag + 1]!;
  const curve = a - 2 * b + c;
  const offset = curve < 0 ? Math.min(0.5, Math.max(-0.5, (0.5 * (a - c)) / curve)) : 0;
  const bpm = (60 * frameRate) / (lag + offset);
  return { bpm: Math.round(bpm * 10) / 10, confidence: Math.round(confidence * 100) / 100 };
}
