// Notes for a sound effect from the chord playing at its moment, and small sets of related notes
// from one sound. Pure; frames are sequence frames, notes are pitch classes (0 = C).
import type { KeyMode, Voicing } from "./audio-analysis";
import {
  chordTones,
  homeFor,
  notesOutsideKey,
  pitchIndex,
  tuneTargets,
  type KeyLike,
} from "./sound-cues";

// A chord of the song as it plays on the timeline; stretches without one were unclear.
export type SongChord = KeyLike & { startFrame: number; endFrame: number; confidence: number };

// A wrong chord sounds worse than the home note, so a chord outside the key, or with no key to check
// it against, needs a clearer reading.
const CHORD_CONFIDENCE_MIN = 0.75;
const CHORD_CONFIDENCE_MIN_OUTSIDE = 0.85;

const clear = (chord: SongChord, key: KeyLike | null) => {
  const inKey = key && notesOutsideKey(pitchIndex(chord.tonic)!, chord.mode, key).length === 0;
  return chord.confidence >= (inKey ? CHORD_CONFIDENCE_MIN : CHORD_CONFIDENCE_MIN_OUTSIDE);
};

export function chordAt(
  chords: readonly SongChord[],
  key: KeyLike | null,
  frame: number,
): SongChord | null {
  const chord = chords.find((c) => frame >= c.startFrame && frame < c.endFrame);
  return chord && clear(chord, key) ? chord : null;
}

export const chordName = (chord: KeyLike) => `${chord.tonic}${chord.mode === "minor" ? "m" : ""}`;

// Where a sound's main note may go over a chord: one note to any of its notes, a chord to that chord
// or its relative, unless that leaves the song's key; then to the song's home notes.
export function chordTargets(
  chord: KeyLike,
  key: KeyLike | null,
  mode: KeyMode,
  voicing: Voicing | null,
): number[] {
  const targets = tuneTargets(chord, mode, voicing);
  const leaves =
    voicing !== "note" && key !== null && notesOutsideKey(targets[0]!, mode, key).length > 0;
  return leaves ? tuneTargets(key, mode, voicing) : targets;
}

// Where a sound's main note may go over the chord at `frame`: one note to any note of the chord, a
// chord to that chord or its relative, and only inside the song's key. Ringing past `endFrame`'s
// chord changes, it takes what all of them share, else the song's home notes (chord is then null).
// Null when the chord at `frame` is unclear.
export function followTargets(input: {
  chords: readonly SongChord[];
  key: KeyLike | null;
  frame: number;
  endFrame: number;
  // A ring over the next chord shorter than this is not heard as a clash.
  graceFrames: number;
  mode: KeyMode;
  voicing: Voicing | null;
}): { targets: number[]; chord: SongChord | null } | null {
  const { chords, key, frame, endFrame, mode, voicing } = input;
  const chord = chordAt(chords, key, frame);
  if (!chord) return null;
  const home = () => (key ? { targets: tuneTargets(key, mode, voicing), chord: null } : null);
  const rung = chords.filter(
    (c) => c.startFrame > frame && endFrame - c.startFrame > input.graceFrames && clear(c, key),
  );
  if (voicing === "note") {
    const shared = chordTones(chord).filter((n) => rung.every((c) => chordTones(c).includes(n)));
    if (shared.length > 0) return { targets: shared, chord };
    return home() ?? { targets: chordTones(chord), chord };
  }
  const targets = chordTargets(chord, key, mode, voicing);
  const leaves = rung.some((c) => chordTargets(c, key, mode, voicing)[0] !== targets[0]);
  const kept = targets[0] === homeFor(chord, mode);
  return leaves ? (home() ?? { targets, chord }) : { targets, chord: kept ? chord : null };
}

// The pitch `steps` notes of `tones` above (+) or below (-) `from`; 0 takes the nearest one.
export function stepPitch(from: number, steps: number, tones: readonly number[]): number {
  const isTone = (pitch: number) => tones.includes(((pitch % 12) + 12) % 12);
  if (steps === 0) {
    for (let d = 0; ; d++)
      if (isTone(from - d)) return from - d;
      else if (isTone(from + d)) return from + d;
  }
  const way = Math.sign(steps);
  let pitch = from;
  for (let left = Math.abs(steps); left > 0;) if (isTone((pitch += way))) left--;
  return pitch;
}
