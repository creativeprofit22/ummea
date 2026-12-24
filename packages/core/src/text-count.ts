// The number a counting text layer shows; no locale, so every machine draws the same text.
export const COUNT_PLACEHOLDER = "{count}";

export type TextCount = { from: number; to: number; decimals?: number | undefined };

// The fewest decimals that show both ends unrounded, at most 3.
function neededDecimals(from: number, to: number): number {
  const exact = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d === v;
  return [0, 1, 2].find((d) => exact(from, d) && exact(to, d)) ?? 3;
}

// Interpolates in whole steps of the last decimal, so both ends are exact and "-0" can't appear.
export function countText(count: TextCount, permille: number): string {
  const { from, to, decimals = neededDecimals(from, to) } = count;
  const scale = 10 ** decimals;
  const first = Math.round(from * scale);
  const last = Math.round(to * scale);
  const share = Math.min(1000, Math.max(0, permille)) / 1000;
  return (Math.round(first + (last - first) * share) / scale).toFixed(decimals);
}
