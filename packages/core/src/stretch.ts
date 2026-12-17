// Independent pitch shift / time stretch via Signalsmith Stretch (MIT, vendored WASM with a fixed seed).
import SignalsmithStretch from "../vendor/signalsmith-stretch/stretch-wasm.mjs";

export const STRETCH_ENGINE_SHA256 =
  "30319772f0245ad26af066f5def8bf02fcb613cdb0e1b642b89ea2f4bba5f6ff";
// Bump on any change to stretchAudio or the stretch decode in render-stretch.ts: cached sound and drafts key on it.
export const STRETCH_RECIPE_VERSION = 1;

export interface StretchParams {
  pitchSemitones?: number;
  formant?: { semitones: number; compensate: boolean };
  // Output length / input length; 2 means twice as long.
  timeRatio?: number;
}

const TONALITY_HZ = 8000;
const FORMANT_BASE_HZ = 100;

const stretchedLength = (frames: number, timeRatio = 1) => Math.round(frames * timeRatio);

// Same input and params give the same samples: each call gets a fresh, fixed-seed engine instance.
export async function stretchAudio(
  channels: Float32Array[],
  sampleRate: number,
  params: StretchParams,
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
  m._presetDefault(ch, sampleRate);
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
