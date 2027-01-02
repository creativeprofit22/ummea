// Chords over time: each moment's notes against the 24 major and minor triads plus "no chord",
// smoothed with Viterbi so the reading doesn't flicker. Sevenths read as their triad. Pure.
import { PITCH_CLASSES, type KeyMode, type PitchClass } from "./key";

// confidence: how much of the stretch's note weight the triad explains, 0..1, rounded to 0.01.
export type ChordSpan = {
  startUs: number;
  endUs: number;
  tonic: PitchClass;
  mode: KeyMode;
  confidence: number;
};

export type ChordFrame = { chroma: ArrayLike<number>; voiced: boolean };

const NOTE_LOW_HZ = 60;
const NOTE_HIGH_HZ = 2_000;
// A note stands this far above the average power around it, in powers of ten.
const NOTE_OVER_AROUND = 0.3;

// Notes under this are the bass, which tells C from Am7 and F from Dm7.
const BASS_HIGH_HZ = 180;

// A low note's 5th partial is a major third over it, which makes a minor chord over a buzzy bass
// read as major. A peak this weak next to the one five times lower is taken as that partial.
const THIRD_PARTIAL_MAX = 0.12;
const around5 = (power: Float64Array, bin: number) => {
  const base = Math.round(bin / 5);
  return Math.max(power[base - 1]!, power[base]!, power[base + 1]!);
};

// One frame's notes for chord reading: 12 pitch classes, then the same 12 for the bass alone.
// Drums bury the sharp peaks the key is read from, so this takes every local maximum that stands
// out from its surroundings, weighted by how far it does.
export function chordChroma(
  power: Float64Array,
  size: number,
  rate: number,
  detune = 0,
): Float64Array {
  const chroma = new Float64Array(24);
  const low = Math.ceil((NOTE_LOW_HZ * size) / rate);
  const high = Math.floor((NOTE_HIGH_HZ * size) / rate);
  for (let bin = low; bin <= high; bin++) {
    const centre = power[bin]!;
    const left = power[bin - 1]!;
    const right = power[bin + 1]!;
    if (!(centre > left && centre >= right && left > 0 && right > 0)) continue;
    if (centre < THIRD_PARTIAL_MAX * around5(power, bin)) continue;
    const reach = Math.max(6, Math.round(bin * 0.06));
    let around = 0;
    for (let b = bin - reach; b <= bin + reach; b++) around += power[Math.max(1, b)]!;
    const over = Math.log10((centre * (2 * reach + 1)) / around);
    if (over <= NOTE_OVER_AROUND) continue;
    const [a, b, c] = [Math.log(left), Math.log(centre), Math.log(right)];
    const hz = ((bin + (0.5 * (a - c)) / (a - 2 * b + c)) * rate) / size;
    const midi = 69 - detune + 12 * Math.log2(hz / 440);
    const note = Math.round(midi);
    const pc = ((note % 12) + 12) % 12;
    // Between two notes counts for less; the fourth root keeps one loud note from drowning the rest.
    const weight = over * centre ** 0.25 * (1 - Math.abs(midi - note));
    chroma[pc] = chroma[pc]! + weight;
    if (hz < BASS_HIGH_HZ) chroma[12 + pc] = chroma[12 + pc]! + weight;
  }
  return chroma;
}

// The limits below were set on made songs with known chords (drums, bass, melody, sevenths, changes
// every 0.5 to 2 s), in docs/research/audio.md.
// Notes are averaged over this long around each frame.
const WINDOW_SECONDS = 0.2;
// Cost of changing chord between two frames, in units of fit added up per frame.
const CHANGE_COST = 0.5;
// Fit "no chord" scores: a stretch no triad fits better than this is left out.
const NO_CHORD_FIT = 0.78;
// What a bass playing only the chord's root adds to its fit.
const BASS_FIT = 0.2;
// A shorter chord than this is a passing note.
const MIN_SECONDS = 0.4;
// A chord must fit its stretch this much better than the next best one.
const LEAD_MIN = 0.06;

const NONE = 24;
const TRIADS = Array.from({ length: 24 }, (_, c) => {
  const root = c % 12;
  return [root, (root + (c < 12 ? 4 : 3)) % 12, (root + 7) % 12];
});

// Cosine of the notes against each triad (major 0..11, minor 12..23), plus its share of the bass.
function fits(chroma: ArrayLike<number>, bassFit = BASS_FIT): Float64Array | null {
  let norm = 0;
  for (let i = 0; i < 12; i++) norm += chroma[i]! * chroma[i]!;
  if (norm <= 0) return null;
  const scale = 1 / Math.sqrt(3 * norm);
  let bass = 0;
  for (let i = 12; i < 24; i++) bass += chroma[i]! * chroma[i]!;
  bass = bass > 0 ? bassFit / Math.sqrt(bass) : 0;
  return Float64Array.from(
    TRIADS,
    (notes) =>
      scale * notes.reduce((sum, n) => sum + chroma[n]!, 0) + bass * chroma[12 + notes[0]!]!,
  );
}

export function readChords(frames: readonly ChordFrame[], hopSeconds: number): ChordSpan[] {
  if (frames.length === 0) return [];
  // Running sums, so any stretch's notes are one subtraction.
  const sums = new Float64Array((frames.length + 1) * 24);
  frames.forEach(({ chroma, voiced }, f) => {
    for (let i = 0; i < 24; i++)
      sums[(f + 1) * 24 + i] = sums[f * 24 + i]! + (voiced ? chroma[i]! : 0);
  });
  const between = (from: number, to: number) =>
    Float64Array.from({ length: 24 }, (_, i) => sums[to * 24 + i]! - sums[from * 24 + i]!);

  const half = Math.round(WINDOW_SECONDS / hopSeconds / 2);
  const score = new Float64Array(NONE + 1);
  const back: Uint8Array[] = [];
  for (let f = 0; f < frames.length; f++) {
    const fit = fits(between(Math.max(0, f - half), Math.min(frames.length, f + half + 1)));
    let best = 0;
    for (let c = 1; c <= NONE; c++) if (score[c]! > score[best]!) best = c;
    const jump = score[best]! - CHANGE_COST;
    const from = new Uint8Array(NONE + 1);
    for (let c = 0; c <= NONE; c++) {
      const stay = score[c]! >= jump;
      from[c] = stay ? c : best;
      score[c] = (stay ? score[c]! : jump) + (c === NONE ? NO_CHORD_FIT : (fit?.[c] ?? 0));
    }
    back.push(from);
  }
  const path = new Uint8Array(frames.length);
  let at = 0;
  for (let c = 1; c <= NONE; c++) if (score[c]! > score[at]!) at = c;
  for (let f = frames.length - 1; f >= 0; f--) {
    path[f] = at;
    at = back[f]![at]!;
  }

  const spans: ChordSpan[] = [];
  const us = (frame: number) => Math.round(Math.max(0, frame - 0.5) * hopSeconds * 1e6);
  for (let from = 0, to = 0; from < frames.length; from = to) {
    const chord = path[from]!;
    while (to < frames.length && path[to] === chord) to++;
    if (chord === NONE || (to - from) * hopSeconds < MIN_SECONDS) continue;
    const notes = between(from, to);
    const fit = fits(notes)!;
    const next = Math.max(...fit.filter((_, c) => c !== chord));
    if (fit[chord]! - next < LEAD_MIN) continue;
    spans.push({
      startUs: us(from),
      endUs: us(to),
      tonic: PITCH_CLASSES[chord % 12]!,
      mode: chord < 12 ? "major" : "minor",
      confidence: Math.round(fits(notes, 0)![chord]! * 100) / 100,
    });
  }
  return spans;
}
