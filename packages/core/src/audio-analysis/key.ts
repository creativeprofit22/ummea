// Musical key (supa key.rs): a chroma from the spectral peaks between 55 and 2000 Hz of every
// voiced frame, correlated against the 24 rotated Krumhansl–Kessler profiles. The confidence is
// the best correlation, clamped to 0..1.
import { roundHalfAway } from "./spectrum";

// Highest peak read for key and voicing.
export const PEAK_HIGH_HZ = 2_000;

// Krumhansl–Kessler probe-tone ratings, tonic first.
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
export const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

export const PITCH_CLASSES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;
export type PitchClass = (typeof PITCH_CLASSES)[number];
export type KeyMode = "major" | "minor";
// confidence: best profile correlation, 0..1, rounded to 0.01.
export type KeyReading = { tonic: PitchClass; mode: KeyMode; confidence: number };

// The other mode's third decides when it has this share of the loudest note and this many times the
// weight of the mode's own third.
const THIRD_MIN = 0.1;
const THIRD_LEAD = 3;

// Pitch class (0 = C) of `hz`, to the nearest semitone.
export function pitchClass(hz: number): number {
  const midi = 69 + 12 * Math.log2(hz / 440);
  return (((roundHalfAway(midi) % 12) + 12) % 12) | 0;
}

// level: magnitude relative to the frame's loudest peak.
export type FramePeak = { hz: number; level: number };

// Each peak's frequency, refined by a parabola through its log power, lowest first.
export function framePeaks(
  power: Float64Array,
  bins: number[],
  size: number,
  rate: number,
): FramePeak[] {
  let loudest = 0;
  for (const bin of bins) loudest = Math.max(loudest, power[bin]!);
  if (loudest <= 0) return [];
  return bins.map((bin) => {
    const left = power[bin - 1]!;
    const centre = power[bin]!;
    const right = power[bin + 1]!;
    let offset = 0;
    if (left > 0 && right > 0) {
      const a = Math.log(left);
      const b = Math.log(centre);
      const c = Math.log(right);
      const curve = a - 2 * b + c;
      if (curve < 0) offset = Math.min(0.5, Math.max(-0.5, (0.5 * (a - c)) / curve));
    }
    return { hz: ((bin + offset) * rate) / size, level: Math.sqrt(centre / loudest) };
  });
}

// Adds one frame's spectral peaks up to 2000 Hz to `chroma`, weighted by the log of their level.
// detune: semitones the sound plays off A = 440 Hz, taken out before naming its notes.
export function addFrameChroma(
  chroma: Float64Array,
  peaks: readonly FramePeak[],
  detune = 0,
): void {
  const inTune = 2 ** (-detune / 12);
  for (const { hz, level } of peaks) {
    if (hz > PEAK_HIGH_HZ) continue;
    // Log compression keeps one loud note from drowning the rest.
    const pc = pitchClass(hz * inTune);
    chroma[pc] = chroma[pc]! + Math.log(1 + 100 * level);
  }
}

function pearson(xs: ArrayLike<number>, ys: ArrayLike<number>): number {
  let mx = 0;
  let my = 0;
  for (let i = 0; i < 12; i++) {
    mx += xs[i]!;
    my += ys[i]!;
  }
  mx /= 12;
  my /= 12;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < 12; i++) {
    const dx = xs[i]! - mx;
    const dy = ys[i]! - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  if (vx <= 0 || vy <= 0) return 0;
  return cov / Math.sqrt(vx * vy);
}

// The best-correlated key; null when the chroma is empty or flat.
export function detectKey(chroma: ArrayLike<number>): KeyReading | null {
  let any = false;
  for (let i = 0; i < 12; i++) if (chroma[i]! > 0) any = true;
  if (!any) return null;
  let best: { score: number; tonic: PitchClass; mode: KeyMode } | null = null;
  const rotated = new Float64Array(12);
  for (let tonic = 0; tonic < 12; tonic++) {
    for (let i = 0; i < 12; i++) rotated[i] = chroma[(tonic + i) % 12]!;
    for (const [mode, profile] of [
      ["major", MAJOR_PROFILE],
      ["minor", MINOR_PROFILE],
    ] as const) {
      const score = pearson(rotated, profile);
      if (best === null || score > best.score) best = { score, tonic: PITCH_CLASSES[tonic]!, mode };
    }
  }
  if (!best || !(best.score > 0)) return null;
  // A bare root and fifth correlates best with major even over a soft minor third, so the third
  // that is really there settles the mode.
  const third = (semitones: number) =>
    chroma[(PITCH_CLASSES.indexOf(best.tonic) + semitones) % 12]!;
  const [minor, major] = [third(3), third(4)];
  const loudest = Math.max(...Array.from(chroma));
  const [own, other] = best.mode === "major" ? [major, minor] : [minor, major];
  if (other >= THIRD_MIN * loudest && other >= THIRD_LEAD * own)
    best.mode = best.mode === "major" ? "minor" : "major";
  const confidence = Math.round(Math.min(1, Math.max(0, best.score)) * 100) / 100;
  return { tonic: best.tonic, mode: best.mode, confidence };
}
