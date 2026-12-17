import { expect, test } from "bun:test";
import fixture from "./superflux-onsets.json";
import {
  ONSET_FRAME_US,
  ONSET_SAMPLE_RATE,
  SuperFluxDetector,
  diffFrames,
  filterbank,
  hann,
} from "./onsets";

function detectOnsets(samples: ArrayLike<number>): number[] {
  const detector = new SuperFluxDetector();
  detector.push(samples);
  return detector.finish();
}

const RATE = ONSET_SAMPLE_RATE;

function clickAt(samples: Float32Array, seconds: number) {
  const start = Math.trunc(seconds * RATE);
  for (let n = 0; n < 64 && start + n < samples.length; n++)
    samples[start + n] = n % 2 === 0 ? 0.9 : -0.9;
}

test("the filterbank and difference match the reference constants", () => {
  // onsets.py: diff_frames(220.5) == 2 and log_filterbank(1024, 44100) has 140 bands.
  expect(diffFrames(hann())).toBe(2);
  const bands = filterbank();
  expect(bands).toHaveLength(140);
  expect(bands.every((b) => b.start + b.weights.length <= 1024)).toBe(true);
});

test("silence and empty input have no onsets", () => {
  expect(detectOnsets([])).toEqual([]);
  expect(detectOnsets(new Float32Array(RATE * 2))).toEqual([]);
  expect(detectOnsets(new Float32Array(4096).fill(Number.NaN))).toEqual([]);
});

test("one click gives one onset within a frame", () => {
  const samples = new Float32Array(RATE * 2);
  clickAt(samples, 1);
  const onsets = detectOnsets(samples);
  expect(onsets).toHaveLength(1);
  expect(Math.abs(onsets[0]! - 1_000_000)).toBeLessThanOrEqual(2 * ONSET_FRAME_US);
  expect(onsets.every((t) => t % ONSET_FRAME_US === 0)).toBe(true);
});

test("hits at the very edges are dropped", () => {
  const samples = new Float32Array(RATE * 2);
  clickAt(samples, 0);
  samples.fill(0.9, RATE * 2 - 32);
  expect(detectOnsets(samples)).toEqual([]);
});

test("streaming in any chunks matches one push", () => {
  const samples = new Float32Array(RATE * 4);
  for (const t of [0.5, 1.25, 2, 3.1]) clickAt(samples, t);
  const whole = detectOnsets(samples);
  expect(whole).toHaveLength(4);
  for (const chunk of [1, 777, 4096, 100_000]) {
    const detector = new SuperFluxDetector();
    for (let i = 0; i < samples.length; i += chunk) detector.push(samples.subarray(i, i + chunk));
    expect(detector.finish()).toEqual(whole);
  }
});

type Signal = (typeof fixture.signals)[number];

// Same order of operations as `build` in diffusion-studio-2's fixture generator.
function buildSignal(signal: Signal): Float32Array {
  const out = new Float64Array(signal.samples);
  let state = signal.seed >>> 0;
  const noise = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return (state >>> 8) / 8_388_608 - 1;
  };
  const bed = signal.bedMilli / 1000;
  if (bed > 0) for (let i = 0; i < out.length; i++) out[i] = out[i]! + bed * noise();
  for (const event of signal.events) {
    let env = event.gainMilli / 1000;
    const decay = 1 - event.decayPpm / 1_000_000;
    for (let k = 0; k < event.length; k++) {
      const n = event.start + k;
      if (n >= out.length) break;
      const ramp = k < event.attack ? (k + 1) / event.attack : 1;
      const value = event.period === 0 ? noise() : ((k % event.period) / event.period) * 2 - 1;
      out[n] = out[n]! + env * ramp * value;
      env *= decay;
    }
  }
  return Float32Array.from(out);
}

test("onsets match the Python SuperFlux within one frame", () => {
  expect(fixture.sampleRate).toBe(ONSET_SAMPLE_RATE);
  expect(fixture.toleranceUs).toBe(ONSET_FRAME_US);
  let compared = 0;
  for (const signal of fixture.signals) {
    const onsets = detectOnsets(buildSignal(signal));
    const label = `${signal.name}: ${onsets} vs ${signal.onsetsUs}`;
    expect(onsets.length, label).toBe(signal.onsetsUs.length);
    onsets.forEach((ours, i) =>
      expect(Math.abs(ours - signal.onsetsUs[i]!), label).toBeLessThanOrEqual(fixture.toleranceUs),
    );
    compared += onsets.length;
  }
  expect(compared).toBeGreaterThanOrEqual(30);
});
