import { z } from "zod";
import { isReducedRate, RATE_NOT_REDUCED } from "./time";

export const positiveInt = z.int().positive();
export const nonNegativeInt = z.int().nonnegative();

export const frameRateSchema = z
  .object({ numerator: positiveInt, denominator: positiveInt })
  .strict()
  .refine((rate) => isReducedRate(rate.numerator, rate.denominator), {
    message: RATE_NOT_REDUCED,
  });

export const rationalTimeSchema = z
  .object({ value: nonNegativeInt, rateNumerator: positiveInt, rateDenominator: positiveInt })
  .strict()
  .refine((time) => isReducedRate(time.rateNumerator, time.rateDenominator), {
    message: RATE_NOT_REDUCED,
  });

export const frameRangeSchema = z
  .object({ in: rationalTimeSchema, out: rationalTimeSchema })
  .strict()
  .refine(
    (range) =>
      range.in.rateNumerator === range.out.rateNumerator &&
      range.in.rateDenominator === range.out.rateDenominator,
    { message: "Frame range ends must share one rate" },
  )
  .refine((range) => range.out.value > range.in.value, {
    message: "Frame ranges are half-open and must contain at least one frame",
  });
