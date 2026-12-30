// Hard cuts between scenes that share a ground and colours: a cut is where almost no detailed block of one
// frame is found anywhere near in the next, while the frames either side do match (docs/research/reference-motion.md).
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import type { Log } from "./ffmpeg";

export const CUT_FRAME = { width: 80, height: 45 } as const;
const { width: W, height: H } = CUT_FRAME;
export const CUT_FRAME_BYTES = W * H;
const BLOCK = 5;
const BLOCK_PX = BLOCK * BLOCK;
const COLS = W / BLOCK;
const ROWS = H / BLOCK;
const BLOCKS = COLS * ROWS;
// How far each block is looked for: a fifth of the width. Wider finds chance matches and loses real cuts.
const REACH = 16;
// A block has detail when its mean distance from its own average is this many grey levels.
const MIN_DETAIL = 2;
// Found again: the difference is below this share of the block's own detail.
const MATCH = 0.5;
// Mean grey change below which two frames are the same picture.
const MIN_CHANGE = 0.8;
// Quick test: this many blocks spread over the frame; a frame with this share found again is not a cut.
const PROBES = 16;
const PROBE_FOUND = 0.7;
// Share of blocks found again at a cut, at most: either way alone, and both ways together.
const MAX_ONE_WAY = 0.4;
const MAX_FOUND = 0.3;
// Shapes of one style match by chance, so up to this share can still be a cut, but only when the frames either
// side match almost fully, the light and dark masses sit elsewhere, and nothing else jumps close by.
const LIKELY_FOUND = 0.6;
const LIKELY_CALM = 0.9;
const LIKELY_LAYOUT = 0.5;
// The frames just before and just after must match at least this much better than the cut does.
const CALMER = 0.2;
// The old picture back (or already seen) within this long is a flash, not a cut.
const FLASH_S = 0.25;
const RETURNED = 0.5;
// One shift of the whole picture, up to this far, that finds this share of the blocks it keeps in frame is a slide.
const SLIDE = { x: 48, y: 27 } as const;
const SLIDE_FOUND = 0.4;
// Blocks that must stay in frame to judge a slide: this share, and this many (a few always match by chance).
const SLIDE_KEPT = 1 / 3;
const SLIDE_BLOCKS = { clear: 8, likely: 4 } as const;
// Jumps this close to others, with the picture laid out alike, are drawings held for a few frames each.
const HELD_S = 0.3;
const HELD_JUMPS = 2;
const HELD_LAYOUT = 0.8;
const HELD_FOUND = 0.6;
// Finding fewer blocks again than this is some kind of jump.
const JUMP_FOUND = 0.8;

export type GreyFrame = Uint8Array;
export type GreyFrames = { count: number; at: (frame: number) => GreyFrame };

// Every offset within REACH, nearest first, so blocks that barely moved are found at once.
const OFFSETS = (() => {
  const all: { x: number; y: number }[] = [];
  for (let y = -REACH; y <= REACH; y++) for (let x = -REACH; x <= REACH; x++) all.push({ x, y });
  return all.sort((a, b) => a.x * a.x + a.y * a.y - (b.x * b.x + b.y * b.y));
})();

// Per block, the summed distance from its own average, or 0 when too plain to recognise.
function detail(frame: GreyFrame): Float32Array {
  const out = new Float32Array(BLOCKS);
  for (let b = 0; b < BLOCKS; b++) {
    const start = Math.floor(b / COLS) * BLOCK * W + (b % COLS) * BLOCK;
    let sum = 0;
    for (let y = 0; y < BLOCK; y++)
      for (let x = 0; x < BLOCK; x++) sum += frame[start + y * W + x]!;
    const mean = sum / BLOCK_PX;
    let away = 0;
    for (let y = 0; y < BLOCK; y++)
      for (let x = 0; x < BLOCK; x++) away += Math.abs(frame[start + y * W + x]! - mean);
    out[b] = away >= MIN_DETAIL * BLOCK_PX ? away : 0;
  }
  return out;
}

function matchesAt(a: GreyFrame, from: number, b: GreyFrame, to: number, limit: number): boolean {
  let sum = 0;
  for (let y = 0; y < BLOCK; y++) {
    const p = from + y * W;
    const q = to + y * W;
    for (let x = 0; x < BLOCK; x++) sum += Math.abs(a[p + x]! - b[q + x]!);
    if (sum >= limit) return false;
  }
  return true;
}

function blockFound(a: GreyFrame, b: GreyFrame, block: number, limit: number): boolean {
  const left = (block % COLS) * BLOCK;
  const top = Math.floor(block / COLS) * BLOCK;
  const from = top * W + left;
  for (const o of OFFSETS) {
    const x = left + o.x;
    const y = top + o.y;
    if (x < 0 || y < 0 || x > W - BLOCK || y > H - BLOCK) continue;
    if (matchesAt(a, from, b, y * W + x, limit)) return true;
  }
  return false;
}

// Did the whole picture move by one shift, however far? Blocks shifted out of frame don't count.
function isSlide(a: GreyFrame, b: GreyFrame, fewest: number): boolean {
  const away = detail(a);
  const blocks: number[] = [];
  for (let i = 0; i < BLOCKS; i++) if (away[i]! > 0) blocks.push(i);
  const needed = Math.max(fewest, blocks.length * SLIDE_KEPT);
  for (let dy = -SLIDE.y; dy <= SLIDE.y; dy++)
    for (let dx = -SLIDE.x; dx <= SLIDE.x; dx++) {
      let kept = 0;
      let hits = 0;
      for (const block of blocks) {
        const x = (block % COLS) * BLOCK;
        const y = Math.floor(block / COLS) * BLOCK;
        if (x + dx < 0 || y + dy < 0 || x + dx > W - BLOCK || y + dy > H - BLOCK) continue;
        kept++;
        const from = y * W + x;
        if (matchesAt(a, from, b, from + dy * W + dx, away[block]! * MATCH)) hits++;
      }
      if (kept >= needed && hits >= SLIDE_FOUND * kept) return true;
    }
  return false;
}

type Found = { blocks: number; hits: number; share: number };

// How many detailed blocks of a are found again in b; `probes` samples that many of them.
function found(a: GreyFrame, b: GreyFrame, probes = BLOCKS): Found {
  const away = detail(a);
  const blocks: number[] = [];
  for (let i = 0; i < BLOCKS; i++) if (away[i]! > 0) blocks.push(i);
  const step = Math.max(1, blocks.length / probes);
  let tried = 0;
  let hits = 0;
  for (let i = 0; i < blocks.length; i += step) {
    const block = blocks[Math.floor(i)]!;
    tried++;
    if (blockFound(a, b, block, away[block]! * MATCH)) hits++;
  }
  return { blocks: blocks.length, hits, share: tried ? hits / tried : 1 };
}

function meanChange(a: GreyFrame, b: GreyFrame): number {
  let sum = 0;
  for (let i = 0; i < CUT_FRAME_BYTES; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / CUT_FRAME_BYTES;
}

// Block averages, each blurred with its neighbours: where the light and dark masses sit.
function layout(frame: GreyFrame): Float32Array {
  const mean = new Float32Array(BLOCKS);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      mean[Math.floor(y / BLOCK) * COLS + Math.floor(x / BLOCK)]! += frame[y * W + x]! / BLOCK_PX;
  const out = new Float32Array(BLOCKS);
  for (let b = 0; b < BLOCKS; b++) {
    const row = Math.floor(b / COLS);
    const col = b % COLS;
    let sum = 0;
    let n = 0;
    for (let y = Math.max(0, row - 1); y <= Math.min(ROWS - 1, row + 1); y++)
      for (let x = Math.max(0, col - 1); x <= Math.min(COLS - 1, col + 1); x++, n++)
        sum += mean[y * COLS + x]!;
    out[b] = sum / n;
  }
  return out;
}

// Correlation of the two layouts: 1 when the masses sit in the same places.
function layoutLikeness(a: GreyFrame, b: GreyFrame): number {
  const [p, q] = [layout(a), layout(b)];
  const average = (v: Float32Array) => v.reduce((s, n) => s + n, 0) / BLOCKS;
  const [mp, mq] = [average(p), average(q)];
  let pq = 0;
  let pp = 0;
  let qq = 0;
  for (let i = 0; i < BLOCKS; i++) {
    const [dp, dq] = [p[i]! - mp, q[i]! - mq];
    pq += dp * dq;
    pp += dp * dp;
    qq += dq * dq;
  }
  return pp && qq ? pq / Math.sqrt(pp * qq) : 0;
}

type Jump = { frame: number; share: number; cut: "clear" | "likely" | null };

function judge(frames: GreyFrames, times: number[], f: number): Jump | null {
  const [before, now] = [frames.at(f - 1), frames.at(f)];
  if (meanChange(before, now) < MIN_CHANGE) return null;
  if (found(before, now, PROBES).share > PROBE_FOUND) return null;
  const ahead = found(before, now);
  const behind = found(now, before);
  // Content appearing on, or leaving, an empty ground is not a cut.
  if (!ahead.blocks || !behind.blocks) return null;
  const share = (ahead.hits + behind.hits) / (ahead.blocks + behind.blocks);
  if (share > JUMP_FOUND) return null;
  const jump: Jump = { frame: f, share, cut: null };
  const clear = share <= MAX_FOUND && Math.max(ahead.share, behind.share) <= MAX_ONE_WAY;
  if (!clear && (share > LIKELY_FOUND || layoutLikeness(before, now) > LIKELY_LAYOUT)) return jump;
  const calm = clear ? share + CALMER : LIKELY_CALM;
  if (f >= 2 && found(frames.at(f - 2), before).share < calm) return jump;
  if (f + 1 < frames.count && found(now, frames.at(f + 1)).share < calm) return jump;
  const cut = clear ? "clear" : "likely";
  if (isSlide(before, now, SLIDE_BLOCKS[cut]) || isFlash(frames, times, f)) return jump;
  return { frame: f, share, cut };
}

// Does the picture before f come back soon after it, or was the picture at f already there shortly before?
function isFlash(frames: GreyFrames, times: number[], f: number): boolean {
  const [before, now] = [frames.at(f - 1), frames.at(f)];
  for (let k = f + 1; k < frames.count && times[k]! - times[f]! <= FLASH_S; k++)
    if (found(before, frames.at(k)).share >= RETURNED) return true;
  for (let k = f - 2; k >= 0 && times[f]! - times[k]! <= FLASH_S; k--)
    if (found(now, frames.at(k)).share >= RETURNED) return true;
  return false;
}

// After this long the search lets timers, window requests and Stop have a turn, between two frames.
const TURN_MS = 20;

// Call between steps of a long search: hands over the thread once a turn is used up, then stops if cancelled.
function turnTaker(signal?: AbortSignal): () => Promise<void> | undefined {
  let started = performance.now();
  const handOver = async () => {
    // A resolved promise would not do: abort events and requests need a real turn of the event loop.
    await new Promise<void>((done) => setImmediate(done));
    signal?.throwIfAborted();
    started = performance.now();
  };
  return () => (performance.now() - started >= TURN_MS ? handOver() : undefined);
}

// Seconds of each hard cut (its first new frame) in every-frame CUT_FRAME grey pictures shown at `times`.
export async function findMatchedCuts(
  frames: GreyFrames,
  times: number[],
  signal?: AbortSignal,
): Promise<number[]> {
  signal?.throwIfAborted();
  const takeTurn = turnTaker(signal);
  const jumps: Jump[] = [];
  for (let f = 1; f < frames.count; f++) {
    await takeTurn();
    const jump = judge(frames, times, f);
    if (jump) jumps.push(jump);
  }
  const nearby = (f: number, most: number) =>
    jumps.filter(
      (j) => j.frame !== f && j.share <= most && Math.abs(times[j.frame]! - times[f]!) <= HELD_S,
    ).length;
  const isHeld = (f: number) =>
    nearby(f, HELD_FOUND) >= HELD_JUMPS &&
    layoutLikeness(frames.at(f - 1), frames.at(f)) >= HELD_LAYOUT;
  const cuts: number[] = [];
  for (const j of jumps) {
    if (!j.cut) continue;
    await takeTurn();
    if (j.cut === "clear" ? !isHeld(j.frame) : !nearby(j.frame, JUMP_FOUND))
      cuts.push(times[j.frame]!);
  }
  return cuts;
}

// Sources longer than this skip the finder: its every-frame pictures would fill hundreds of MB on disk.
const MAX_CUT_SOURCE_S = 20 * 60;
export const findsMatchedCuts = (durationS: number) => durationS <= MAX_CUT_SOURCE_S;

// Where the decode leaves the pictures and their times, beside the pass's own `frames` file.
export const cutFiles = (frames: string) => ({ grey: `${frames}.grey`, times: `${frames}.times` });

// pts_time of each frame in a metadata=print file.
export const parseFrameTimes = (text: string) =>
  [...text.matchAll(/pts_time:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));

// findMatchedCuts over the files a decode left; only the few pictures just used stay in memory.
export async function readMatchedCuts(
  frames: string,
  durationS: number,
  log?: Log,
  signal?: AbortSignal,
): Promise<number[]> {
  signal?.throwIfAborted();
  if (!findsMatchedCuts(durationS)) {
    log?.(`matched cuts skipped: source is over ${MAX_CUT_SOURCE_S / 60} minutes`);
    return [];
  }
  const files = cutFiles(frames);
  const times = parseFrameTimes(readFileSync(files.times, "utf8"));
  const file = openSync(files.grey, "r");
  const recent = new Map<number, GreyFrame>();
  try {
    const at = (f: number) => {
      const kept = recent.get(f);
      if (kept) return kept;
      const frame = new Uint8Array(CUT_FRAME_BYTES);
      if (readSync(file, frame, 0, CUT_FRAME_BYTES, f * CUT_FRAME_BYTES) !== CUT_FRAME_BYTES)
        throw new Error(`cut frames ended at ${f} of ${times.length}`);
      recent.set(f, frame);
      if (recent.size > 4) recent.delete(recent.keys().next().value!);
      return frame;
    };
    // Awaited here so the file stays open until the search ends.
    return await findMatchedCuts({ count: times.length, at }, times, signal);
  } finally {
    closeSync(file);
  }
}
