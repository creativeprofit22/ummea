import { expect, test } from "bun:test";
import {
  A_MAJOR_CHORDS,
  CHANNELS,
  RATE,
  aMajorLoop120,
  cMinorLoop70,
  chordLoop,
  cup,
  dMinorPad,
  firstSeconds,
  noiseClick,
  noteSound,
  page,
  room,
  silence,
  whiteNoise,
  whoosh,
} from "./test-signals";
import { classify } from "./tonality";
import { readTone } from "./tone";

const read = (samples: Float32Array) => readTone(samples, CHANNELS, RATE);
const classOf = (samples: Float32Array) => read(samples)!.class;

// Built once: the fixtures are the slow part of these tests.
const cMinor = cMinorLoop70();
const aMajor = aMajorLoop120();
const pad = dMinorPad();
const noises = [whiteNoise(3), whoosh(), noiseClick()];

test("noises read as noise", () => {
  for (const samples of noises) expect(classOf(samples)).toBe("noise");
});

// Peak shares measured on SOUND-1's real files (today's highest cup and lowest clear hit).
test("the tonal limit sits between real everyday noises and real hits with a clear note", () => {
  expect(classify(0.003)).toBe("noise");
  expect(classify(0.089)).toBe("tonal");
});

test("everyday noises stay noise: a cup, a page and a room", () => {
  for (const samples of [cup(), page(), room()]) {
    const reading = read(samples)!;
    expect(reading.class).toBe("noise");
    expect(reading.tonality).toBeLessThan(0.05);
  }
});

test("a chord under breath and drum noise still reads as tonal, with less tonality", () => {
  const clean = noteSound([50, 53, 57], { seconds: 2 });
  const hiss = whiteNoise(2);
  const mixed = read(clean.map((s, i) => s + 0.15 * hiss[i]!))!;
  expect(mixed.class).toBe("tonal");
  expect(mixed.key).toMatchObject({ tonic: "D", mode: "minor" });
  expect(mixed.tonality).toBeLessThan(read(clean)!.tonality);
});

test("one note reads as the note it holds, with the share of frames that agree", () => {
  for (const [note, name] of [
    [50, "D"],
    [66, "F#"],
  ] as const) {
    const reading = read(noteSound([note], { seconds: 1, partials: 8, decay: 0.3 }))!;
    expect(reading.voicing).toBe("note");
    expect(reading.key!.tonic).toBe(name);
    expect(reading.key!.confidence).toBeGreaterThan(0.75);
  }
});

test("chord loops and pads read as tonal", () => {
  for (const samples of [cMinor, aMajor, pad]) expect(classOf(samples)).toBe("tonal");
});

test("silence has no reading", () => {
  expect(read(silence(2))).toBeNull();
  expect(read(new Float32Array(0))).toBeNull();
  expect(readTone(new Float32Array(8).fill(0.5), 0, RATE)).toBeNull();
});

test("the reading does not depend on level or channel count", () => {
  const quiet = aMajor.map((s) => s * 0.01);
  const mono = aMajor.filter((_, i) => i % 2 === 0);
  const reading = read(aMajor);
  expect(read(quiet)).toEqual(reading);
  expect(readTone(mono, 1, RATE)).toEqual(reading);
});

test("chord loops and pads read their key", () => {
  for (const [samples, tonic, mode] of [
    [cMinor, "C", "minor"],
    [aMajor, "A", "major"],
    [pad, "D", "minor"],
  ] as const) {
    const key = read(samples)!.key!;
    expect([key.tonic, key.mode]).toEqual([tonic, mode]);
    expect(key.confidence).toBeGreaterThanOrEqual(0.5);
  }
});

test("noise has no key", () => {
  for (const samples of noises) expect(read(samples)!.key).toBeNull();
});

// Within 2 % of `wanted`, or of half or double it.
const nearTempo = (bpm: number, wanted: number) =>
  [wanted, wanted / 2, wanted * 2].some((target) => Math.abs(bpm - target) <= target * 0.02);

test("chord loops read their tempo", () => {
  for (const [samples, bpm] of [
    [cMinor, 70],
    [aMajor, 120],
    [chordLoop(A_MAJOR_CHORDS, 90, 2, 8), 90],
  ] as const) {
    const tempo = read(samples)!.tempo!;
    expect(nearTempo(tempo.bpm, bpm), `${bpm}: read ${tempo.bpm}`).toBe(true);
    expect(tempo.confidence).toBeGreaterThanOrEqual(0.3);
  }
});

test("a held pad and short sounds have no tempo", () => {
  expect(read(pad)!.tempo).toBeNull();
  const short = read(firstSeconds(aMajor, 3))!;
  expect(short.class).toBe("tonal");
  expect(short.key).not.toBeNull();
  expect(short.tempo).toBeNull();
});

test("noise has no tempo", () => {
  expect(read(whiteNoise(6))!.tempo).toBeNull();
});
