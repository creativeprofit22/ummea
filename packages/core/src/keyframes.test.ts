import { expect, test } from "bun:test";
import { IDENTITY_TRANSFORM, sampleKeyframes, transformAt, type Keyframe } from "./index";

const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const fade = (easing?: string): Keyframe[] => [
  { property: "opacityPermille", frame: 10, value: 0, ...(easing ? { easing } : {}) },
  { property: "opacityPermille", frame: 20, value: 1_000 },
];

test("eases between two keys with the left key's easing", () => {
  expect(sampleKeyframes(fade("linear"), "opacityPermille", 15)).toBe(500);
  expect(sampleKeyframes(fade("linear"), "opacityPermille", 12)).toBeCloseTo(200, 9);
  // easeInOut is symmetric: midpoint is half, a quarter in is below linear.
  expect(sampleKeyframes(fade(), "opacityPermille", 15)).toBeCloseTo(500, 6);
  expect(sampleKeyframes(fade(), "opacityPermille", 12)!).toBeLessThan(200);
});

test("holds before the first key and after the last", () => {
  expect(sampleKeyframes(fade(), "opacityPermille", 0)).toBe(0);
  expect(sampleKeyframes(fade(), "opacityPermille", 10)).toBe(0);
  expect(sampleKeyframes(fade(), "opacityPermille", 20)).toBe(1_000);
  expect(sampleKeyframes(fade(), "opacityPermille", 500)).toBe(1_000);
});

test("a single key is constant and an unkeyed property is undefined", () => {
  const one: Keyframe[] = [{ property: "rotationMilliDegrees", frame: 5, value: 45_000 }];
  for (const f of [0, 5, 99]) expect(sampleKeyframes(one, "rotationMilliDegrees", f)).toBe(45_000);
  expect(sampleKeyframes(one, "opacityPermille", 5)).toBeUndefined();
});

test("transformAt overrides keyed properties on the base, offset from the item start", () => {
  const base = { ...IDENTITY_TRANSFORM, positionXPermille: 100, scaleXPermille: 2_000 };
  const item = { range: { in: t(30) }, transform: base, keyframes: fade("linear") };
  expect(transformAt(item, 45)).toEqual({ ...base, opacityPermille: 500 });
  expect(transformAt({ ...item, keyframes: undefined }, 45)).toBe(base);
});

test("a caption has no transform, so its keys compose on identity", () => {
  const caption = { range: { in: t(0) }, keyframes: fade("linear") };
  expect(transformAt(caption, 15)).toEqual({ ...IDENTITY_TRANSFORM, opacityPermille: 500 });
  expect(transformAt({ range: { in: t(0) } }, 15)).toEqual(IDENTITY_TRANSFORM);
});
