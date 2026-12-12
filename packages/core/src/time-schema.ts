import { z } from "zod";
import { gcd } from "./time";

const positiveInt = z.int().positive();
const nonNegativeInt = z.int().nonnegative();

export const frameRateSchema = z
  .object({ numerator: positiveInt, denominator: positiveInt })
  .strict()
  .refine((rate) => gcd(rate.numerator, rate.denominator) === 1, {
    message: "Frame rate must be reduced",
  });

export const rationalTimeSchema = z
  .object({ value: nonNegativeInt, rateNumerator: positiveInt, rateDenominator: positiveInt })
  .strict()
  .refine((time) => gcd(time.rateNumerator, time.rateDenominator) === 1, {
    message: "Rational time rate must be reduced",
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
