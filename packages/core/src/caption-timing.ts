// Caption cue timing; adapts SubtitleEdit's Subtitle.RecalculateDisplayTime (MIT, b238bbd6).
// Ported from supa 7de30c35 packages/video-editorial/src/captions/caption-timing.ts.

import { CAPTION_LONG_PAUSE_US, layoutCaptionLines, type CaptionChunk } from "./caption-chunking";
import type { CaptionChunkPreset, CaptionTimingRules } from "./caption-rules";
import { endsSentence, textLength } from "./speech-words";

const CAPTION_TIMING_RULE_IDS = [
  "min_duration",
  "max_duration",
  "reading_speed",
  "min_gap",
  "shot_cut",
] as const;
export type CaptionTimingRuleId = (typeof CAPTION_TIMING_RULE_IDS)[number];

export interface TimedCaptionText {
  readonly startUs: number;
  readonly endUs: number;
  readonly text: string;
}

// unmetRules is advice only: nothing refuses a cue for it.
export interface FittedCaptionTiming {
  readonly startUs: number;
  readonly endUs: number;
  readonly unmetRules: readonly CaptionTimingRuleId[];
}

function captionReadingCharacters(text: string): number {
  return textLength(text.replace(/\r?\n/gu, ""));
}

export function captionMinDurationUs(text: string, rules: CaptionTimingRules): number {
  if (rules.minDurationPerWordUs === undefined) return rules.minDurationUs;
  const words = Math.max(1, text.split(/\s+/u).filter((word) => word.length > 0).length);
  return Math.min(rules.minDurationUs, words * rules.minDurationPerWordUs);
}

function readingUs(text: string, rules: CaptionTimingRules): number {
  return Math.ceil((captionReadingCharacters(text) / rules.maxCharactersPerSecond) * 1_000_000);
}

function nearCut(edgeUs: number, cutsUs: readonly number[], clearanceUs: number): boolean {
  return cutsUs.some((cut) => {
    const distance = Math.abs(edgeUs - cut);
    // A microsecond either way: fitted times round to whole microseconds.
    return distance > 1 && distance <= clearanceUs - 1;
  });
}

function unmetFor(
  cue: TimedCaptionText,
  nextStartUs: number | undefined,
  rules: CaptionTimingRules,
  cutsUs: readonly number[],
  frameUs: number,
): CaptionTimingRuleId[] {
  const duration = cue.endUs - cue.startUs;
  const unmet: CaptionTimingRuleId[] = [];
  if (duration < captionMinDurationUs(cue.text, rules) - 1) unmet.push("min_duration");
  if (duration > rules.maxDurationUs + 1) unmet.push("max_duration");
  if (duration < readingUs(cue.text, rules) - 1) unmet.push("reading_speed");
  if (nextStartUs !== undefined && nextStartUs - cue.endUs < rules.minGapFrames * frameUs - 1) {
    unmet.push("min_gap");
  }
  const clearanceUs = rules.shotCutClearanceFrames * frameUs;
  if (nearCut(cue.startUs, cutsUs, clearanceUs) || nearCut(cue.endUs, cutsUs, clearanceUs)) {
    unmet.push("shot_cut");
  }
  return unmet;
}

// The rules each cue (sorted by start) breaks; cutsUs on the same clock.
export function captionTimingViolations(
  cues: readonly TimedCaptionText[],
  rules: CaptionTimingRules,
  cutsUs: readonly number[],
  frameUs: number,
): CaptionTimingRuleId[][] {
  return cues.map((cue, index) => unmetFor(cue, cues[index + 1]?.startUs, rules, cutsUs, frameUs));
}

interface FitContext {
  readonly rules: CaptionTimingRules;
  readonly cutsUs: readonly number[];
  readonly frameUs: number;
  readonly gapUs: number;
  readonly clearanceUs: number;
}

interface CueTimes {
  startUs: number;
  endUs: number;
}

// Snaps a start onto a cut just before it (if past the floor), else onto a cut just after it,
// or clear before that cut when the cue would not fit after it.
function snapStart(
  startUs: number,
  floorUs: number,
  minUs: number,
  latestEnd: number,
  { cutsUs, clearanceUs }: FitContext,
): number {
  const cutBefore = cutsUs.find((cut) => cut < startUs && startUs - cut < clearanceUs);
  if (cutBefore !== undefined && cutBefore >= floorUs) return cutBefore;
  const cutAfter = cutsUs.find((cut) => cut - startUs >= 1 && cut - startUs < clearanceUs);
  if (cutAfter === undefined) return startUs;
  if (cutAfter + minUs <= latestEnd) return cutAfter;
  return cutAfter - clearanceUs >= floorUs ? cutAfter - clearanceUs : startUs;
}

// Whole frames, so a cue rounded onto the frame grid never ends a fraction short.
function neededDurationUs(text: string, minUs: number, { rules, frameUs }: FitContext): number {
  const neededFrames = Math.ceil(Math.max(minUs, readingUs(text, rules)) / frameUs - 1e-6);
  return Math.min(neededFrames * frameUs, rules.maxDurationUs);
}

// Snaps an end near a cut onto it when allowed, else pulls it back clear of the cut.
function snapEnd(
  endUs: number,
  startUs: number,
  latestEnd: number,
  { rules, cutsUs, clearanceUs }: FitContext,
): number {
  const cut = cutsUs.find((candidate) => {
    const distance = Math.abs(candidate - endUs);
    return !(distance < 1 || distance >= clearanceUs);
  });
  if (cut === undefined) return endUs;
  if (cut < endUs) return cut;
  if (cut <= latestEnd && cut - startUs <= rules.maxDurationUs) return cut;
  return cut - clearanceUs;
}

// Moves a start earlier into free time after the floor, never across a cut.
function borrowStart(
  times: CueTimes,
  floorUs: number,
  neededUs: number,
  { cutsUs, clearanceUs }: FitContext,
): number {
  const { startUs, endUs } = times;
  const lastCut = cutsUs.filter((cut) => cut <= startUs).reduce((a, b) => Math.max(a, b), -1);
  const borrowed = Math.max(floorUs, lastCut, endUs - neededUs);
  const cutNear = cutsUs.find((cut) => cut < borrowed && borrowed - cut < clearanceUs);
  const earliest = cutNear === undefined ? borrowed : cutNear + clearanceUs;
  return earliest < startUs ? earliest : startUs;
}

function fitCue(
  cue: TimedCaptionText,
  previousEnd: number | undefined,
  nextStart: number | undefined,
  ctx: FitContext,
): CueTimes {
  const { rules, frameUs, gapUs } = ctx;
  const floorUs = previousEnd === undefined ? 0 : previousEnd + gapUs;
  const latestEnd = nextStart === undefined ? Number.POSITIVE_INFINITY : nextStart - gapUs;
  const minUs = captionMinDurationUs(cue.text, rules);

  let startUs = snapStart(cue.startUs, floorUs, minUs, latestEnd, ctx);
  const neededUs = neededDurationUs(cue.text, minUs, ctx);
  const duration = Math.min(Math.max(cue.endUs - startUs, neededUs), rules.maxDurationUs);
  const endUs = snapEnd(Math.min(startUs + duration, latestEnd), startUs, latestEnd, ctx);

  if (endUs - startUs < neededUs) startUs = borrowStart({ startUs, endUs }, floorUs, neededUs, ctx);
  const flooredEnd = Math.max(endUs, startUs + Math.max(1, Math.round(frameUs)));
  return { startUs: Math.round(startUs), endUs: Math.round(flooredEnd) };
}

// Refits cue times: starts snap onto nearby cuts, length is the longer of spoken and reading
// time clamped to min/max and the gap before the next cue, ends snap onto or clear of cuts,
// and a cue still short borrows free time before it (never across a cut). At least one frame.
export function fitCaptionTiming(
  cues: readonly TimedCaptionText[],
  rules: CaptionTimingRules,
  cutsUs: readonly number[],
  frameUs: number,
): FittedCaptionTiming[] {
  const ctx: FitContext = {
    rules,
    cutsUs,
    frameUs,
    gapUs: rules.minGapFrames * frameUs,
    clearanceUs: rules.shotCutClearanceFrames * frameUs,
  };
  const fitted: CueTimes[] = [];
  for (const [index, cue] of cues.entries()) {
    fitted.push(fitCue(cue, fitted[index - 1]?.endUs, cues[index + 1]?.startUs, ctx));
  }
  return fitted.map((times, index) => ({
    ...times,
    unmetRules: unmetFor(
      { ...times, text: cues[index]?.text ?? "" },
      fitted[index + 1]?.startUs,
      rules,
      cutsUs,
      frameUs,
    ),
  }));
}

function joinChunks(
  first: CaptionChunk,
  second: CaptionChunk,
  preset: CaptionChunkPreset,
  rules: CaptionTimingRules,
): CaptionChunk | null {
  const words = [...first.words, ...second.words];
  if (words.length > preset.maxWords) return null;
  const pauseUs = (second.words[0]?.startUs ?? second.startUs) - (first.words.at(-1)?.endUs ?? 0);
  if (pauseUs >= CAPTION_LONG_PAUSE_US) return null;
  const endUs = Math.max(first.endUs, second.endUs);
  if (endUs - first.startUs > rules.maxDurationUs) return null;
  const lines = layoutCaptionLines(
    words.map(({ text }) => text),
    preset,
  );
  if (lines === null) return null;
  return { firstWordIndex: first.firstWordIndex, words, lines, startUs: first.startUs, endUs };
}

// Joins a cue too short for its minimum or reading time with a neighbour when the joined cue
// still fits the caps, spans no long pause and stays under the max; prefers a phrase join
// over a sentence join. Repeats until nothing joins.
export function joinShortCaptionChunks(
  chunks: readonly CaptionChunk[],
  preset: CaptionChunkPreset,
  rules: CaptionTimingRules,
  cutsUs: readonly number[],
  frameUs: number,
): CaptionChunk[] {
  let current = [...chunks];
  for (let round = 0; round < chunks.length; round += 1) {
    const fitted = fitCaptionTiming(
      current.map((chunk) => ({
        startUs: chunk.startUs,
        endUs: chunk.endUs,
        text: chunk.lines.join("\n"),
      })),
      rules,
      cutsUs,
      frameUs,
    );
    let joined = false;
    for (const [index, fit] of fitted.entries()) {
      if (!fit.unmetRules.some((rule) => rule === "min_duration" || rule === "reading_speed")) {
        continue;
      }
      const chunk = current[index];
      if (chunk === undefined) continue;
      const candidates: { at: number; chunk: CaptionChunk; sentence: boolean }[] = [];
      const next = current[index + 1];
      const previous = current[index - 1];
      const withNext = next === undefined ? null : joinChunks(chunk, next, preset, rules);
      if (withNext !== null) {
        const sentence = endsSentence(chunk.words.at(-1)?.text ?? "");
        candidates.push({ at: index, chunk: withNext, sentence });
      }
      const withPrevious =
        previous === undefined ? null : joinChunks(previous, chunk, preset, rules);
      if (withPrevious !== null && previous !== undefined) {
        const sentence = endsSentence(previous.words.at(-1)?.text ?? "");
        candidates.push({ at: index - 1, chunk: withPrevious, sentence });
      }
      const best = candidates.find(({ sentence }) => !sentence) ?? candidates[0];
      if (best === undefined) continue;
      current = [...current.slice(0, best.at), best.chunk, ...current.slice(best.at + 2)];
      joined = true;
      break;
    }
    if (!joined) break;
  }
  return current;
}
