// One note or a chord: every partial of one note sits on a whole multiple of its lowest strong
// peak; a chord's other notes do not. Any doubt reads as unclear, never as a note.
import { PEAK_HIGH_HZ, pitchClass, type FramePeak } from "./key";

export type Voicing = "note" | "chord" | "unclear";
// base: pitch class of the frame's lowest strong peak.
export type FrameVoicing = { voicing: Voicing; base: number };

// Strong peaks are within 26 dB of the frame's loudest.
const STRONG_LEVEL = 0.05;
// Below this share of power in peaks, close notes may have hidden each other.
const CLEAR_PEAK_SHARE = 0.9;
const ON_MULTIPLE_CENTS = 6;
const OFF_MULTIPLE_CENTS = 30;
// A spread major third sits on the 5th partial; louder than this against the base it may be a note.
const THIRD_LEVEL_MAX = 0.5;
// Read far enough above a high base to see that third.
const THIRD_REACH = 6;
const NOTE_FRAMES_MIN = 0.6;
const CHORD_FRAMES_MIN = 0.5;
// A second base note held this long is an arpeggio; a shorter one still casts doubt.
const MOVED_FRAMES_MIN = 0.2;
const STRAY_FRAMES_MAX = 0.1;

// detune: semitones the sound plays off A = 440 Hz, taken out before naming the base.
export function frameVoicing(
  peaks: readonly FramePeak[],
  peakShare: number,
  detune = 0,
): FrameVoicing | null {
  const strong = peaks.filter((p) => p.level >= STRONG_LEVEL);
  const lowest = strong[0];
  if (!lowest) return null;
  const base = pitchClass(lowest.hz * 2 ** (-detune / 12));
  let voicing: Voicing = peakShare < CLEAR_PEAK_SHARE ? "unclear" : "note";
  const highest = Math.max(PEAK_HIGH_HZ, THIRD_REACH * lowest.hz);
  for (const { hz, level } of strong) {
    if (hz > highest) break;
    const ratio = hz / lowest.hz;
    const multiple = Math.round(ratio);
    const cents = Math.abs(1200 * Math.log2(ratio / multiple));
    if (cents > OFF_MULTIPLE_CENTS) return { voicing: "chord", base };
    const loudThird = multiple % 5 === 0 && level > THIRD_LEVEL_MAX * lowest.level;
    if (cents > ON_MULTIPLE_CENTS || loudThird) voicing = "unclear";
  }
  return { voicing, base };
}

// The note a one-note sound holds: its commonest base, and the share of frames that agree.
export function heldNote(frames: readonly (FrameVoicing | null)[]): {
  base: number;
  share: number;
} {
  const counts = Array.from({ length: 12 }, () => 0);
  for (const frame of frames) if (frame) counts[frame.base]!++;
  const most = Math.max(...counts);
  return { base: counts.indexOf(most), share: frames.length ? most / frames.length : 0 };
}

export function readVoicing(frames: readonly (FrameVoicing | null)[]): Voicing {
  const read = frames.filter((f) => f !== null);
  if (read.length === 0) return "unclear";
  const share = (is: (f: FrameVoicing) => boolean) => read.filter(is).length / frames.length;
  const chords = share((f) => f.voicing === "chord");
  const bases = Array.from({ length: 12 }, (_, pc) => share((f) => f.base === pc));
  const moved = bases.sort((a, b) => b - a)[1]!;
  if (chords >= CHORD_FRAMES_MIN || moved >= MOVED_FRAMES_MIN) return "chord";
  const steady = chords <= STRAY_FRAMES_MAX && moved <= STRAY_FRAMES_MAX;
  return steady && share((f) => f.voicing === "note") >= NOTE_FRAMES_MIN ? "note" : "unclear";
}
