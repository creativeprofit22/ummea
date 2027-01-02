import { expect, test } from "bun:test";
import type { ChordSpan } from "./chords";
import { PITCH_CLASSES } from "./key";
import { SONG_RATE, noteSound, songWith, whiteNoise } from "./test-signals";
import { readToneAndChords } from "./tone";

type Step = [root: number, mode: "major" | "minor", seventh?: number];
const MINOR: Step[] = [
  [0, "minor"],
  [8, "major"],
  [3, "major"],
  [10, "major"],
];
const MAJOR: Step[] = [
  [0, "major"],
  [7, "major"],
  [9, "minor"],
  [5, "major"],
];
const SEVENTHS: Step[] = [
  [2, "minor", 10],
  [7, "major", 10],
  [0, "major"],
  [0, "major"],
];
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];

const song = (steps: Step[], key: number, seconds: number, mix: Parameters<typeof songWith>[1]) => {
  const parts = [...steps, ...steps].map(([root, mode, seventh]) => {
    const base = 48 + ((key + root) % 12);
    const notes = [0, mode === "minor" ? 3 : 4, 7, ...(seventh ? [seventh] : [])];
    return { base, mode, chord: notes.map((n) => base + n), seconds };
  });
  const { chords } = readToneAndChords(songWith(parts, mix), 1, SONG_RATE);
  const at = (s: number) => chords.find((c) => s * 1e6 >= c.startUs && s * 1e6 < c.endUs);
  let right = 0;
  let wrong = 0;
  let total = 0;
  for (let s = 0.05; s < parts.length * seconds; s += 0.1, total++) {
    const want = parts[Math.floor(s / seconds)]!;
    const got = at(s);
    if (!got) continue;
    if (got.tonic === PITCH_CLASSES[want.base % 12] && got.mode === want.mode) right++;
    else wrong++;
  }
  return { right: right / total, wrong: wrong / total };
};
const read = (samples: Float32Array): ChordSpan[] => readToneAndChords(samples, 2, 48_000).chords;

test("chords are read through drums, bass and a melody, in any key", () => {
  for (const key of [0, 5, 10])
    for (const steps of [MINOR, MAJOR]) {
      const melody = MAJOR_SCALE.map((n) => 72 + key + n + (steps === MINOR ? 3 : 0));
      const { right, wrong } = song(steps, key, 1, { drums: 1, bass: true, melody });
      expect(right, `${key}`).toBeGreaterThan(0.88);
      expect(wrong, `${key}`).toBeLessThan(0.1);
    }
});

test("sevenths read as their triad over their own bass", () => {
  for (const key of [0, 7])
    expect(song(SEVENTHS, key, 2, { bass: true }).right).toBeGreaterThan(0.85);
});

test("chords changing every half second are still mostly right", () => {
  expect(song(MAJOR, 2, 0.5, { bass: true }).right).toBeGreaterThan(0.75);
});

test("noise, drums, one note and a bare fifth have no chord", () => {
  expect(read(whiteNoise(6))).toEqual([]);
  const drums = songWith([{ chord: [], seconds: 6 }], { drums: 1 });
  expect(readToneAndChords(drums, 1, SONG_RATE).chords).toEqual([]);
  expect(read(noteSound([60], { seconds: 4 }))).toEqual([]);
  expect(read(noteSound([48, 55], { seconds: 4 }))).toEqual([]);
});

test("a known detune is taken out before naming the chord", () => {
  const sharp = noteSound([48.4, 52.4, 55.4], { seconds: 3 });
  const [chord] = readToneAndChords(sharp, 2, 48_000, 0.4).chords;
  expect([chord!.tonic, chord!.mode]).toEqual(["C", "major"]);
});
