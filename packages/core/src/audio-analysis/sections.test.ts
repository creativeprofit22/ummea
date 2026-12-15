import { expect, test } from "bun:test";
import {
  EDGE_SLIVER_US,
  FooteSegmenter,
  MAX_SECTION_BOUNDARIES,
  SECTION_SAMPLE_RATE,
  gaussianFilter,
  gaussianWindow,
  kernelSize,
  medianFilter,
  mergeEdgeSlivers,
  novelty,
} from "./sections";
import {
  A_MAJOR_CHORDS,
  C_MINOR_CHORDS,
  D_MINOR_PAD,
  SECTION_RATE,
  sectionedTrack,
  type Part,
} from "./test-signals";

// Stated tolerance: a found boundary is within 0.5 s of the known one.
const TOLERANCE_US = 500_000;

function segment(samples: Float32Array): number[] {
  const segmenter = new FooteSegmenter();
  // Uneven blocks exercise the streaming framing.
  for (let i = 0; i < samples.length; i += 7_919) segmenter.push(samples.subarray(i, i + 7_919));
  return segmenter.finish(() => false)!;
}

function expectNear(found: number[], expected: number[]) {
  const label = `found ${found}, expected ${expected}`;
  expect(found.length, label).toBe(expected.length);
  found.forEach((f, i) =>
    expect(Math.abs(f - expected[i]!), label).toBeLessThanOrEqual(TOLERANCE_US),
  );
}

const chord = (notes: number[]): Part => ({ chord: notes });
const noise = (hz: number): Part => ({ noise: hz });
const twoPart = (): [Part, number][] => [
  [noise(800), 9],
  [chord(A_MAJOR_CHORDS[0]!), 9],
];

test("kernel matches foote_params", () => {
  const hop = 2048 / SECTION_SAMPLE_RATE;
  expect(kernelSize(3, hop)).toBe(2 * 5);
  expect(kernelSize(3_600, hop)).toBe(2 * 151);
  expect(kernelSize(0.1, hop)).toBe(2 * 5);
});

test("checkerboard kernel sums to zero", () => {
  const g = gaussianWindow(20);
  const top = g.subarray(0, 10).reduce((a, b) => a + b, 0);
  const bottom = g.subarray(10).reduce((a, b) => a + b, 0);
  expect(Math.abs(top * top + bottom * bottom - 2 * top * bottom)).toBeLessThan(1e-9);
});

test("filters match scipy reflect mode", () => {
  // scipy.ndimage.median_filter([1, 5, 2, 8, 3], size=2) == [1, 5, 5, 8, 8]; size=3 == [1, 2, 5, 3, 3]
  expect([...medianFilter([1, 5, 2, 8, 3], 2)]).toEqual([1, 5, 5, 8, 8]);
  expect([...medianFilter([1, 5, 2, 8, 3], 3)]).toEqual([1, 2, 5, 3, 3]);
  expect(
    gaussianFilter(
      Array.from({ length: 10 }, () => 2),
      4,
    ).every((v) => Math.abs(v - 2) < 1e-12),
  ).toBe(true);
});

test("edge slivers merge", () => {
  const times = [200_000, 5_000_000, 9_700_000];
  mergeEdgeSlivers(times, 10_000_000);
  expect(times).toEqual([5_000_000]);
  expect(EDGE_SLIVER_US).toBe(500_000);
});

test("sections rate matches the test signals", () => {
  expect(SECTION_SAMPLE_RATE).toBe(SECTION_RATE);
});

test("a four-part track finds its three boundaries", () => {
  const track = sectionedTrack([
    [chord(C_MINOR_CHORDS[0]!), 12],
    [noise(3_000), 10],
    [chord(A_MAJOR_CHORDS[1]!), 14],
    [chord(D_MINOR_PAD), 12],
  ]);
  expectNear(segment(track), [12_000_000, 22_000_000, 36_000_000]);
});

test("a two-part track finds its boundary", () => {
  expectNear(segment(sectionedTrack(twoPart())), [9_000_000]);
});

test("a steady chord has none", () => {
  expect(segment(sectionedTrack([[chord(D_MINOR_PAD), 30]]))).toEqual([]);
});

test("silence, short and NaN tracks give none", () => {
  expect(segment(new Float32Array(22_050 * 20))).toEqual([]);
  const short = sectionedTrack([
    [chord(D_MINOR_PAD), 0.9],
    [noise(3_000), 0.9],
  ]);
  expect(segment(short)).toEqual([]);
  expect(segment(new Float32Array(22_050 * 20).fill(Number.NaN))).toEqual([]);
  expect(new FooteSegmenter().finish(() => false)).toEqual([]);
});

test("NaN samples read as silence", () => {
  const track = sectionedTrack(twoPart());
  for (let i = 0; i < track.length; i += 997) track[i] = Number.NaN;
  expectNear(segment(track), [9_000_000]);
});

test("a cancelled run returns null after one check", () => {
  const segmenter = new FooteSegmenter();
  segmenter.push(sectionedTrack(twoPart()));
  let calls = 0;
  expect(segmenter.finish(() => (calls++, true))).toBeNull();
  expect(calls).toBe(1);
});

test("output is sorted, interior and capped", () => {
  // Many short alternating parts: lots of boundaries.
  const parts = Array.from({ length: 40 }, (_, i): [Part, number] =>
    i % 2 === 0 ? [chord(C_MINOR_CHORDS[0]!), 3] : [noise(3_000), 3],
  );
  const track = sectionedTrack(parts);
  const durationUs = Math.floor((track.length * 1_000_000) / SECTION_SAMPLE_RATE);
  const found = segment(track);
  expect(found.length).toBeGreaterThan(0);
  expect(found.length).toBeLessThanOrEqual(MAX_SECTION_BOUNDARIES);
  expect(found.every((t, i) => i === 0 || found[i - 1]! < t)).toBe(true);
  expect(found.every((t) => t > 0 && t < durationUs)).toBe(true);
});

test("novelty: zeros when short or flat, null when cancelled, peaks at a chroma change", () => {
  const frame = (f: number, change: number) =>
    Float64Array.from({ length: 12 }, (_, d) => (f < change ? d % 3 : (d + 1) % 4));
  const steps = (frames: number) => Array.from({ length: frames }, (_, f) => frame(f, frames / 2));
  const never = () => false;
  expect([...novelty(steps(5), 10, never)!]).toEqual([0, 0, 0, 0, 0]);
  const flat = Array.from({ length: 20 }, () => new Float64Array(12).fill(0.5));
  expect(novelty(flat, 6, never)!.every((v) => v === 0)).toBe(true);
  const nc = novelty(steps(40), 10, never)!;
  expect(Math.max(...nc)).toBe(1);
  expect(nc.indexOf(1)).toBe(20);
  // 300 frames: rows 0 and 256 check while measuring distances, frame 256 while scoring.
  for (const cancelAt of [0, 1, 2]) {
    let calls = 0;
    expect(novelty(steps(300), 10, () => calls++ === cancelAt)).toBeNull();
    expect(calls).toBe(cancelAt + 1);
  }
});
