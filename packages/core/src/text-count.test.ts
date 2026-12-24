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

test("without decimals, both ends show as many as they need, up to 3", () => {
  const ends = (from: number, to: number) => [0, 1000].map((p) => countText({ from, to }, p));
  expect(ends(0, 99.9)).toEqual(["0.0", "99.9"]);
  expect(ends(0, 4.5)).toEqual(["0.0", "4.5"]);
  expect(ends(0, 0.4)).toEqual(["0.0", "0.4"]);
  expect(ends(-3, 1e12)).toEqual(["-3", "1000000000000"]);
  expect(ends(0, 9.25)).toEqual(["0.00", "9.25"]);
  expect(ends(9.25, 0.5)).toEqual(["9.25", "0.50"]);
  expect(ends(0, 1.005)).toEqual(["0.000", "1.005"]);
  expect(ends(0, 3.14159)).toEqual(["0.000", "3.142"]);
});

test("explicit decimals still round", () => {
  expect(countText({ from: 0, to: 99.9, decimals: 0 }, 1000)).toBe("100");
});

test("counting through zero never shows -0", () => {
  for (const decimals of [0, 1, 2, 3])
    for (let p = 0; p <= 1000; p++)
      expect(countText({ from: -2, to: 1, decimals }, p)).not.toMatch(/^-[0.]+$/);
  expect(countText({ from: -0.4, to: -0.4, decimals: 0 }, 0)).toBe("0");
});

test("a countdown only falls, and an overshoot clamps to the ends", () => {
  const down = { from: 10, to: 0 };
  const values = Array.from({ length: 1001 }, (_, p) => Number(countText(down, p)));
  expect(values.every((v, i) => i === 0 || v <= values[i - 1]!)).toBe(true);
  expect(countText(down, -80)).toBe("10");
  expect(countText(down, 1080)).toBe("0");
});
