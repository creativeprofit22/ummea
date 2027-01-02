import { expect, test } from "bun:test";
import type { KeyMode } from "./audio-analysis";
import { chordAt, followTargets, stepPitch, type SongChord } from "./chord-follow";

const key = { tonic: "D", mode: "minor" as const };
const chord = (
  tonic: string,
  mode: KeyMode,
  startFrame: number,
  endFrame: number,
  confidence = 0.95,
): SongChord => ({ tonic, mode, startFrame, endFrame, confidence });
const chords = [
  chord("D", "minor", 0, 60),
  chord("F", "major", 60, 120),
  chord("C", "major", 120, 180),
  chord("A", "major", 180, 240),
];
const follow = (
  frame: number,
  endFrame: number,
  voicing: "note" | "chord",
  mode: KeyMode = "major",
) => followTargets({ chords, key, frame, endFrame, graceFrames: 4, mode, voicing });

test("a chord outside the key, or with no key, needs a clearer reading", () => {
  const at = (confidence: number, tonic: string, k: typeof key | null) =>
    chordAt([chord(tonic, "major", 0, 10, confidence)], k, 5) !== null;
  expect([at(0.8, "F", key), at(0.8, "A", key), at(0.8, "F", null)]).toEqual([true, false, false]);
  expect([at(0.9, "A", key), at(0.9, "F", null), at(0.7, "F", key)]).toEqual([true, true, false]);
  expect(chordAt(chords, key, 240)).toBeNull();
});

test("one note may take any note of its chord, and only the shared ones over a change", () => {
  expect(follow(10, 40, "note")!.targets).toEqual([2, 5, 9]);
  // D minor and F share F and A; ringing 4 frames over is not heard.
  expect(follow(40, 80, "note")!.targets).toEqual([5, 9]);
  expect(follow(40, 64, "note")!.targets).toEqual([2, 5, 9]);
  // D minor, F and C share nothing: the home notes.
  expect(follow(40, 140, "note")).toEqual({ targets: [2, 5, 9], chord: null });
});

test("a chord sound takes the chord or its relative, and stays home outside the key", () => {
  expect(follow(70, 100, "chord", "major")!.targets).toEqual([5]);
  expect(follow(70, 100, "chord", "minor")!.targets).toEqual([2]);
  // A major has C#, which D minor lacks.
  expect(follow(190, 200, "chord", "major")).toEqual({ targets: [5], chord: null });
  // D minor's relative is F, so F major fits across that change.
  expect(follow(40, 100, "chord", "major")!.targets).toEqual([5]);
  expect(follow(100, 150, "chord", "major")).toEqual({ targets: [5], chord: null });
});

test("steps climb or fall through the notes given", () => {
  const c = [0, 4, 7];
  expect([1, 2, 3, -1, -3].map((n) => stepPitch(0, n, c))).toEqual([4, 7, 12, -5, -12]);
  expect([stepPitch(2, 0, c), stepPitch(6, 0, c), stepPitch(4, 1, [5, 9, 0])]).toEqual([0, 7, 5]);
  expect([stepPitch(3, 1, [3]), stepPitch(3, 2, [3])]).toEqual([15, 27]);
});
