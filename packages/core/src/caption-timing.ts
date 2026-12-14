// Caption cue timing; adapts SubtitleEdit's Subtitle.RecalculateDisplayTime (MIT, b238bbd6).
// Ported from supa 7de30c35 packages/video-editorial/src/captions/caption-timing.ts.

import {
  CAPTION_LONG_PAUSE_US,
  captionEndsSentence,
  layoutCaptionLines,
  type CaptionChunk,
} from "./caption-chunking";
import type { CaptionChunkPreset, CaptionTimingRules } from "./caption-rules";

export const CAPTION_TIMING_RULE_IDS = [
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

export function captionReadingCharacters(text: string): number {
  return [...text.replace(/\r?\n/gu, "")].length;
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

// Refits cue times: starts snap onto nearby cuts, length is the longer of spoken and reading
// time clamped to min/max and the gap before the next cue, ends snap onto or clear of cuts,
// and a cue still short borrows free time before it (never across a cut). At least one frame.
export function fitCaptionTiming(
  cues: readonly TimedCaptionText[],
  rules: CaptionTimingRules,
  cutsUs: readonly number[],
  frameUs: number,
): FittedCaptionTiming[] {
  const gapUs = rules.minGapFrames * frameUs;
  const clearanceUs = rules.shotCutClearanceFrames * frameUs;
  const fitted: { startUs: number; endUs: number }[] = [];
  for (const [index, cue] of cues.entries()) {
    const previousEnd = fitted[index - 1]?.endUs;
    const floorUs = previousEnd === undefined ? 0 : previousEnd + gapUs;
    const minUs = captionMinDurationUs(cue.text, rules);
    const nextStart = cues[index + 1]?.startUs;
    const latestEnd = nextStart === undefined ? Number.POSITIVE_INFINITY : nextStart - gapUs;

    let startUs = cue.startUs;
    const cutBefore = cutsUs.find((cut) => cut < startUs && startUs - cut < clearanceUs);
    const cutAfter = cutsUs.find((cut) => cut - startUs >= 1 && cut - startUs < clearanceUs);
    if (cutBefore !== undefined && cutBefore >= floorUs) {
      startUs = cutBefore;
    } else if (cutAfter !== undefined) {
      if (cutAfter + minUs <= latestEnd) startUs = cutAfter;
      else if (cutAfter - clearanceUs >= floorUs) startUs = cutAfter - clearanceUs;
    }

    // Whole frames, so a cue rounded onto the frame grid never ends a fraction short.
    const neededFrames = Math.ceil(Math.max(minUs, readingUs(cue.text, rules)) / frameUs - 1e-6);
    const neededUs = Math.min(neededFrames * frameUs, rules.maxDurationUs);
    const duration = Math.min(Math.max(cue.endUs - startUs, neededUs), rules.maxDurationUs);
    let endUs = Math.min(startUs + duration, latestEnd);

    for (const cut of cutsUs) {
      const distance = cut - endUs;
      if (Math.abs(distance) < 1 || Math.abs(distance) >= clearanceUs) continue;
      if (distance > 0 && cut <= latestEnd && cut - startUs <= rules.maxDurationUs) {
        endUs = cut;
      } else if (distance < 0) {
        endUs = cut;
      } else {
        endUs = cut - clearanceUs;
      }
      break;
    }

    if (endUs - startUs < neededUs) {
      const lastCut = cutsUs.filter((cut) => cut <= startUs).reduce((a, b) => Math.max(a, b), -1);
      let borrowed = Math.max(floorUs, lastCut, endUs - neededUs);
      const cutNear = cutsUs.find((cut) => cut < borrowed && borrowed - cut < clearanceUs);
      if (cutNear !== undefined) borrowed = cutNear + clearanceUs;
      if (borrowed < startUs) startUs = borrowed;
    }
    endUs = Math.max(endUs, startUs + Math.max(1, Math.round(frameUs)));
    fitted.push({ startUs: Math.round(startUs), endUs: Math.round(endUs) });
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
        const sentence = captionEndsSentence(chunk.words.at(-1)?.text ?? "");
        candidates.push({ at: index, chunk: withNext, sentence });
      }
      const withPrevious =
        previous === undefined ? null : joinChunks(previous, chunk, preset, rules);
      if (withPrevious !== null && previous !== undefined) {
        const sentence = captionEndsSentence(previous.words.at(-1)?.text ?? "");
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
