export interface FrameRate {
  readonly numerator: number;
  readonly denominator: number;
}

export interface RationalTime {
  readonly value: number;
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}

export type RoundingMode = "floor" | "ceil" | "nearestTiesAwayFromZero";
export type RescaleMode = RoundingMode | "exact";

// Half-open: `in` is the first frame, `out` is one past the last.
export interface FrameRange {
  readonly in: RationalTime;
  readonly out: RationalTime;
}

export type TimeErrorCode = "invalid_time" | "mixed_rate" | "invalid_range";

export class TimeError extends Error {
  readonly code: TimeErrorCode;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(code: TimeErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "TimeError";
    this.code = code;
    this.details = details;
  }
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export function gcd(left: number, right: number): number {
  let a = Math.abs(left);
  let b = Math.abs(right);
  while (b !== 0) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a;
}

function requireSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new TimeError("invalid_time", `${label} must be a safe integer`, { value });
  }
}

function requirePositiveRate(numerator: number, denominator: number): void {
  if (
    !Number.isSafeInteger(numerator) ||
    !Number.isSafeInteger(denominator) ||
    numerator <= 0 ||
    denominator <= 0
  ) {
    throw new TimeError("invalid_time", "Rate parts must be positive safe integers", {
      numerator,
      denominator,
    });
  }
}

function roundQuotient(q: number, r: number, den: number, mode: RoundingMode): number {
  if (r === 0 || mode === "floor") return q;
  if (mode === "ceil") return q + 1;
  const twice = r * 2;
  if (twice > den) return q + 1;
  if (twice < den) return q;
  // Exact tie at q + 0.5: away from zero.
  return q >= 0 ? q + 1 : q;
}

function roundQuotientBig(q: bigint, r: bigint, den: bigint, mode: RoundingMode): bigint {
  if (r === 0n || mode === "floor") return q;
  if (mode === "ceil") return q + 1n;
  const twice = r * 2n;
  if (twice > den) return q + 1n;
  if (twice < den) return q;
  return q >= 0n ? q + 1n : q;
}

// Rounded `num / den` for safe-integer `num` and positive safe-integer `den`; exact for negatives.
export function divRound(num: number, den: number, mode: RoundingMode): number {
  let r = num % den;
  let q = (num - r) / den;
  if (r < 0) {
    q -= 1;
    r += den;
  }
  return roundQuotient(q, r, den, mode);
}

export function divRoundBig(num: bigint, den: bigint, mode: RoundingMode): bigint {
  let r = num % den;
  let q = num / den;
  if (r < 0n) {
    q -= 1n;
    r += den;
  }
  return roundQuotientBig(q, r, den, mode);
}

function toSafe(value: bigint, label: string): number {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    throw new TimeError("invalid_time", `${label} exceeds the safe integer range`, {
      value: value.toString(),
    });
  }
  return Number(value);
}

// value * mulA * mulB / (divA * divB), all integers, divisors positive.
function scale(
  value: number,
  mulA: number,
  mulB: number,
  divA: number,
  divB: number,
  mode: RescaleMode,
  label: string,
): number {
  const num = value * mulA * mulB;
  const den = divA * divB;
  // A float product of integers is a safe integer only if it is exact.
  if (Number.isSafeInteger(num) && Number.isSafeInteger(den)) {
    if (mode === "exact") {
      if (num % den !== 0) throw notExact(label);
      return num / den;
    }
    return divRound(num, den, mode);
  }
  const bigNum = BigInt(value) * BigInt(mulA) * BigInt(mulB);
  const bigDen = BigInt(divA) * BigInt(divB);
  if (mode === "exact") {
    if (bigNum % bigDen !== 0n) throw notExact(label);
    return toSafe(bigNum / bigDen, label);
  }
  return toSafe(divRoundBig(bigNum, bigDen, mode), label);
}

function notExact(label: string): TimeError {
  return new TimeError("invalid_time", `${label} cannot be represented exactly at the target rate`);
}

export function createFrameRate(numerator: number, denominator: number): FrameRate {
  requirePositiveRate(numerator, denominator);
  const divisor = gcd(numerator, denominator);
  return Object.freeze({ numerator: numerator / divisor, denominator: denominator / divisor });
}

function requireReducedRate(rate: FrameRate): void {
  requirePositiveRate(rate.numerator, rate.denominator);
  if (gcd(rate.numerator, rate.denominator) !== 1) {
    throw new TimeError("invalid_time", "Rate must be reduced", { ...rate });
  }
}

export function createRationalTime(value: number, rate: FrameRate): RationalTime {
  requireReducedRate(rate);
  requireSafeInteger(value, "Frame value");
  if (value < 0) {
    throw new TimeError("invalid_time", "Frame value must be non-negative", { value });
  }
  return Object.freeze({
    value,
    rateNumerator: rate.numerator,
    rateDenominator: rate.denominator,
  });
}

export function rateOf(time: RationalTime): FrameRate {
  return { numerator: time.rateNumerator, denominator: time.rateDenominator };
}

export function ratesEqual(left: FrameRate, right: FrameRate): boolean {
  return left.numerator === right.numerator && left.denominator === right.denominator;
}

export function assertSameRate(left: RationalTime, right: RationalTime): void {
  if (
    left.rateNumerator !== right.rateNumerator ||
    left.rateDenominator !== right.rateDenominator
  ) {
    throw new TimeError("mixed_rate", "Explicit conversion is required for mixed rates", {
      leftRate: rateOf(left),
      rightRate: rateOf(right),
    });
  }
}

export function compareRationalTimes(left: RationalTime, right: RationalTime): -1 | 0 | 1 {
  assertSameRate(left, right);
  return left.value < right.value ? -1 : left.value > right.value ? 1 : 0;
}

export function rescaleRationalTime(
  time: RationalTime,
  targetRate: FrameRate,
  mode: RescaleMode,
): RationalTime {
  requireReducedRate(targetRate);
  const value = scale(
    time.value,
    time.rateDenominator,
    targetRate.numerator,
    time.rateNumerator,
    targetRate.denominator,
    mode,
    "Converted frame value",
  );
  return Object.freeze({
    value,
    rateNumerator: targetRate.numerator,
    rateDenominator: targetRate.denominator,
  });
}

export function validateFrameRange(range: FrameRange): Readonly<FrameRange> {
  assertSameRate(range.in, range.out);
  if (range.out.value <= range.in.value) {
    throw new TimeError(
      "invalid_range",
      "Frame ranges are half-open and must contain at least one frame",
      { in: range.in.value, out: range.out.value },
    );
  }
  return Object.freeze({ in: range.in, out: range.out });
}

export function frameRangeDuration(range: FrameRange): RationalTime {
  const valid = validateFrameRange(range);
  return Object.freeze({
    value: valid.out.value - valid.in.value,
    rateNumerator: valid.in.rateNumerator,
    rateDenominator: valid.in.rateDenominator,
  });
}

// The converter set: frames <-> microseconds <-> seconds. Signed inputs are allowed (deltas).

export function framesToMicroseconds(frames: number, rate: FrameRate, mode: RoundingMode): number {
  requireReducedRate(rate);
  requireSafeInteger(frames, "Frames");
  return scale(frames, rate.denominator, 1_000_000, rate.numerator, 1, mode, "Microsecond value");
}

export function microsecondsToFrames(
  microseconds: number,
  rate: FrameRate,
  mode: RoundingMode,
): number {
  requireReducedRate(rate);
  requireSafeInteger(microseconds, "Microseconds");
  return scale(microseconds, rate.numerator, 1, rate.denominator, 1_000_000, mode, "Frame value");
}

// Exact-as-float frame length, for display and estimates only.
export function frameDurationMicroseconds(rate: FrameRate): number {
  return (1_000_000 * rate.denominator) / rate.numerator;
}

export function microsecondsToSeconds(microseconds: number): number {
  return microseconds / 1_000_000;
}

export function framesToSeconds(frames: number, rate: FrameRate): number {
  return (frames * rate.denominator) / rate.numerator;
}

export function rationalTimeToMicroseconds(time: RationalTime, mode: RoundingMode): number {
  return framesToMicroseconds(time.value, rateOf(time), mode);
}

// Frames needed to cover a duration; a partial final frame counts.
export function microsecondsToSourceFrames(
  durationMicroseconds: number,
  rate: FrameRate,
): RationalTime {
  requireSafeInteger(durationMicroseconds, "Duration");
  if (durationMicroseconds < 0) {
    throw new TimeError("invalid_time", "Duration must be non-negative", {
      value: durationMicroseconds,
    });
  }
  return createRationalTime(microsecondsToFrames(durationMicroseconds, rate, "ceil"), rate);
}
