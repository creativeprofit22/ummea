// Frame maths and snapping cuts to speech, never mid-word. Ported from supa 7de30c35
// packages/video-editorial/src/analysis/ (silence.ts, speech-sync.ts).

import type { SpeechRate, SpeechWord } from "./speech-words";

// ── Frame maths ────────────────────────────────────────────────────────────────────────────

const floorDiv = (a: number, b: number): number => {
  let q = Math.floor(a / b);
  if (q * b > a) q -= 1;
  else if ((q + 1) * b <= a) q += 1;
  return q;
};
const ceilDiv = (a: number, b: number): number => -floorDiv(-a, b);

export function speechFrameToUs(frame: number, rate: SpeechRate): number {
  return Math.round((frame * rate.denominator * 1_000_000) / rate.numerator);
}

export function speechUsToFrame(us: number, rate: SpeechRate): number {
  return Math.round((us * rate.numerator) / (rate.denominator * 1_000_000));
}

// Rounds inward (start up, end down) so a pause cut never trims into speech.
export function pausesToFrameRanges(
  pauses: readonly { startUs: number; endUs: number }[],
  rate: SpeechRate,
): { startFrame: number; endFrame: number }[] {
  const per = rate.denominator * 1_000_000;
  return pauses.flatMap((p) => {
    const startFrame = ceilDiv(Math.round(p.startUs) * rate.numerator, per);
    const endFrame = floorDiv(Math.round(p.endUs) * rate.numerator, per);
    return endFrame > startFrame ? [{ startFrame, endFrame }] : [];
  });
}

// ── Speech sync ────────────────────────────────────────────────────────────────────────────

export const SPEECH_SNAP_WINDOW_US = 500_000;
export const SPEECH_MIN_PAUSE_US = 150_000;
export const SPEECH_ON_VOICE_MIN_TOLERANCE_US = 40_000;

export interface SpeechSyncOptions {
  readonly rate?: SpeechRate;
  readonly minPauseUs?: number;
  readonly toleranceUs?: number;
  readonly windowUs?: number;
}

export type SpeechTarget = "word_start" | "word_end" | "pause";

export interface SpeechBoundary {
  readonly nearestUs: number;
  readonly offsetUs: number;
  readonly target: SpeechTarget;
  readonly midWord: boolean;
  readonly word?: SpeechWord;
}

function frameUs(rate: SpeechRate | undefined): number | null {
  if (rate === undefined || rate.numerator <= 0 || rate.denominator <= 0) return null;
  return (rate.denominator * 1_000_000) / rate.numerator;
}

// One frame, never under 40 ms; an explicit toleranceUs wins.
export function onVoiceToleranceUs(options: SpeechSyncOptions = {}): number {
  if (options.toleranceUs !== undefined) return options.toleranceUs;
  const frame = frameUs(options.rate);
  return Math.max(SPEECH_ON_VOICE_MIN_TOLERANCE_US, frame === null ? 0 : Math.round(frame));
}

interface Voiced {
  startUs: number;
  endUs: number;
}

interface SpeechIndex {
  readonly words: readonly SpeechWord[];
  readonly voiced: readonly Voiced[];
  readonly minPauseUs: number;
  readonly marginUs: number;
}

export function sortedWords(words: readonly SpeechWord[]): SpeechWord[] {
  return words
    .filter((w) => Number.isFinite(w.startUs) && Number.isFinite(w.endUs) && w.endUs > w.startUs)
    .sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs);
}

// Overlapping words (any speaker) join into one voiced span; touching words stay apart.
export function voicedSpans(sorted: readonly SpeechWord[]): Voiced[] {
  const voiced: Voiced[] = [];
  for (const word of sorted) {
    const last = voiced.at(-1);
    if (last !== undefined && word.startUs < last.endUs)
      last.endUs = Math.max(last.endUs, word.endUs);
    else voiced.push({ startUs: word.startUs, endUs: word.endUs });
  }
  return voiced;
}

function indexWords(words: readonly SpeechWord[], options: SpeechSyncOptions): SpeechIndex {
  const sorted = sortedWords(words);
  const frame = frameUs(options.rate);
  return {
    words: sorted,
    voiced: voicedSpans(sorted),
    minPauseUs: options.minPauseUs ?? SPEECH_MIN_PAUSE_US,
    marginUs: frame === null ? SPEECH_ON_VOICE_MIN_TOLERANCE_US / 2 : frame / 2,
  };
}

function inPause(index: SpeechIndex, us: number): boolean {
  const { voiced } = index;
  const first = voiced[0];
  const last = voiced.at(-1);
  if (first === undefined || last === undefined) return true;
  if (us <= first.startUs || us >= last.endUs) return true;
  for (let i = 0; i + 1 < voiced.length; i += 1) {
    const gapStart = voiced[i]?.endUs ?? 0;
    const gapEnd = voiced[i + 1]?.startUs ?? 0;
    if (us >= gapStart && us <= gapEnd) return gapEnd - gapStart >= index.minPauseUs;
  }
  return false;
}

function boundaryIn(index: SpeechIndex, us: number): SpeechBoundary {
  const word = index.words.find(
    (w) => us > w.startUs + index.marginUs && us < w.endUs - index.marginUs,
  );
  if (word === undefined && inPause(index, us)) {
    const edge = index.voiced.find((span) => span.startUs === us || span.endUs === us);
    const target: SpeechTarget =
      edge === undefined ? "pause" : edge.startUs === us ? "word_start" : "word_end";
    return { nearestUs: us, offsetUs: 0, target, midWord: false };
  }
  let best: { nearestUs: number; offsetUs: number; target: SpeechTarget } = {
    nearestUs: us,
    offsetUs: Number.POSITIVE_INFINITY,
    target: "pause",
  };
  for (const span of index.voiced) {
    const startOffset = Math.abs(span.startUs - us);
    if (
      startOffset < best.offsetUs ||
      (startOffset === best.offsetUs && best.target === "word_end")
    ) {
      best = { nearestUs: span.startUs, offsetUs: startOffset, target: "word_start" };
    }
    const endOffset = Math.abs(span.endUs - us);
    if (endOffset < best.offsetUs) {
      best = { nearestUs: span.endUs, offsetUs: endOffset, target: "word_end" };
    }
  }
  if (!Number.isFinite(best.offsetUs)) best = { ...best, offsetUs: 0 };
  return word === undefined ? { ...best, midWord: false } : { ...best, midWord: true, word };
}

// Nearest speech boundary to `us`, and whether `us` falls inside a word.
export function speechBoundaryAt(
  us: number,
  words: readonly SpeechWord[],
  options: SpeechSyncOptions = {},
): SpeechBoundary {
  return boundaryIn(indexWords(words, options), us);
}

export interface SnapCut {
  readonly id: string;
  readonly frame: number;
  readonly minFrame: number;
  readonly maxFrame: number;
}

export interface SnapMove {
  readonly cutId: string;
  readonly fromFrame: number;
  readonly toFrame: number;
  readonly offsetUs: number;
  readonly target: SpeechTarget;
}

export interface SpeechSnapPlan {
  readonly moves: readonly SnapMove[];
  // Cuts that stay where they are, with a plain note.
  readonly left: readonly { readonly cutId: string; readonly note: string }[];
}

export const SNAP_NOTES = {
  noWords: "no transcript words",
  onVoice: "already on a word edge",
  noRoom: "no room in the item's handles",
  outOfReach: "no word edge within 0.5 s",
} as const;

const TARGET_RANK: Readonly<Record<SpeechTarget, number>> = {
  word_start: 0,
  pause: 1,
  word_end: 2,
};

interface SnapContext {
  readonly index: SpeechIndex;
  readonly rate: SpeechRate;
  readonly toleranceUs: number;
  readonly windowUs: number;
}

interface SnapPick {
  readonly frame: number;
  readonly target: SpeechTarget;
  readonly offsetUs: number;
}

type SnapNote = { readonly cutId: string; readonly note: string };

function onVoice(boundary: SpeechBoundary, toleranceUs: number): boolean {
  return !boundary.midWord && boundary.offsetUs <= toleranceUs;
}

// Closer frame wins, then word start over pause over word end, then the smaller offset.
function isBetterPick(pick: SnapPick, best: SnapPick, fromFrame: number): boolean {
  const distance = Math.abs(pick.frame - fromFrame) - Math.abs(best.frame - fromFrame);
  if (distance !== 0) return distance < 0;
  const rank = TARGET_RANK[pick.target] - TARGET_RANK[best.target];
  if (rank !== 0) return rank < 0;
  return pick.offsetUs < best.offsetUs;
}

// A frame other than the cut's own, inside the window, that sits on the voice.
function voiceFrame(frame: number, cut: SnapCut, atUs: number, ctx: SnapContext): SnapPick | null {
  if (frame === cut.frame) return null;
  const frameAtUs = speechFrameToUs(frame, ctx.rate);
  if (Math.abs(frameAtUs - atUs) > ctx.windowUs) return null;
  const boundary = boundaryIn(ctx.index, frameAtUs);
  if (!onVoice(boundary, ctx.toleranceUs)) return null;
  return { frame, target: boundary.target, offsetUs: boundary.offsetUs };
}

function searchSnap(
  cut: SnapCut,
  atUs: number,
  ctx: SnapContext,
): { best: SnapPick | null; anyInWindow: boolean } {
  const firstFrame = Math.max(0, speechUsToFrame(atUs - ctx.windowUs, ctx.rate) - 1);
  const lastFrame = speechUsToFrame(atUs + ctx.windowUs, ctx.rate) + 1;
  let best: SnapPick | null = null;
  let anyInWindow = false;
  for (let frame = firstFrame; frame <= lastFrame; frame += 1) {
    const pick = voiceFrame(frame, cut, atUs, ctx);
    if (pick === null) continue;
    anyInWindow = true;
    if (frame < cut.minFrame || frame > cut.maxFrame) continue;
    if (best === null || isBetterPick(pick, best, cut.frame)) best = pick;
  }
  return { best, anyInWindow };
}

function snapCut(cut: SnapCut, ctx: SnapContext): SnapMove | SnapNote {
  const atUs = speechFrameToUs(cut.frame, ctx.rate);
  if (onVoice(boundaryIn(ctx.index, atUs), ctx.toleranceUs)) {
    return { cutId: cut.id, note: SNAP_NOTES.onVoice };
  }
  const { best, anyInWindow } = searchSnap(cut, atUs, ctx);
  if (best === null) {
    return { cutId: cut.id, note: anyInWindow ? SNAP_NOTES.noRoom : SNAP_NOTES.outOfReach };
  }
  return {
    cutId: cut.id,
    fromFrame: cut.frame,
    toFrame: best.frame,
    offsetUs: speechFrameToUs(best.frame, ctx.rate) - atUs,
    target: best.target,
  };
}

// Moves each cut to the nearest frame on the voice (word start, word end or pause, never
// mid-word) inside the search window and its handles. Word starts win ties.
export function planSpeechSnap(
  cuts: readonly SnapCut[],
  words: readonly SpeechWord[],
  rate: SpeechRate,
  options: SpeechSyncOptions = {},
): SpeechSnapPlan {
  const withRate = { ...options, rate };
  const index = indexWords(words, withRate);
  if (index.words.length === 0) {
    return { moves: [], left: cuts.map((cut) => ({ cutId: cut.id, note: SNAP_NOTES.noWords })) };
  }
  const ctx: SnapContext = {
    index,
    rate,
    toleranceUs: onVoiceToleranceUs(withRate),
    windowUs: options.windowUs ?? SPEECH_SNAP_WINDOW_US,
  };
  const moves: SnapMove[] = [];
  const left: SnapNote[] = [];
  for (const cut of cuts) {
    const result = snapCut(cut, ctx);
    if ("note" in result) left.push(result);
    else moves.push(result);
  }
  return { moves, left };
}

// The frame for a speech time that never lands mid-word: the nearest frame when clear of
// words, else the neighbour on the `prefer` side (before a start, after an end).
export function frameForSpeechTime(
  us: number,
  words: readonly SpeechWord[],
  rate: SpeechRate,
  prefer: "start" | "end" = "start",
): number {
  const index = indexWords(words, { rate });
  const exact = (us * rate.numerator) / (rate.denominator * 1_000_000);
  const nearest = Math.max(0, Math.round(exact));
  const before = Math.max(0, Math.floor(exact));
  const after = Math.max(0, Math.ceil(exact));
  const order = prefer === "start" ? [nearest, before, after] : [nearest, after, before];
  for (const frame of order) {
    if (!boundaryIn(index, speechFrameToUs(frame, rate)).midWord) return frame;
  }
  return prefer === "start" ? before : after;
}
