// The number a counting text layer shows; no locale, so every machine draws the same text.
export const COUNT_PLACEHOLDER = "{count}";

export type TextCount = { from: number; to: number; decimals?: number | undefined };

// Interpolates in whole steps of the last decimal, so both ends are exact and "-0" can't appear.
export function countText({ from, to, decimals = 0 }: TextCount, permille: number): string {
  const scale = 10 ** decimals;
  const first = Math.round(from * scale);
  const last = Math.round(to * scale);
  const share = Math.min(1000, Math.max(0, permille)) / 1000;
  return (Math.round(first + (last - first) * share) / scale).toFixed(decimals);
}
