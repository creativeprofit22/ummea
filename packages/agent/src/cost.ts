// Model cost at Anthropic API list prices, ported from supa 7de30c35 cost_ledger.rs. On a Claude
// plan nothing is billed per token, so this is an estimate. Money is integer micro-USD.

export interface TokenUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
}

export const ZERO_USAGE: TokenUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
};

// Micro-USD per million tokens.
interface ModelPrice {
  readonly input: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
  readonly cacheRead: number;
  readonly output: number;
}

const price = (
  input: number,
  cacheWrite5m: number,
  cacheWrite1h: number,
  cacheRead: number,
  output: number,
): ModelPrice => ({ input, cacheWrite5m, cacheWrite1h, cacheRead, output });

const OPUS_4 = price(15_000_000, 18_750_000, 30_000_000, 1_500_000, 75_000_000);
const OPUS_4_5 = price(5_000_000, 6_250_000, 10_000_000, 500_000, 25_000_000);
const OPUS_5_5 = price(4_000_000, 5_000_000, 8_000_000, 200_000, 20_000_000);
const SONNET_4 = price(3_000_000, 3_750_000, 6_000_000, 300_000, 15_000_000);
const SONNET_5_5 = price(2_000_000, 2_500_000, 4_000_000, 100_000, 10_000_000);
const SONNET_5 = price(2_000_000, 2_500_000, 4_000_000, 200_000, 10_000_000);
const HAIKU_5_5 = price(100_000, 125_000, 200_000, 10_000, 500_000);
const HAIKU_5_5_LONG = price(500_000, 625_000, 1_000_000, 50_000, 2_500_000);
const HAIKU_4_5 = price(1_000_000, 1_250_000, 2_000_000, 100_000, 5_000_000);
// The most expensive row, so an unknown model never under-counts.
const UNKNOWN_MODEL_PRICE = OPUS_4;
// Prompt size above which a model with a long-prompt tier bills the whole request at it.
const LONG_PROMPT_TOKENS = 100_000;

// Anthropic pricing page as checked by supa (2026-10-06 to 10-21). A row matches its id
// exactly or with a `-YYYYMMDD` snapshot suffix, so `claude-opus-4` never matches `-4-5`.
const PRICES: readonly (readonly [string, ModelPrice])[] = [
  ["claude-opus-5-5", OPUS_5_5],
  ["claude-opus-5", OPUS_4_5],
  ["claude-opus-4-7", OPUS_4_5],
  ["claude-opus-4-6", OPUS_4_5],
  ["claude-opus-4-5", OPUS_4_5],
  ["claude-opus-4-1", OPUS_4],
  ["claude-opus-4", OPUS_4],
  ["claude-sonnet-5-5", SONNET_5_5],
  ["claude-sonnet-5", SONNET_5],
  ["claude-sonnet-4-6", SONNET_4],
  ["claude-sonnet-4-5", SONNET_4],
  ["claude-sonnet-4", SONNET_4],
  ["claude-haiku-5-5", HAIKU_5_5],
  ["claude-haiku-4-5", HAIKU_4_5],
];
const LONG_PROMPT_PRICES: readonly (readonly [string, ModelPrice])[] = [
  ["claude-haiku-5-5", HAIKU_5_5_LONG],
];

function matchesRow(model: string, id: string): boolean {
  if (!model.startsWith(id)) return false;
  const rest = model.slice(id.length);
  return rest === "" || /^-\d{8}$/.test(rest);
}

function bestRow(rows: typeof PRICES, model: string): ModelPrice | undefined {
  let best: readonly [string, ModelPrice] | undefined;
  for (const row of rows) {
    if (matchesRow(model, row[0]) && (!best || row[0].length > best[0].length)) best = row;
  }
  return best?.[1];
}

export function isKnownModel(model: string): boolean {
  return bestRow(PRICES, model) !== undefined;
}

// Cost of one request's usage in micro-USD, rounded up.
export function costMicroUsd(model: string, usage: TokenUsage): number {
  const prompt = usage.input + usage.cacheRead + usage.cacheWrite5m + usage.cacheWrite1h;
  const row =
    (prompt > LONG_PROMPT_TOKENS ? bestRow(LONG_PROMPT_PRICES, model) : undefined) ??
    bestRow(PRICES, model) ??
    UNKNOWN_MODEL_PRICE;
  const scaled =
    usage.input * row.input +
    usage.output * row.output +
    usage.cacheRead * row.cacheRead +
    usage.cacheWrite5m * row.cacheWrite5m +
    usage.cacheWrite1h * row.cacheWrite1h;
  return Math.ceil(scaled / 1_000_000);
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

// Reads an Anthropic `usage` block. With a `cache_creation` split, 1h writes are its 1h count and
// 5m writes the larger of its 5m count and the rest; without one, every write is billed at the
// dearer 1h rate, so the total is never under-counted.
export function usageFromApi(raw: unknown): TokenUsage {
  if (typeof raw !== "object" || raw === null) return ZERO_USAGE;
  const usage = raw as Record<string, unknown>;
  const written = count(usage.cache_creation_input_tokens);
  const split = usage.cache_creation;
  let cacheWrite5m = 0;
  let cacheWrite1h = written;
  if (typeof split === "object" && split !== null) {
    const parts = split as Record<string, unknown>;
    cacheWrite1h = count(parts.ephemeral_1h_input_tokens);
    cacheWrite5m = Math.max(count(parts.ephemeral_5m_input_tokens), written - cacheWrite1h);
  }
  return {
    input: count(usage.input_tokens),
    output: count(usage.output_tokens),
    cacheRead: count(usage.cache_read_input_tokens),
    cacheWrite5m,
    cacheWrite1h,
  };
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite5m: a.cacheWrite5m + b.cacheWrite5m,
    cacheWrite1h: a.cacheWrite1h + b.cacheWrite1h,
  };
}

// All prompt tokens, cached or not.
export const promptTokens = (usage: TokenUsage): number =>
  usage.input + usage.cacheRead + usage.cacheWrite5m + usage.cacheWrite1h;

// Micro-USD as dollars with four decimals, rounded up (`~0.0123 USD` in logs).
export function formatUsd(microUsd: number): string {
  return (Math.ceil(microUsd / 100) / 10_000).toFixed(4);
}
