// Tone reading (supa lib.rs read_tone): tonal or noise and, for a tonal sound, its key and tempo.
import { addFrameChroma, detectKey, framePeaks, type KeyReading } from "./key";
import { binOf, forEachPowerFrame, prepare } from "./spectrum";
import { TEMPO_MIN_SECONDS, detectTempo, type TempoReading } from "./tempo";
import {
  BAND_HIGH_HZ,
  BAND_LOW_HZ,
  classify,
  peakBins,
  peakShare,
  type ToneClass,
} from "./tonality";
import { frameVoicing, readVoicing, type FrameVoicing, type Voicing } from "./voicing";

// Bump when any reading below changes; stored readings are then redone.
export const TONE_ANALYZER_VERSION = "tone-v2";

// Analysis frame for class and key: 4096 samples (about 0.34 s at 12 kHz).
const FRAME_SIZE = 4_096;
const FRAME_HOP = 1_024;
// A frame is voiced when it is within 40 dB of the loudest frame.
const VOICED_RANGE = 1e-4;

// key and voicing only for tonal sounds; tempo only for tonal sounds with TEMPO_MIN_SECONDS of sound.
export type ToneReading = {
  class: ToneClass;
  key: KeyReading | null;
  voicing: Voicing | null;
  tempo: TempoReading | null;
};

type FrameStats = {
  energy: number;
  peakShare: number;
  chroma: Float64Array;
  voicing: FrameVoicing | null;
};

// Reads interleaved f32 audio (the first TONE_MAX_SECONDS); null when the sound is silent.
// detune: semitones the sound is known to play off A = 440 Hz; its key is then named without them.
export function readTone(
  samples: Float32Array,
  channels: number,
  sampleRate: number,
  detune = 0,
): ToneReading | null {
  const signal = prepare(samples, channels, sampleRate);
  if (!signal) return null;
  const low = binOf(BAND_LOW_HZ, FRAME_SIZE, signal.rate);
  const high = binOf(BAND_HIGH_HZ, FRAME_SIZE, signal.rate);
  const stats: FrameStats[] = [];
  forEachPowerFrame(signal.samples, FRAME_SIZE, FRAME_HOP, (power, energy) => {
    const bins = peakBins(power, low, high);
    const peaks = framePeaks(power, bins, FRAME_SIZE, signal.rate);
    const share = peakShare(power, low, high, bins);
    const chroma = new Float64Array(12);
    addFrameChroma(chroma, peaks, detune);
    stats.push({ energy, peakShare: share, chroma, voicing: frameVoicing(peaks, share) });
  });
  const loudest = stats.reduce((max, frame) => Math.max(max, frame.energy), 0);
  if (loudest <= 0) return null;
  const voiced: number[] = [];
  stats.forEach((frame, index) => {
    if (frame.energy >= loudest * VOICED_RANGE) voiced.push(index);
  });
  const toneClass = classify(voiced.map((i) => stats[i]!.peakShare));
  if (toneClass === "noise") return { class: toneClass, key: null, voicing: null, tempo: null };
  const first = voiced[0] ?? 0;
  const last = voiced.at(-1) ?? 0;
  const voicedSeconds = ((last - first) * FRAME_HOP) / signal.rate;
  const chroma = new Float64Array(12);
  for (const i of voiced)
    for (let pc = 0; pc < 12; pc++) chroma[pc] = chroma[pc]! + stats[i]!.chroma[pc]!;
  return {
    class: toneClass,
    key: detectKey(chroma),
    voicing: readVoicing(voiced.map((i) => stats[i]!.voicing)),
    tempo: voicedSeconds >= TEMPO_MIN_SECONDS ? detectTempo(signal.samples, signal.rate) : null,
  };
}
