// Aligns a script to spoken words (banded edit distance). Ported from supa 7de30c35
// packages/video-editorial/src/analysis/script-alignment.ts.

import type { SpeechWord } from "./speech-words";

export const SCRIPT_ALIGNMENT_MAX_TOKENS = 20_000;
export const SCRIPT_ALIGNMENT_MAX_CELLS = 20_000_000;
const MIN_BAND = 256;
const COST_SUBSTITUTE = 3;
const COST_GAP = 2;
const MOVE_MATCH = 1;
const MOVE_SUBSTITUTE = 2;
const MOVE_SKIP_SPOKEN = 3;
const MOVE_SKIP_SCRIPT = 4;

// Lower-cased letters and digits only (any script), so case and punctuation never block a match.
export function normalizeToken(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export interface AlignedLine {
  readonly lineIndex: number;
  readonly text: string;
  readonly fromWordIndex: number | null;
  readonly toWordIndex: number | null;
  readonly matchedTokens: number;
  readonly totalTokens: number;
}

export interface WordRange {
  readonly fromWordIndex: number;
  readonly toWordIndex: number;
}

type TooLarge = { readonly ok: false; readonly error: "too_large"; readonly message: string };

export type ScriptAlignment =
  | {
      readonly ok: true;
      readonly lines: readonly AlignedLine[];
      readonly unmatchedLines: readonly number[];
      readonly offScript: readonly WordRange[];
    }
  | TooLarge;

interface TokenPair {
  readonly scriptIndex: number;
  readonly spokenIndex: number;
  readonly exact: boolean;
}

// Banded edit distance; ties prefer matching as late as possible, so the later take wins.
function pairTokens(
  tokens: readonly string[],
  spoken: readonly string[],
): { readonly ok: true; readonly pairs: readonly TokenPair[] } | TooLarge {
  const n = tokens.length;
  const m = spoken.length;
  if (n > SCRIPT_ALIGNMENT_MAX_TOKENS || m > SCRIPT_ALIGNMENT_MAX_TOKENS) {
    return {
      ok: false,
      error: "too_large",
      message: `script has ${n} words and the transcript ${m}; the limit is ${SCRIPT_ALIGNMENT_MAX_TOKENS} each`,
    };
  }
  const band = Math.abs(m - n) + MIN_BAND;
  const width = 2 * band + 1;
  if ((n + 1) * width > SCRIPT_ALIGNMENT_MAX_CELLS) {
    return {
      ok: false,
      error: "too_large",
      message: `aligning ${n} script words to ${m} spoken words needs more than ${SCRIPT_ALIGNMENT_MAX_CELLS} cells`,
    };
  }
  const centre = (i: number): number => (n === 0 ? 0 : Math.round((i * m) / n));
  const low = (i: number): number => Math.max(0, centre(i) - band);
  const high = (i: number): number => Math.min(m, centre(i) + band);

  const moves = new Uint8Array((n + 1) * width);
  let previous = new Float64Array(width).fill(Number.POSITIVE_INFINITY);
  let current = new Float64Array(width).fill(Number.POSITIVE_INFINITY);
  const costAt = (row: Float64Array, i: number, j: number): number => {
    const offset = j - low(i);
    return offset < 0 || offset >= width || j > high(i)
      ? Number.POSITIVE_INFINITY
      : (row[offset] ?? Number.POSITIVE_INFINITY);
  };

  for (let i = 0; i <= n; i += 1) {
    current.fill(Number.POSITIVE_INFINITY);
    const rowLow = low(i);
    for (let j = rowLow; j <= high(i); j += 1) {
      const offset = j - rowLow;
      if (i === 0 && j === 0) {
        current[offset] = 0;
        continue;
      }
      let best = Number.POSITIVE_INFINITY;
      let move = 0;
      if (i > 0 && j > 0) {
        const same = tokens[i - 1] === spoken[j - 1];
        const cost = costAt(previous, i - 1, j - 1) + (same ? 0 : COST_SUBSTITUTE);
        if (cost < best) {
          best = cost;
          move = same ? MOVE_MATCH : MOVE_SUBSTITUTE;
        }
      }
      if (j > 0) {
        const cost = costAt(current, i, j - 1) + COST_GAP;
        if (cost < best) {
          best = cost;
          move = MOVE_SKIP_SPOKEN;
        }
      }
      if (i > 0) {
        const cost = costAt(previous, i - 1, j) + COST_GAP;
        if (cost < best) {
          best = cost;
          move = MOVE_SKIP_SCRIPT;
        }
      }
      current[offset] = best;
      moves[i * width + offset] = move;
    }
    [previous, current] = [current, previous];
  }

  const pairs: TokenPair[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const move = moves[i * width + (j - low(i))] ?? 0;
    if (move === MOVE_MATCH || move === MOVE_SUBSTITUTE) {
      pairs.push({ scriptIndex: i - 1, spokenIndex: j - 1, exact: move === MOVE_MATCH });
      i -= 1;
      j -= 1;
    } else if (move === MOVE_SKIP_SPOKEN) {
      j -= 1;
    } else if (move === MOVE_SKIP_SCRIPT) {
      i -= 1;
    } else {
      break;
    }
  }
  return { ok: true, pairs: pairs.reverse() };
}

export type ScriptTokenAlignment =
  | { readonly ok: true; readonly matches: readonly (number | null)[] }
  | TooLarge;

// For each script token, the index of the spoken token it matched exactly, else null.
export function alignScriptTokens(
  scriptTokens: readonly string[],
  spokenTokens: readonly string[],
): ScriptTokenAlignment {
  const keep = (raw: readonly string[]) =>
    raw.flatMap((text, index) => {
      const token = normalizeToken(text);
      return token.length > 0 ? [{ token, index }] : [];
    });
  const script = keep(scriptTokens);
  const spoken = keep(spokenTokens);
  const pairing = pairTokens(
    script.map(({ token }) => token),
    spoken.map(({ token }) => token),
  );
  if (!pairing.ok) return pairing;
  const matches = Array.from<number | null>({ length: scriptTokens.length }).fill(null);
  for (const pair of pairing.pairs) {
    const from = script[pair.scriptIndex];
    const to = spoken[pair.spokenIndex];
    if (pair.exact && from !== undefined && to !== undefined) matches[from.index] = to.index;
  }
  return { ok: true, matches };
}

// Aligns a script (one line per newline) to the spoken words; earlier takes come back off-script.
export function alignScript(scriptText: string, words: readonly SpeechWord[]): ScriptAlignment {
  const lines = scriptText.split(/\r?\n/u);
  const tokens: { token: string; lineIndex: number }[] = [];
  for (const [lineIndex, line] of lines.entries()) {
    for (const raw of line.split(/\s+/u)) {
      const token = normalizeToken(raw);
      if (token.length > 0) tokens.push({ token, lineIndex });
    }
  }
  const spoken: { token: string; wordIndex: number }[] = [];
  for (const [wordIndex, word] of words.entries()) {
    const token = normalizeToken(word.text);
    if (token.length > 0) spoken.push({ token, wordIndex });
  }
  const pairing = pairTokens(
    tokens.map(({ token }) => token),
    spoken.map(({ token }) => token),
  );
  if (!pairing.ok) return pairing;

  const onScript = Array.from<boolean>({ length: spoken.length }).fill(false);
  const lineSpans = new Map<number, { from: number; to: number; matched: number }>();
  for (const pair of pairing.pairs) {
    const token = tokens[pair.scriptIndex];
    const word = spoken[pair.spokenIndex];
    if (token === undefined || word === undefined) continue;
    onScript[pair.spokenIndex] = true;
    const span = lineSpans.get(token.lineIndex);
    const matched = pair.exact ? 1 : 0;
    lineSpans.set(
      token.lineIndex,
      span === undefined
        ? { from: word.wordIndex, to: word.wordIndex, matched }
        : {
            from: Math.min(span.from, word.wordIndex),
            to: Math.max(span.to, word.wordIndex),
            matched: span.matched + matched,
          },
    );
  }

  const totals = new Map<number, number>();
  for (const { lineIndex } of tokens) totals.set(lineIndex, (totals.get(lineIndex) ?? 0) + 1);
  const aligned: AlignedLine[] = [...totals.entries()]
    .sort(([a], [b]) => a - b)
    .map(([lineIndex, totalTokens]) => {
      const span = lineSpans.get(lineIndex);
      return {
        lineIndex,
        text: (lines[lineIndex] ?? "").trim(),
        fromWordIndex: span?.from ?? null,
        toWordIndex: span?.to ?? null,
        matchedTokens: span?.matched ?? 0,
        totalTokens,
      };
    });
  return {
    ok: true,
    lines: aligned,
    unmatchedLines: aligned.filter((l) => l.matchedTokens === 0).map((l) => l.lineIndex),
    offScript: offScriptRanges(words.length, spoken, onScript),
  };
}

// A punctuation-only word is off-script only when the spoken words around it are.
function offScriptRanges(
  wordCount: number,
  spoken: readonly { wordIndex: number }[],
  onScript: readonly boolean[],
): WordRange[] {
  const off = Array.from<boolean | null>({ length: wordCount }).fill(null);
  for (const [position, { wordIndex }] of spoken.entries()) {
    off[wordIndex] = !(onScript[position] ?? false);
  }
  const filled = off.map((value, index) => {
    if (value !== null) return value;
    let before: boolean | null = null;
    for (let at = index - 1; at >= 0 && before === null; at -= 1) before = off[at] ?? null;
    let after: boolean | null = null;
    for (let at = index + 1; at < wordCount && after === null; at += 1) after = off[at] ?? null;
    return (before ?? after ?? false) && (after ?? before ?? false);
  });
  const ranges: WordRange[] = [];
  for (const [index, isOff] of filled.entries()) {
    if (!isOff) continue;
    const last = ranges.at(-1);
    if (last !== undefined && last.toWordIndex === index - 1) {
      ranges[ranges.length - 1] = { fromWordIndex: last.fromWordIndex, toWordIndex: index };
    } else {
      ranges.push({ fromWordIndex: index, toWordIndex: index });
    }
  }
  return ranges;
}
