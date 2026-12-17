export interface FrameRate {
  readonly numerator: number;
  readonly denominator: number;
}

interface RationalTime {
  readonly value: number;
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}

type RoundingMode = "floor" | "ceil" | "nearestTiesAwayFromZero";

// Half-open: `in` is the first frame, `out` is one past the last.
export interface FrameRange {
  readonly in: RationalTime;
  readonly out: RationalTime;
}

type TimeErrorCode = "invalid_time";

class TimeError extends Error {
  readonly code: TimeErrorCode;

  constructor(code: TimeErrorCode, message: string) {
    super(message);
    this.name = "TimeError";
    this.code = code;
  }
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export const RATE_NOT_REDUCED = "Frame rate must be reduced to lowest terms";

export function isReducedRate(numerator: number, denominator: number): boolean {
  return gcd(numerator, denominator) === 1;
}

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
    throw new TimeError("invalid_time", `${label} must be a safe integer`);
  }
}

function requirePositiveRate(numerator: number, denominator: number): void {
  if (
    !Number.isSafeInteger(numerator) ||
    !Number.isSafeInteger(denominator) ||
    numerator <= 0 ||
    denominator <= 0
  ) {
    throw new TimeError("invalid_time", "Rate parts must be positive safe integers");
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
function divRound(num: number, den: number, mode: RoundingMode): number {
  let r = num % den;
  let q = (num - r) / den;
  if (r < 0) {
    q -= 1;
    r += den;
  }
  return roundQuotient(q, r, den, mode);
}

function divRoundBig(num: bigint, den: bigint, mode: RoundingMode): bigint {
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
    throw new TimeError("invalid_time", `${label} exceeds the safe integer range`);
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
  mode: RoundingMode,
  label: string,
): number {
  const num = value * mulA * mulB;
  const den = divA * divB;
  // A float product of integers is a safe integer only if it is exact.
  if (Number.isSafeInteger(num) && Number.isSafeInteger(den)) {
    return divRound(num, den, mode);
  }
  const bigNum = BigInt(value) * BigInt(mulA) * BigInt(mulB);
  const bigDen = BigInt(divA) * BigInt(divB);
  return toSafe(divRoundBig(bigNum, bigDen, mode), label);
}

export function createFrameRate(numerator: number, denominator: number): FrameRate {
  requirePositiveRate(numerator, denominator);
  const divisor = gcd(numerator, denominator);
  return Object.freeze({ numerator: numerator / divisor, denominator: denominator / divisor });
}

function requireReducedRate(rate: FrameRate): void {
  requirePositiveRate(rate.numerator, rate.denominator);
  if (!isReducedRate(rate.numerator, rate.denominator)) {
    throw new TimeError("invalid_time", RATE_NOT_REDUCED);
  }
}

function rateOf(time: RationalTime): FrameRate {
  return { numerator: time.rateNumerator, denominator: time.rateDenominator };
}

// The converter set: frames <-> microseconds <-> seconds. Signed inputs are allowed (deltas).

export function framesToMicroseconds(frames: number, rate: FrameRate, mode: RoundingMode): number {
  requireReducedRate(rate);
  requireSafeInteger(frames, "Frames");
  return scale(frames, rate.denominator, 1_000_000, rate.numerator, 1, mode, "Microsecond value");
}

export function microsecondsToFrames(us: number, rate: FrameRate, mode: RoundingMode): number {
  requireReducedRate(rate);
  requireSafeInteger(us, "Microseconds");
  return scale(us, rate.numerator, 1, rate.denominator, 1_000_000, mode, "Frame value");
}

// Sequence frames to microseconds; video, audio and stretch must share this rounding.
export const sequenceUs = (rate: FrameRate) => (frames: number) =>
  framesToMicroseconds(frames, rate, "nearestTiesAwayFromZero");

export function framesToSeconds(frames: number, rate: FrameRate): number {
  return (frames * rate.denominator) / rate.numerator;
}

export function rationalTimeToMicroseconds(time: RationalTime, mode: RoundingMode): number {
  return framesToMicroseconds(time.value, rateOf(time), mode);
}
