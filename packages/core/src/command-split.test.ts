import { describe, expect, test } from "bun:test";
import { sliceItem } from "./command-split";
import { placements } from "./follow";
import { applyCommands, projectSchema } from "./index";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import type { Keyframe, TimelineItem } from "./timeline";
import { MAX_KEYFRAMES } from "./timeline-items";

const rate = { rateNumerator: 30, rateDenominator: 1 };
const make = (fields: object) =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    range: { in: { value: 100, ...rate }, out: { value: 160, ...rate } },
    ...fields,
  }) as unknown as TimelineItem;

describe("sliceItem", () => {
  test("moves the range without touching the original", () => {
    const item = make({ kind: "caption", text: "Hi" });
    const before = structuredClone(item);
    expect(sliceItem(item, 10, 40)).toEqual({
      ...before,
      range: { in: { value: 110, ...rate }, out: { value: 140, ...rate } },
    });
    expect(item).toEqual(before);
  });

  test("shifts drift back by the cut frames", () => {
    const item = make({ kind: "caption", text: "Hi", drift: { startFrame: 5, endFrame: 50 } });
    expect(sliceItem(item, 20, 60)).toMatchObject({ drift: { startFrame: -15, endFrame: 30 } });
  });

  test("a counting item shows the same number on both sides of the cut", () => {
    const item = make({
      kind: "graphics",
      layers: [],
      transform: IDENTITY_TRANSFORM,
      keyframes: [
        { property: "countPermille", frame: 0, value: 0, easing: "linear" },
        { property: "countPermille", frame: 40, value: 1_000 },
      ],
    });
    const at = (piece: TimelineItem, frame: number) =>
      transformAt(piece as Parameters<typeof transformAt>[0], frame).countPermille;
    const [left, right] = [sliceItem(item, 0, 20), sliceItem(item, 20, 60)];
    expect(at(left, 120)).toBe(500);
    expect([at(right, 120), at(right, 130), at(right, 150)]).toEqual([500, 750, 1_000]);
  });

  test("a cut inside a morph's second step keeps the shape on both sides", () => {
    const item = make({
      kind: "graphics",
      layers: [],
      transform: IDENTITY_TRANSFORM,
      keyframes: [
        { property: "morphPermille", frame: 0, value: 0, easing: "linear" },
        { property: "morphPermille", frame: 20, value: 1_000, easing: "easeOut" },
        { property: "morphPermille", frame: 40, value: 2_000 },
      ],
    });
    const at = (piece: TimelineItem, frame: number) =>
      transformAt(piece as Parameters<typeof transformAt>[0], frame).morphPermille!;
    const [left, right] = [sliceItem(item, 0, 30), sliceItem(item, 30, 60)];
    for (let frame = 100; frame < 160; frame++)
      expect(Math.abs(at(frame < 130 ? left : right, frame) - at(item, frame))).toBeLessThanOrEqual(
        0.5,
      );
  });

  test("a cut mid-trip keeps the path and the place on both sides", () => {
    const path = { along: { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 }, face: true };
    const item = make({
      kind: "graphics",
      layers: [],
      transform: IDENTITY_TRANSFORM,
      path,
      keyframes: [
        { property: "pathPermille", frame: 0, value: -500, easing: "easeInOut" },
        { property: "pathPermille", frame: 50, value: 1_500 },
      ],
    });
    const place = (piece: TimelineItem, frame: number) => {
      const on = piece as Parameters<typeof placements>[0];
      return placements(on, transformAt(on, frame), frame, 1_000, 1_000)[0]!;
    };
    const [left, right] = [sliceItem(item, 0, 20), sliceItem(item, 20, 60)];
    expect([left, right]).toMatchObject([{ path }, { path }]);
    for (let frame = 100; frame < 160; frame++) {
      const [got, want] = [place(frame < 120 ? left : right, frame), place(item, frame)];
      // Keys hold whole values: half a permille of the 1,885 px lap at most.
      expect(Math.hypot(got.x - want.x, got.y - want.y)).toBeLessThan(0.95);
    }
  });

  const keyed = (keyframes: Keyframe[]) =>
    make({ kind: "graphics", layers: [], transform: IDENTITY_TRANSFORM, keyframes });
  const keysOf = (item: TimelineItem) => (item as { keyframes: Keyframe[] }).keyframes;
  const valueAt = (item: TimelineItem, property: Keyframe["property"], frame: number) =>
    transformAt(item as Parameters<typeof transformAt>[0], frame)[property]!;

  const easings = ["easeOut", undefined, "bouncy", "steps(4)", "steps(1)", "steps(1,true)"];
  for (const property of ["countPermille", "positionXPermille"] as const) {
    test.each(easings)(`a cut inside a ${property} segment eased %p moves nothing`, (easing) => {
      const first = { property, frame: 4, value: 0, ...(easing && { easing }) };
      const item = keyed([first, { property, frame: 28, value: 1_000 }]);
      // Keys can't hold a count past 1000, and the drawn number stops there too.
      const top = property === "countPermille" ? 1_000 : Infinity;
      for (let cut = 1; cut < 60; cut++) {
        const pieces = [sliceItem(item, 0, cut), sliceItem(item, cut, 60)];
        for (const { value } of pieces.flatMap(keysOf)) {
          expect(Number.isInteger(value) && value <= top).toBe(true);
        }
        for (let frame = 0; frame < 60; frame++) {
          const piece = pieces[frame < cut ? 0 : 1]!;
          const want = Math.min(top, valueAt(item, property, 100 + frame));
          const off = Math.abs(Math.min(top, valueAt(piece, property, 100 + frame)) - want);
          expect(off).toBeLessThanOrEqual(0.5 + 1e-9);
        }
      }
    });
  }

  test("a middle piece of one eased segment follows the original", () => {
    const property = "positionXPermille";
    const item = keyed([
      { property, frame: 0, value: 0, easing: "easeOut" },
      { property, frame: 50, value: 1_000 },
    ]);
    const middle = sliceItem(item, 10, 30);
    for (let frame = 110; frame <= 130; frame++) {
      const off = valueAt(middle, property, frame) - valueAt(item, property, frame);
      expect(Math.abs(off)).toBeLessThanOrEqual(0.5);
    }
  });

  test("a cut on a key adds nothing, and uncut segments keep their easing", () => {
    const property = "positionXPermille";
    const keys: Keyframe[] = [
      { property, frame: 0, value: 0, easing: "easeOut" },
      { property, frame: 20, value: 500, easing: "bouncy" },
      { property, frame: 40, value: 1_000 },
    ];
    const item = keyed(keys);
    expect(keysOf(sliceItem(item, 0, 20))).toEqual(keys.slice(0, 2));
    expect(keysOf(sliceItem(item, 20, 60))).toEqual([
      { ...keys[1]!, frame: 0 },
      { ...keys[2]!, frame: 20 },
    ]);
    expect(keysOf(sliceItem(item, 0, 30)).slice(0, 1)).toEqual(keys.slice(0, 1));
    expect(keysOf(sliceItem(item, 10, 60)).slice(-2)).toEqual([
      { ...keys[1]!, frame: 10 },
      { ...keys[2]!, frame: 30 },
    ]);
  });

  test("a segment that would pass the keyframe limit keeps its easing", () => {
    const property = "positionXPermille";
    const filler = Array.from({ length: MAX_KEYFRAMES - 2 }, (_, frame): Keyframe => ({
      property: "positionYPermille",
      frame,
      value: frame % 2,
    }));
    const item = keyed([
      ...filler,
      { property, frame: 0, value: 0, easing: "easeOut" },
      { property, frame: 2_000, value: 100_000 },
    ]);
    const left = keysOf(sliceItem(item, 0, 1_500));
    expect(left).toHaveLength(MAX_KEYFRAMES);
    expect(left.at(-2)).toEqual({ property, frame: 0, value: 0, easing: "easeOut" });
  });

  test("keeps the text of a caption with an empty word list", () => {
    const item = make({ kind: "caption", text: "Hi", words: [] });
    expect(sliceItem(item, 10, 40)).toMatchObject({ text: "Hi", words: [] });
  });

  test("clips words to the piece and drops them where nothing is spoken", () => {
    const item = make({
      kind: "caption",
      text: "one two",
      words: [
        { text: "one", startFrame: 0, endFrame: 20 },
        { text: "two", startFrame: 20, endFrame: 30 },
      ],
    });
    expect(sliceItem(item, 10, 25)).toMatchObject({
      text: "one two",
      words: [
        { text: "one", startFrame: 0, endFrame: 10 },
        { text: "two", startFrame: 10, endFrame: 15 },
      ],
    });
    const silent = sliceItem(item, 30, 60);
    expect(silent).toMatchObject({ text: "one two" });
    expect("words" in silent).toBe(false);
  });

  test("keeps each audio fade only at the end it belongs to, clamped to the piece", () => {
    const item = make({
      kind: "audio",
      source: { kind: "asset", assetId: "a" },
      sourceIn: { value: 0, ...rate },
      fades: { inFrames: 30, outFrames: 30 },
    });
    expect(sliceItem(item, 0, 20)).toMatchObject({ fades: { inFrames: 20, outFrames: 0 } });
    expect(sliceItem(item, 50, 60)).toMatchObject({ fades: { inFrames: 0, outFrames: 10 } });
    expect("fades" in sliceItem(item, 20, 40)).toBe(false);
  });
});

test("splitting a leader also cuts a follower with Lottie and particles, which start over", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
  const box = { xPermille: 0, yPermille: 0, widthPermille: 100, heightPermille: 100 };
  const layers = [
    { kind: "lottie", box, assetId: id(5), startFrame: 3 },
    {
      kind: "particles",
      seed: 1,
      source: { type: "area", box },
      ratePerSecond: 10,
      lifetimeMs: 500,
      speedPermille: 100,
      directionDeg: 0,
      spreadDeg: 0,
      sizePermille: [5, 5],
      opacityPermille: [1_000, 0],
      colors: ["accent"],
      shape: "dot",
    },
  ];
  const range = { in: { value: 0, ...rate }, out: { value: 60, ...rate } };
  const base = { kind: "graphics", range, transform: IDENTITY_TRANSFORM };
  const original = projectSchema.parse({
    id: id(99),
    name: "P",
    assets: [{ id: id(5), name: "fx", path: "fx.json", media: "lottie" }],
    sequences: [
      {
        id: id(10),
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width: 100,
        height: 100,
        audioSampleRate: 48_000,
        tracks: [
          {
            id: id(20),
            kind: "graphics",
            items: [
              { ...base, id: id(30), layers: [] },
              { ...base, id: id(31), layers, follow: { itemId: id(30) } },
            ],
          },
        ],
      },
    ],
    activeSequenceId: id(10),
  });
  const { project, inverse } = applyCommands(original, [
    { type: "splitItem", sequenceId: id(10), itemId: id(30), frame: 20, newItemId: id(40) },
  ]);
  const follower = original.sequences[0]!.tracks[0]!.items[1]!;
  const pieces = project.sequences[0]!.tracks[0]!.items.filter(
    (i) => i.kind === "graphics" && i.follow,
  );
  expect(pieces).toEqual([
    { ...follower, range: { ...range, out: { value: 20, ...rate } } } as TimelineItem,
    {
      ...follower,
      id: pieces[1]!.id,
      range: { ...range, in: { value: 20, ...rate } },
      follow: { itemId: id(40) },
    } as TimelineItem,
  ]);
  expect(applyCommands(project, inverse).project).toEqual(original);
});
