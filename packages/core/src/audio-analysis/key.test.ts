import { expect, test } from "bun:test";
import { MINOR_PROFILE, detectKey, pitchClass } from "./key";
import { Noise } from "./test-signals";

test("pitch classes round to the nearest semitone", () => {
  expect(pitchClass(440)).toBe(9);
  expect(pitchClass(261.63)).toBe(0);
  expect(pitchClass(65.41)).toBe(0);
  expect(pitchClass(311.13)).toBe(3);
  expect(pitchClass(256)).toBe(0);
  expect(pitchClass(253)).toBe(11);
});

test("a profile-shaped chroma reads its own key", () => {
  const chroma = Array.from({ length: 12 }, (_, i) => MINOR_PROFILE[(i + 12 - 2) % 12]!);
  expect(detectKey(chroma)).toEqual({ tonic: "D", mode: "minor", confidence: 1 });
});

test("a soft minor third over a root and fifth reads as minor, a bare fifth keeps major", () => {
  const notes = (third: number) => {
    const chroma = new Float64Array(12);
    [chroma[2], chroma[9], chroma[5]] = [99, 80, third];
    return detectKey(chroma);
  };
  expect(notes(14)).toMatchObject({ tonic: "D", mode: "minor" });
  expect(notes(0)).toMatchObject({ tonic: "D", mode: "major" });
});

test("an empty or flat chroma has no key", () => {
  expect(detectKey(new Float64Array(12))).toBeNull();
  expect(detectKey(new Float64Array(12).fill(1))).toBeNull();
});

test("the u32-half xorshift64 matches a BigInt reference", () => {
  const seed = 0x9e37_79b9_7f4a_7c15n;
  const noise = new Noise(seed);
  let x = seed;
  const mask = (1n << 64n) - 1n;
  for (let i = 0; i < 1000; i++) {
    x ^= (x << 13n) & mask;
    x ^= x >> 7n;
    x ^= (x << 17n) & mask;
    expect(noise.next()).toBe(Number(x >> 11n) / 2 ** 52 - 1);
  }
});
