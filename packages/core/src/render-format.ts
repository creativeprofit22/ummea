// Text helpers the render graph shares: FFmpeg times, permille and dB numbers, frame ranges.

// Whole microseconds as seconds with six decimals.
export function seconds(us: number): string {
  const sign = us < 0 ? "-" : "";
  const abs = Math.abs(us);
  return `${sign}${Math.floor(abs / 1e6)}.${String(abs % 1e6).padStart(6, "0")}`;
}

export const permille = (n: number) => {
  const abs = Math.abs(n);
  const fraction = String(abs % 1000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return `${n < 0 ? "-" : ""}${Math.floor(abs / 1000)}${fraction ? `.${fraction}` : ""}`;
};

// FFmpeg `volume` dB with three decimals, e.g. -6000 → -6.000dB.
export function volume(milliDb: number | undefined): string | null {
  if (!milliDb) return null;
  const abs = Math.abs(milliDb);
  return `volume=${milliDb < 0 ? "-" : ""}${Math.floor(abs / 1000)}.${String(abs % 1000).padStart(3, "0")}dB`;
}

// Sorted frames as inclusive [first, last] ranges.
export function frameRanges(frames: readonly number[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const f of frames) {
    const last = ranges.at(-1);
    if (last && last[1] === f - 1) last[1] = f;
    else ranges.push([f, f]);
  }
  return ranges;
}

export const between = (frames: readonly number[]) =>
  frameRanges(frames)
    .map(([a, b]) => `between(n,${a},${b})`)
    .join("+");

export const quote = (e: string) => `'${e.replace(/[,;]/g, (c) => `\\${c}`)}'`;

// A path as a filter option value: forward slashes, escaped once for the option, then for the graph.
export function filterPath(path: string): string {
  const option = path.replace(/\\/g, "/").replace(/[\\':]/g, (c) => `\\${c}`);
  return option.replace(/[\\'[\],;]/g, (c) => `\\${c}`);
}
