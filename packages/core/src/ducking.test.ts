import { expect, test } from "bun:test";
import {
  KEY_GAIN_MAX_DB,
  KEY_GAIN_MIN_DB,
  TAP_WINDOW_SAMPLES,
  measureDucking,
  median,
  nextKeyGain,
  speechLevel,
  tapWindows,
  type DuckingWindow,
} from "./ducking";

// n windows of music at -20 dBFS, ducked by `reduction`, with speech at `speech` dBFS.
const run = (n: number, reduction: number, speech: number): DuckingWindow[] =>
  Array.from({ length: n }, () => ({ music: -20, ducked: -20 - reduction, speech }));

test("dip is the reduction under speech minus the reduction between speech", () => {
  const windows = [...run(20, 0.5, -120), ...run(20, 14.5, -28), ...run(20, 0.5, -120)];
  expect(measureDucking(windows)).toBe(14);
});

test("a shallow dip measures shallow", () => {
  const windows = [...run(20, 0, -120), ...run(20, 4, -30), ...run(20, 0, -120)];
  expect(measureDucking(windows)).toBe(4);
});

test("no speech, or music too quiet to hear, measures nothing", () => {
  expect(measureDucking(run(40, 0, -120))).toBeNull();
  const silentMusic = run(20, 10, -28).map((w) => ({ ...w, music: -90, ducked: -100 }));
  expect(measureDucking(silentMusic)).toBeNull();
});

test("windows near speech are not counted as between", () => {
  // Release tail: 10 windows after speech still reduced, then clear music.
  const windows = [...run(20, 10, -25), ...run(10, 8, -120), ...run(20, 0, -120)];
  expect(measureDucking(windows)).toBe(10);
});

test("key gain steps by the missing depth over the slope", () => {
  expect(nextKeyGain(7, -28, 0, 14)).toBe(8);
  expect(nextKeyGain(14, -28, 8, 14)).toBe(8);
});

test("a dip under 1 dB puts the speech at the reference level", () => {
  expect(nextKeyGain(0.4, -32, 0, 14)).toBe(14);
  expect(nextKeyGain(0.4, null, 3, 14)).toBe(3);
});

test("key gain is clamped", () => {
  expect(nextKeyGain(0, -70, 0, 14)).toBe(KEY_GAIN_MAX_DB);
  expect(nextKeyGain(30, -28, 0, 6)).toBe(KEY_GAIN_MIN_DB);
});

test("tapWindows splits interleaved channels per duck", () => {
  const ducks = 2;
  const samples = new Float32Array(TAP_WINDOW_SAMPLES * 6 * 2 + 5);
  for (let i = 0; i < TAP_WINDOW_SAMPLES * 6 * 2; i++)
    samples[i] = [0.1, 0.01, 1, 0, 0.5, 0][i % 6]!;
  const windows = tapWindows(new Uint8Array(samples.buffer), ducks);
  expect(windows.map((w) => w.length)).toEqual([2, 2]);
  expect(windows[0]![0]!.music).toBeCloseTo(-20, 4);
  expect(windows[0]![0]!.ducked).toBeCloseTo(-40, 4);
  expect(windows[0]![0]!.speech).toBe(0);
  expect(windows[1]![1]!.music).toBe(-120);
  expect(windows[1]![1]!.ducked).toBeCloseTo(-6.0206, 3);
  expect(speechLevel(windows[0]!)).toBe(0);
});

test("median: middle value, mean of the middle pair, null when empty, input untouched", () => {
  const values = [5, 1, 3];
  expect(median(values)).toBe(3);
  expect(values).toEqual([5, 1, 3]);
  expect(median([4, 1, 3, 2])).toBe(2.5);
  expect(median([])).toBeNull();
});
