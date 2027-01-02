// Tonal or noise: how much of each frame's 55–5000 Hz power sits in narrow spectral peaks
// (supa tonality.rs). A peak is a local maximum at least 20 dB above the bins three away.
export type ToneClass = "tonal" | "noise";

export const BAND_LOW_HZ = 55;
export const BAND_HIGH_HZ = 5_000;
// Tonal when the median voiced frame has at least this share of its band power in peaks. Set on
// SOUND-1's 58 real sounds: cups, pages, cafes, clicks and whooshes reach 0.003, hits and pads with
// a clear note and some breath or drum in them start at 0.09.
const TONAL_PEAK_SHARE_MIN = 0.05;
// Fewer voiced frames than this read as noise.
const MIN_VOICED_FRAMES = 3;
const PEAK_OVER_SIDES = 100;
const SIDE_DISTANCE = 3;
// Bins either side of a peak counted as its Hann main lobe.
const LOBE = 2;

// Bins in low..=high that are spectral peaks.
export function peakBins(power: Float64Array, low: number, high: number): number[] {
  const first = Math.max(low, SIDE_DISTANCE);
  const last = Math.min(high, Math.max(0, power.length - (SIDE_DISTANCE + 1)));
  const peaks: number[] = [];
  for (let bin = first; bin <= last; bin++) {
    const value = power[bin]!;
    if (
      value > 0 &&
      value >= power[bin - 1]! &&
      value >= power[bin + 1]! &&
      value >= PEAK_OVER_SIDES * power[bin - SIDE_DISTANCE]! &&
      value >= PEAK_OVER_SIDES * power[bin + SIDE_DISTANCE]!
    )
      peaks.push(bin);
  }
  return peaks;
}

// Share of the low..=high power that sits in the main lobes of `peaks`.
export function peakShare(power: Float64Array, low: number, high: number, peaks: number[]): number {
  let total = 0;
  for (let bin = low; bin <= high; bin++) total += power[bin]!;
  if (total <= 0) return 0;
  const counted = new Uint8Array(high - low + 1);
  let inPeaks = 0;
  for (const peak of peaks) {
    for (let bin = Math.max(peak - LOBE, low); bin <= Math.min(peak + LOBE, high); bin++) {
      if (!counted[bin - low]) {
        counted[bin - low] = 1;
        inPeaks += power[bin]!;
      }
    }
  }
  return inPeaks / total;
}

// The median of the voiced frames' peak shares, 0..1; 0 with too few frames to say.
export function tonality(shares: number[]): number {
  if (shares.length < MIN_VOICED_FRAMES) return 0;
  const sorted = [...shares].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

export const classify = (share: number): ToneClass =>
  share >= TONAL_PEAK_SHARE_MIN ? "tonal" : "noise";
