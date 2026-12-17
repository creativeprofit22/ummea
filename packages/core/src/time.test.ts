import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import {
  createFrameRate,
  framesToMicroseconds,
  framesToSeconds,
  microsecondsToFrames,
  rationalTimeToMicroseconds,
  type FrameRange,
  type FrameRate,
} from "./time";
import { frameRangeSchema, frameRateSchema, rationalTimeSchema } from "./time-schema";

// Schema output must fit the plain types.
const _rate: FrameRate = {} as z.infer<typeof frameRateSchema>;
const _time: FrameRange["in"] = {} as z.infer<typeof rationalTimeSchema>;
const _range: FrameRange = {} as z.infer<typeof frameRangeSchema>;
void [_rate, _time, _range];

const requiredRates = [
  [24, 1],
  [25, 1],
  [30, 1],
  [30_000, 1_001],
  [60_000, 1_001],
] as const;
type RoundingMode = Parameters<typeof framesToMicroseconds>[2];
const modes: RoundingMode[] = ["floor", "ceil", "nearestTiesAwayFromZero"];
const ntsc = createFrameRate(30_000, 1_001);

describe("rational time (ported from supa)", () => {
  test.each(requiredRates)(
    "one frame converts to microseconds at %i/%i",
    (numerator, denominator) => {
      const oneFrame = { value: 1, rateNumerator: numerator, rateDenominator: denominator };
      const microseconds = rationalTimeToMicroseconds(oneFrame, "nearestTiesAwayFromZero");
      expect(microseconds).toBe(
        framesToMicroseconds(1, createFrameRate(numerator, denominator), "nearestTiesAwayFromZero"),
      );
      expect(microseconds).toBeGreaterThan(0);
    },
  );

  test("reduces rates and rejects unreduced persisted rates", () => {
    expect(createFrameRate(60_000, 2_002)).toEqual({ numerator: 30_000, denominator: 1_001 });
    expect(() => frameRateSchema.parse({ numerator: 60_000, denominator: 2_002 })).toThrow(
      "reduced",
    );
    expect(() =>
      framesToMicroseconds(1, { numerator: 60_000, denominator: 2_002 }, "floor"),
    ).toThrow("reduced");
  });

  test("supports long durations without floating-point drift", () => {
    const rate = createFrameRate(60_000, 1_001);
    const eightHours = 8 * 60 * 60 * 1_000_000;
    const microseconds = framesToMicroseconds(1_726_274, rate, "floor");
    expect(microseconds).toBeGreaterThanOrEqual(eightHours);
    expect(microseconds).toBeLessThanOrEqual(eightHours + 16_684);
  });

  test("rejects unsafe integer values", () => {
    expect(() => framesToMicroseconds(Number.MAX_SAFE_INTEGER + 1, ntsc, "floor")).toThrow(
      "safe integer",
    );
    expect(() => framesToMicroseconds(Number.MAX_SAFE_INTEGER, ntsc, "floor")).toThrow(
      "safe integer range",
    );
  });
});

describe("converters", () => {
  test("NTSC frame 1 to microseconds", () => {
    expect(framesToMicroseconds(1, ntsc, "floor")).toBe(33_366);
    expect(framesToMicroseconds(1, ntsc, "ceil")).toBe(33_367);
    expect(framesToMicroseconds(1, ntsc, "nearestTiesAwayFromZero")).toBe(33_367);
  });

  test("signed deltas round toward the requested side", () => {
    expect(framesToMicroseconds(-1, ntsc, "floor")).toBe(-33_367);
    expect(framesToMicroseconds(-1, ntsc, "ceil")).toBe(-33_366);
    expect(framesToMicroseconds(-1, ntsc, "nearestTiesAwayFromZero")).toBe(-33_367);
    // 2,000,000 fps makes one frame exactly half a microsecond: ties go away from zero.
    const half = createFrameRate(2_000_000, 1);
    expect(framesToMicroseconds(-1, half, "nearestTiesAwayFromZero")).toBe(-1);
    expect(framesToMicroseconds(1, half, "nearestTiesAwayFromZero")).toBe(1);
  });

  test("seconds", () => {
    expect(framesToSeconds(24, createFrameRate(24, 1))).toBe(1);
    expect(framesToSeconds(30_000, ntsc)).toBe(1_001);
  });

  test("number fast path matches BigInt for every mode", () => {
    // Independent exact oracle: rounded frames * den * 1e6 / num in BigInt.
    const exact = (frames: number, rate: FrameRate, mode: RoundingMode) => {
      const num = BigInt(frames) * BigInt(rate.denominator) * 1_000_000n;
      const den = BigInt(rate.numerator);
      let q = num / den;
      let r = num % den;
      if (r < 0n) {
        q -= 1n;
        r += den;
      }
      const up =
        mode === "ceil" ||
        (mode === "nearestTiesAwayFromZero" && (r * 2n > den || (r * 2n === den && q >= 0n)));
      return Number(r !== 0n && up ? q + 1n : q);
    };
    let seed = 42;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let i = 0; i < 3_000; i++) {
      const rate = createFrameRate(1 + (next() % 2_000_000), 1 + (next() % 1_001));
      // Straddle the largest frame count whose product stays a safe integer (fast path edge).
      const fastLimit = Math.floor(Number.MAX_SAFE_INTEGER / (rate.denominator * 1_000_000));
      const magnitude = i % 2 === 0 ? fastLimit - 500 + (next() % 1_000) : next() % 10_000_000;
      const frames = i % 3 === 0 ? -magnitude : magnitude;
      for (const mode of modes) {
        expect(framesToMicroseconds(frames, rate, mode)).toBe(exact(frames, rate, mode));
      }
    }
  });

  test("large conversions fall back to BigInt exactly", () => {
    expect(framesToMicroseconds(9_000_000_000, ntsc, "floor")).toBe(300_300_000_000_000);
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
  test("converters reject a zero rate part instead of returning NaN", () => {
    for (const rate of [
      { numerator: 0, denominator: 1 },
      { numerator: 1, denominator: 0 },
    ]) {
      expect(() => framesToMicroseconds(1, rate, "floor")).toThrow(
        "Rate parts must be positive safe integers",
      );
    }
  });
});

describe("microsecondsToFrames", () => {
  // The hand-rolled BigInt formula tailHandleFrames used before; floor must match it exactly.
  const oldFloor = (us: number, rate: FrameRate) =>
    Number((BigInt(us) * BigInt(rate.numerator)) / (BigInt(rate.denominator) * 1_000_000n));

  test("floor matches the old BigInt formula on small, large and near-max values", () => {
    const values = [0, 1, 999_999, 1_000_000, 41_666, 41_667, 33_366, 33_367, 3_600_000_000];
    for (let i = 0; i < 200; i++) values.push(i * 16_683 + (i % 7));
    for (const big of [2 ** 40 + 3, 2 ** 50 - 1, Number.MAX_SAFE_INTEGER - 1_000_001]) {
      values.push(big);
    }
    values.push(Number.MAX_SAFE_INTEGER);
    for (const [n, d] of requiredRates) {
      const rate = createFrameRate(n, d);
      for (const us of values) {
        expect(microsecondsToFrames(us, rate, "floor")).toBe(oldFloor(us, rate));
      }
    }
  });

  test("inverts framesToMicroseconds and rounds by mode", () => {
    for (const frames of [0, 1, 29, 30, 1_798_201]) {
      const us = framesToMicroseconds(frames, ntsc, "floor");
      expect(microsecondsToFrames(us, ntsc, "ceil")).toBe(frames);
    }
    const pal = createFrameRate(25, 1);
    expect(microsecondsToFrames(60_000, pal, "floor")).toBe(1);
    expect(microsecondsToFrames(60_000, pal, "ceil")).toBe(2);
    expect(microsecondsToFrames(60_000, pal, "nearestTiesAwayFromZero")).toBe(2);
    expect(microsecondsToFrames(-60_000, pal, "floor")).toBe(-2);
  });

  test("rejects unsafe input and unreduced rates", () => {
    expect(() => microsecondsToFrames(0.5, ntsc, "floor")).toThrow("safe integer");
    expect(() => microsecondsToFrames(1, { numerator: 60, denominator: 2 }, "floor")).toThrow(
      "reduced",
    );
  });
});
