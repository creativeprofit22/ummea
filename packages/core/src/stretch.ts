// Independent pitch shift / time stretch via Signalsmith Stretch (MIT, vendored WASM with a fixed seed).
import SignalsmithStretch from "../vendor/signalsmith-stretch/stretch-wasm.mjs";

export const STRETCH_ENGINE_SHA256 =
  "30319772f0245ad26af066f5def8bf02fcb613cdb0e1b642b89ea2f4bba5f6ff";
// Bump on any change to stretchAudio or the stretch decode in render-stretch.ts: cached sound and drafts key on it.
export const STRETCH_RECIPE_VERSION = 3;

export interface StretchParams {
  pitchSemitones?: number;
  formant?: { semitones: number; compensate: boolean };
  // Output length / input length; 2 means twice as long.
  timeRatio?: number;
}

const TONALITY_HZ = 8000;
const FORMANT_BASE_HZ = 100;
// Pitch shifts need a window twice the preset's (120 ms) to tell a low chord's notes apart, or
// they drift by up to a semitone. It blurs attacks, so those take their highs from the preset.
const PITCH_BLOCK_SECONDS = 0.24;
const PITCH_INTERVAL_SECONDS = 0.06;
const HIGHS_HZ = 400;
// An attack is a 5 ms step whose highs are 9 dB over the 20 ms before, within 40 dB of the loudest.
const STEP_SECONDS = 0.005;
const ATTACK_RISE = 8;
const ATTACK_LOOKBACK = 4;
const ATTACK_FLOOR = 1e-4;
// Steps around an attack that use the preset's highs, and the fade after them.
const ATTACK_BEFORE = 24;
const ATTACK_HOLD = 8;
const ATTACK_FADE = 12;

const stretchedLength = (frames: number, timeRatio = 1) => Math.round(frames * timeRatio);

// Removes everything below HIGHS_HZ with a second-order Butterworth run forwards then backwards, so
// nothing is delayed.
function highs(x: Float32Array, sampleRate: number): Float32Array {
  const k = Math.tan((Math.PI * HIGHS_HZ) / sampleRate);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  const b = k * k * norm;
  const a1 = 2 * (k * k - 1) * norm;
  const a2 = (1 - Math.SQRT2 * k + k * k) * norm;
  const low = Float64Array.from(x);
  for (const step of [1, -1]) {
    let z1 = 0;
    let z2 = 0;
    for (let n = 0, i = step > 0 ? 0 : low.length - 1; n < low.length; n++, i += step) {
      const v = low[i]!;
      const y = b * v + z1;
      z1 = 2 * b * v - a1 * y + z2;
      z2 = b * v - a2 * y;
      low[i] = y;
    }
  }
  return x.map((v, i) => v - low[i]!);
}

// How much of the preset's highs each output step uses, 0..1; null when the sound has no attack.
function attackWeights(
  channels: Float32Array[],
  sampleRate: number,
  outLength: number,
): Float64Array | null {
  const step = (STEP_SECONDS * sampleRate * channels[0]!.length) / outLength;
  const steps = Math.ceil(outLength / (STEP_SECONDS * sampleRate));
  const energy = new Float64Array(steps);
  for (const x of channels) {
    const high = highs(x, sampleRate);
    for (let i = 0; i < high.length; i++) {
      const s = Math.min(steps - 1, Math.floor(i / step));
      energy[s] = energy[s]! + high[i]! * high[i]!;
    }
  }
  const floor = ATTACK_FLOOR * energy.reduce((a, b) => Math.max(a, b), 0);
  const weights = new Float64Array(steps + 1);
  let found = false;
  for (let s = 0; s < steps; s++) {
    let before = 0;
    for (let b = Math.max(0, s - ATTACK_LOOKBACK); b < s; b++)
      before += energy[b]! / ATTACK_LOOKBACK;
    if (!(energy[s]! > floor && energy[s]! > ATTACK_RISE * before)) continue;
    found = true;
    const end = Math.min(steps, s + ATTACK_HOLD + ATTACK_FADE);
    for (let n = Math.max(0, s - ATTACK_BEFORE - ATTACK_FADE); n <= end; n++) {
      const past = Math.max(s - ATTACK_BEFORE - n, n - s - ATTACK_HOLD, 0);
      weights[n] = Math.max(weights[n]!, 1 - past / ATTACK_FADE);
    }
  }
  return found ? weights : null;
}

// Same input and params give the same samples: each call gets a fresh, fixed-seed engine instance.
export async function stretchAudio(
  channels: Float32Array[],
  sampleRate: number,
  params: StretchParams,
): Promise<Float32Array[]> {
  if (!params.pitchSemitones) return runEngine(channels, sampleRate, params);
  const out = await runEngine(channels, sampleRate, params, true);
  if (!out[0]?.length) return out;
  const weights = attackWeights(channels, sampleRate, out[0].length);
  if (!weights) return out;
  const sharp = await runEngine(channels, sampleRate, params);
  const step = STEP_SECONDS * sampleRate;
  out.forEach((x, c) => {
    const change = highs(
      sharp[c]!.map((v, i) => v - x[i]!),
      sampleRate,
    );
    for (let i = 0; i < x.length; i++) {
      const s = Math.floor(i / step);
      const weight = weights[s]! + (i / step - s) * (weights[s + 1]! - weights[s]!);
      x[i] = x[i]! + weight * change[i]!;
    }
  });
  return out;
}

async function runEngine(
  channels: Float32Array[],
  sampleRate: number,
  params: StretchParams,
  longWindow = false,
): Promise<Float32Array[]> {
  const ch = channels.length;
  if (ch === 0) throw new Error("stretchAudio: no channels");
  const n = channels[0]!.length;
  const r = params.timeRatio ?? 1;
  if (!(r > 0) || !Number.isFinite(r)) throw new Error(`stretchAudio: bad timeRatio ${r}`);
  const outLength = stretchedLength(n, r);
  const out = channels.map(() => new Float32Array(outLength));
  if (outLength === 0) return out;

  const m = await SignalsmithStretch();
  if (longWindow)
    m._configure(
      ch,
      Math.round(PITCH_BLOCK_SECONDS * sampleRate),
      Math.round(PITCH_INTERVAL_SECONDS * sampleRate),
      false,
    );
  else m._presetDefault(ch, sampleRate);
  m._setTransposeSemitones(params.pitchSemitones ?? 0, TONALITY_HZ / sampleRate);
  m._setFormantSemitones(params.formant?.semitones ?? 0, params.formant?.compensate ?? false);
  m._setFormantBase(FORMANT_BASE_HZ / sampleRate);
  const inLat = m._inputLatency();
  const outLat = m._outputLatency();
  const interval = m._intervalSamples();

  // Lead-in of silence absorbs the engine's start-up; output before `skip` is dropped.
  const lead = inLat + Math.ceil((outLat + m._blockSamples()) / r);
  const skip = Math.round(lead * r);
  const chunk = Math.max(interval, Math.round(sampleRate));
  const length = Math.max(chunk, Math.ceil((chunk + outLat) / r) + 2);
  const ptr = m._setBuffers(ch, length);
  const view = () => new Float32Array(m.HEAP8.buffer, ptr, ch * 2 * length);

  const feed = (heap: Float32Array, from: number, to: number) => {
    for (let c = 0; c < ch; c++) {
      const src = channels[c]!;
      const base = c * length;
      for (let i = from; i < to; i++) {
        const j = i - lead;
        heap[base + i - from] = j >= 0 && j < n ? src[j]! : 0;
      }
    }
  };
  const take = (heap: Float32Array, produced: number, count: number) => {
    for (let c = 0; c < ch; c++) {
      const dst = out[c]!;
      const base = (ch + c) * length;
      for (let k = 0; k < count; k++) {
        const j = produced + k - skip;
        if (j >= 0 && j < outLength) dst[j] = heap[base + k]!;
      }
    }
  };

  feed(view(), 0, inLat);
  m._seek(inLat, 1 / r);
  let supplied = inLat;
  let produced = 0;
  const processEnd = skip + Math.max(0, outLength - interval);
  while (produced < processEnd) {
    const next = Math.min(processEnd, produced + chunk);
    const want = Math.round((next + outLat) / r) + inLat;
    const inputs = Math.max(0, want - supplied);
    feed(view(), supplied, supplied + inputs);
    m._process(inputs, next - produced);
    take(view(), produced, next - produced);
    supplied += inputs;
    produced = next;
  }
  const rest = skip + outLength - produced;
  m._flush(rest);
  take(view(), produced, rest);
  return out;
}

// Advice only: large shifts are allowed but may sound processed.
export function stretchNote(params: StretchParams): string | undefined {
  const notes: string[] = [];
  const pitch = params.pitchSemitones ?? 0;
  const ratio = params.timeRatio ?? 1;
  if (Math.abs(pitch) > 12)
    notes.push(`pitch ${pitch > 0 ? "+" : ""}${pitch} st is over an octave`);
  if (ratio < 0.5 || ratio > 2) notes.push(`time x${ratio} is outside 0.5-2`);
  return notes.length > 0 ? `${notes.join(" and ")}; it may sound processed` : undefined;
}
