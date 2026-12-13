import { describe, expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET, resolveStylePreset, stylePresetSchema } from "./index";

describe("style preset", () => {
  test("the default is frozen in type and at runtime", () => {
    expect(() => {
      // @ts-expect-error DEFAULT_STYLE_PRESET is readonly
      DEFAULT_STYLE_PRESET.pacing.shotMinS = 2;
    }).toThrow();
  });

  test("the default parses", () => {
    expect(stylePresetSchema.parse(DEFAULT_STYLE_PRESET)).toEqual(DEFAULT_STYLE_PRESET);
    expect(resolveStylePreset()).toEqual(DEFAULT_STYLE_PRESET);
  });

  test("one field override keeps every other field", () => {
    const p = resolveStylePreset({ caption: { readingSpeedWide: 20 } });
    expect(p.caption.readingSpeedWide).toBe(20);
    expect({ ...p.caption, readingSpeedWide: 17 }).toEqual(DEFAULT_STYLE_PRESET.caption);
    expect(p.pacing).toEqual(DEFAULT_STYLE_PRESET.pacing);
    expect(p.mix).toEqual(DEFAULT_STYLE_PRESET.mix);
    expect(p.motion).toEqual(DEFAULT_STYLE_PRESET.motion);
  });

  test("creative values outside the default range are accepted", () => {
    const p = resolveStylePreset({ pacing: { shotMaxS: 30 }, motion: { holdOnTwos: true } });
    expect(p.pacing.shotMaxS).toBe(30);
    expect(p.motion.holdOnTwos).toBe(true);
  });

  test("overrides do not mutate the default", () => {
    const before = structuredClone(DEFAULT_STYLE_PRESET);
    resolveStylePreset({ mix: { integratedLufs: -14 } });
    expect(DEFAULT_STYLE_PRESET).toEqual(before);
  });

  test("broken values are rejected", () => {
    expect(() => resolveStylePreset({ pacing: { shotMinS: -1 } })).toThrow();
    expect(() => resolveStylePreset({ pacing: { shotMinS: 9 } })).toThrow(/shotMinS/);
    expect(() => resolveStylePreset({ caption: { minGapFrames: 1.5 } })).toThrow();
  });

  test("an unknown top-level group is rejected, naming the key", () => {
    const typo = { captions: { readingSpeedWide: 99 } } as unknown as Parameters<
      typeof resolveStylePreset
    >[0];
    expect(() => resolveStylePreset(typo)).toThrow(/captions/);
  });

  test("an undefined override keeps the default", () => {
    expect(
      resolveStylePreset({ caption: { readingSpeedWide: undefined } }).caption.readingSpeedWide,
    ).toBe(17);
  });
});
