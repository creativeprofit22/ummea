// Draft vs reference, shot by shot: how much each moves, when motion starts and peaks, how spread
// out the biggest change is (1 frame = hold then pop, several = eased), the frame that differs most,
// stretches where only one side is mostly empty, and where only the draft stands still. Advice notes
// only: no score, no pass or fail (AGENTS.md QC rule). Idea of flagging a flat line then a jump: pixel2motion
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
// Standing still, by the largest change of any tile: limits frozen in DETAIL-R4 (docs/research/detail.md).
// Tiles are 16x15 px of a 480x270 frame, measured inside FFmpeg; 96x54 frames are too coarse for 0.5.
const TILE_COLS = 30;
const TILE_ROWS = 18;
const TILES = TILE_COLS * TILE_ROWS;
// One grey level in FFmpeg's 16-bit grey.
const TILE_LEVEL = 257;
const CALM_LEVEL = 0.5;
const MOVES_LEVEL = 3;
const HOLD_S = 0.5;
const LAG_S = 1 / 6;
const MOVES_SHARE = 0.5;
const MAX_STILL_NOTES = 3;

export const compareRate = (durationS: number) =>
  Math.min(MAX_RATE, MAX_FRAMES / Math.max(durationS, 0.001));

type DecodeFiles = { grey: string; tiles: string };

// One decode, two outputs: the grey frames, and per frame the mean change of each tile `lag` frames on.
export function compareArgs(source: string, rate: number, lag: number, out: DecodeFiles): string[] {
  const graph = [
    // From time 0, or a late first frame would add its delay to `lag`.
    `[0:V:0]fps=${rate.toFixed(6)}:start_time=0,split[s][l]`,
    `[s]scale=${GREY_W}:${GREY_H},format=gray[grey]`,
    `[l]scale=${TILE_COLS * 16}:${TILE_ROWS * 15}:flags=area,format=gray,split[a][b]`,
    `[b]trim=start_frame=${lag},setpts=PTS-STARTPTS[later]`,
    "[a][later]blend=all_mode=difference:shortest=1,format=gray16le," +
      `scale=${TILE_COLS}:${TILE_ROWS}:flags=area[tiles]`,
  ].join(";");
  const raw = (label: string, path: string) => ["-map", label, "-f", "rawvideo", "-y", path];
  return [
    "-i",
    inputPath(source),
    "-filter_complex",
    graph,
    ...raw("[grey]", out.grey),
    ...raw("[tiles]", out.tiles),
  ];
}

type DecodeOptions = { run?: Runner; signal?: AbortSignal; log?: Log };
type Decoded = { grey: Uint8Array; tiles: Uint16Array };

async function decodeClip(
  ffmpeg: string,
  source: string,
  rate: number,
  lag: number,
  out: string,
  options: DecodeOptions = {},
): Promise<Decoded> {
  const { run = runFfmpeg, signal, log } = options;
  const files = { grey: `${out}.grey`, tiles: `${out}.tiles` };
  await run(ffmpeg, compareArgs(source, rate, lag, files), { label: "compare", signal, log });
  return {
    grey: new Uint8Array(readFileSync(files.grey)),
    tiles: new Uint16Array(new Uint8Array(readFileSync(files.tiles)).buffer),
  };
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

// The largest tile change, in grey levels, of each frame in [from, to).
function tileCurve(tiles: Uint16Array, from: number, to: number): number[] {
  const curve: number[] = [];
  for (let i = from; i < to; i++) {
    let most = 0;
    for (let k = i * TILES; k < (i + 1) * TILES; k++) if (tiles[k]! > most) most = tiles[k]!;
    curve.push(most / TILE_LEVEL);
  }
  return curve;
}

const lagFrames = (rate: number) => Math.max(1, Math.round(LAG_S * rate));

// Comparison frames, both included.
export type Stretch = { from: number; to: number };

// Holds of the draft while the reference keeps moving. ours[k] is the draft's largest tile change
// from frame k to k + 1, theirs[k] the reference's from k to k + lagFrames(rate).
export function stillStretches(
  ours: readonly number[],
  theirs: readonly number[],
  rate: number,
): Stretch[] {
  const lag = lagFrames(rate);
  const out: Stretch[] = [];
  let from = -1;
  for (let k = 0; k <= ours.length; k++) {
    if (k < ours.length && ours[k]! < CALM_LEVEL) {
      if (from < 0) from = k;
      continue;
    }
    if (from >= 0 && (k - from + 1) / rate >= HOLD_S - 1e-6) {
      const during = theirs.slice(from, Math.max(from, k - lag + 1));
      const moving = during.filter((d) => d > MOVES_LEVEL).length;
      if (during.length && moving / during.length >= MOVES_SHARE) out.push({ from, to: k });
    }
    from = -1;
  }
  return out;
}

export function stillNotes(
  stretches: readonly Stretch[],
  rate: number,
  clock: DraftClock,
): string[] {
  const sorted = [...stretches].sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from);
  const notes = sorted
    .slice(0, MAX_STILL_NOTES)
    .map(
      ({ from, to }) =>
        `Frames ${draftFrameAt(from, rate, clock)}-${draftFrameAt(to, rate, clock)}: ` +
        "nothing moves in ours; the reference keeps moving. Fine if meant.",
    );
  const more = sorted.length - notes.length;
  return more ? [...notes, `${more} more not listed.`] : notes;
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
    const lag = lagFrames(rate);
    const [{ grey: ref, tiles: refTiles }, { grey: draft, tiles: draftTiles }] = await Promise.all([
      decodeClip(ffmpeg, refPath, rate, lag, join(work, "ref"), decode),
      decodeClip(ffmpeg, draftPath, rate, 1, join(work, "draft"), decode),
    ]);
    const shots = compareShots(ref, draft, rate, cutsS, durationS, clock, window);
    const span = window ?? { startS: 0, endS: durationS };
    const offset = Math.round(span.startS * rate);
    const refFrames = Math.min(
      frameCount(ref) - offset,
      Math.ceil(span.endS * rate - 1e-6) - offset,
    );
    const draftFrames = frameCount(draft);
    const both = Math.min(refFrames, draftFrames);
    const still = stillStretches(
      tileCurve(draftTiles, 0, both - 1),
      tileCurve(refTiles, offset, offset + both - lag),
      rate,
    );
    const notes = [
      ...compareNotes(shots, refFrames, draftFrames, rate),
      ...stillNotes(still, rate, clock),
    ];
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
