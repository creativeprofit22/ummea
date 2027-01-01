import { describe, expect, test } from "bun:test";
import { planEnergy, type DraftReadings } from "./plan-energy";

const RATE = 30;
// Parts of 10 s each, unless given lengths in seconds.
const plan = (energies: number[], lengths: number[] = energies.map(() => 10)) => {
  let at = 0;
  return energies.map((energy, i) => {
    const startFrame = at;
    at += lengths[i]! * RATE;
    return { startFrame, endFrame: at, energy, mood: 0, tension: 0 };
  });
};
// One loudness and one movement value per 10 s part, as the real passes give them.
const draft = (
  lufs: (number | null)[],
  movement: number[],
  extra: Partial<DraftReadings> = {},
): DraftReadings => {
  const seconds = lufs.length * 10;
  return {
    rate: RATE,
    endFrame: seconds * RATE,
    cutsS: [],
    loudness: Array.from({ length: seconds }, (_, i) => ({
      t: i + 1,
      // The first two windows aren't full.
      lufs:
        i < 2 ? null : lufs[Math.min(lufs.length - 1, Math.max(0, Math.floor((i - 0.5) / 10)))]!,
    })),
    motion: { rate: 4, steps: movement.flatMap((m) => Array<number>(40).fill(m)) },
    ...extra,
  };
};
const lines = (...args: Parameters<typeof planEnergy>) => planEnergy(...args).parts;

describe("planEnergy", () => {
  test("a matching rise and fall", () => {
    const cutsS = [11, 13, 15, 17, 19];
    expect(lines(plan([0.3, 0.8, 0.2]), draft([-25, -14, -25], [1, 8, 1], { cutsS }))).toEqual([
      "f0-300: plan 0.30; 0.00 cuts/s, -25.0 LUFS, movement 1.0",
      "f300-600: plan 0.80, rises; 0.50 cuts/s, -14.0 LUFS, movement 8.0, activity rises",
      "f600-900: plan 0.20, falls; 0.00 cuts/s, -25.0 LUFS, movement 1.0, activity falls",
    ]);
  });

  test("a reversed curve says so", () => {
    const [, second, third] = lines(plan([0.3, 0.8, 0.2]), draft([-14, -25, -14], [8, 1, 8]));
    expect(second).toEndWith("activity falls (differs)");
    expect(third).toEndWith("activity rises (differs)");
  });

  test("a flat draft stays level, and tiny differences don't count", () => {
    const level = lines(plan([0.5, 0.6, 0.9]), draft([-14, -14.5, -14], [2, 2.3, 2]));
    expect(level[1]).toContain("plan 0.60, stays level;");
    expect(level[1]).toEndWith("activity stays level");
    expect(level[2]).toContain("plan 0.90, rises;");
    expect(level[2]).toEndWith("activity stays level (differs)");
  });

  test("a planned step of exactly 0.2 counts", () => {
    expect(lines(plan([0.5, 0.7]), draft([-14, -14], [1, 1]))[1]).toContain("plan 0.70, rises;");
  });

  test("two parts compare like many", () => {
    expect(lines(plan([0.2, 0.8]), draft([-24, -14], [1, 6]))[1]).toEndWith("activity rises");
  });

  test("no sound or a failed reading leaves the rest to compare", () => {
    const parts = plan([0.2, 0.8]);
    const mute = lines(parts, draft([-14, -14], [1, 8], { loudness: "no sound" }));
    expect(mute[1]).toContain("0.00 cuts/s, no sound, movement 8.0, activity rises");
    const failed = lines(parts, draft([-24, -14], [1, 8], { loudness: null }));
    expect(failed[1]).toContain("loudness not read, movement 8.0, activity rises");
    const still = lines(parts, draft([-24, -14], [1, 8], { motion: null, cutsS: null }));
    expect(still[1]).toContain("cuts not read, -14.0 LUFS, movement not read, activity rises");
    const none = { loudness: null, motion: null, cutsS: null };
    expect(lines(parts, draft([-24, -14], [1, 8], none))[1]).toBe(
      "f300-600: plan 0.80; cuts not read, loudness not read, movement not read, nothing to compare",
    );
  });

  test("a draft too short to fill a loudness window says so, and movement still decides", () => {
    const short: DraftReadings = {
      rate: RATE,
      endFrame: 75,
      cutsS: [],
      loudness: [
        { t: 1, lufs: null },
        { t: 2, lufs: null },
      ],
      motion: { rate: 4, steps: [1, 1, 1, 1, 8, 8, 8, 8, 8, 8] },
    };
    expect(lines(plan([0.2, 0.8], [1, 1.5]), short)).toEqual([
      "f0-30: plan 0.20; 0.00 cuts/s, too short for loudness, movement 1.0",
      "f30-75: plan 0.80, rises; 0.00 cuts/s, too short for loudness, movement 8.0, activity rises",
    ]);
  });

  test("a silent stretch counts as quiet, but the unfilled first readings don't", () => {
    const [first, second] = lines(plan([0.8, 0.2]), draft([-14, null], [2, 2]));
    expect(first).toContain("-14.0 LUFS");
    expect(second).toContain("silent, movement 2.0, activity falls");
  });

  test("one part has nothing to compare", () => {
    expect(lines(plan([0.5]), draft([-14], [2]))).toEqual([
      "f0-300: plan 0.50; 0.00 cuts/s, -14.0 LUFS, movement 2.0, only one part, nothing to compare",
    ]);
  });

  test("parts past the draft's end aren't measured, and one running over it is cut short", () => {
    const cutsS = [12, 14];
    const out = lines(plan([0.2, 0.8, 0.3], [10, 30, 10]), draft([-24, -14], [1, 8], { cutsS }));
    expect(out[1]).toStartWith("f300-1200: plan 0.80, rises; 0.20 cuts/s, -14.0 LUFS");
    expect(out[2]).toBe("f1200-1500: plan 0.30; after the draft's end, not measured");
  });

  test("a cut on a boundary belongs to the part it opens, one frame early or late too", () => {
    for (const frame of [299, 300, 301]) {
      const out = lines(plan([0.5, 0.5]), draft([-14, -14], [1, 1], { cutsS: [frame / RATE] }));
      expect(out[0]).toContain("0.00 cuts/s");
      expect(out[1]).toContain("0.10 cuts/s");
    }
  });

  test("a part too short to hold a reading takes the nearest one", () => {
    const out = lines(plan([0.5, 0.5, 0.5], [10, 0.1, 9.9]), draft([-14, -20], [1, 5]));
    expect(out[1]).toMatch(/-\d+\.\d LUFS, movement 5\.0/);
  });
});
