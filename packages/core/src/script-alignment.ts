// Aligns a script to spoken words (banded edit distance). Ported from supa 7de30c35
// packages/video-editorial/src/analysis/script-alignment.ts.

const SCRIPT_ALIGNMENT_MAX_TOKENS = 20_000;
const SCRIPT_ALIGNMENT_MAX_CELLS = 20_000_000;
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

type TooLarge = { readonly ok: false; readonly error: "too_large"; readonly message: string };

interface TokenPair {
  readonly scriptIndex: number;
  readonly spokenIndex: number;
  readonly exact: boolean;
}

type Pairing = { readonly ok: true; readonly pairs: readonly TokenPair[] } | TooLarge;

// The diagonal strip of the cost table kept around the expected path.
interface Band {
  readonly width: number;
  // First and last spoken index kept on each script row.
  readonly lows: Int32Array;
  readonly highs: Int32Array;
}

// Costs live one row at a time; moves keeps every row for the trace back.
interface Grid {
  readonly tokens: Int32Array;
  readonly spoken: Int32Array;
  readonly band: Band;
  readonly moves: Uint8Array;
}

// How each move steps back through the table, and whether it pairs two tokens.
const STEP_BACK: Partial<
  Record<number, { readonly script: number; readonly spoken: number; readonly pair: boolean }>
> = {
  [MOVE_MATCH]: { script: 1, spoken: 1, pair: true },
  [MOVE_SUBSTITUTE]: { script: 1, spoken: 1, pair: true },
  [MOVE_SKIP_SPOKEN]: { script: 0, spoken: 1, pair: false },
  [MOVE_SKIP_SCRIPT]: { script: 1, spoken: 0, pair: false },
};

const tooLarge = (message: string): TooLarge => ({ ok: false, error: "too_large", message });

function sizeError(n: number, m: number, width: number): TooLarge | null {
  if (n > SCRIPT_ALIGNMENT_MAX_TOKENS || m > SCRIPT_ALIGNMENT_MAX_TOKENS) {
    return tooLarge(
      `script has ${n} words and the transcript ${m}; the limit is ${SCRIPT_ALIGNMENT_MAX_TOKENS} each`,
    );
  }
  if ((n + 1) * width > SCRIPT_ALIGNMENT_MAX_CELLS) {
    return tooLarge(
      `aligning ${n} script words to ${m} spoken words needs more than ${SCRIPT_ALIGNMENT_MAX_CELLS} cells`,
    );
  }
  return null;
}

function makeBand(n: number, m: number): Band {
  const band = Math.abs(m - n) + MIN_BAND;
  const lows = new Int32Array(n + 1);
  const highs = new Int32Array(n + 1);
  for (let i = 0; i <= n; i += 1) {
    const centre = n === 0 ? 0 : Math.round((i * m) / n);
    lows[i] = Math.max(0, centre - band);
    highs[i] = Math.min(m, centre + band);
  }
  return { width: 2 * band + 1, lows, highs };
}

// A row's band edges, so cost lookups skip the per-row maths.
interface Row {
  readonly costs: Float64Array;
  readonly low: number;
  readonly high: number;
}

function costAt(row: Row, width: number, j: number): number {
  const offset = j - row.low;
  if (offset < 0 || offset >= width || j > row.high) return Number.POSITIVE_INFINITY;
  return row.costs[offset] ?? Number.POSITIVE_INFINITY;
}

// Cheapest way into cell (i, j); on a tie the earlier option wins: pair, skip spoken, skip script.
function fillCell(grid: Grid, previous: Row, current: Row, i: number, j: number): void {
  const offset = j - current.low;
  const width = grid.band.width;
  const same = grid.tokens[i - 1] === grid.spoken[j - 1];
  const pair =
    i > 0 && j > 0
      ? costAt(previous, width, j - 1) + (same ? 0 : COST_SUBSTITUTE)
      : Number.POSITIVE_INFINITY;
  const skipSpoken = j > 0 ? costAt(current, width, j - 1) + COST_GAP : Number.POSITIVE_INFINITY;
  const skipScript = i > 0 ? costAt(previous, width, j) + COST_GAP : Number.POSITIVE_INFINITY;
  let best = pair;
  let move = pair < Number.POSITIVE_INFINITY ? (same ? MOVE_MATCH : MOVE_SUBSTITUTE) : 0;
  if (skipSpoken < best) {
    best = skipSpoken;
    move = MOVE_SKIP_SPOKEN;
  }
  if (skipScript < best) {
    best = skipScript;
    move = MOVE_SKIP_SCRIPT;
  }
  current.costs[offset] = best;
  grid.moves[i * width + offset] = move;
}

// Each distinct token as a small number, so the inner loop compares numbers, not strings.
function tokenIds(tokens: readonly string[], spoken: readonly string[]): [Int32Array, Int32Array] {
  const ids = new Map<string, number>();
  const toIds = (list: readonly string[]): Int32Array =>
    Int32Array.from(list, (token) => {
      const known = ids.get(token);
      if (known !== undefined) return known;
      ids.set(token, ids.size);
      return ids.size - 1;
    });
  return [toIds(tokens), toIds(spoken)];
}

function fillMoves(
  tokenList: readonly string[],
  spokenList: readonly string[],
  band: Band,
): Uint8Array {
  const [tokens, spoken] = tokenIds(tokenList, spokenList);
  const n = tokens.length;
  const grid: Grid = { tokens, spoken, band, moves: new Uint8Array((n + 1) * band.width) };
  const blank = (): Float64Array => new Float64Array(band.width).fill(Number.POSITIVE_INFINITY);
  // Row -1 is all infinite, so row 0 only ever reads its own cells.
  let previous: Row = { costs: blank(), low: 0, high: -1 };
  let spare = blank();
  for (let i = 0; i <= n; i += 1) {
    spare.fill(Number.POSITIVE_INFINITY);
    const current: Row = { costs: spare, low: band.lows[i] ?? 0, high: band.highs[i] ?? 0 };
    // The empty-to-empty start cell (row 0 always begins at 0) costs nothing.
    if (i === 0) spare[0] = 0;
    const first = i === 0 ? 1 : current.low;
    for (let j = first; j <= current.high; j += 1) fillCell(grid, previous, current, i, j);
    spare = previous.costs;
    previous = current;
  }
  return grid.moves;
}

function traceBack(moves: Uint8Array, band: Band, n: number, m: number): TokenPair[] {
  const pairs: TokenPair[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const move = moves[i * band.width + (j - (band.lows[i] ?? 0))] ?? 0;
    const step = STEP_BACK[move];
    if (step === undefined) break;
    if (step.pair)
      pairs.push({ scriptIndex: i - 1, spokenIndex: j - 1, exact: move === MOVE_MATCH });
    i -= step.script;
    j -= step.spoken;
  }
  return pairs.reverse();
}

// Banded edit distance; ties prefer matching as late as possible, so the later take wins.
function pairTokens(tokens: readonly string[], spoken: readonly string[]): Pairing {
  const band = makeBand(tokens.length, spoken.length);
  const error = sizeError(tokens.length, spoken.length, band.width);
  if (error !== null) return error;
  const moves = fillMoves(tokens, spoken, band);
  return { ok: true, pairs: traceBack(moves, band, tokens.length, spoken.length) };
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
