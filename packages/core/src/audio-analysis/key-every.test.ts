import { expect, test } from "bun:test";
import { PITCH_CLASSES } from "./key";
import { A_MAJOR_CHORDS, CHANNELS, C_MINOR_CHORDS, RATE, chordLoop } from "./test-signals";
import { readTone } from "./tone";

const transposed = (chords: number[][], semitones: number) =>
  chords.map((chord) => chord.map((note) => note + semitones));

test("every major and minor key reads its own key", () => {
  PITCH_CLASSES.forEach((tonic, offset) => {
    // C minor moved up to this tonic; A major moved down or up to it.
    for (const [chords, mode] of [
      [transposed(C_MINOR_CHORDS, offset), "minor"],
      [transposed(A_MAJOR_CHORDS, offset - 9), "major"],
    ] as const) {
      // 4 s is one whole progression (4 chords x 2 beats at 120 BPM); the key needs no more.
      const key = readTone(chordLoop(chords, 120, 2, 4), CHANNELS, RATE)!.key!;
      expect(`${key.tonic} ${key.mode}`).toBe(`${tonic} ${mode}`);
      expect(key.confidence).toBeGreaterThanOrEqual(0.5);
    }
  });
});
