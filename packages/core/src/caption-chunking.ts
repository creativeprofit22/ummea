// Caption chunking: word-timed speech into cues of at most N words and lines.
// Ported from supa 7de30c35 packages/video-editorial/src/captions/caption-chunking.ts.

import type { CaptionChunkPreset } from "./caption-rules";
import type { SpeechWord } from "./transcript-cuts";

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
