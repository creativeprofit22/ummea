import { describe, expect, test } from "bun:test";
import { applyCommands, type Command } from "./commands";
import { sampleKeyframes } from "./keyframes";
import { projectSchema, type Project } from "./timeline";
import type { SoundKey } from "./timeline-items";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const SEQ = id(10);
const AUDIO = id(31);
const CLIP = id(30);
const keys: SoundKey[] = [
  { property: "gainMilliDecibels", frame: 0, value: -20_000, easing: "easeInOut" },
  { property: "gainMilliDecibels", frame: 60, value: 0, easing: "linear" },
  { property: "gainMilliDecibels", frame: 90, value: -6_000 },
  { property: "panPermille", frame: 10, value: -1000, easing: "linear" },
  { property: "panPermille", frame: 80, value: 1000 },
];
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1000,
  scaleYPermille: 1000,
  rotationMilliDegrees: 0,
  opacityPermille: 1000,
};
// Tests build items loosely.
type Loose = any;
const project = (extra: Loose = {}): Project => {
  const base = { range: { in: t(5), out: t(95) }, sourceIn: t(0), gainMilliDecibels: -3000 };
  const source = (n: number) => ({ kind: "asset", assetId: id(n) });
  return projectSchema.parse({
    id: id(99),
    name: "P",
    assets: [
      { id: id(1), name: "song", path: "/song.wav", media: "audio" },
      { id: id(2), name: "clip", path: "/clip.mp4", media: "video" },
    ],
    sequences: [
      {
        id: SEQ,
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width: 160,
        height: 90,
        audioSampleRate: 48_000,
        tracks: [
          {
            id: id(20),
            kind: "video",
            items: [{ id: CLIP, kind: "video", source: source(2), transform, ...base, ...extra }],
          },
          {
            id: id(21),
            kind: "audio",
            items: [{ id: AUDIO, kind: "audio", source: source(1), ...base, ...extra }],
          },
        ],
      },
    ],
    activeSequenceId: SEQ,
  });
};
const items = (p: Project, track: number): Loose[] => p.sequences[0]!.tracks[track]!.items;
const set = (key: string, value: unknown, item = AUDIO): Command => ({
  type: "setProperty",
  target: "item",
  id: item,
  key,
  value,
});

describe("sound settings", () => {
  test("parse on audio items and video clips, and undo exactly", () => {
    const before = project();
    const edits = [AUDIO, CLIP].flatMap((item) => [
      set("soundKeys", keys, item),
      set("panPermille", -400, item),
      set("tone", { lowCutHz: 120, highCutHz: 4000, bassMilliDecibels: -3000 }, item),
      set("room", { size: "large", amountPermille: 300 }, item),
    ]);
    const { project: after, inverse } = applyCommands(before, edits);
    expect(items(after, 0)[0].soundKeys).toEqual(keys);
    expect(items(after, 1)[0].room).toEqual({ size: "large", amountPermille: 300 });
    expect(applyCommands(after, inverse, { replay: true }).project).toEqual(before);
  });

  test.each([
    ["a key past the item", "soundKeys", [{ property: "panPermille", frame: 91, value: 0 }]],
    ["a place past the side", "soundKeys", [{ property: "panPermille", frame: 0, value: 1001 }]],
    ["an unknown easing", "soundKeys", [{ ...keys[0], easing: "wobbly" }]],
    ["keys out of order", "soundKeys", [keys[1], keys[0]]],
    ["an unknown room", "room", { size: "cave", amountPermille: 100 }],
    ["crossed cuts", "tone", { lowCutHz: 5000, highCutHz: 200 }],
  ])("refuses %s", (_, key, value) => {
    expect(() => applyCommands(project(), [set(key, value)])).toThrow();
  });

  test("crossed cuts already saved still load and replay", () => {
    const saved = project({ tone: { lowCutHz: 5000, highCutHz: 200 } });
    expect(applyCommands(saved, [set("gainMilliDecibels", 0)]).project.name).toBe("P");
    expect(
      applyCommands(project(), [set("tone", { lowCutHz: 900, highCutHz: 90 })], { replay: true })
        .inverse,
    ).toHaveLength(1);
  });
});

describe("cuts keep the curve", () => {
  const level = (item: Loose, property: "gainMilliDecibels" | "panPermille", frame: number) =>
    sampleKeyframes(item.soundKeys as SoundKey[], property, frame - item.range.in.value)!;

  test.each([
    ["video", 0, CLIP],
    ["audio", 1, AUDIO],
  ] as const)("split on both sides, %s", (_, track, itemId) => {
    const before = project({ soundKeys: keys });
    const whole = items(before, track)[0];
    const { project: after, inverse } = applyCommands(before, [
      { type: "splitItem", sequenceId: SEQ, itemId, frame: 40 },
    ]);
    const [left, right] = items(after, track);
    for (const property of ["gainMilliDecibels", "panPermille"] as const)
      for (let f = 5; f <= 95; f++)
        for (const piece of f < 40 ? [left] : f === 40 ? [left, right] : [right])
          expect(
            Math.abs(level(piece, property, f) - level(whole, property, f)),
          ).toBeLessThanOrEqual(1);
    expect(applyCommands(after, inverse, { replay: true }).project).toEqual(before);
  });

  test.each([
    ["video", 0],
    ["audio", 1],
  ] as const)("ripple delete inside, %s", (_, track) => {
    const before = project({ soundKeys: keys });
    const whole = items(before, track)[0];
    const trackId = before.sequences[0]!.tracks[track]!.id;
    const cut: Command = {
      type: "rippleDelete",
      sequenceId: SEQ,
      trackIds: [trackId],
      startFrame: 30,
      endFrame: 50,
    };
    const { project: after, inverse } = applyCommands(before, [cut]);
    const [left, right] = items(after, track);
    for (const f of [5, 17, 29])
      expect(level(left, "gainMilliDecibels", f)).toBeCloseTo(
        level(whole, "gainMilliDecibels", f),
        -1,
      );
    for (const f of [50, 61, 94])
      expect(level(right, "gainMilliDecibels", f - 20)).toBeCloseTo(
        level(whole, "gainMilliDecibels", f),
        -1,
      );
    expect(applyCommands(after, inverse, { replay: true }).project).toEqual(before);
  });
});
