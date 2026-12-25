// Draft vs reference, shot by shot: how much each moves, when motion starts and peaks, how spread
// out the biggest change is (1 frame = hold then pop, several = eased), the frame that differs most
// and stretches where only one side is mostly empty. Advice notes only: no score, no pass or fail
// (AGENTS.md QC rule). Idea of flagging a flat line then a jump: pixel2motion
// scripts/probe_motion_continuity.py (ideas only).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inputPath } from "@ummea/core";
import type { Runner } from "./analyse";
import { elapsed, runFfmpeg, type Log } from "./ffmpeg";

// Same frames as the scratch motion.py of LOOK-13: 96x54 grey at 30 fps.
export const GREY_W = 96;
export const GREY_H = 54;
const PIXELS = GREY_W * GREY_H;
const MAX_RATE = 30;
const MAX_FRAMES = 3600;
// A pair moves when its mean absolute grey difference is over 1 level (motion.py).
const MOVING_LEVEL = 1;
// A pixel differs between reference and draft past this many grey levels.
const PIXEL_LEVEL = 16;
const MAX_ROWS = 30;
// Note thresholds: differences smaller than these stay in the table only.
const STILL_POINTS = 20;
const TIMING_S = 0.25;
const WORST_SHARE = 0.25;
// The draft may run this far ahead of or behind the reference before its picture counts as different.
const SLACK_S = 0.1;
// Emptiness is by area, not pixels: a wall of dark windows on black is full (DETAIL-8).
const CELL_COLS = 8;
const CELL_ROWS = 6;
const CELLS = CELL_COLS * CELL_ROWS;
const CELL_OF = Uint8Array.from({ length: PIXELS }, (_, p) => {
  const col = Math.floor(((p % GREY_W) * CELL_COLS) / GREY_W);
  const row = Math.floor((Math.floor(p / GREY_W) * CELL_ROWS) / GREY_H);
  return row * CELL_COLS + col;
});
const EMPTY_FILL = 1 / 3;
const FULL_FILL = 0.6;
const EMPTY_S = 0.2;

export const compareRate = (durationS: number) =>
  Math.min(MAX_RATE, MAX_FRAMES / Math.max(durationS, 0.001));

export function compareArgs(source: string, rate: number, out: string): string[] {
  return [
    "-i",
    inputPath(source),
    "-map",
    "0:V:0",
    "-vf",
    `fps=${rate.toFixed(6)},scale=${GREY_W}:${GREY_H},format=gray`,
    "-f",
    "rawvideo",
    "-y",
    out,
  ];
}

type DecodeOptions = { run?: Runner; signal?: AbortSignal; log?: Log };

async function decodeGrey(
  ffmpeg: string,
  source: string,
  rate: number,
  out: string,
  options: DecodeOptions = {},
): Promise<Uint8Array> {
  const { run = runFfmpeg, signal, log } = options;
  await run(ffmpeg, compareArgs(source, rate, out), { label: "compare", signal, log });
  return new Uint8Array(readFileSync(out));
}

const frameCount = (grey: Uint8Array) => Math.floor(grey.length / PIXELS);

// Sum of absolute grey differences between frames a and b (integer, so runs agree exactly).
function frameDiff(x: Uint8Array, a: number, y: Uint8Array, b: number): number {
  const oa = a * PIXELS;
  const ob = b * PIXELS;
  let sum = 0;
  for (let p = 0; p < PIXELS; p++) sum += Math.abs(x[oa + p]! - y[ob + p]!);
  return sum;
}

export type ShotMotion = {
  pairs: number;
  moving: number;
  // Seconds from the shot's first frame; null when nothing moves.
  onsetS: number | null;
  peakS: number | null;
  // Neighbouring pairs around the peak at half its size or more; 0 when nothing moves.
  spread: number;
};

// Motion of frames [from, to) from a diff curve: curve[k] is the summed difference of frames k, k+1.
export function curveMotion(curve: readonly number[], rate: number): ShotMotion {
  const threshold = MOVING_LEVEL * PIXELS;
  let moving = 0;
  let onset = -1;
  let peak = -1;
  let peakSum = 0;
  curve.forEach((d, k) => {
    if (d > threshold) {
      moving++;
      if (onset < 0) onset = k;
    }
    if (d > peakSum) {
      peakSum = d;
      peak = k;
    }
  });
  let spread = 0;
  if (peak >= 0) {
    let lo = peak;
    let hi = peak;
    while (lo > 0 && 2 * curve[lo - 1]! >= peakSum) lo--;
    while (hi < curve.length - 1 && 2 * curve[hi + 1]! >= peakSum) hi++;
    spread = hi - lo + 1;
  }
  const at = (k: number) => (k < 0 ? null : round((k + 1) / rate, 2));
  return { pairs: curve.length, moving, onsetS: at(onset), peakS: at(peak), spread };
}

function shotMotion(grey: Uint8Array, rate: number, from: number, to: number): ShotMotion {
  const end = Math.min(to, frameCount(grey));
  const curve: number[] = [];
  for (let i = from + 1; i < end; i++) curve.push(frameDiff(grey, i - 1, grey, i));
  return curveMotion(curve, rate);
}

// Share of pixels that differ by more than PIXEL_LEVEL between two frames.
function pixelShare(ref: Uint8Array, a: number, draft: Uint8Array, b: number): number {
  const oa = a * PIXELS;
  const ob = b * PIXELS;
  let n = 0;
  for (let p = 0; p < PIXELS; p++) if (Math.abs(ref[oa + p]! - draft[ob + p]!) > PIXEL_LEVEL) n++;
  return n / PIXELS;
}

// Smallest share against the reference frames within `slack`; stops once it cannot beat `floor`.
function slackShare(
  ref: Uint8Array,
  a: number,
  draft: Uint8Array,
  b: number,
  slack: number,
  floor: number,
): number {
  let least = pixelShare(ref, a, draft, b);
  const last = Math.min(a + slack, frameCount(ref) - 1);
  for (let i = Math.max(0, a - slack); i <= last && least > floor; i++)
    if (i !== a) least = Math.min(least, pixelShare(ref, i, draft, b));
  return least;
}

// Share of the frame's areas holding a pixel that stands out from its commonest grey.
function filledShare(grey: Uint8Array, frame: number): number {
  const o = frame * PIXELS;
  const counts = new Uint16Array(256);
  for (let p = 0; p < PIXELS; p++) counts[grey[o + p]!]!++;
  let common = 0;
  for (let g = 1; g < 256; g++) if (counts[g]! > counts[common]!) common = g;
  const filled = new Uint8Array(CELLS);
  for (let p = 0; p < PIXELS; p++) {
    if (Math.abs(grey[o + p]! - common) > PIXEL_LEVEL) filled[CELL_OF[p]!] = 1;
  }
  return filled.reduce((n, v) => n + v, 0) / CELLS;
}

type Worst = { share: number; frame: number };

// The longest run of frames where one side is mostly empty and the other mostly full.
type EmptyStretch = {
  side: "draft" | "reference";
  // Draft frames, both included.
  from: number;
  to: number;
  seconds: number;
  draftFill: number;
  refFill: number;
};

export type ShotCompare = {
  shot: number;
  startS: number;
  endS: number;
  ref: ShotMotion;
  // null when the draft has no frames for this shot.
  draft: ShotMotion | null;
  worst: Worst | null;
  empty: EmptyStretch | null;
};

export type Compare = {
  rate: number;
  shots: ShotCompare[];
  refFrames: number;
  draftFrames: number;
  notes: string[];
};

type Window = { startS: number; endS: number };
type DraftClock = { fps: number; startFrame?: number };

// The draft frame FFmpeg's fps filter shows at comparison frame k (it rounds times to the nearest).
export const draftFrameAt = (k: number, rate: number, { fps, startFrame = 0 }: DraftClock) =>
  startFrame + Math.max(0, Math.ceil(((k + 0.5) * fps) / rate - 1e-6) - 1);

// The two decoded clips lined up: draft frame k shows reference frame k + offset.
type Pair = {
  ref: Uint8Array;
  draft: Uint8Array;
  rate: number;
  offset: number;
  clock: DraftClock;
};

function worstMoment({ ref, draft, rate, offset, clock }: Pair, from: number, to: number): Worst {
  const slack = Math.round(SLACK_S * rate);
  let worst = -1;
  let at = from;
  for (let k = from; k < to; k++) {
    const least = slackShare(ref, k + offset, draft, k, slack, worst);
    if (least > worst) {
      worst = least;
      at = k;
    }
  }
  return { share: round(worst, 2), frame: draftFrameAt(at, rate, clock) };
}

function emptySide(draftFill: number, refFill: number): EmptyStretch["side"] | null {
  if (draftFill <= EMPTY_FILL && refFill >= FULL_FILL) return "draft";
  if (refFill <= EMPTY_FILL && draftFill >= FULL_FILL) return "reference";
  return null;
}

function emptyStretch(
  { ref, draft, rate, offset, clock }: Pair,
  from: number,
  to: number,
): EmptyStretch | null {
  type Run = { side: EmptyStretch["side"]; from: number; n: number; draft: number; ref: number };
  const runs: Run[] = [];
  let open: Run | undefined;
  for (let k = from; k < to; k++) {
    const draftFill = filledShare(draft, k);
    const refFill = filledShare(ref, k + offset);
    const side = emptySide(draftFill, refFill);
    if (side && open?.side !== side) {
      open = { side, from: k, n: 0, draft: 0, ref: 0 };
      runs.push(open);
    }
    if (!side) open = undefined;
    if (!open) continue;
    open.n++;
    open.draft += draftFill;
    open.ref += refFill;
  }
  const longest = Math.max(...runs.map((r) => r.n));
  const best = runs.find((r) => r.n === longest);
  if (!best || best.n / rate < EMPTY_S - 1e-6) return null;
  return {
    side: best.side,
    from: draftFrameAt(best.from, rate, clock),
    to: draftFrameAt(best.from + best.n - 1, rate, clock),
    seconds: best.n / rate,
    draftFill: best.draft / best.n,
    refFill: best.ref / best.n,
  };
}

// Shots from the reference cuts, clipped to the window; the draft's frame 0 is the window start.
function compareShots(
  ref: Uint8Array,
  draft: Uint8Array,
  rate: number,
  cutsS: readonly number[],
  durationS: number,
  clock: DraftClock,
  window: Window = { startS: 0, endS: durationS },
): ShotCompare[] {
  const edges = [0, ...cutsS, durationS];
  const offset = Math.round(window.startS * rate);
  const draftFrames = frameCount(draft);
  const clips: Pair = { ref, draft, rate, offset, clock };
  const out: ShotCompare[] = [];
  for (let s = 0; s < edges.length - 1; s++) {
    const startS = Math.max(edges[s]!, window.startS);
    const endS = Math.min(edges[s + 1]!, window.endS);
    if (endS <= startS) continue;
    const from = Math.ceil(startS * rate - 1e-6);
    const to = Math.min(Math.ceil(endS * rate - 1e-6), frameCount(ref));
    if (to - from < 1) continue;
    const motion = shotMotion(ref, rate, from, to);
    const dFrom = from - offset;
    const dTo = Math.min(to - offset, draftFrames);
    const hasDraft = dTo - dFrom >= 1;
    out.push({
      shot: s + 1,
      startS: round(startS, 2),
      endS: round(endS, 2),
      ref: motion,
      draft: hasDraft ? shotMotion(draft, rate, dFrom, dTo) : null,
      worst: hasDraft ? worstMoment(clips, dFrom, dTo) : null,
      empty: hasDraft ? emptyStretch(clips, dFrom, dTo) : null,
    });
  }
  return out;
}

const share = (m: ShotMotion) => (m.pairs ? m.moving / m.pairs : 0);
const pct = (n: number) => `${Math.round(n * 100)}%`;
const frames = (n: number) => `${n} frame${n === 1 ? "" : "s"}`;

function emptyText(e: EmptyStretch): string {
  const [name, other, frame] =
    e.side === "draft" ? ["draft", "reference", "frame"] : ["reference", "draft", "draft frame"];
  const [low, high] = e.side === "draft" ? [e.draftFill, e.refFill] : [e.refFill, e.draftFill];
  const span = e.from === e.to ? `${frame} ${e.from}` : `${frame}s ${e.from}-${e.to}`;
  return `${name} mostly empty at ${span} (${pct(low)} of the frame filled, ${other} ${pct(high)})`;
}

function motionTexts(r: ShotMotion, d: ShotMotion): string[] {
  const parts: string[] = [];
  if (r.pairs && d.pairs && Math.abs(share(r) - share(d)) * 100 >= STILL_POINTS)
    parts.push(`draft still ${pct(1 - share(d))} of frames, reference ${pct(1 - share(r))}`);
  if (d.spread >= 1 && d.spread <= 2 && r.spread >= 2 * d.spread)
    parts.push(`draft change spread over ${frames(d.spread)}, reference over ${r.spread}`);
  if (r.onsetS !== null && d.onsetS !== null && Math.abs(r.onsetS - d.onsetS) >= TIMING_S)
    parts.push(`motion starts at ${d.onsetS} s in the draft, ${r.onsetS} s in the reference`);
  if (r.peakS !== null && d.peakS !== null && Math.abs(r.peakS - d.peakS) >= TIMING_S)
    parts.push(`peak at ${d.peakS} s in the draft, ${r.peakS} s in the reference`);
  return parts;
}

// Biggest first by missing shot, then empty stretch, then differing share, then motion gap. The
// sizes only sort the lines; they are never printed, so they cannot read as a score.
type Sized = { text: string; size: readonly [number, number, number, number] };

function shotNote(c: ShotCompare): Sized | null {
  if (!c.draft) return { text: `shot ${c.shot}: draft has no frames here`, size: [1, 0, 0, 0] };
  const worst = c.worst && c.worst.share >= WORST_SHARE ? c.worst : null;
  const parts = [
    ...(c.empty ? [emptyText(c.empty)] : []),
    ...(worst
      ? [`${pct(worst.share)} of pixels differ at draft frame ${worst.frame} (worst)`]
      : []),
    ...motionTexts(c.ref, c.draft),
  ];
  if (!parts.length) return null;
  const gap = Math.abs(share(c.ref) - share(c.draft));
  return {
    text: `shot ${c.shot}: ${parts.join("; ")}`,
    size: [0, c.empty?.seconds ?? 0, worst?.share ?? 0, gap],
  };
}

function bySize(a: Sized, b: Sized): number {
  for (const [i, n] of a.size.entries()) if (n !== b.size[i]!) return b.size[i]! - n;
  return 0;
}

export function compareNotes(
  shots: readonly ShotCompare[],
  refFrames: number,
  draftFrames: number,
  rate: number,
): string[] {
  const notes = shots.map(shotNote).filter((n) => n !== null);
  const gap = Math.abs(refFrames - draftFrames);
  if (gap > 1)
    notes.push({
      text: `draft ends at ${round(draftFrames / rate, 2)} s, reference at ${round(refFrames / rate, 2)} s`,
      // Ranked by the share of time missing, so a few lost frames stay below a wrong picture.
      size: [0, 0, gap / Math.max(refFrames, draftFrames), 0],
    });
  return notes.sort(bySize).map((n) => n.text);
}

const pair = (a: unknown, b: unknown) => `${a ?? "-"}/${b ?? "-"}`;

export function formatCompare(c: Compare, shapesChecked = false): string {
  const head = ["shot", "span s", "moving r/d", "onset s r/d", "peak s r/d", "spread r/d", "worst"];
  const rows = c.shots.slice(0, MAX_ROWS).map((s) => {
    const d = s.draft;
    return [
      String(s.shot),
      `${s.startS.toFixed(2)}-${s.endS.toFixed(2)}`,
      pair(pct(share(s.ref)), d && pct(share(d))),
      pair(s.ref.onsetS, d?.onsetS),
      pair(s.ref.peakS, d?.peakS),
      pair(s.ref.spread, d?.spread),
      s.worst ? `${pct(s.worst.share)} f${s.worst.frame}` : "-",
    ];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (r: string[]) =>
    r
      .map((v, i) => v.padEnd(widths[i]!))
      .join("  ")
      .trimEnd();
  const more = c.shots.length > MAX_ROWS ? [`+${c.shots.length - MAX_ROWS} more shots`] : [];
  const moving = (key: "ref" | "draft") => c.shots.reduce((n, s) => n + (s[key]?.moving ?? 0), 0);
  const summary =
    `moving frames ${moving("ref")} reference, ${moving("draft")} draft ` +
    `(${round(c.rate, 2)} fps, cuts skipped)`;
  const notes = c.notes.length
    ? c.notes.map((n) => `- ${n}`)
    : [
        `- no differences past the note limits in motion or picture${
          shapesChecked ? "" : "; shapes not checked (elements: true checks them)"
        }`,
      ];
  return [line(head), ...rows.map(line), ...more, summary, "Notes (advice only):", ...notes].join(
    "\n",
  );
}

export type CompareOptions = {
  cutsS: readonly number[];
  durationS: number;
  // The draft's own rate and first frame, so notes name draft frames.
  clock: DraftClock;
  // Reference span the draft covers (a draft range); the draft's frame 0 is window.startS.
  window?: Window;
  tmpDir: string;
  run?: Runner;
  signal?: AbortSignal;
  log?: Log;
};

export async function compareReference(
  ffmpeg: string,
  refPath: string,
  draftPath: string,
  options: CompareOptions,
): Promise<Compare> {
  const started = performance.now();
  const { cutsS, durationS, clock, window, tmpDir, run, signal, log } = options;
  const rate = compareRate(durationS);
  const work = mkdtempSync(join(tmpDir, "compare-"));
  try {
    const decode = { ...(run ? { run } : {}), signal, log };
    const [ref, draft] = await Promise.all([
      decodeGrey(ffmpeg, refPath, rate, join(work, "ref.grey"), decode),
      decodeGrey(ffmpeg, draftPath, rate, join(work, "draft.grey"), decode),
    ]);
    const shots = compareShots(ref, draft, rate, cutsS, durationS, clock, window);
    const span = window ?? { startS: 0, endS: durationS };
    const refFrames = Math.min(
      frameCount(ref) - Math.round(span.startS * rate),
      Math.ceil(span.endS * rate - 1e-6) - Math.round(span.startS * rate),
    );
    const draftFrames = frameCount(draft);
    const notes = compareNotes(shots, refFrames, draftFrames, rate);
    log?.(`compare done in ${elapsed(started)} ms (${shots.length} shots, ${notes.length} notes)`);
    return { rate, shots, refFrames, draftFrames, notes };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function round(n: number, places: number) {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}
