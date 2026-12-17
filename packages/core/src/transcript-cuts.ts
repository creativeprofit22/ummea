// Transcript cut finders: filler, retake and long-pause candidates, snapped to frames never
// mid-word. Advice only; the agent removes what it wants with rippleDelete.
// Ported from supa 7de30c35 packages/video-editorial/src/analysis/ (script-alignment.ts,
// filler-words.ts, silence.ts, speech-sync.ts); keep lists, scores and reason fields left out.

import { detectFillerRanges } from "./fillers";
import { alignScriptTokens, normalizeToken } from "./script-alignment";
import {
  SPEECH_MIN_PAUSE_US,
  frameForSpeechTime,
  pausesToFrameRanges,
  sortedWords,
  voicedSpans,
} from "./speech-sync";
import {
  toSpeechWords,
  type SpeechRate,
  type SpeechWord,
  type TranscriptWord,
} from "./speech-words";

export * from "./fillers";
export * from "./script-alignment";
export * from "./speech-words";
export {
  speechFrameToUs,
  speechUsToFrame,
  pausesToFrameRanges,
  SPEECH_SNAP_WINDOW_US,
  SPEECH_MIN_PAUSE_US,
  SPEECH_ON_VOICE_MIN_TOLERANCE_US,
  onVoiceToleranceUs,
  speechBoundaryAt,
  SNAP_NOTES,
  planSpeechSnap,
  frameForSpeechTime,
  type SpeechSyncOptions,
  type SpeechTarget,
  type SpeechBoundary,
  type SnapCut,
  type SnapMove,
  type SpeechSnapPlan,
} from "./speech-sync";

export const LONG_PAUSE_US = 700_000;
// Breath kept on each side of a long pause.
const PAUSE_KEEP_US = 150_000;
const MAX_PHRASE_TOKENS = 60;

export type CandidateKind = "filler" | "retake" | "pause";

export interface Candidate {
  readonly kind: CandidateKind;
  readonly text: string;
  readonly startUs: number;
  readonly endUs: number;
}

export interface Retake {
  readonly text: string;
  readonly startUs: number;
  // Start of the take that replaces it, so the gap between goes too.
  readonly endUs: number;
}

const SENTENCE_END = /[.!?…。！？]["')\]]*$/u;

function phrases(words: readonly SpeechWord[]): SpeechWord[][] {
  const out: SpeechWord[][] = [];
  let current: SpeechWord[] = [];
  for (const word of words) {
    const prev = current.at(-1);
    if (prev && word.startUs - prev.endUs >= SPEECH_MIN_PAUSE_US) {
      out.push(current);
      current = [];
    }
    current.push(word);
    if (SENTENCE_END.test(word.text.trim())) {
      out.push(current);
      current = [];
    }
  }
  if (current.length > 0) out.push(current);
  return out;
}

// A phrase is a retake when at least half its tokens (and at least two) align to the start
// of the next phrase; the later take wins.
export function findRetakes(words: readonly TranscriptWord[]): Retake[] {
  const list = phrases(sortedWords(toSpeechWords(words)));
  const out: Retake[] = [];
  for (let p = 0; p + 1 < list.length; p += 1) {
    const take = list[p]!.slice(-MAX_PHRASE_TOKENS);
    const next = list[p + 1]!;
    const tokens = take.map((w) => w.text);
    const total = tokens.filter((t) => normalizeToken(t).length > 0).length;
    if (total < 2) continue;
    const head = next.slice(0, total + 2).map((w) => w.text);
    const aligned = alignScriptTokens(tokens, head);
    if (!aligned.ok) continue;
    const hits = aligned.matches.filter((m): m is number => m !== null);
    if (hits.length < 2 || hits.length * 2 < total || Math.min(...hits) > 1) continue;
    out.push({
      text: take.map((w) => w.text).join(" "),
      startUs: take[0]!.startUs,
      endUs: next[0]!.startUs,
    });
  }
  return out;
}

// Gaps between words of at least minUs, trimmed by PAUSE_KEEP_US on each side.
export function findPauses(
  words: readonly TranscriptWord[],
  minUs: number = LONG_PAUSE_US,
): { startUs: number; endUs: number }[] {
  const voiced = voicedSpans(sortedWords(toSpeechWords(words)));
  const out: { startUs: number; endUs: number }[] = [];
  for (let i = 0; i + 1 < voiced.length; i += 1) {
    const gapStart = voiced[i]!.endUs;
    const gapEnd = voiced[i + 1]!.startUs;
    if (gapEnd - gapStart < minUs) continue;
    const startUs = gapStart + PAUSE_KEEP_US;
    const endUs = gapEnd - PAUSE_KEEP_US;
    if (endUs > startUs) out.push({ startUs, endUs });
  }
  return out;
}

// Every candidate in source microseconds, sorted by start.
export function findCandidates(words: readonly TranscriptWord[]): Candidate[] {
  const speech = toSpeechWords(words);
  const fillers = detectFillerRanges(speech).map((f): Candidate => ({
    kind: "filler",
    text: f.text,
    startUs: f.startUs,
    endUs: f.endUs,
  }));
  const retakes = findRetakes(words).map((r): Candidate => ({ kind: "retake", ...r }));
  const pauses = findPauses(words).map((p): Candidate => ({ kind: "pause", text: "", ...p }));
  return [...fillers, ...retakes, ...pauses].sort(
    (a, b) => a.startUs - b.startUs || a.endUs - b.endUs,
  );
}

export interface CutCandidate {
  readonly kind: CandidateKind;
  readonly text: string;
  readonly startFrame: number;
  // First frame kept (half-open), as rippleDelete takes it.
  readonly endFrame: number;
}

// The item placing the transcript's source: sequence frames `in`..`out`, starting at source
// frame `sourceIn`, all at the sequence rate. timeRatio stretches an audio item (2 = twice as long).
export interface CutItem {
  readonly in: number;
  readonly out: number;
  readonly sourceIn: number;
  readonly timeRatio?: number;
}

// Source frame to the item's sequence frame, as itemFrameAt maps it.
export function cutItemFrame(item: CutItem, sourceFrame: number): number {
  return item.in + Math.round((sourceFrame - item.sourceIn) * (item.timeRatio ?? 1));
}

// Sequence frame back to the item's source frame.
export function cutItemSourceFrame(item: CutItem, frame: number): number {
  return item.sourceIn + Math.round((frame - item.in) / (item.timeRatio ?? 1));
}

// Candidates in the item's sequence frames; ranges not fully inside the item are dropped.
export function cutCandidates(
  words: readonly TranscriptWord[],
  { rate, item }: { rate: SpeechRate; item: CutItem },
): CutCandidate[] {
  const speech = toSpeechWords(words);
  const out: CutCandidate[] = [];
  for (const c of findCandidates(words)) {
    let start: number;
    let end: number;
    if (c.kind === "pause") {
      const r = pausesToFrameRanges([c], rate)[0];
      if (!r) continue;
      start = r.startFrame;
      end = r.endFrame;
    } else {
      start = frameForSpeechTime(c.startUs, speech, rate, "start");
      end = frameForSpeechTime(c.endUs, speech, rate, "end");
    }
    const startFrame = cutItemFrame(item, start);
    const endFrame = cutItemFrame(item, end);
    if (endFrame <= startFrame || startFrame < item.in || endFrame > item.out) continue;
    out.push({ kind: c.kind, text: c.text, startFrame, endFrame });
  }
  return out;
}
