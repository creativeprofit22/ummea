import { describe, expect, it } from "bun:test";

import { addUsage, costMicroUsd, formatUsd, isKnownModel, usageFromApi, ZERO_USAGE } from "./cost";

const usage = (input: number, output: number, extra: Partial<typeof ZERO_USAGE> = {}) => ({
  ...ZERO_USAGE,
  input,
  output,
  ...extra,
});

describe("costMicroUsd", () => {
  it("prices a known model per token, rounding up", () => {
    // Sonnet 4.5: $3 in, $15 out per million.
    expect(costMicroUsd("claude-sonnet-4-5", usage(1_000_000, 0))).toBe(3_000_000);
    expect(costMicroUsd("claude-sonnet-4-5", usage(0, 1))).toBe(15);
    expect(costMicroUsd("claude-sonnet-4-5", usage(1, 0))).toBe(3);
    expect(costMicroUsd("claude-haiku-5-5", usage(1, 0))).toBe(1);
  });

  it("matches a snapshot suffix but not a longer id", () => {
    expect(isKnownModel("claude-opus-4-5-20251101")).toBe(true);
    expect(costMicroUsd("claude-opus-4-5-20251101", usage(1000, 0))).toBe(5000);
    expect(costMicroUsd("claude-opus-4", usage(1000, 0))).toBe(15_000);
    expect(isKnownModel("claude-opus-4-5-beta")).toBe(false);
  });

  it("prices an unknown model at the most expensive row", () => {
    expect(costMicroUsd("claude-mystery-9", usage(1000, 1000))).toBe(90_000);
  });

  it("prices cache reads and both write lifetimes", () => {
    const cached = usage(0, 0, { cacheRead: 1000, cacheWrite5m: 1000, cacheWrite1h: 1000 });
    expect(costMicroUsd("claude-sonnet-4-5", cached)).toBe(300 + 3750 + 6000);
  });

  it("uses the long-prompt tier past 100k prompt tokens", () => {
    expect(costMicroUsd("claude-haiku-5-5", usage(100_000, 0))).toBe(10_000);
    expect(costMicroUsd("claude-haiku-5-5", usage(100_001, 0))).toBe(50_001);
  });
});

describe("usageFromApi", () => {
  it("splits cache writes by lifetime, never under-counting", () => {
    expect(
      usageFromApi({
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 30,
        cache_creation_input_tokens: 100,
        cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 40 },
      }),
    ).toEqual({ input: 10, output: 20, cacheRead: 30, cacheWrite5m: 60, cacheWrite1h: 40 });
  });

  it("bills every write at the 1h rate when the split is missing", () => {
    expect(
      usageFromApi({ input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 50 }),
    ).toEqual({ input: 1, output: 2, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 50 });
  });

  it("reads junk as zero", () => {
    expect(usageFromApi(null)).toEqual(ZERO_USAGE);
    expect(usageFromApi({ input_tokens: -5, output_tokens: "9" })).toEqual(ZERO_USAGE);
  });
});

it("adds usage and formats dollars rounded up", () => {
  expect(addUsage(usage(1, 2), usage(3, 4))).toEqual(usage(4, 6));
  expect(formatUsd(12_300)).toBe("0.0123");
  expect(formatUsd(12_301)).toBe("0.0124");
  expect(formatUsd(0)).toBe("0.0000");
});
