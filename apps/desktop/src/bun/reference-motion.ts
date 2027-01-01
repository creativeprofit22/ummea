// Reference timing maths on the small sampled frames: cuts and shot lengths, motion energy,
// gradual scene changes and animation beats.
import { lightness, round } from "./reference-colour";

// Cuts closer than this are one flash or fade, not two shots (docs/research/look.md).
const MIN_CUT_GAP_S = 0.2;
export const FRAME_SIDE = 64;
export const FRAME_BYTES = FRAME_SIDE * FRAME_SIDE * 3;
// ummea defaults for mean |ΔL*| between sampled frames: taste, not standards; overridable later.
const CALM_MAX = 3;
const HIGH_MIN = 12;
// Gradual scene changes (wipes, slides, dissolves), ideas from rea-video find_gradual (LOOK-11):
// window lengths tried, how still the picture must be outside a window (share of the change across it),
// share of grid blocks that must change, and grey-level floors for "changed".
const GRADUAL_S = [0.35, 0.6, 1.0, 1.5];
const PLATEAU = 0.3;
const MIN_CHANGED = 0.5;
const MIN_END_DIFF = 10;
const MIN_BLOCK_DIFF = 10;
// Busy pictures (collages, lightning) are never steady outside a window: there a change counts when it is this
// many times the same-length change just before and after it (a slow zoom changes about as much), over this block share (LOOK-21).
const PEAK_RATIO = 1.5;
const MIN_CHANGED_BUSY = 0.75;
const GRID = 8;
const CELLS = GRID * GRID;
// Best of small shifts, so ordinary motion between the window ends doesn't read as a change.
const SHIFT = 2;
const SHIFTS = [
  [0, 0],
  [SHIFT, 0],
  [-SHIFT, 0],
  [0, SHIFT],
  [0, -SHIFT],
] as const;
const INNER = FRAME_SIDE - 2 * SHIFT;
// Animation beats inside shots (LOOK-14): a finer grey block grid so thin strokes register, grey-level
// steps that count as still or moving, how long a block must hold still, how many blocks must start at
// once, the not-still share before (already busy) and at the onset (whole-frame zoom or pan) that rule a
// beat out, and the gaps around cuts and between beats.
const BEAT_GRID = 16;
const BEAT_CELLS = BEAT_GRID * BEAT_GRID;
const BEAT_STILL = 1;
const BEAT_MOVE = 3;
const BEAT_HOLD_S = 0.5;
const BEAT_MIN_BLOCKS = 16;
const BEAT_MAX_BUSY = 0.25;
const BEAT_MAX_AREA = 0.6;
const BEAT_CUT_PAD_S = 0.75;
const BEAT_MERGE_S = 0.5;
// In a shot that is already busy (a moving collage), a beat is a burst: mean block change at least this, and
const BEAT_SPIKE_MIN = 20;
// at least this many times the step before it.
const BEAT_SPIKE_RATIO = 2;
// A frame pair crosses a cut only when the cut lies inside it, give or take one source frame.
const CUT_MARGIN_S = 0.05;

export type Energy = { level: "calm" | "medium" | "high"; meanDiff: number };
export type ShotStats = { p10: number; median: number; p90: number };

// pts_time of each frame metadata=print reports (pattern after capcut-cli src/scenes.ts, MIT).
export function parseMetadataCuts(stderr: string): number[] {
  const out: number[] = [];
  for (const line of stderr.split(/\r?\n/)) {
    const m = line.match(/\[Parsed_metadata[^\]]*\].*?pts_time:\s*(-?[\d.]+)/);
    if (m) out.push(Number(m[1]));
  }
  return out;
}

export function mergeCuts(cuts: number[], durationS: number): number[] {
  const out: number[] = [];
  for (const t of [...cuts].sort((a, b) => a - b)) {
    const last = out.at(-1) ?? 0;
    if (t - last >= MIN_CUT_GAP_S && durationS - t >= MIN_CUT_GAP_S) out.push(round(t, 3));
  }
  return out;
}

export function shotLengths(cuts: number[], durationS: number): number[] {
  const edges = [0, ...cuts, durationS];
  return edges.slice(1).map((t, i) => round(t - edges[i]!, 3));
}

const percentile = (sorted: number[], p: number) => {
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
};

export function shotStats(shots: number[]): ShotStats {
  if (shots.length === 0) return { p10: 0, median: 0, p90: 0 };
  const sorted = [...shots].sort((a, b) => a - b);
  return {
    p10: round(percentile(sorted, 0.1), 3),
    median: round(percentile(sorted, 0.5), 3),
    p90: round(percentile(sorted, 0.9), 3),
  };
}

// Does a cut fall between sampled times t0 and t1 (give or take one source frame)?
const crossesCut = (cuts: number[], t0: number, t1: number) =>
  cuts.some((c) => c > t0 - CUT_MARGIN_S && c <= t1 + CUT_MARGIN_S);

// Mean |ΔL*| of each pair of neighbouring frames; null across a cut, where it measures the edit, not motion.
export function motionSteps(rgb: Uint8Array, rate: number, cuts: number[]): (number | null)[] {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const px = FRAME_SIDE * FRAME_SIDE;
  let prev = new Float32Array(px);
  let cur = new Float32Array(px);
  const steps: (number | null)[] = [];
  for (let f = 0; f < frames; f++) {
    const base = f * FRAME_BYTES;
    for (let p = 0; p < px; p++)
      cur[p] = lightness(rgb[base + p * 3]!, rgb[base + p * 3 + 1]!, rgb[base + p * 3 + 2]!);
    if (f > 0 && crossesCut(cuts, (f - 1) / rate, f / rate)) steps.push(null);
    else if (f > 0) {
      let sum = 0;
      for (let p = 0; p < px; p++) sum += Math.abs(cur[p]! - prev[p]!);
      steps.push(sum / px);
    }
    [prev, cur] = [cur, prev];
  }
  return steps;
}

// Steps averaged per shot then over shots, so one long slow card can't outweigh many fast shots.
export function motionEnergy(rgb: Uint8Array, rate: number, cuts: number[]): Energy {
  const shots = new Map<number, { total: number; pairs: number }>();
  for (const [i, step] of motionSteps(rgb, rate, cuts).entries()) {
    if (step === null) continue;
    const shot = cuts.filter((c) => c <= i / rate).length;
    const acc = shots.get(shot) ?? { total: 0, pairs: 0 };
    acc.total += step;
    acc.pairs++;
    shots.set(shot, acc);
  }
  let total = 0;
  for (const { total: t, pairs } of shots.values()) total += t / pairs;
  const meanDiff = round(shots.size ? total / shots.size : 0, 2);
  const level = meanDiff < CALM_MAX ? "calm" : meanDiff > HIGH_MIN ? "high" : "medium";
  return { level, meanDiff };
}

const INNER_CELL = Int32Array.from({ length: FRAME_SIDE }, (_, x) =>
  Math.min(GRID - 1, Math.max(0, Math.floor(((x - SHIFT) * GRID) / INNER))),
);
const INNER_COUNT = (() => {
  const n = new Float64Array(CELLS);
  for (let y = SHIFT; y < FRAME_SIDE - SHIFT; y++)
    for (let x = SHIFT; x < FRAME_SIDE - SHIFT; x++) n[INNER_CELL[y]! * GRID + INNER_CELL[x]!]!++;
  return n;
})();

// Share of grid blocks whose mean |Δgrey| between frames a and b stays high at every small shift.
function blockDiff(grey: Uint8Array, a: number, b: number): number {
  const px = FRAME_SIDE * FRAME_SIDE;
  const best = new Float64Array(CELLS).fill(Infinity);
  const sums = new Float64Array(CELLS);
  for (const [dx, dy] of SHIFTS) {
    sums.fill(0);
    for (let y = SHIFT; y < FRAME_SIDE - SHIFT; y++) {
      const rowA = a * px + y * FRAME_SIDE;
      const rowB = b * px + (y + dy) * FRAME_SIDE + dx;
      const cellRow = INNER_CELL[y]! * GRID;
      for (let x = SHIFT; x < FRAME_SIDE - SHIFT; x++)
        sums[cellRow + INNER_CELL[x]!]! += Math.abs(grey[rowA + x]! - grey[rowB + x]!);
    }
    for (let c = 0; c < CELLS; c++) best[c] = Math.min(best[c]!, sums[c]! / INNER_COUNT[c]!);
  }
  let changed = 0;
  for (let c = 0; c < CELLS; c++) if (best[c]! > MIN_BLOCK_DIFF) changed++;
  return changed / CELLS;
}

// Gradual boundaries (seconds) in sampled 64x64 frames: a window whose ends differ over most blocks,
// with the picture steady just outside it, or in a busy picture a clear peak of change. Windows near a `taken` cut or an earlier find are skipped.
export function findGradual(rgb: Uint8Array, rate: number, taken: number[]): number[] {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const { grey, small } = greyFrames(rgb, frames);
  const diff = (a: number, b: number) => smallDiff(small, a, b);
  const found: number[] = [];
  const lengths = [...new Set(GRADUAL_S.map((sec) => Math.max(1, Math.round(sec * rate))))];
  for (const len of lengths) {
    const pad = Math.max(1, Math.ceil(len / 2));
    for (let s = pad; s + len + pad < frames; s++) {
      const e = s + len;
      const kind = gradualWindow(diff, s, len, pad, frames);
      if (!kind) continue;
      const lo = (s - pad) / rate;
      const hi = (e + pad) / rate;
      if (anyWithin(taken, lo, hi) || anyWithin(found, lo, hi)) continue;
      if (blockDiff(grey, s, e) < GRADUAL_MIN_CHANGED[kind]) continue;
      found.push(round((gradualMidpoint(diff, s, e) - 0.5) / rate, 3));
    }
  }
  return found.sort((a, b) => a - b);
}

type FrameDiff = (a: number, b: number) => number;
type GradualKind = "steady" | "peak";
const GRADUAL_MIN_CHANGED: Record<GradualKind, number> = {
  steady: MIN_CHANGED,
  peak: MIN_CHANGED_BUSY,
};

// Full-size grey frames plus each frame's mean grey per GRID block.
function greyFrames(rgb: Uint8Array, frames: number): { grey: Uint8Array; small: Float32Array } {
  const px = FRAME_SIDE * FRAME_SIDE;
  const cellSide = FRAME_SIDE / GRID;
  const grey = new Uint8Array(frames * px);
  const small = new Float32Array(frames * CELLS);
  for (let f = 0; f < frames; f++) {
    for (let p = 0; p < px; p++) {
      const i = (f * px + p) * 3;
      const g = Math.round(0.299 * rgb[i]! + 0.587 * rgb[i + 1]! + 0.114 * rgb[i + 2]!);
      grey[f * px + p] = g;
      const cell =
        Math.floor(p / FRAME_SIDE / cellSide) * GRID + Math.floor((p % FRAME_SIDE) / cellSide);
      small[f * CELLS + cell]! += g;
    }
    for (let c = 0; c < CELLS; c++) small[f * CELLS + c]! /= cellSide * cellSide;
  }
  return { grey, small };
}

// Mean |Δ| of the block means of frames a and b.
function smallDiff(small: Float32Array, a: number, b: number): number {
  let sum = 0;
  for (let c = 0; c < CELLS; c++) sum += Math.abs(small[a * CELLS + c]! - small[b * CELLS + c]!);
  return sum / CELLS;
}

const anyWithin = (times: number[], lo: number, hi: number) =>
  times.some((t) => t >= lo && t <= hi);

// Is the window s..s+len a gradual change: "steady" when still just outside it, "peak" when its change
// clearly beats the same-length change before and after, else null.
export function gradualWindow(
  diff: FrameDiff,
  s: number,
  len: number,
  pad: number,
  frames: number,
): GradualKind | null {
  const e = s + len;
  const ends = diff(s, e);
  if (ends < MIN_END_DIFF) return null;
  if (diff(s - pad, s) <= PLATEAU * ends && diff(e, e + pad) <= PLATEAU * ends) return "steady";
  if (s < len || e + len >= frames) return null;
  return ends >= PEAK_RATIO * Math.max(diff(s - len, s), diff(e, e + len)) ? "peak" : null;
}

// First frame inside s..e that is at least as close to e as to s (e when none is).
export function gradualMidpoint(diff: FrameDiff, s: number, e: number): number {
  for (let f = s + 1; f < e; f++) {
    const da = diff(f, s);
    if (da / (da + diff(f, e)) >= 0.5) return f;
  }
  return e;
}

// Animation beats (seconds): steps where blocks that held still for BEAT_HOLD_S start moving together,
// in a local area while most of the frame was not already moving (a pan or zoom moves most blocks a little). Onsets in a run merge into the first.
// Hold and cut gap shrink to a quarter of short shots; each shot after a cut starts fresh from its first frame.
// Where most of the frame already moves, a sudden burst of change (a flash, a title slamming in) counts instead.
export function findBeats(rgb: Uint8Array, rate: number, cuts: number[]): number[] {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const means = beatCellMeans(rgb, frames);
  const endS = frames / rate;
  const stillRun = new Int32Array(BEAT_CELLS);
  const out: number[] = [];
  let busyBefore = 1;
  let lastOnset = -Infinity;
  let changeBefore = Infinity;
  for (let f = 0; f + 1 < frames; f++) {
    const t = (f + 0.5) / rate;
    if (crossesCut(cuts, f / rate, (f + 1) / rate)) {
      stillRun.fill(1);
      busyBefore = 0;
      lastOnset = -Infinity;
      changeBefore = Infinity;
      continue;
    }
    const { hold, gap } = beatShotTiming(cuts, t, endS, rate);
    const step = beatStep(means, f, stillRun, hold);
    if (isBeatStep(step, busyBefore, changeBefore) && !cuts.some((c) => Math.abs(c - t) < gap)) {
      if (t - lastOnset >= BEAT_MERGE_S) out.push(round(t, 3));
      lastOnset = t;
    }
    busyBefore = step.active / BEAT_CELLS;
    changeBefore = step.change;
  }
  return out;
}

// Mean grey level of each BEAT_GRID block, per frame.
function beatCellMeans(rgb: Uint8Array, frames: number): Float32Array {
  const px = FRAME_SIDE * FRAME_SIDE;
  const side = FRAME_SIDE / BEAT_GRID;
  const means = new Float32Array(frames * BEAT_CELLS);
  for (let f = 0; f < frames; f++) {
    for (let p = 0; p < px; p++) {
      const i = (f * px + p) * 3;
      const cell =
        Math.floor(p / FRAME_SIDE / side) * BEAT_GRID + Math.floor((p % FRAME_SIDE) / side);
      means[f * BEAT_CELLS + cell]! += 0.299 * rgb[i]! + 0.587 * rgb[i + 1]! + 0.114 * rgb[i + 2]!;
    }
    for (let c = 0; c < BEAT_CELLS; c++) means[f * BEAT_CELLS + c]! /= side * side;
  }
  return means;
}

// Hold (frames) and cut gap (seconds) for the shot around t: a quarter of short shots.
export function beatShotTiming(cuts: number[], t: number, endS: number, rate: number) {
  const shotS = (cuts.find((c) => c > t) ?? endS) - (cuts.filter((c) => c <= t).at(-1) ?? 0);
  return {
    hold: Math.max(1, Math.ceil(Math.min(BEAT_HOLD_S, shotS / 4) * rate)),
    gap: Math.min(BEAT_CUT_PAD_S, shotS / 4),
  };
}

export type BeatStep = { moving: number; active: number; onsets: number; change: number };

// Block counts between frame f and f + 1; updates each block's still run in place.
function beatStep(means: Float32Array, f: number, stillRun: Int32Array, hold: number): BeatStep {
  const step = { moving: 0, active: 0, onsets: 0, change: 0 };
  for (let c = 0; c < BEAT_CELLS; c++) {
    const d = Math.abs(means[(f + 1) * BEAT_CELLS + c]! - means[f * BEAT_CELLS + c]!);
    step.change += d / BEAT_CELLS;
    if (d > BEAT_STILL) step.active++;
    if (d <= BEAT_STILL) {
      stillRun[c]!++;
      continue;
    }
    if (d <= BEAT_MOVE) continue;
    step.moving++;
    if (stillRun[c]! >= hold) step.onsets++;
    stillRun[c] = 0;
  }
  return step;
}

// A beat: still blocks starting together in a quiet, local area, or a burst on an already busy picture.
export function isBeatStep(step: BeatStep, busyBefore: number, changeBefore: number): boolean {
  if (busyBefore >= BEAT_MAX_BUSY)
    return step.change >= BEAT_SPIKE_MIN && step.change >= BEAT_SPIKE_RATIO * changeBefore;
  return step.onsets >= BEAT_MIN_BLOCKS && step.moving / BEAT_CELLS < BEAT_MAX_AREA;
}

// Per beat, seconds since the start of its shot or the beat before it in the same shot.
export function beatSpacing(beats: number[], cuts: number[]): number[] {
  return beats.map((t, i) => {
    const shotStart = cuts.filter((c) => c <= t).at(-1) ?? 0;
    return round(t - Math.max(shotStart, i > 0 ? beats[i - 1]! : 0), 3);
  });
}
