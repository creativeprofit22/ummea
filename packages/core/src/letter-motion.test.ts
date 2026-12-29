import { describe, expect, test } from "bun:test";
import type { TextLetters } from "./graphics-layer";
import { lettersAtRest, partMove, stretchGaps } from "./letter-motion";

const PLAIN = { x: 0, y: 0, turn: 0, alpha: 1 };
const all = (letters: TextLetters, permille: number, count = 5) =>
  Array.from({ length: count }, (_, n) => partMove(letters, permille, n, count));
const settled = (moves: ReturnType<typeof all>) =>
  moves.every((m) => (["x", "y", "turn"] as const).every((k) => Math.abs(m[k]) < 1e-9));

describe("the moves at their start, middle and end", () => {
  test("rise: unseen below the line, then in turn, then plain", () => {
    const rise: TextLetters = { move: "rise" };
    expect(all(rise, 0).every((m) => m.alpha === 0 && m.y > 0.5)).toBe(true);
    const heights = all(rise, 500).map((m) => m.y);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(heights[0]).toBeLessThan(heights[4]! - 0.3);
    expect(all(rise, 1_000)).toEqual(Array(5).fill(PLAIN));
  });

  test("wave: plain, then one crest that runs along the line, then plain", () => {
    const wave: TextLetters = { move: "wave", stagger: 300 };
    const highest = (permille: number) => {
      const ys = all(wave, permille, 9).map((m) => -m.y);
      return ys.indexOf(Math.max(...ys));
    };
    expect(settled(all(wave, 0))).toBe(true);
    expect([200, 500, 800].map(highest)).toEqual([1, 4, 7]);
    expect(settled(all(wave, 1_000))).toBe(true);
    expect(all(wave, 1_300)).toEqual(all(wave, 300));
  });

  test("wave: starts and stops with no jerk", () => {
    const steps = Array.from({ length: 1_001 }, (_, p) => partMove({ move: "wave" }, p, 0, 1).y);
    const speeds = steps.slice(1).map((y, n) => Math.abs(y - steps[n]!));
    expect(Math.max(speeds[0]!, speeds.at(-1)!)).toBeLessThan(Math.max(...speeds) / 100);
  });

  test("scatter: seen and apart, then nearer, then plain", () => {
    const scatter: TextLetters = { move: "scatter", stagger: 0 };
    const away = (permille: number) =>
      all(scatter, permille).reduce((sum, m) => sum + Math.hypot(m.x, m.y), 0);
    expect(all(scatter, 0).every((m) => m.alpha === 1)).toBe(true);
    expect(away(0)).toBeGreaterThan(2);
    expect(away(500)).toBeCloseTo(away(0) / 2);
    expect(settled(all(scatter, 1_000))).toBe(true);
  });

  test("stretch: every gap open, then closing in turn, then none", () => {
    const stretch: TextLetters = { move: "stretch", letter: "o" };
    expect(stretchGaps(stretch, 0)).toEqual([1, 1, 1]);
    const [first, , last] = stretchGaps(stretch, 500);
    expect(first).toBeLessThan(last!);
    expect(stretchGaps(stretch, 1_000)).toEqual([0, 0, 0]);
    const copies = (amount: number) => stretchGaps({ ...stretch, amount }, 0).length;
    expect([0, 1, 100, 166, 167, 500, 1_000, 2_000].map(copies)).toEqual([0, 1, 1, 1, 1, 2, 3, 6]);
  });
});

test("one seed always scatters alike, and another differently", () => {
  const scatter = (seed?: number) => all({ move: "scatter", ...(seed && { seed }) }, 0);
  expect(scatter(7)).toEqual(scatter(7));
  expect(scatter(7)).not.toEqual(scatter(8));
  expect(scatter()).toEqual(all({ move: "scatter", seed: 0 }, 0));
});

test("amount and stagger scale the move", () => {
  const at = (extra: Partial<TextLetters>) => all({ move: "rise", ...extra }, 300);
  expect(at({ amount: 2_000 })[0]!.y).toBeCloseTo(2 * at({})[0]!.y);
  expect(new Set(at({ stagger: 0 }).map((m) => m.y)).size).toBe(1);
});

test("a wave rests at each whole turn, the others from 1000 on", () => {
  const rests = (move: TextLetters["move"]) =>
    [0, 500, 1_000, 1_500, 2_000].filter((p) => lettersAtRest({ move }, p));
  expect(rests("wave")).toEqual([0, 1_000, 2_000]);
  expect(rests("rise")).toEqual([1_000, 1_500, 2_000]);
});
