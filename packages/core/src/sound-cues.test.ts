import { describe, expect, test } from "bun:test";
import { applyCommands } from "./commands";
import {
  barsFit,
  chordTones,
  cueSpan,
  homeFor,
  layoutSounds,
  nearestShift,
  notesOutsideKey,
  relativeKey,
  soundCommands,
  toneFitsKey,
  tuneTargets,
  type SoundPlacement,
} from "./sound-cues";
import { PITCH_CLASSES } from "./audio-analysis";
import { framesToMicroseconds, type FrameRate } from "./time";
import type { Project } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const us = (f: number, rate: FrameRate) => framesToMicroseconds(f, rate, "nearestTiesAwayFromZero");
const RATES: FrameRate[] = [
  { numerator: 24, denominator: 1 },
  { numerator: 30000, denominator: 1001 },
  { numerator: 60, denominator: 1 },
];

describe("cueSpan", () => {
  test("the transient lands inside the cue frame for offsets 0-2 s, stretched or not", () => {
    for (const rate of RATES) {
      for (const timeRatio of [1, 0.8, 1.37]) {
        for (let transientUs = 0; transientUs <= 2_000_000; transientUs += 37_123) {
          // At frame 0 a slowed sound (timeRatio > 1) is covered by the next test.
          for (const cueFrame of timeRatio > 1 ? [3, 90] : [0, 3, 90]) {
            const span = cueSpan({
              cueFrame,
              rate,
              transientUs,
              durationUs: 3_000_000,
              timeRatio,
              leadMaxUs: 250_000,
            })!;
            // The rule the render follows: start + (transient - sourceIn) * timeRatio.
            const at =
              us(span.startFrame, rate) + (transientUs - us(span.sourceInFrames, rate)) * timeRatio;
            expect(at).toBe(span.transientAtUs);
            expect(at).toBeGreaterThanOrEqual(us(cueFrame, rate));
            expect(at).toBeLessThan(us(cueFrame + 1, rate));
            expect(span.startFrame).toBeGreaterThanOrEqual(0);
          }
        }
      }
    }
  });

  test("a start before frame 0 enters the file later instead", () => {
    const rate = RATES[2]!;
    const span = cueSpan({ cueFrame: 6, rate, transientUs: 1_000_000, durationUs: 2_000_000 })!;
    expect(span.startFrame).toBe(0);
    // 1 s lead but only 6 frames (100 ms) of room: the file is entered 54 frames in.
    expect(span.sourceInFrames).toBe(54);
    expect(span.transientAtUs).toBe(us(6, rate));
  });

  test("at frame 0, whole source frames can leave a slowed transient up to timeRatio frames late", () => {
    for (const rate of RATES) {
      for (let transientUs = 0; transientUs <= 2_000_000; transientUs += 37_123) {
        const span = cueSpan({
          cueFrame: 0,
          rate,
          transientUs,
          durationUs: 3_000_000,
          timeRatio: 1.37,
        })!;
        expect(span.startFrame).toBe(0);
        expect(span.transientAtUs).toBeGreaterThanOrEqual(0);
        expect(span.transientAtUs).toBeLessThan(us(1, rate) * 1.37);
      }
    }
  });

  test("the tail cap cuts the sound and says so", () => {
    const rate = RATES[0]!;
    const span = cueSpan({
      cueFrame: 24,
      rate,
      transientUs: 0,
      durationUs: 3_000_000,
      tailMaxUs: 750_000,
    })!;
    expect(span).toMatchObject({ startFrame: 24, lengthFrames: 18, cut: true });
  });
});

describe("conform", () => {
  test("a 3.7 s pad at 120 BPM fits 2 bars: 4 s, 240 frames at 60 fps", () => {
    const fit = barsFit(3_700_000, 120);
    expect(fit.bars).toBe(2);
    expect(fit.lengthUs).toBe(4_000_000);
    expect(fit.timeRatio).toBeCloseTo(4 / 3.7, 12);
    const span = cueSpan({
      cueFrame: 0,
      rate: RATES[2]!,
      transientUs: 0,
      durationUs: 3_700_000,
      timeRatio: fit.timeRatio,
    })!;
    expect(span.lengthFrames).toBe(240);
  });

  test("the key shift picks the smallest move to a chord tone", () => {
    const cMajor = chordTones({ tonic: "C", mode: "major" });
    expect(cMajor).toEqual([0, 4, 7]);
    expect(chordTones({ tonic: "A", mode: "minor" })).toEqual([9, 0, 4]);
    expect(nearestShift(5, cMajor)).toEqual({ semitones: -1, pitchClass: 4 }); // F to E
    expect(nearestShift(6, cMajor)).toEqual({ semitones: 1, pitchClass: 7 }); // F# to G
    expect(nearestShift(4, cMajor)).toEqual({ semitones: 0, pitchClass: 4 }); // on E already
    // D is two from C and from E: the root wins the tie.
    expect(nearestShift(2, cMajor)).toEqual({ semitones: -2, pitchClass: 0 });
  });

  test("chords go to the home chord of their own mode, single notes to any chord tone", () => {
    const eMinor = { tonic: "E", mode: "minor" as const };
    const cMajor = { tonic: "C", mode: "major" as const };
    expect([homeFor(eMinor, "minor"), homeFor(eMinor, "major")]).toEqual([4, 7]);
    expect([homeFor(cMajor, "major"), homeFor(cMajor, "minor")]).toEqual([0, 9]);
    expect(tuneTargets(eMinor, "major", "note")).toEqual([4, 7, 11]);
    expect(tuneTargets(eMinor, "major", "chord")).toEqual([7]);
    expect(tuneTargets(eMinor, "major", "unclear")).toEqual([7]);
    expect(tuneTargets(eMinor, "minor", "chord")).toEqual([4]);
  });

  test("a tuned chord is inside the key in all 24 keys", () => {
    for (const tonic of PITCH_CLASSES)
      for (const mode of ["major", "minor"] as const)
        for (const own of ["major", "minor"] as const)
          expect(notesOutsideKey(homeFor({ tonic, mode }, own), own, { tonic, mode })).toEqual([]);
    // B major in E minor adds D#.
    expect(notesOutsideKey(11, "major", { tonic: "E", mode: "minor" })).toEqual([3]);
  });

  test("key fit reads relative keys, wrong modes and noise", () => {
    expect(relativeKey({ tonic: "A", mode: "minor" })).toEqual({ tonic: "C", mode: "major" });
    const read = (tonic: string, mode: "major" | "minor", confidence = 0.8) => ({
      class: "tonal" as const,
      key: { tonic, mode, confidence },
    });
    const key = { tonic: "C", mode: "major" as const };
    expect(toneFitsKey(key, read("C", "major"))).toBe("in_key");
    expect(toneFitsKey(key, read("A", "minor"))).toBe("relative");
    expect(toneFitsKey(key, read("C", "minor"))).toBe("wrong_mode");
    expect(toneFitsKey(key, read("D", "major"))).toBe("wrong_key");
    expect(toneFitsKey(key, read("C", "major", 0.3))).toBe("unsure");
    expect(toneFitsKey(key, { class: "noise", key: null })).toBe("noise");
    expect(toneFitsKey(key, null)).toBe("not_measured");
  });
});

describe("layoutSounds", () => {
  const rate = RATES[1]!;
  const hit = (assetId: string, cueFrame: number, more: Partial<SoundPlacement> = {}) => ({
    assetId,
    kind: "hit" as const,
    cueFrame,
    transientUs: 100_000,
    durationUs: 1_000_000,
    ...more,
  });

  test("an overlapping sound trims the previous one a frame after its transient, with a fade", () => {
    const cues = layoutSounds({ placements: [hit(id(2), 10), hit(id(1), 12)], rate });
    expect(cues.map((c) => c.cueFrame)).toEqual([10, 12]);
    const [first, second] = cues;
    // The second starts a frame after the first transient, so its lead is shortened.
    expect(second!.startFrame).toBe(11);
    expect(first!.startFrame + first!.lengthFrames).toBe(11);
    expect(first!.fadeOutFrames).toBe(3);
    expect(second!.transientAtUs).toBeGreaterThanOrEqual(us(12, rate));
  });

  test("a sound after a set ends every note of it, and the notes still ring over each other", () => {
    const cues = layoutSounds({
      placements: [hit(id(1), 10, { set: "a" }), hit(id(1), 14, { set: "a" }), hit(id(2), 20)],
      rate,
    });
    const [first, second, next] = cues;
    const ends = cues.map((c) => c.startFrame + c.lengthFrames);
    expect(ends.slice(0, 2)).toEqual([next!.startFrame, next!.startFrame]);
    expect([first!.fadeOutFrames, second!.fadeOutFrames]).toEqual([3, 3]);
    expect(second!.startFrame).toBeLessThan(ends[0]!);
    expect(ends[2]!).toBeGreaterThan(next!.cueFrame);
  });

  test("duplicates within a frame drop, pads keep their own lane, and the end clips", () => {
    const pad = { kind: "pad" as const, transientUs: 0, durationUs: 4_000_000 };
    const cues = layoutSounds({
      placements: [hit(id(1), 10), hit(id(2), 10), { ...hit(id(3), 0), ...pad }, hit(id(4), 200)],
      rate,
      endFrame: 60,
    });
    expect(cues.map((c) => [c.assetId, c.startFrame, c.lengthFrames, c.fadeOutFrames])).toEqual([
      [id(3), 0, 60, 3],
      [id(1), 8, 25, 3],
    ]);
  });

  test("cues before 0, at the end or with no sound after the transient drop; defaults fill in", () => {
    const cues = layoutSounds({
      placements: [
        hit(id(1), -1),
        hit(id(2), 5, { transientUs: 1_000_000 }),
        hit(id(3), 60),
        hit(id(4), 20),
      ],
      rate,
      endFrame: 60,
    });
    expect(cues.map((c) => c.assetId)).toEqual([id(4)]);
    // The hit's tail cap cuts the 1 s file, so it fades out.
    expect(cues[0]).toMatchObject({
      semitones: 0,
      timeRatio: 1,
      gainDb: 0,
      cut: true,
      fadeOutFrames: 3,
    });
  });

  test("commands apply cleanly and carry pitch, stretch, gain and fades", () => {
    const sequence = {
      id: id(10),
      name: "Main",
      rate,
      width: 160,
      height: 90,
      audioSampleRate: 48_000,
      tracks: [{ id: id(20), kind: "audio" as const, items: [] }],
    };
    const project: Project = {
      id: id(99),
      name: "Demo",
      assets: [1, 2].map((n) => ({
        id: id(n),
        name: `s${n}`,
        path: `/s${n}.wav`,
        media: "audio" as const,
      })),
      sequences: [sequence],
      activeSequenceId: sequence.id,
    };
    const cues = layoutSounds({
      placements: [
        hit(id(1), 30, { semitones: -1, gainDb: -6 }),
        hit(id(2), 31, { timeRatio: 1.5 }),
      ],
      rate,
    });
    const commands = soundCommands(sequence, id(20), cues);
    expect(soundCommands(sequence, id(20), cues)).toEqual(commands);
    const { project: next } = applyCommands(project, commands);
    const items = next.sequences[0]!.tracks[0]!.items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: "audio",
      pitchSemitones: -1,
      gainMilliDecibels: -6000,
      fades: { inFrames: 0, outFrames: 3 },
    });
    expect(items[1]).toMatchObject({ timeRatio: 1.5 });
  });
});
