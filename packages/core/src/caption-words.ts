// Word retiming after a caption text edit.
// Ported from supa 7de30c35 packages/video-editorial/src/captions/caption-words.ts.

import { alignScriptTokens } from "./script-alignment";
import { textLength, type SpeechWord } from "./speech-words";

function captionTextWords(text: string): string[] {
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
  const weights = texts.map((text) => Math.max(1, textLength(text)));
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
