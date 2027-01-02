// Tone reading (supa lib.rs read_tone): tonal or noise and, for a tonal sound, its key and tempo.
import { chordChroma, readChords, type ChordSpan } from "./chords";
import { PITCH_CLASSES, addFrameChroma, detectKey, framePeaks, type KeyReading } from "./key";
import { binOf, forEachPowerFrame, prepare } from "./spectrum";
import { TEMPO_MIN_SECONDS, detectTempo, type TempoReading } from "./tempo";
import {
  BAND_HIGH_HZ,
  BAND_LOW_HZ,
  classify,
  peakBins,
  peakShare,
  tonality,
  type ToneClass,
} from "./tonality";
import { frameVoicing, heldNote, readVoicing, type FrameVoicing, type Voicing } from "./voicing";

// Bump when any reading below changes; stored readings are then redone.
export const TONE_ANALYZER_VERSION = "tone-v3";

// Analysis frame for class and key: 4096 samples (about 0.34 s at 12 kHz).
const FRAME_SIZE = 4_096;
const FRAME_HOP = 1_024;
// A frame is voiced when it is within 40 dB of the loudest frame.
const VOICED_RANGE = 1e-4;

// key and voicing only for tonal sounds; tempo only for tonal sounds with TEMPO_MIN_SECONDS of sound.
// For one note, key.tonic is the note it holds and key.confidence the share of frames holding it.
export type ToneReading = {
  class: ToneClass;
  // How much of the sound is clear notes, 0..1, rounded to 0.01.
  tonality: number;
  key: KeyReading | null;
  voicing: Voicing | null;
  tempo: TempoReading | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

type FrameStats = {
  energy: number;
  peakShare: number;
  chroma: Float64Array;
  // chordChroma's notes, for the chords only.
  notes: Float64Array;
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
  return readToneAndChords(samples, channels, sampleRate, detune).tone;
}

// The same reading with the chords over time. Chords are read whatever the class, as drums make a
// song read as noise.
export function readToneAndChords(
  samples: Float32Array,
  channels: number,
  sampleRate: number,
  detune = 0,
): { tone: ToneReading | null; chords: ChordSpan[] } {
  const silent = { tone: null, chords: [] };
  const signal = prepare(samples, channels, sampleRate);
  if (!signal) return silent;
  const low = binOf(BAND_LOW_HZ, FRAME_SIZE, signal.rate);
  const high = binOf(BAND_HIGH_HZ, FRAME_SIZE, signal.rate);
  const stats: FrameStats[] = [];
  forEachPowerFrame(signal.samples, FRAME_SIZE, FRAME_HOP, (power, energy) => {
    const bins = peakBins(power, low, high);
    const peaks = framePeaks(power, bins, FRAME_SIZE, signal.rate);
    const share = peakShare(power, low, high, bins);
    const chroma = new Float64Array(12);
    addFrameChroma(chroma, peaks, detune);
    const notes = chordChroma(power, FRAME_SIZE, signal.rate, detune);
    stats.push({
      energy,
      peakShare: share,
      chroma,
      notes,
      voicing: frameVoicing(peaks, share, detune),
    });
  });
  const loudest = stats.reduce((max, frame) => Math.max(max, frame.energy), 0);
  if (loudest <= 0) return silent;
  const voiced: number[] = [];
  stats.forEach((frame, index) => {
    if (frame.energy >= loudest * VOICED_RANGE) voiced.push(index);
  });
  const chords = readChords(
    stats.map((s) => ({ chroma: s.notes, voiced: s.energy >= loudest * VOICED_RANGE })),
    FRAME_HOP / signal.rate,
  );
  const share = tonality(voiced.map((i) => stats[i]!.peakShare));
  const head = { class: classify(share), tonality: round2(share) };
  if (head.class === "noise")
    return { tone: { ...head, key: null, voicing: null, tempo: null }, chords };
  const first = voiced[0] ?? 0;
  const last = voiced.at(-1) ?? 0;
  const voicedSeconds = ((last - first) * FRAME_HOP) / signal.rate;
  const chroma = new Float64Array(12);
  for (const i of voiced)
    for (let pc = 0; pc < 12; pc++) chroma[pc] = chroma[pc]! + stats[i]!.chroma[pc]!;
  const frames = voiced.map((i) => stats[i]!.voicing);
  const voicing = readVoicing(frames);
  let key = detectKey(chroma);
  if (key && voicing === "note") {
    const held = heldNote(frames);
    key = { ...key, tonic: PITCH_CLASSES[held.base]!, confidence: round2(held.share) };
  }
  const tempo =
    voicedSeconds >= TEMPO_MIN_SECONDS ? detectTempo(signal.samples, signal.rate) : null;
  return { tone: { ...head, key, voicing, tempo }, chords };
}
