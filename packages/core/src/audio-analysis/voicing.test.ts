import { expect, test } from "bun:test";
import { CHANNELS, RATE, dMinorPad, noteSound, whiteNoise, type NoteSound } from "./test-signals";
import { readTone } from "./tone";

const voicing = (notes: number[], sound?: NoteSound) =>
  readTone(noteSound(notes, sound), CHANNELS, RATE)!.voicing;
const SOUNDS: NoteSound[] = [{ partials: 1 }, { partials: 4, decay: 0.15 }, { partials: 12 }];

test("a single note reads as a note, low or high, plain or rich, held or decaying", () => {
  for (const sound of SOUNDS)
    for (const note of [36, 48, 60, 79]) expect(voicing([note], sound), `${note}`).toBe("note");
});

test("close, inverted, bass and minor chords read as a chord", () => {
  for (const sound of SOUNDS)
    for (const root of [48, 62])
      for (const shape of [
        [0, 4, 7],
        [4, 7, 12],
        [0, 7, 16],
        [-12, 0, 4, 7],
        [0, 3, 7],
        [3, 7, 12],
        [0, 19, 27],
      ])
        expect(
          voicing(
            shape.map((n) => root + n),
            sound,
          ),
          `${root}: ${shape}`,
        ).toBe("chord");
  expect(readTone(dMinorPad(), CHANNELS, RATE)!.voicing).toBe("chord");
});

// Its third sits 14 cents off the root's 5th partial, the closest a chord gets to one note.
test("a widely spread major chord never reads as a note", () => {
  for (const sound of SOUNDS)
    for (const root of [36, 48, 60, 79])
      for (const shape of [
        [0, 19, 28],
        [0, 28, 31],
        [0, 12, 28],
      ])
        expect(
          voicing(
            shape.map((n) => root + n),
            sound,
          ),
          `${root}: ${shape}`,
        ).not.toBe("note");
});

test("a third tuned exactly onto the 5th partial is unclear", () => {
  expect(voicing([48, 48 + 12 * Math.log2(5)])).toBe("unclear");
});

test("an arpeggio is a chord, an octave is a note", () => {
  expect(voicing([60, 64, 67], { seconds: 1.2, arpeggio: true })).toBe("chord");
  expect(voicing([48, 60])).toBe("note");
});

test("stretched overtones are never sure to be a note, and noise has no voicing", () => {
  expect(voicing([60], { partials: 8, stretch: 0.001 })).not.toBe("note");
  expect(readTone(whiteNoise(1), CHANNELS, RATE)!.voicing).toBeNull();
});
