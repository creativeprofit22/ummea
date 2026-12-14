// Transcript cut finders: filler, retake and long-pause candidates, snapped to frames never
// mid-word. Advice only; the agent removes what it wants with rippleDelete.
// Ported from supa 7de30c35 packages/video-editorial/src/analysis/ (script-alignment.ts,
// filler-words.ts, silence.ts, speech-sync.ts); keep lists, scores and reason fields left out.

export interface SpeechWord {
  readonly text: string;
  readonly startUs: number;
  readonly endUs: number;
  readonly speaker?: string;
}

// The transcript shape read_transcript caches (milliseconds).
export interface TranscriptWord {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly speaker?: string;
}

export interface SpeechRate {
  readonly numerator: number;
  readonly denominator: number;
}

export const toSpeechWords = (words: readonly TranscriptWord[]): SpeechWord[] =>
  words.map((w) => ({
    text: w.text,
    startUs: Math.round(w.startMs * 1000),
    endUs: Math.round(w.endMs * 1000),
    ...(w.speaker === undefined ? {} : { speaker: w.speaker }),
  }));

// ── Script alignment ───────────────────────────────────────────────────────────────────────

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

// ── Fillers ────────────────────────────────────────────────────────────────────────────────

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

function sortedWords(words: readonly SpeechWord[]): SpeechWord[] {
  return words
    .filter((w) => Number.isFinite(w.startUs) && Number.isFinite(w.endUs) && w.endUs > w.startUs)
    .sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs);
}

// Overlapping words (any speaker) join into one voiced span; touching words stay apart.
function voicedSpans(sorted: readonly SpeechWord[]): Voiced[] {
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
  const toleranceUs = onVoiceToleranceUs(withRate);
  const windowUs = options.windowUs ?? SPEECH_SNAP_WINDOW_US;
  const moves: SnapMove[] = [];
  const left: { cutId: string; note: string }[] = [];
  for (const cut of cuts) {
    if (index.words.length === 0) {
      left.push({ cutId: cut.id, note: SNAP_NOTES.noWords });
      continue;
    }
    const atUs = speechFrameToUs(cut.frame, rate);
    const here = boundaryIn(index, atUs);
    if (!here.midWord && here.offsetUs <= toleranceUs) {
      left.push({ cutId: cut.id, note: SNAP_NOTES.onVoice });
      continue;
    }
    const firstFrame = Math.max(0, speechUsToFrame(atUs - windowUs, rate) - 1);
    const lastFrame = speechUsToFrame(atUs + windowUs, rate) + 1;
    let best: { frame: number; target: SpeechTarget; offsetUs: number } | null = null;
    let anyInWindow = false;
    for (let frame = firstFrame; frame <= lastFrame; frame += 1) {
      const frameAtUs = speechFrameToUs(frame, rate);
      if (frame === cut.frame || Math.abs(frameAtUs - atUs) > windowUs) continue;
      const boundary = boundaryIn(index, frameAtUs);
      if (boundary.midWord || boundary.offsetUs > toleranceUs) continue;
      anyInWindow = true;
      if (frame < cut.minFrame || frame > cut.maxFrame) continue;
      if (best === null) {
        best = { frame, target: boundary.target, offsetUs: boundary.offsetUs };
        continue;
      }
      const distance = Math.abs(frame - cut.frame);
      const bestDistance = Math.abs(best.frame - cut.frame);
      const better =
        distance < bestDistance ||
        (distance === bestDistance &&
          (TARGET_RANK[boundary.target] < TARGET_RANK[best.target] ||
            (boundary.target === best.target && boundary.offsetUs < best.offsetUs)));
      if (better) best = { frame, target: boundary.target, offsetUs: boundary.offsetUs };
    }
    if (best === null) {
      left.push({ cutId: cut.id, note: anyInWindow ? SNAP_NOTES.noRoom : SNAP_NOTES.outOfReach });
      continue;
    }
    moves.push({
      cutId: cut.id,
      fromFrame: cut.frame,
      toFrame: best.frame,
      offsetUs: speechFrameToUs(best.frame, rate) - atUs,
      target: best.target,
    });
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

// ── Candidates (new in ummea) ──────────────────────────────────────────────────────────────

export const LONG_PAUSE_US = 700_000;
// Breath kept on each side of a long pause.
export const PAUSE_KEEP_US = 150_000;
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
// frame `sourceIn`, all at the sequence rate.
export interface CutItem {
  readonly in: number;
  readonly out: number;
  readonly sourceIn: number;
}

// Candidates in the item's sequence frames; ranges not fully inside the item are dropped.
export function cutCandidates(
  words: readonly TranscriptWord[],
  { rate, item }: { rate: SpeechRate; item: CutItem },
): CutCandidate[] {
  const speech = toSpeechWords(words);
  const shift = item.in - item.sourceIn;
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
    const startFrame = start + shift;
    const endFrame = end + shift;
    if (endFrame <= startFrame || startFrame < item.in || endFrame > item.out) continue;
    out.push({ kind: c.kind, text: c.text, startFrame, endFrame });
  }
  return out;
}
