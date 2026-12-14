// Caption chunking, timing and word retiming from word-timed transcripts. Cue timing adapts
// SubtitleEdit's Subtitle.RecalculateDisplayTime (MIT, b238bbd6).
// Ported from supa 7de30c35 packages/video-editorial/src/captions/ (caption-chunking.ts,
// caption-timing.ts, caption-words.ts); presets now come from the style preset's caption group.

import { CommandError, derivedItemId, type Command } from "./commands";
import { DEFAULT_STYLE_PRESET, type StylePreset } from "./style-preset";
import type { CaptionWord, Sequence, TimelineItem } from "./timeline";
import { alignScriptTokens, type SpeechWord } from "./transcript-cuts";

// ── Rules from the style preset ────────────────────────────────────────────────────────────

export interface CaptionChunkPreset {
  readonly maxWords: number;
  readonly maxLines: 1 | 2;
  readonly maxCharactersPerLine: number;
}

export interface CaptionTimingRules {
  readonly minDurationUs: number;
  // When set, a cue of few words needs only this much per word (never more than minDurationUs).
  readonly minDurationPerWordUs?: number;
  readonly maxDurationUs: number;
  // Characters per second; line breaks not counted, spaces counted.
  readonly maxCharactersPerSecond: number;
  readonly minGapFrames: number;
  // A cue edge closer than this to a cut (but not on it) flickers across it.
  readonly shotCutClearanceFrames: number;
}

export interface CaptionRules {
  readonly chunk: CaptionChunkPreset;
  readonly timing: CaptionTimingRules;
}

const toUs = (seconds: number) => Math.round(seconds * 1_000_000);

// Taller-than-wide frames use the vertical fields; everything else the wide ones.
export function captionRules(
  caption: Readonly<StylePreset["caption"]>,
  width: number,
  height: number,
): CaptionRules {
  const timingBase = {
    minDurationUs: toUs(caption.minOnScreenS),
    minGapFrames: caption.minGapFrames,
    shotCutClearanceFrames: caption.cutClearanceFrames,
  };
  if (height > width) {
    return {
      chunk: {
        maxWords: caption.maxWordsVertical,
        maxLines: caption.maxLinesVertical as 1 | 2,
        maxCharactersPerLine: caption.maxCharsPerLineVertical,
      },
      timing: {
        ...timingBase,
        minDurationPerWordUs: toUs(caption.minOnScreenPerWordVerticalS),
        maxDurationUs: toUs(caption.maxOnScreenVerticalS),
        maxCharactersPerSecond: caption.readingSpeedVertical,
      },
    };
  }
  return {
    chunk: {
      maxWords: caption.maxWordsWide,
      maxLines: caption.maxLinesWide as 1 | 2,
      maxCharactersPerLine: caption.maxCharsPerLineWide,
    },
    timing: {
      ...timingBase,
      maxDurationUs: toUs(caption.maxOnScreenWideS),
      maxCharactersPerSecond: caption.readingSpeedWide,
    },
  };
}

// ── Chunking ───────────────────────────────────────────────────────────────────────────────

// A silence this long is a good place to break when a cue must end.
export const CAPTION_PAUSE_BREAK_US = 250_000;
// A silence this long always ends a cue, so no cue spans dead air.
export const CAPTION_LONG_PAUSE_US = 1_000_000;

const PHRASE_END = /[.,;:?!]["'”’)\]]*$/u;
const SENTENCE_END = /[.?!]["'”’)\]]*$/u;

export function captionEndsSentence(text: string): boolean {
  return SENTENCE_END.test(text);
}

export interface CaptionChunk {
  readonly firstWordIndex: number;
  readonly words: readonly SpeechWord[];
  readonly lines: readonly string[];
  readonly startUs: number;
  readonly endUs: number;
}

// At most maxLines lines, balancing two; null when they don't fit. A single word always fits.
export function layoutCaptionLines(
  texts: readonly string[],
  preset: CaptionChunkPreset,
): string[] | null {
  if (texts.length === 0) return null;
  const whole = texts.join(" ");
  if (texts.length === 1 || whole.length <= preset.maxCharactersPerLine) {
    return [whole];
  }
  if (preset.maxLines < 2) return null;
  let best: string[] | null = null;
  let bestLongest = Number.POSITIVE_INFINITY;
  for (let split = 1; split < texts.length; split += 1) {
    const first = texts.slice(0, split).join(" ");
    const second = texts.slice(split).join(" ");
    const longest = Math.max(first.length, second.length);
    if (longest <= preset.maxCharactersPerLine && longest < bestLongest) {
      best = [first, second];
      bestLongest = longest;
    }
  }
  return best;
}

function fits(words: readonly SpeechWord[], preset: CaptionChunkPreset): boolean {
  if (words.length === 1) return true;
  if (words.length > preset.maxWords) return false;
  return (
    layoutCaptionLines(
      words.map(({ text }) => text),
      preset,
    ) !== null
  );
}

// Where to end a too-full chunk: after the latest phrase end, else at the longest pause.
function breakPoint(words: readonly SpeechWord[]): number {
  for (let end = words.length - 1; end >= 1; end -= 1) {
    if (PHRASE_END.test(words[end - 1]?.text ?? "")) return end;
  }
  let best = words.length;
  let bestGap = CAPTION_PAUSE_BREAK_US - 1;
  for (let end = 1; end < words.length; end += 1) {
    const gap = (words[end]?.startUs ?? 0) - (words[end - 1]?.endUs ?? 0);
    if (gap > bestGap) {
      best = end;
      bestGap = gap;
    }
  }
  return best;
}

// Groups time-ordered words into cues; every word lands in one cue, in order, never split.
// A cue ends after a sentence end or before a long pause; an overflowing cue breaks at its
// latest phrase end, else its longest pause, else before the word that doesn't fit.
export function chunkCaptionWords(
  words: readonly SpeechWord[],
  preset: CaptionChunkPreset,
): CaptionChunk[] {
  const chunks: CaptionChunk[] = [];
  let pending: { word: SpeechWord; index: number }[] = [];

  const emit = (count: number): void => {
    const taken = pending.slice(0, count);
    pending = pending.slice(count);
    const first = taken[0];
    const last = taken.at(-1);
    if (first === undefined || last === undefined) return;
    const chunkWords = taken.map(({ word }) => word);
    chunks.push({
      firstWordIndex: first.index,
      words: chunkWords,
      lines: layoutCaptionLines(
        chunkWords.map(({ text }) => text),
        preset,
      ) ?? [chunkWords.map(({ text }) => text).join(" ")],
      startUs: first.word.startUs,
      endUs: Math.max(...chunkWords.map(({ endUs }) => endUs)),
    });
  };

  for (const [index, raw] of words.entries()) {
    const text = raw.text.trim();
    if (text.length === 0) continue;
    const word: SpeechWord = { text, startUs: raw.startUs, endUs: raw.endUs };
    const previous = pending.at(-1);
    if (previous !== undefined && word.startUs - previous.word.endUs >= CAPTION_LONG_PAUSE_US) {
      emit(pending.length);
    }
    pending.push({ word, index });
    while (
      pending.length > 1 &&
      !fits(
        pending.map(({ word: w }) => w),
        preset,
      )
    ) {
      const without = pending.slice(0, -1).map(({ word: w }) => w);
      emit(breakPoint(without));
    }
    if (SENTENCE_END.test(text)) emit(pending.length);
  }
  emit(pending.length);
  return chunks;
}

// Wraps lines longer than maxChars (Unicode scalars) at spaces; keeps the text's own breaks
// and never splits a word.
export function wrapCaptionText(text: string, maxChars: number): string {
  const length = (value: string) => [...value].length;
  return text
    .split("\n")
    .flatMap((line) => {
      if (length(line) <= maxChars) return [line];
      const wrapped: string[] = [];
      let current = "";
      for (const word of line.split(/\s+/u).filter((part) => part.length > 0)) {
        if (current.length === 0) current = word;
        else if (length(current) + 1 + length(word) <= maxChars) current = `${current} ${word}`;
        else {
          wrapped.push(current);
          current = word;
        }
      }
      if (current.length > 0) wrapped.push(current);
      return wrapped;
    })
    .join("\n");
}

// ── Timing ─────────────────────────────────────────────────────────────────────────────────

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

// ── Word retiming after a text edit ────────────────────────────────────────────────────────

export function captionTextWords(text: string): string[] {
  return text.split(/\s+/u).filter((word) => word.length > 0);
}

interface Anchor {
  readonly startUs: number;
  readonly endUs: number;
}

function spread(
  texts: readonly string[],
  fromUs: number,
  toUs: number,
): { startUs: number; endUs: number }[] {
  const weights = texts.map((text) => Math.max(1, [...text].length));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const span = toUs - fromUs;
  const bounds = [fromUs];
  let cumulative = 0;
  for (const [index, weight] of weights.entries()) {
    cumulative += weight;
    const ideal = fromUs + Math.round((span * cumulative) / total);
    const previous = bounds[index] ?? fromUs;
    const latest = toUs - (weights.length - 1 - index);
    bounds.push(Math.min(Math.max(ideal, previous + 1), latest));
  }
  return texts.map((_, index) => ({
    startUs: bounds[index] ?? fromUs,
    endUs: bounds[index + 1] ?? toUs,
  }));
}

interface Cue {
  readonly startUs: number;
  readonly endUs: number;
}

function clampAnchor(old: SpeechWord | undefined, cue: Cue): Anchor | null {
  if (old === undefined) return null;
  const clamp = (us: number) => Math.max(cue.startUs, Math.min(us, cue.endUs));
  const startUs = clamp(old.startUs);
  const endUs = clamp(old.endUs);
  return startUs < endUs ? { startUs, endUs } : null;
}

function matchAnchors(
  texts: readonly string[],
  oldWords: readonly SpeechWord[],
  cue: Cue,
): (Anchor | null)[] {
  const alignment = alignScriptTokens(
    texts,
    oldWords.map(({ text }) => text),
  );
  if (!alignment.ok) return texts.map(() => null);
  return texts.map((_, index) => {
    const match = alignment.matches[index];
    return clampAnchor(typeof match === "number" ? oldWords[match] : undefined, cue);
  });
}

// Drops anchors that would run backwards, keeping the earlier one.
function dropBackwardAnchors(anchors: (Anchor | null)[]): void {
  let lastStart = Number.NEGATIVE_INFINITY;
  for (const [index, anchor] of anchors.entries()) {
    if (anchor === null) continue;
    if (anchor.startUs < lastStart) anchors[index] = null;
    else lastStart = anchor.startUs;
  }
}

function emptyRunEnd(placed: readonly (Anchor | null)[], to: number): number {
  let end = to;
  while (end + 1 < placed.length && placed[end + 1] === null) end += 1;
  return end;
}

function emptyRunStart(placed: readonly (Anchor | null)[], from: number): number {
  let start = from;
  while (start > 0 && placed[start - 1] === null) start -= 1;
  return start;
}

function runStartUs(placed: readonly (Anchor | null)[], from: number, cue: Cue): number {
  if (from === 0) return cue.startUs;
  return placed[from - 1]?.endUs ?? cue.startUs;
}

function runEndUs(placed: readonly (Anchor | null)[], to: number, cue: Cue): number {
  if (to === placed.length - 1) return cue.endUs;
  return placed[to + 1]?.startUs ?? cue.endUs;
}

// Times the unplaced run starting at `first`, widening it over neighbouring anchors until there
// is room for one microsecond a word. Returns the run's last index.
function placeRun(
  texts: readonly string[],
  placed: (Anchor | null)[],
  first: number,
  cue: Cue,
): number {
  let from = first;
  let to = emptyRunEnd(placed, first);
  for (;;) {
    const fromUs = runStartUs(placed, from, cue);
    const toUs = runEndUs(placed, to, cue);
    if (toUs - fromUs >= to - from + 1) {
      const times = spread(texts.slice(from, to + 1), fromUs, toUs);
      for (const [offset, time] of times.entries()) placed[from + offset] = time;
      return to;
    }
    if (from > 0) {
      placed[from - 1] = null;
      from = emptyRunStart(placed, from - 1);
    }
    if (to < placed.length - 1) {
      placed[to + 1] = null;
      to = emptyRunEnd(placed, to + 1);
    }
  }
}

function placeWords(
  texts: readonly string[],
  anchors: readonly (Anchor | null)[],
  cue: Cue,
): (Anchor | null)[] {
  const placed = [...anchors];
  let index = 0;
  while (index < texts.length) {
    index = placed[index] === null ? placeRun(texts, placed, index, cue) + 1 : index + 1;
  }
  return placed;
}

// Times every word of newText inside [cueStartUs, cueEndUs]: words still matching oldWords keep
// their timing, the rest spread by length between matched neighbours. Starts never go back.
export function retimeCaptionWords(
  newText: string,
  oldWords: readonly SpeechWord[],
  cueStartUs: number,
  cueEndUs: number,
): SpeechWord[] {
  const texts = captionTextWords(newText);
  if (texts.length === 0) return [];
  if (cueEndUs - cueStartUs < texts.length) {
    throw new RangeError("the cue is too short to time its words");
  }
  const cue: Cue = { startUs: cueStartUs, endUs: cueEndUs };
  const anchors = matchAnchors(texts, oldWords, cue);
  dropBackwardAnchors(anchors);
  const placed = placeWords(texts, anchors, cue);
  return texts.map((text, index) => {
    const time = placed[index] ?? cue;
    return { text, startUs: time.startUs, endUs: time.endUs };
  });
}

// ── Caption items for a track ──────────────────────────────────────────────────────────────

export interface CaptionCommandOptions {
  // Transcript range to caption, on the transcript's clock (half-open).
  readonly fromUs: number;
  readonly toUs: number;
  // Sequence frame where fromUs lands.
  readonly atFrame: number;
  // Sequence frames of shot cuts, so cue edges sit on or clear of them.
  readonly cutFrames?: readonly number[];
  readonly style?: Readonly<StylePreset["caption"]>;
}

// One addItem per cue, appended to a caption track; the same input gives the same commands.
export function captionCommands(
  sequence: Sequence,
  trackId: string,
  words: readonly SpeechWord[],
  options: CaptionCommandOptions,
): Command[] {
  const track = sequence.tracks.find((t) => t.id === trackId);
  if (!track) throw new CommandError("unknown_track", `Track ${trackId} does not exist`);
  if (track.kind !== "caption") {
    throw new CommandError(
      "invalid_command",
      `Track ${trackId} is a ${track.kind} track; captions go on a caption track`,
    );
  }
  const { fromUs, toUs: endUs, atFrame } = options;
  if (!(endUs > fromUs) || !Number.isInteger(atFrame) || atFrame < 0) {
    throw new CommandError(
      "invalid_command",
      `Caption range needs toUs > fromUs and a whole atFrame >= 0 (got ${fromUs}-${endUs} at ${atFrame})`,
    );
  }
  const frameUs = (1_000_000 * sequence.rate.denominator) / sequence.rate.numerator;
  const offsetUs = atFrame * frameUs - fromUs;
  const timed = words
    .filter((w) => w.endUs > fromUs && w.startUs < endUs)
    .map((w) => ({
      text: w.text,
      startUs: Math.max(w.startUs, fromUs) + offsetUs,
      endUs: Math.min(w.endUs, endUs) + offsetUs,
    }))
    .sort((a, b) => a.startUs - b.startUs);
  const { chunk, timing } = captionRules(
    options.style ?? DEFAULT_STYLE_PRESET.caption,
    sequence.width,
    sequence.height,
  );
  const cutsUs = (options.cutFrames ?? []).map((f) => f * frameUs);
  const chunks = joinShortCaptionChunks(
    chunkCaptionWords(timed, chunk),
    chunk,
    timing,
    cutsUs,
    frameUs,
  );
  const fitted = fitCaptionTiming(
    chunks.map((c) => ({ startUs: c.startUs, endUs: c.endUs, text: c.lines.join("\n") })),
    timing,
    cutsUs,
    frameUs,
  );
  const time = (value: number) => ({
    value,
    rateNumerator: sequence.rate.numerator,
    rateDenominator: sequence.rate.denominator,
  });
  const frame = (us: number) => Math.max(0, Math.round(us / frameUs));
  return chunks.map((c, i): Command => {
    const fit = fitted[i]!;
    const start = frame(fit.startUs);
    const end = Math.max(frame(fit.endUs), start + 1);
    const length = end - start;
    const cueWords: CaptionWord[] = c.words.map((w) => {
      const startFrame = Math.min(Math.max(frame(w.startUs) - start, 0), length - 1);
      const endFrame = Math.min(Math.max(frame(w.endUs) - start, startFrame + 1), length);
      return { text: w.text, startFrame, endFrame };
    });
    const item: TimelineItem = {
      id: derivedItemId(`caption:${trackId}:${fromUs}:${endUs}:${atFrame}:${i}:${start}`),
      kind: "caption",
      range: { in: time(start), out: time(end) },
      text: c.lines.join("\n"),
      words: cueWords,
    };
    return {
      type: "addItem",
      sequenceId: sequence.id,
      trackId,
      index: track.items.length + i,
      item,
    };
  });
}
