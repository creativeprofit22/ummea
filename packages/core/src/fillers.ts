// Filler-word detection. Ported from supa 7de30c35
// packages/video-editorial/src/analysis/filler-words.ts.

import { normalizeToken } from "./script-alignment";
import type { SpeechWord } from "./speech-words";

export interface FillerRange {
  readonly startUs: number;
  readonly endUs: number;
  readonly text: string;
  // Word indexes, start inclusive, end exclusive.
  readonly startWordIndex: number;
  readonly endWordIndex: number;
}

// Only unambiguous fillers: words like "like" and "so" are often real speech.
const FILLERS = [
  "um",
  "uh",
  "uhm",
  "umm",
  "uhh",
  "er",
  "ah",
  "hmm",
  "you know",
  "i mean",
  "kind of",
  "sort of",
] as const;

const FILLER_MERGE_GAP_US = 150_000;

// Multi-word phrases first, so "you know" wins over "you".
const VOCAB = FILLERS.map((phrase) => ({
  phrase,
  parts: phrase.split(/\s+/u).map(normalizeToken),
})).sort((a, b) => b.parts.length - a.parts.length);

export function detectFillerRanges(words: readonly SpeechWord[]): FillerRange[] {
  const normalized = words.map((w) => normalizeToken(w.text));
  const out: FillerRange[] = [];
  let i = 0;
  while (i < words.length) {
    const match = VOCAB.find(
      ({ parts }) =>
        i + parts.length <= normalized.length && parts.every((p, k) => normalized[i + k] === p),
    );
    const startWord = words[i];
    const endWord = match && words[i + match.parts.length - 1];
    if (!match || !startWord || !endWord) {
      i += 1;
      continue;
    }
    out.push({
      startUs: Math.max(0, startWord.startUs),
      endUs: endWord.endUs,
      text: match.phrase,
      startWordIndex: i,
      endWordIndex: i + match.parts.length,
    });
    i += match.parts.length;
  }
  return mergeFillers(out, FILLER_MERGE_GAP_US);
}

function mergeFillers(ranges: FillerRange[], mergeGapUs: number): FillerRange[] {
  const out: FillerRange[] = [];
  for (const cur of [...ranges].sort((a, b) => a.startUs - b.startUs)) {
    const prev = out.at(-1);
    if (prev && cur.startUs - prev.endUs <= mergeGapUs) {
      out[out.length - 1] = {
        startUs: prev.startUs,
        endUs: Math.max(prev.endUs, cur.endUs),
        text: `${prev.text} + ${cur.text}`,
        startWordIndex: prev.startWordIndex,
        endWordIndex: cur.endWordIndex,
      };
    } else {
      out.push(cur);
    }
  }
  return out;
}

interface FillerStats {
  readonly count: number;
  readonly totalUs: number;
  readonly topFillers: readonly { text: string; count: number }[];
}

export function summarizeFillers(fillers: readonly FillerRange[]): FillerStats {
  const counts = new Map<string, number>();
  let totalUs = 0;
  for (const f of fillers) {
    totalUs += f.endUs - f.startUs;
    for (const piece of f.text.split(/\s*\+\s*/u)) counts.set(piece, (counts.get(piece) ?? 0) + 1);
  }
  const topFillers = [...counts.entries()]
    .map(([text, count]) => ({ text, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);
  return { count: fillers.length, totalUs, topFillers };
}
