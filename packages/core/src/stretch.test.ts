import { describe, expect, test } from "bun:test";
import { noteSound } from "./audio-analysis/test-signals";
import { STRETCH_ENGINE_SHA256, stretchAudio, stretchNote } from "./stretch";

const SR = 48000;
const sine = (hz: number, seconds: number, phase = 0) =>
  Float32Array.from(
    { length: Math.round(SR * seconds) },
    (_, i) => 0.5 * Math.sin(phase + (2 * Math.PI * hz * i) / SR),
  );
const bytes = (chs: Float32Array[]) => Buffer.concat(chs.map((c) => Buffer.from(c.buffer)));
const crossings = (x: Float32Array, from: number, to: number) => {
  let count = 0;
  for (let i = from + 1; i < to; i++) if (x[i - 1]! < 0 && x[i]! >= 0) count++;
  return count;
};

describe("stretchAudio", () => {
  test("two runs give byte-identical output", async () => {
    const input = [sine(440, 0.5), sine(660, 0.5, 1)];
    for (const params of [{ pitchSemitones: 3, timeRatio: 1.1 }, { timeRatio: 2.5 }]) {
      const a = await stretchAudio(input, SR, params);
      const b = await stretchAudio(input, SR, params);
      expect(bytes(a).equals(bytes(b))).toBe(true);
    }
  });

  test("pitch shift keeps the exact length and moves the pitch", async () => {
    const [out] = await stretchAudio([sine(440, 1)], SR, { pitchSemitones: 12 });
    expect(out!.length).toBe(SR);
    const hz = crossings(out!, SR * 0.25, SR * 0.75) * 2;
    expect(Math.abs(hz - 880)).toBeLessThan(10);
  });

  test("each note of a low chord lands on its shifted pitch", async () => {
    const level = (x: Float32Array, hz: number) => {
      let re = 0;
      let im = 0;
      for (let i = 0; i < x.length; i += 8) {
        const v = x[i]! * (1 - Math.cos((2 * Math.PI * i) / x.length));
        re += v * Math.cos((2 * Math.PI * hz * i) / SR);
        im += v * Math.sin((2 * Math.PI * hz * i) / SR);
      }
      return Math.hypot(re, im);
    };
    const cents = Array.from({ length: 31 }, (_, i) => (i - 15) * 10);
    const chord = [48, 52, 55];
    const mono = noteSound(chord, { seconds: 2 }).filter((_, i) => i % 2 === 0);
    for (const pitchSemitones of [-1, -5]) {
      const [out] = await stretchAudio([mono], SR, { pitchSemitones });
      for (const note of chord) {
        const hz = 440 * 2 ** ((note + pitchSemitones - 69) / 12);
        const levels = cents.map((c) => level(out!, hz * 2 ** (c / 1200)));
        const off = cents[levels.indexOf(Math.max(...levels))]!;
        expect(Math.abs(off)).toBeLessThanOrEqual(15);
      }
    }
  });

  test("a 2x stretch doubles the length within one frame", async () => {
    const [out] = await stretchAudio([sine(440, 1)], SR, { timeRatio: 2 });
    expect(Math.abs(out!.length - 2 * SR)).toBeLessThanOrEqual(SR / 30);
    expect(out!.every(Number.isFinite)).toBe(true);
    const hz = crossings(out!, SR * 0.5, SR * 1.5);
    expect(Math.abs(hz - 440)).toBeLessThan(10);
  });

  test("large shifts get advice, never a refusal", () => {
    expect(stretchNote({ pitchSemitones: 3, timeRatio: 1.1 })).toBeUndefined();
    expect(stretchNote({ pitchSemitones: -24 })).toContain("octave");
    expect(stretchNote({ timeRatio: 4 })).toContain("x4");
  });

  test("vendored engine matches its pin", async () => {
    const dir = new URL("../vendor/signalsmith-stretch/", import.meta.url);
    const file = new Uint8Array(await Bun.file(new URL("stretch-wasm.mjs", dir)).arrayBuffer());
    expect(new Bun.CryptoHasher("sha256").update(file).digest("hex")).toBe(STRETCH_ENGINE_SHA256);
    expect(await Bun.file(new URL("README.md", dir)).text()).toContain(STRETCH_ENGINE_SHA256);
  });
});
