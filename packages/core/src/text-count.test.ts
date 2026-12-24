import { expect, test } from "bun:test";
import { countText } from "./text-count";

test("the ends are exact and the middle is a whole step", () => {
  const count = { from: 100, to: 359 };
  expect([0, 500, 1000].map((p) => countText(count, p))).toEqual(["100", "230", "359"]);
  expect(countText({ from: -1e12, to: 1e12, decimals: 3 }, 1000)).toBe("1000000000000.000");
  expect(countText({ from: -1e12, to: 1e12, decimals: 3 }, 0)).toBe("-1000000000000.000");
});

test("decimals are always written out", () => {
  const count = { from: 0, to: 9.5, decimals: 2 };
  expect([0, 500, 1000].map((p) => countText(count, p))).toEqual(["0.00", "4.75", "9.50"]);
});

test("counting through zero never shows -0", () => {
  for (const decimals of [0, 1, 2, 3])
    for (let p = 0; p <= 1000; p++)
      expect(countText({ from: -2, to: 1, decimals }, p)).not.toMatch(/^-[0.]+$/);
  expect(countText({ from: -0.4, to: -0.4 }, 0)).toBe("0");
});

test("a countdown only falls, and an overshoot clamps to the ends", () => {
  const down = { from: 10, to: 0 };
  const values = Array.from({ length: 1001 }, (_, p) => Number(countText(down, p)));
  expect(values.every((v, i) => i === 0 || v <= values[i - 1]!)).toBe(true);
  expect(countText(down, -80)).toBe("10");
  expect(countText(down, 1080)).toBe("0");
});
