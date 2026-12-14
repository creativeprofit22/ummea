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

export const DEFAULT_FILLERS = [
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
  "like",
  "actually",
  "basically",
  "literally",
  "honestly",
  "right",
  "so",
] as const;

// Words like "like" and "so" are often real speech, so they count only when aggressive.
const SAFE_FILLERS = new Set([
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
]);

export interface DetectFillersOptions {
  readonly fillers?: readonly string[];
  // Positive padding shrinks the cut, keeping more of the neighbouring words.
  readonly paddingStartMs?: number;
  readonly paddingEndMs?: number;
  readonly mergeGapMs?: number;
  readonly aggressiveSingleWords?: boolean;
}

export function detectFillerRanges(
  words: readonly SpeechWord[],
  opts: DetectFillersOptions = {},
): FillerRange[] {
  const padStart = Math.round((opts.paddingStartMs ?? 0) * 1000);
  const padEnd = Math.round((opts.paddingEndMs ?? 0) * 1000);
  const mergeGap = Math.round((opts.mergeGapMs ?? 150) * 1000);
  const aggressive = opts.aggressiveSingleWords ?? false;
  const vocab = (opts.fillers ?? DEFAULT_FILLERS)
    .map((f) => f.trim().toLowerCase())
    .filter((f) => f.length > 0 && (aggressive || SAFE_FILLERS.has(f)))
    .map((phrase) => ({ phrase, parts: phrase.split(/\s+/u).map(normalizeToken) }))
    // Multi-word phrases first, so "you know" wins over "you".
    .sort((a, b) => b.parts.length - a.parts.length);
  const normalized = words.map((w) => normalizeToken(w.text));

  const out: FillerRange[] = [];
  let i = 0;
  while (i < words.length) {
    const match = vocab.find(
      ({ parts }) =>
        i + parts.length <= normalized.length && parts.every((p, k) => normalized[i + k] === p),
    );
    const startWord = words[i];
    const endWord = match && words[i + match.parts.length - 1];
    if (!match || !startWord || !endWord) {
      i += 1;
      continue;
    }
    const rawStart = startWord.startUs + padStart;
    const rawEnd = endWord.endUs - padEnd;
    const keep = rawEnd > rawStart;
    out.push({
      startUs: Math.max(0, keep ? rawStart : startWord.startUs),
      endUs: keep ? rawEnd : endWord.endUs,
      text: match.phrase,
      startWordIndex: i,
      endWordIndex: i + match.parts.length,
    });
    i += match.parts.length;
  }
  return mergeFillers(out, mergeGap);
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

export interface FillerStats {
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
