import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import {
  compareRationalTimes,
  createFrameRate,
  createRationalTime,
  divRound,
  divRoundBig,
  frameDurationMicroseconds,
  frameRangeDuration,
  framesToMicroseconds,
  framesToSeconds,
  microsecondsToFrames,
  microsecondsToSeconds,
  microsecondsToSourceFrames,
  rationalTimeToMicroseconds,
  rescaleRationalTime,
  TimeError,
  validateFrameRange,
  type FrameRange,
  type FrameRate,
  type RationalTime,
  type RoundingMode,
} from "./time";
import { frameRangeSchema, frameRateSchema, rationalTimeSchema } from "./time-schema";

// Schema output must fit the plain types.
const _rate: FrameRate = {} as z.infer<typeof frameRateSchema>;
const _time: RationalTime = {} as z.infer<typeof rationalTimeSchema>;
const _range: FrameRange = {} as z.infer<typeof frameRangeSchema>;
void [_rate, _time, _range];

const requiredRates = [
  [24, 1],
  [25, 1],
  [30, 1],
  [30_000, 1_001],
  [60_000, 1_001],
] as const;
const modes: RoundingMode[] = ["floor", "ceil", "nearestTiesAwayFromZero"];
const ntsc = createFrameRate(30_000, 1_001);

describe("rational time (ported from supa)", () => {
  test.each(requiredRates)("round-trips one frame at %i/%i", (numerator, denominator) => {
    const rate = createFrameRate(numerator, denominator);
    const oneFrame = createRationalTime(1, rate);
    const microseconds = rationalTimeToMicroseconds(oneFrame, "nearestTiesAwayFromZero");
    expect(microsecondsToSourceFrames(microseconds, rate).value).toBeGreaterThanOrEqual(1);
    expect(frameRangeDuration({ in: createRationalTime(0, rate), out: oneFrame })).toEqual(
      oneFrame,
    );
  });

  test("reduces rates and rejects unreduced persisted rates", () => {
    expect(createFrameRate(60_000, 2_002)).toEqual({ numerator: 30_000, denominator: 1_001 });
    expect(() => frameRateSchema.parse({ numerator: 60_000, denominator: 2_002 })).toThrow(
      "reduced",
    );
    expect(() => createRationalTime(1, { numerator: 60_000, denominator: 2_002 })).toThrow(
      "reduced",
    );
  });

  test("keeps a partial final source frame addressable", () => {
    expect(microsecondsToSourceFrames(33_334, createFrameRate(30, 1)).value).toBe(2);
  });

  test("uses explicit floor, ceil, ties-away, and exact rescaling", () => {
    const source = createRationalTime(1, createFrameRate(2, 1));
    const target = createFrameRate(1, 1);
    expect(rescaleRationalTime(source, target, "floor").value).toBe(0);
    expect(rescaleRationalTime(source, target, "ceil").value).toBe(1);
    expect(rescaleRationalTime(source, target, "nearestTiesAwayFromZero").value).toBe(1);
    expect(
      rescaleRationalTime(createRationalTime(2, createFrameRate(2, 1)), target, "exact").value,
    ).toBe(1);
    expect(() => rescaleRationalTime(source, target, "exact")).toThrow(
      "cannot be represented exactly",
    );
  });

  test("rejects mixed-rate comparisons and sub-frame ranges", () => {
    const at24 = createRationalTime(1, createFrameRate(24, 1));
    const at25 = createRationalTime(1, createFrameRate(25, 1));
    expect(() => compareRationalTimes(at24, at25)).toThrowError(TimeError);
    expect(() => validateFrameRange({ in: at24, out: at24 })).toThrow("at least one frame");
  });

  test("supports long durations without floating-point drift", () => {
    const rate = createFrameRate(60_000, 1_001);
    const eightHours = microsecondsToSourceFrames(8 * 60 * 60 * 1_000_000, rate);
    expect(eightHours.value).toBe(1_726_274);
    expect(rationalTimeToMicroseconds(eightHours, "floor")).toBeLessThanOrEqual(
      8 * 60 * 60 * 1_000_000 + 16_684,
    );
  });

  test("rejects unsafe integer values", () => {
    expect(() => createRationalTime(Number.MAX_SAFE_INTEGER + 1, createFrameRate(24, 1))).toThrow();
    expect(() => microsecondsToSourceFrames(-1, createFrameRate(24, 1))).toThrow();
    expect(() => framesToMicroseconds(Number.MAX_SAFE_INTEGER, ntsc, "floor")).toThrow(
      "safe integer range",
    );
  });
});

describe("converters", () => {
  test("NTSC frame 1 to microseconds and back", () => {
    expect(framesToMicroseconds(1, ntsc, "floor")).toBe(33_366);
    expect(framesToMicroseconds(1, ntsc, "ceil")).toBe(33_367);
    expect(framesToMicroseconds(1, ntsc, "nearestTiesAwayFromZero")).toBe(33_367);
    expect(microsecondsToFrames(33_366, ntsc, "floor")).toBe(0);
    expect(microsecondsToFrames(33_367, ntsc, "floor")).toBe(1);
    expect(microsecondsToFrames(33_366, ntsc, "nearestTiesAwayFromZero")).toBe(1);
    expect(frameDurationMicroseconds(ntsc)).toBeCloseTo(33_366.666, 2);
  });

  test("signed deltas round toward the requested side", () => {
    expect(framesToMicroseconds(-1, ntsc, "floor")).toBe(-33_367);
    expect(framesToMicroseconds(-1, ntsc, "ceil")).toBe(-33_366);
    expect(framesToMicroseconds(-1, ntsc, "nearestTiesAwayFromZero")).toBe(-33_367);
    expect(divRound(-1, 2, "nearestTiesAwayFromZero")).toBe(-1);
    expect(divRound(1, 2, "nearestTiesAwayFromZero")).toBe(1);
  });

  test("half-open ranges count out minus in", () => {
    const rate = createFrameRate(24, 1);
    const range = { in: createRationalTime(10, rate), out: createRationalTime(34, rate) };
    expect(frameRangeDuration(range).value).toBe(24);
    expect(framesToSeconds(frameRangeDuration(range).value, rate)).toBe(1);
  });

  test("seconds", () => {
    expect(microsecondsToSeconds(1_500_000)).toBe(1.5);
    expect(framesToSeconds(30_000, ntsc)).toBe(1_001);
  });

  test("number fast path matches BigInt for every mode", () => {
    let seed = 42;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    const big = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < 3_000; i++) {
      const near = i % 2 === 0;
      const magnitude = near ? big - (next() % 1_000_000) : next() % 10_000_000;
      const num = i % 3 === 0 ? -magnitude : magnitude;
      const den = near ? 1 + (next() % 2_000_000_000) : 1 + (next() % 5_000);
      for (const mode of modes) {
        expect(divRound(num, den, mode)).toBe(Number(divRoundBig(BigInt(num), BigInt(den), mode)));
      }
    }
  });

  test("large rescale falls back to BigInt exactly", () => {
    const time = createRationalTime(Number.MAX_SAFE_INTEGER - 1, ntsc);
    expect(rescaleRationalTime(time, ntsc, "exact").value).toBe(Number.MAX_SAFE_INTEGER - 1);
  });
});

describe("schemas", () => {
  const time = { value: 5, rateNumerator: 30_000, rateDenominator: 1_001 };

  test("accept valid input", () => {
    expect(frameRateSchema.parse({ numerator: 24, denominator: 1 })).toEqual({
      numerator: 24,
      denominator: 1,
    });
    expect(rationalTimeSchema.parse(time)).toEqual(time);
    expect(frameRangeSchema.parse({ in: time, out: { ...time, value: 6 } }).out.value).toBe(6);
  });

  test("reject bad input", () => {
    expect(rationalTimeSchema.safeParse({ ...time, value: -1 }).success).toBe(false);
    expect(
      rationalTimeSchema.safeParse({ ...time, rateNumerator: 60_000, rateDenominator: 2_002 })
        .success,
    ).toBe(false);
    expect(rationalTimeSchema.safeParse({ ...time, extra: 1 }).success).toBe(false);
    expect(frameRateSchema.safeParse({ numerator: 1.5, denominator: 1 }).success).toBe(false);
    expect(frameRangeSchema.safeParse({ in: time, out: time }).success).toBe(false);
    expect(
      frameRangeSchema.safeParse({
        in: time,
        out: { value: 6, rateNumerator: 24, rateDenominator: 1 },
      }).success,
    ).toBe(false);
  });
});

describe("rate checks on conversions", () => {
  test("rescale rejects an unreduced target rate", () => {
    const time = createRationalTime(30, ntsc);
    expect(() =>
      rescaleRationalTime(time, { numerator: 60_000, denominator: 2_002 }, "floor"),
    ).toThrow(TimeError);
    expect(() =>
      rescaleRationalTime(time, { numerator: 60_000, denominator: 2_002 }, "floor"),
    ).toThrow("reduced");
  });

  test("converters reject a zero rate part instead of returning NaN", () => {
    for (const rate of [
      { numerator: 0, denominator: 1 },
      { numerator: 1, denominator: 0 },
    ]) {
      expect(() => framesToMicroseconds(1, rate, "floor")).toThrow(TimeError);
      expect(() => microsecondsToFrames(1, rate, "floor")).toThrow(TimeError);
    }
  });
});
