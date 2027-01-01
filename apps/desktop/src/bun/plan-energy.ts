// How a draft's activity (cuts, loudness, movement) rises and falls between the parts of its sequence's plan,
// beside the planned energy. After diffusion-studio-2's emotion_edit.py: only directions are compared, as advice.
import type { SequencePlan } from "@ummea/core";
import type { Loudness, Motion } from "./analyse";

// A short-term reading covers the 3 s before it, so it stands for the middle of them.
const WINDOW_S = 3;
const QUIET_LUFS = -40;
// Smaller ranges across the parts than these aren't stretched into a rise.
const MIN_RANGE = { cuts: 0.5, loudness: 6, motion: 3 };
const PLAN_STEP = 0.2;
const ACTIVITY_STEP = 0.1;

export type DraftReadings = {
  // Frames per second and end frame of the draft.
  rate: number;
  endFrame: number;
  // Shot edges in seconds; null when they couldn't be read.
  cutsS: number[] | null;
  loudness: Loudness["shortTerm"] | "no sound" | null;
  motion: Motion | null;
};

type Point = { t: number; value: number };
type Span = { startS: number; endS: number };
type Kind = keyof typeof MIN_RANGE;
type Reading = Record<Kind, number | null>;

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

// Mean of the points inside the span, else the one nearest its middle.
function spanMean(points: Point[], { startS, endS }: Span): number | null {
  if (points.length === 0) return null;
  const inside = points.filter((p) => p.t >= startS && p.t < endS);
  if (inside.length) return mean(inside.map((p) => p.value));
  const gap = (p: Point) => Math.abs(p.t - (startS + endS) / 2);
  return points.reduce((best, p) => (gap(p) < gap(best) ? p : best)).value;
}

const direction = (delta: number, step: number) =>
  Math.abs(delta) < step - 1e-9 ? "stays level" : delta > 0 ? "rises" : "falls";

// Each reading scaled to its own range across the parts, then averaged; null when nothing could be read.
function activity(readings: Reading[]): (number | null)[] {
  const scales = (Object.keys(MIN_RANGE) as Kind[]).flatMap((kind) => {
    const values = readings.map((r) => r[kind]).filter((v) => v !== null);
    if (values.length === 0) return [];
    const low = Math.min(...values);
    return [{ kind, low, range: Math.max(Math.max(...values) - low, MIN_RANGE[kind]) }];
  });
  return readings.map((r) => {
    const scaled = scales.flatMap(({ kind, low, range }) => {
      const value = r[kind];
      return value === null ? [] : [(value - low) / range];
    });
    return scaled.length ? mean(scaled) : null;
  });
}

// `unheard` says why there is no loudness, when there is none.
function readingText(r: Reading, unheard: string): string {
  const { cuts, loudness, motion } = r;
  const heard =
    loudness === null ? unheard : loudness <= QUIET_LUFS ? "silent" : `${loudness.toFixed(1)} LUFS`;
  return [
    cuts === null ? "cuts not read" : `${cuts.toFixed(2)} cuts/s`,
    heard,
    motion === null ? "movement not read" : `movement ${motion.toFixed(1)}`,
  ].join(", ");
}

export function planEnergy(parts: SequencePlan["parts"], draft: DraftReadings) {
  const { rate, endFrame, cutsS, motion } = draft;
  // Readings that were taken but never filled a window mean a short draft, not a failed pass.
  const unheard =
    draft.loudness === "no sound"
      ? "no sound"
      : draft.loudness === null
        ? "loudness not read"
        : "too short for loudness";
  const loudPoints = (Array.isArray(draft.loudness) ? draft.loudness : [])
    // The window isn't full before this, and reads as silence.
    .filter(({ t }) => t >= WINDOW_S)
    .map(({ t, lufs }) => ({
      t: t - WINDOW_S / 2,
      value: Math.max(lufs ?? QUIET_LUFS, QUIET_LUFS),
    }));
  const motionPoints = (motion?.steps ?? []).flatMap((value, i) =>
    value === null ? [] : [{ t: (i + 0.5) / motion!.rate, value }],
  );
  const cutFrames = cutsS?.map((t) => Math.round(t * rate));

  const measured = parts.filter((p) => p.startFrame < endFrame);
  const readings = measured.map((part): Reading => {
    const end = Math.min(part.endFrame, endFrame);
    const span = { startS: part.startFrame / rate, endS: end / rate };
    // A cut can be timed a frame early, so one just before the part is the part's own first cut.
    const own = cutFrames?.filter((f) => f >= part.startFrame - 1 && f < end - 1);
    return {
      cuts: own ? own.length / (span.endS - span.startS) : null,
      loudness: spanMean(loudPoints, span),
      motion: spanMean(motionPoints, span),
    };
  });
  const levels = activity(readings);

  const lines = parts.map((part, i) => {
    const head = `f${part.startFrame}-${part.endFrame}: plan ${part.energy.toFixed(2)}`;
    const reading = readings[i];
    if (!reading) return `${head}; after the draft's end, not measured`;
    const text = readingText(reading, unheard);
    const level = levels[i]!;
    if (level === null) return `${head}; ${text}, nothing to compare`;
    if (measured.length === 1) return `${head}; ${text}, only one part, nothing to compare`;
    if (i === 0) return `${head}; ${text}`;
    const planned = direction(part.energy - parts[i - 1]!.energy, PLAN_STEP);
    const actual = direction(level - levels[i - 1]!, ACTIVITY_STEP);
    const differs = planned === actual ? "" : " (differs)";
    return `${head}, ${planned}; ${text}, activity ${actual}${differs}`;
  });
  return {
    about:
      "Measures activity (cuts, loudness, movement), not feeling. Only rises and falls between parts are compared. Advice only.",
    parts: lines,
  };
}
