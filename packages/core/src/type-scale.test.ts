import { expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET } from "./index";
import { typeSize } from "./type-scale";

// docs/research/look.md "Type scale defaults": [step, vertical px, wide px].
const TABLE: [number, number, number][] = [
  [-1, 29, 22],
  [0, 43, 32],
  [1, 65, 49],
  [2, 97, 73],
  [3, 146, 109],
  [4, 219, 164],
];

test("typeSize matches the look.md table on 1080x1920 and 1920x1080", () => {
  for (const [step, vertical, wide] of TABLE) {
    expect(Math.round(typeSize(step, DEFAULT_STYLE_PRESET.type, 1080, 1920))).toBe(vertical);
    expect(Math.round(typeSize(step, DEFAULT_STYLE_PRESET.type, 1920, 1080))).toBe(wide);
  }
});

test("a square frame uses the wide base", () => {
  expect(typeSize(0, DEFAULT_STYLE_PRESET.type, 1000, 1000)).toBeCloseTo(30);
});
