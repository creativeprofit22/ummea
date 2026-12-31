import { describe, expect, test } from "bun:test";
import {
  DEFAULT_STYLE_PRESET,
  applyCommands,
  compileRenderPlan,
  copiesOf,
  motionPresetCommands,
  punchInCommands,
  transformAt,
  type Keyframe,
  type MediaInfo,
  type Project,
} from "./index";
import { MOTION_PRESET_NAMES } from "./motion-presets";
import { createFrameRate } from "./time";
import type { TimelineItem, Transform } from "./timeline";
import { parseEasing } from "./motion";
import { createCanvas } from "@napi-rs/canvas";
import { drawGraphicsFrame } from "./draw";
import {
  MOTION_PRESETS,
  mergeKeys,
  motionPresetFrames,
  motionPresetKeyframes,
  motionPresetPose,
  type MotionPresetName,
  type PixelBox,
} from "./motion-presets";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const identity: Transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};
const moved: Transform = {
  positionXPermille: 40,
  positionYPermille: -25,
  scaleXPermille: 1_200,
  scaleYPermille: 1_100,
  rotationMilliDegrees: 4_000,
  opacityPermille: 900,
};

// diffusion-studio-2 keyframeTrack semantics, written out independently: hold outside the keys,
// left key's easing into the next, linear when unset.
type Prop = "x" | "y" | "scale" | "rotation" | "opacity" | "draw" | "mask";
const REST = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, draw: 1, mask: 1 };
function diffusion(name: MotionPresetName, t: number): Record<Prop, number> {
  const tracks = MOTION_PRESETS[name].tracks as Partial<
    Record<Prop, readonly (readonly [number, number, string?])[]>
  >;
  const at = (prop: Prop): number => {
    const keys = tracks[prop];
    if (!keys) return REST[prop];
    if (t <= keys[0]![0]) return keys[0]![1];
    for (let i = 0; i < keys.length - 1; i++) {
      const [t0, v0, e] = keys[i]!;
      const [t1, v1] = keys[i + 1]!;
      if (t >= t0 && t <= t1 && t1 > t0)
        return v0 + (v1 - v0) * parseEasing(e ?? "linear")!((t - t0) / (t1 - t0));
    }
    return keys.at(-1)![1];
  };
  return {
    x: at("x"),
    y: at("y"),
    scale: at("scale"),
    rotation: at("rotation"),
    opacity: at("opacity"),
    draw: at("draw"),
    mask: at("mask"),
  };
}

const rad = (deg: number) => (deg / 180) * Math.PI;
const turn = (deg: number, x: number, y: number) => [
  Math.cos(rad(deg)) * x - Math.sin(rad(deg)) * y,
  Math.sin(rad(deg)) * x + Math.cos(rad(deg)) * y,
];
// Where ummea draws the box centre under transform `t` (frame-centre pivot, as in draw.ts).
function centreOnScreen(t: Transform, box: PixelBox, W: number, H: number): number[] {
  const cx = box.x + box.width / 2 - W / 2;
  const cy = box.y + box.height / 2 - H / 2;
  const [x, y] = turn(
    t.rotationMilliDegrees / 1000,
    (t.scaleXPermille / 1000) * cx,
    (t.scaleYPermille / 1000) * cy,
  );
  return [
    W / 2 + (W * t.positionXPermille) / 1000 + x!,
    H / 2 + (H * t.positionYPermille) / 1000 + y!,
  ];
}

const FRAMES = [
  { W: 1080, H: 1920, box: { x: 120, y: 1300, width: 600, height: 220 } },
  { W: 1920, H: 1080, box: { x: 1300, y: 140, width: 500, height: 300 } },
];
const RATES = [30, 60];
const LENGTH = 90;

describe("motion presets against the diffusion curves", () => {
  for (const name of MOTION_PRESET_NAMES)
    for (const { W, H, box } of FRAMES)
      for (const fps of RATES)
        for (const direction of ["in", "out"] as const)
          for (const rest of [identity, moved])
            test(`${name} ${direction} ${W}x${H} ${fps} fps${rest === moved ? " moved rest" : ""}`, () => {
              const rate = createFrameRate(fps, 1);
              const keys = motionPresetKeyframes(name, {
                direction,
                box,
                frame: { width: W, height: H },
                rate,
                length: LENGTH,
                rest,
              });
              const item = { range: { in: { value: 0 } }, transform: rest, keyframes: keys };
              const span = motionPresetFrames(name, rate);
              const first = direction === "in" ? 0 : LENGTH - 1 - span;
              const timeAt = (f: number) => (direction === "in" ? f : LENGTH - 1 - f) / fps;
              const restCentre = centreOnScreen(rest, box, W, H);
              const check = (f: number) => {
                const want = diffusion(name, timeAt(f));
                const got = transformAt(item, f);
                const [x, y] = centreOnScreen(got, box, W, H);
                const s0x = rest.scaleXPermille / 1000;
                const s0y = rest.scaleYPermille / 1000;
                expect(Math.abs(x! - (restCentre[0]! + want.x * box.width * s0x))).toBeLessThan(1);
                expect(Math.abs(y! - (restCentre[1]! + want.y * box.height * s0y))).toBeLessThan(1);
                const rot = rest.rotationMilliDegrees / 1000 + want.rotation;
                expect(Math.abs(got.rotationMilliDegrees / 1000 - rot)).toBeLessThan(0.002);
                expect(Math.abs(got.scaleXPermille / 1000 - s0x * want.scale)).toBeLessThan(0.002);
                expect(Math.abs(got.scaleYPermille / 1000 - s0y * want.scale)).toBeLessThan(0.002);
                const op = Math.min(1, (rest.opacityPermille / 1000) * want.opacity);
                expect(Math.abs(got.opacityPermille / 1000 - op)).toBeLessThan(0.002);
                expect(Math.abs((got.drawPermille ?? 1000) / 1000 - want.draw)).toBeLessThan(0.002);
                expect(Math.abs((got.maskScalePermille ?? 1000) / 1000 - want.mask)).toBeLessThan(
                  0.002,
                );
              };
              // Start, settle, and each property's peak (largest deviation from rest).
              const frames = Array.from({ length: span + 1 }, (_, i) => first + i);
              const peaks = (
                ["x", "y", "scale", "rotation", "opacity", "draw", "mask"] as const
              ).map((p) =>
                frames.reduce((best, f) =>
                  Math.abs(diffusion(name, timeAt(f))[p] - REST[p]) >
                  Math.abs(diffusion(name, timeAt(best))[p] - REST[p])
                    ? f
                    : best,
                ),
              );
              const start = direction === "in" ? first : LENGTH - 1;
              const settle = direction === "in" ? span : first;
              for (const f of new Set([start, settle, ...peaks])) check(f);
              // Settles exactly on rest, and holds rest outside the motion.
              // Keyed draw-on and masks settle at full size on top of a rest that leaves them unset.
              const settled = { ...rest };
              if (keys.some((k) => k.property === "drawPermille")) settled.drawPermille = 1000;
              if (keys.some((k) => k.property === "maskScalePermille"))
                settled.maskScalePermille = 1000;
              expect(transformAt(item, settle)).toEqual(settled);
              expect(transformAt(item, direction === "in" ? LENGTH - 1 : 0)).toEqual(settled);
              for (const k of keys) {
                expect(k.easing).toBe("linear");
                expect(k.frame).toBeGreaterThanOrEqual(0);
                expect(k.frame).toBeLessThanOrEqual(LENGTH - 1);
              }
            });
});

describe("motion preset values", () => {
  const at = (
    name: MotionPresetName,
    box: PixelBox = { x: 490, y: 910, width: 100, height: 100 },
  ) =>
    motionPresetKeyframes(name, {
      direction: "in",
      box,
      frame: { width: 1080, height: 1920 },
      rate: createFrameRate(30, 1),
      length: 60,
      rest: identity,
    });
  const first = (keys: Keyframe[], property: Keyframe["property"]) =>
    keys.find((k) => k.property === property && k.frame === 0)?.value;

  test("the first frame is the literal preset data", () => {
    expect(first(at("slam"), "scaleXPermille")).toBe(1331);
    expect(first(at("slam"), "rotationMilliDegrees")).toBe(1113);
    expect(first(at("pop"), "scaleYPermille")).toBe(546);
    expect(first(at("tiltIn"), "opacityPermille")).toBe(57);
    expect(first(at("cursorDrag"), "rotationMilliDegrees")).toBe(2063);
    expect(first(at("rockSlide"), "scaleXPermille")).toBe(1370);
    expect(motionPresetPose("slam", 0).scale).toBe(1.3309);
  });

  test("properties that never leave rest get no keys", () => {
    expect(at("slam").some((k) => k.property === "opacityPermille")).toBe(false);
    expect(at("pop").some((k) => k.property === "opacityPermille")).toBe(false);
  });

  test("offsets double when the box doubles", () => {
    const small = first(
      at("slam", { x: 440, y: 910, width: 200, height: 100 }),
      "positionXPermille",
    )!;
    const big = first(
      at("slam", { x: 340, y: 910, width: 400, height: 100 }),
      "positionXPermille",
    )!;
    expect(small).toBe(Math.round((-0.169 * 200 * 1000) / 1080));
    expect(Math.abs(big - 2 * small)).toBeLessThanOrEqual(1);
  });

  test("a preset longer than the item is a clear error", () => {
    expect(() =>
      motionPresetKeyframes("cursorDrag", {
        direction: "in",
        box: { x: 0, y: 0, width: 10, height: 10 },
        frame: { width: 1080, height: 1920 },
        rate: createFrameRate(30, 1),
        length: 10,
        rest: identity,
      }),
    ).toThrow("needs 16 frames; the item has 10");
  });
});

const time = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const SEQ = id(10);
const CLIP = id(1);
function project(
  items: TimelineItem[],
  kind: "video" | "graphics" | "caption" = "graphics",
): Project {
  return {
    id: id(99),
    name: "P",
    assets: [{ id: CLIP, name: "clip", path: "C:/m/clip.mp4", media: "video" }],
    sequences: [
      {
        id: SEQ,
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width: 1920,
        height: 1080,
        audioSampleRate: 48_000,
        tracks: [{ id: id(20), kind, items }],
      },
    ],
    activeSequenceId: SEQ,
  };
}
const graphic = (length: number, keyframes?: Keyframe[]): TimelineItem => ({
  id: id(40),
  kind: "graphics",
  range: { in: time(0), out: time(length) },
  transform: identity,
  layers: [
    {
      kind: "rect",
      box: { xPermille: 600, yPermille: 100, widthPermille: 300, heightPermille: 150 },
      color: "#ff0000",
    },
    {
      kind: "text",
      box: { xPermille: 620, yPermille: 200, widthPermille: 200, heightPermille: 100 },
      text: "Hi",
      color: "#ffffff",
      fontSizePermille: 50,
    },
  ],
  ...(keyframes ? { keyframes } : {}),
});
const clip = (length: number): TimelineItem => ({
  id: id(30),
  kind: "video",
  range: { in: time(0), out: time(length) },
  source: { kind: "asset", assetId: CLIP },
  sourceIn: time(0),
  transform: identity,
  gainMilliDecibels: 0,
});
const style = DEFAULT_STYLE_PRESET;
const keysOf = (p: Project, n = 0) =>
  (p.sequences[0]!.tracks[0]!.items[n] as { keyframes?: Keyframe[] }).keyframes ?? [];

describe("motionPresetCommands", () => {
  test("an unknown item or one without a picture fails loudly", () => {
    const p = project([graphic(60)]);
    expect(() => motionPresetCommands(p.sequences[0]!, id(77), {}, style)).toThrow(
      `Item ${id(77)} does not exist`,
    );
    const song = {
      id: id(50),
      kind: "audio",
      range: { in: time(0), out: time(60) },
      source: { kind: "asset", assetId: CLIP },
      sourceIn: time(0),
      gainMilliDecibels: 0,
    } as TimelineItem;
    const withSong = project([song]);
    withSong.sequences[0]!.tracks[0] = { id: id(20), kind: "audio", items: [song] } as never;
    expect(() => motionPresetCommands(withSong.sequences[0]!, id(50), {}, style)).toThrow(
      "A audio item has no picture to animate",
    );
  });
  test("defaults come from the style preset and the result is a valid timeline", () => {
    const p = project([graphic(60)]);
    const commands = motionPresetCommands(p.sequences[0]!, id(40), {}, style);
    expect(commands).toHaveLength(1);
    const next = applyCommands(p, commands).project;
    const keys = keysOf(next);
    expect(keys.length).toBeGreaterThan(0);
    expect(Math.max(...keys.map((k) => k.frame))).toBe(
      motionPresetFrames("pop", createFrameRate(30, 1)),
    );
  });

  test("entrance and exit can share the rest frame", () => {
    const p = project([graphic(13)]);
    const commands = motionPresetCommands(p.sequences[0]!, id(40), { exit: "pop" }, style);
    const keys = keysOf(applyCommands(p, commands).project);
    expect(Math.max(...keys.map((k) => k.frame))).toBe(12);
  });

  test("keeps existing keys outside the preset windows", () => {
    const opacity: Keyframe[] = [
      { property: "opacityPermille", frame: 0, value: 0 },
      { property: "opacityPermille", frame: 10, value: 1000 },
    ];
    const position: Keyframe = { property: "positionXPermille", frame: 30, value: 500 };
    const p = project([graphic(60, [...opacity, position])]);
    const commands = motionPresetCommands(p.sequences[0]!, id(40), { entrance: "slam" }, style);
    const keys = keysOf(applyCommands(p, commands).project);
    expect(keys.filter((k) => k.property === "opacityPermille")).toEqual(opacity);
    expect(keys).toContainEqual(position);
    expect(keys.some((k) => k.property === "scaleXPermille")).toBe(true);
  });

  test("a punch-in zoom survives an entrance preset", () => {
    const p = project([clip(90)], "video");
    const zoomed = applyCommands(p, punchInCommands(p.sequences[0]!, id(20), [30, 60])).project;
    const commands = motionPresetCommands(
      zoomed.sequences[0]!,
      id(30),
      { entrance: "slam" },
      style,
    );
    const keys = keysOf(applyCommands(zoomed, commands).project);
    for (const property of ["scaleXPermille", "scaleYPermille"] as const) {
      expect(keys).toContainEqual({ property, frame: 30, value: 1100, easing: "steps(1)" });
      expect(keys).toContainEqual({ property, frame: 60, value: 1000, easing: "steps(1)" });
    }
    const item = applyCommands(zoomed, commands).project.sequences[0]!.tracks[0]!.items[0]!;
    expect(transformAt(item, 45).scaleXPermille).toBe(1100);
    expect(transformAt(item, 20).scaleXPermille).toBe(1000);
  });

  test('"none" skips both, keeping existing keys', () => {
    const key: Keyframe = { property: "scaleXPermille", frame: 5, value: 1200 };
    const p = project([graphic(60, [key])]);
    const commands = motionPresetCommands(
      p.sequences[0]!,
      id(40),
      { entrance: "none", exit: "none" },
      style,
    );
    expect(keysOf(applyCommands(p, commands).project)).toEqual([key]);
  });

  test("too short an item names the frames needed and the fix", () => {
    const p = project([graphic(12)]);
    expect(() =>
      motionPresetCommands(p.sequences[0]!, id(40), { entrance: "pop", exit: "pop" }, style),
    ).toThrow(
      'need 13 frames; the item has 12. Lengthen the item or set entrance or exit to "none"',
    );
  });

  test("a caption item gets an entrance with its fade, sized to the caption band", () => {
    const caption: TimelineItem = {
      id: id(50),
      kind: "caption",
      range: { in: time(0), out: time(60) },
      text: "Hello",
    };
    const p = project([caption], "caption");
    const commands = motionPresetCommands(
      p.sequences[0]!,
      id(50),
      { entrance: "cursorDrag", exit: "none" },
      style,
    );
    const keys = keysOf(applyCommands(p, commands).project);
    const opacity = keys.filter((k) => k.property === "opacityPermille");
    expect(opacity[0]!.frame).toBe(0);
    expect(opacity[0]!.value).toBeLessThan(10);
    expect(opacity.at(-1)?.value).toBe(1000);
    // Pivoting on the low caption band, not the frame centre, gives different position keys.
    const blank = project([{ ...graphic(60), layers: [] } as TimelineItem]);
    const full = motionPresetCommands(
      blank.sequences[0]!,
      id(40),
      { entrance: "cursorDrag", exit: "none" },
      style,
    );
    const fullKeys = keysOf(applyCommands(blank, full).project);
    expect(keys.filter((k) => k.property === "positionYPermille")).not.toEqual(
      fullKeys.filter((k) => k.property === "positionYPermille"),
    );
  });

  test("a caption's move box follows the project's caption look", () => {
    const caption: TimelineItem = {
      id: id(50),
      kind: "caption",
      range: { in: time(0), out: time(60) },
      text: "Hello",
    };
    const p = project([caption], "caption");
    const keysFor = (s: Parameters<typeof motionPresetCommands>[3]) =>
      keysOf(
        applyCommands(
          p,
          motionPresetCommands(
            p.sequences[0]!,
            id(50),
            { entrance: "cursorDrag", exit: "none" },
            s,
          ),
        ).project,
      ).filter((k) => k.property === "positionYPermille");
    const bottom = keysFor(style);
    expect(keysFor({ ...style, captionLook: DEFAULT_STYLE_PRESET.captionLook })).toEqual(bottom);
    const top = keysFor({
      ...style,
      captionLook: { ...DEFAULT_STYLE_PRESET.captionLook, position: "top" },
    });
    expect(top).not.toEqual(bottom);
  });

  test("a video item keeps the preset's opacity keys and renders them", () => {
    const p = project([clip(90)], "video");
    const commands = motionPresetCommands(
      p.sequences[0]!,
      id(30),
      { entrance: "tiltIn", exit: "rockSlide" },
      style,
    );
    const next = applyCommands(p, commands).project;
    const keys = keysOf(next);
    expect(keys.some((k) => k.property === "opacityPermille")).toBe(true);
    expect(keys.some((k) => k.property === "rotationMilliDegrees")).toBe(true);
    const media: MediaInfo = {
      durationUs: 10_000_000,
      video: {
        width: 1920,
        height: 1080,
        rate: { numerator: 30, denominator: 1 },
      },
      audio: [],
    };
    const plan = compileRenderPlan({
      project: next,
      sequenceId: SEQ,
      media: new Map([[CLIP, media]]),
      quality: "draft",
      encoder: "libx264",
      outPath: "C:/o/out.mp4",
    });
    expect(plan.videoFilter).toContain("perspective");
    expect(plan.videoFilter.length).toBeLessThan(60_000);
  });
});

describe("shape layers", () => {
  test("a shape-only graphic moves by its geometry bounds plus half its stroke", () => {
    const lineItem: TimelineItem = {
      ...(graphic(60) as Extract<TimelineItem, { kind: "graphics" }>),
      layers: [
        {
          kind: "shape",
          geometry: {
            type: "line",
            points: [
              [400, 300],
              [600, 500],
            ],
          },
          stroke: "#ffffff",
          strokeWidthPermille: 32,
        },
      ],
    };
    // Half of 32 permille of 1080 is 17.28 px: 9 permille of 1920 and 16 permille of 1080.
    const boxItem: TimelineItem = {
      ...(graphic(60) as Extract<TimelineItem, { kind: "graphics" }>),
      layers: [
        {
          kind: "rect",
          box: { xPermille: 391, yPermille: 284, widthPermille: 218, heightPermille: 232 },
          color: "#ffffff",
        },
      ],
    };
    const keysFor = (it: TimelineItem) => {
      const p = project([it]);
      const options = { entrance: "cursorDrag", exit: "rockSlide" } as const;
      return keysOf(
        applyCommands(p, motionPresetCommands(p.sequences[0]!, id(40), options, style)).project,
      );
    };
    const shapeKeys = keysFor(lineItem);
    expect(shapeKeys.length).toBeGreaterThan(0);
    expect(shapeKeys).toEqual(keysFor(boxItem));
  });
});

describe("drawOn", () => {
  const lineItem = (): TimelineItem => ({
    ...(graphic(60) as Extract<TimelineItem, { kind: "graphics" }>),
    layers: [
      {
        kind: "shape",
        geometry: {
          type: "line",
          points: [
            [100, 500],
            [900, 500],
          ],
        },
        stroke: "#ffffff",
        strokeWidthPermille: 10,
      },
    ],
  });

  test("a graphics item draws on from 0 to 1000 and moves nothing else", () => {
    const p = project([lineItem()]);
    const commands = motionPresetCommands(
      p.sequences[0]!,
      id(40),
      { entrance: "drawOn", exit: "none" },
      style,
    );
    const keys = keysOf(applyCommands(p, commands).project);
    expect(new Set(keys.map((k) => k.property))).toEqual(new Set(["drawPermille"]));
    expect(keys[0]).toMatchObject({ frame: 0, value: 0 });
    expect(keys.at(-1)).toMatchObject({
      frame: motionPresetFrames("drawOn", createFrameRate(30, 1)),
      value: 1000,
    });
  });

  test("as an exit it undraws to 0 on the last frame", () => {
    const p = project([lineItem()]);
    const commands = motionPresetCommands(
      p.sequences[0]!,
      id(40),
      { entrance: "none", exit: "drawOn" },
      style,
    );
    const keys = keysOf(applyCommands(p, commands).project);
    expect(keys.at(-1)).toMatchObject({ property: "drawPermille", frame: 59, value: 0 });
  });

  test("explicit drawOn on a video item fails loudly", () => {
    const p = project([clip(90)], "video");
    expect(() =>
      motionPresetCommands(p.sequences[0]!, id(30), { entrance: "drawOn", exit: "none" }, style),
    ).toThrow("drawOn draws shape strokes; this item has none");
  });

  test("explicit drawOn on a graphics item without shapes fails loudly", () => {
    const p = project([graphic(60)]);
    expect(() =>
      motionPresetCommands(p.sequences[0]!, id(40), { entrance: "none", exit: "drawOn" }, style),
    ).toThrow("drawOn draws shape strokes; this item has none");
  });

  test("stagger sets drawStaggerPermille in the same undo step", () => {
    const p = project([lineItem()]);
    const options = { entrance: "drawOn", exit: "none", stagger: 600 } as const;
    const { project: next, inverse } = applyCommands(
      p,
      motionPresetCommands(p.sequences[0]!, id(40), options, style),
    );
    const at = (q: Project) => q.sequences[0]!.tracks[0]!.items[0] as Record<string, unknown>;
    expect(at(next).drawStaggerPermille).toBe(600);
    expect(keysOf(next).some((k) => k.property === "drawPermille")).toBe(true);
    const undone = applyCommands(next, inverse).project;
    expect(undone).toEqual(p);
    expect("drawStaggerPermille" in at(undone)).toBe(false);
    // The same value again adds no command for it.
    const again = motionPresetCommands(next.sequences[0]!, id(40), options, style);
    expect(again.some((c) => c.type === "setProperty" && c.key === "drawStaggerPermille")).toBe(
      false,
    );
  });

  test("stagger without drawOn fails loudly, naming the fix", () => {
    const p = project([lineItem()]);
    expect(() =>
      motionPresetCommands(
        p.sequences[0]!,
        id(40),
        { entrance: "pop", exit: "none", stagger: 500 },
        style,
      ),
    ).toThrow("stagger applies to drawOn; set entrance or exit to drawOn.");
  });

  test("drawOn from the style default is skipped on a video item", () => {
    const p = project([clip(90)], "video");
    const drawStyle = {
      ...style,
      motion: { ...style.motion, entrance: "drawOn", exit: "drawOn" },
    } as const;
    const commands = motionPresetCommands(p.sequences[0]!, id(30), {}, drawStyle);
    expect(keysOf(applyCommands(p, commands).project)).toEqual([]);
  });

  describe("on a filled shape with a see-through stroke", () => {
    const filled = (stroke = "#00000000", more: object = {}) => {
      const item = lineItem() as Extract<TimelineItem, { kind: "graphics" }>;
      const layer = { ...item.layers[0]!, stroke, fill: "#ffffff", ...more };
      return { ...item, layers: [layer] } as typeof item;
    };
    const run = (item: TimelineItem, choice: Parameters<typeof motionPresetCommands>[2]) => {
      const p = project([item]);
      const drawStyle = {
        ...style,
        motion: { ...style.motion, entrance: "drawOn", exit: "drawOn" },
      } as const;
      const commands = motionPresetCommands(p.sequences[0]!, id(40), choice, drawStyle);
      return keysOf(applyCommands(p, commands).project);
    };

    test("explicit drawOn fails loudly", () => {
      for (const stroke of ["#00000000", "#FFAAEE00"])
        for (const choice of [{ entrance: "drawOn" }, { exit: "drawOn" }] as const)
          expect(() => run(filled(stroke), choice)).toThrow(
            "drawOn draws shape strokes; this item has none",
          );
    });

    test("drawOn from the style default is skipped", () => {
      expect(run(filled(), {})).toEqual([]);
    });

    test("one visible stroke is enough", () => {
      const mixed = filled();
      mixed.layers.push(...(lineItem() as typeof mixed).layers);
      const visible = [
        mixed,
        filled("accent"),
        filled("#ff000001"),
        filled("#ffff00"),
        filled("#00000000", { strokeColors: ["#ff0000", "#0000ff"] }),
      ];
      for (const item of visible)
        expect(run(item, { entrance: "drawOn" }).some((k) => k.property === "drawPermille")).toBe(
          true,
        );
    });
  });
});

describe("wipes", () => {
  const graphicsAt = (p: Project) =>
    p.sequences[0]!.tracks[0]!.items[0] as Extract<TimelineItem, { kind: "graphics" }>;
  // Draws at 192 x 108 (a tenth of the sequence); masks and layers are in permille, so it scales.
  const pixels = (it: Extract<TimelineItem, { kind: "graphics" }>, frame: number) => {
    const canvas = createCanvas(192, 108);
    drawGraphicsFrame(canvas.getContext("2d"), [it], 192, 108, { frame });
    return Buffer.from(canvas.data());
  };

  for (const name of ["circleWipe", "chevronWipe"] as const)
    test(`${name} sets the mask and keys in one list, starts hidden and lands uncut`, () => {
      const p = project([graphic(60)]);
      const commands = motionPresetCommands(p.sequences[0]!, id(40), { entrance: name }, style);
      expect(commands.map((c) => c.type === "setProperty" && c.key)).toEqual(["mask", "keyframes"]);
      const next = graphicsAt(applyCommands(p, commands).project);
      expect(next.mask?.type).toBe(name === "circleWipe" ? "ellipse" : "polygon");
      const keys = keysOf(applyCommands(p, commands).project);
      expect(new Set(keys.map((k) => k.property))).toEqual(new Set(["maskScalePermille"]));
      const span = motionPresetFrames(name, createFrameRate(30, 1));
      expect(keys[0]).toMatchObject({ frame: 0, value: 0 });
      expect(keys.at(-1)).toMatchObject({ frame: span, value: 1000 });
      // Hidden at the start; at rest the mask covers the whole box, so nothing is cut.
      expect(pixels(next, 0).some((b) => b !== 0)).toBe(false);
      const plain = { ...next, keyframes: [] };
      delete (plain as { mask?: unknown }).mask;
      expect(pixels(next, span).equals(pixels(plain, span))).toBe(true);
      // A second run with the mask already set only re-keys.
      const again = motionPresetCommands(
        applyCommands(p, commands).project.sequences[0]!,
        id(40),
        { entrance: name },
        style,
      );
      expect(again).toHaveLength(1);
    });

  test("an exit wipe closes to 0 on the last frame", () => {
    const p = project([graphic(60)]);
    const commands = motionPresetCommands(
      p.sequences[0]!,
      id(40),
      { entrance: "none", exit: "circleWipe" },
      style,
    );
    const keys = keysOf(applyCommands(p, commands).project);
    expect(keys.at(-1)).toMatchObject({ property: "maskScalePermille", frame: 59, value: 0 });
  });

  test("different wipes for entrance and exit fail loudly", () => {
    const p = project([graphic(60)]);
    expect(() =>
      motionPresetCommands(
        p.sequences[0]!,
        id(40),
        { entrance: "circleWipe", exit: "chevronWipe" },
        style,
      ),
    ).toThrow("need different masks on one item");
  });

  test("an exit wipe with a different mask than the kept entrance wipe fails loudly", () => {
    const p = project([graphic(60)]);
    const first = applyCommands(
      p,
      motionPresetCommands(p.sequences[0]!, id(40), { entrance: "circleWipe" }, style),
    ).project;
    expect(() =>
      motionPresetCommands(first.sequences[0]!, id(40), { exit: "chevronWipe" }, style),
    ).toThrow("other wipe uses a different mask");
    // Clearing the entrance in the same call lets the new mask through.
    const ok = motionPresetCommands(
      first.sequences[0]!,
      id(40),
      { entrance: "circleWipe", exit: "circleWipe" },
      style,
    );
    expect(graphicsAt(applyCommands(first, ok).project).mask?.type).toBe("ellipse");
  });

  test("a wipe on an inverted mask clears the invert in the same list", () => {
    const p = project([{ ...graphic(60), maskInvert: true } as TimelineItem]);
    const commands = motionPresetCommands(
      p.sequences[0]!,
      id(40),
      { entrance: "circleWipe" },
      style,
    );
    const next = graphicsAt(applyCommands(p, commands).project);
    expect(next.maskInvert).toBeUndefined();
    expect(pixels(next, 0).some((b) => b !== 0)).toBe(false);
  });

  const window = {
    type: "polygon" as const,
    points: [
      [100, 100],
      [300, 100],
      [300, 400],
      [100, 400],
    ] as [number, number][],
  };
  const heldAway = (keyframes?: Keyframe[]) =>
    ({
      ...graphic(60, keyframes),
      transform: { ...identity, positionXPermille: -450, positionYPermille: 300 },
      mask: window,
      maskStill: true,
    }) as TimelineItem;

  for (const entrance of ["circleWipe", "chevronWipe"] as const)
    test(`${entrance} on an item away from its start lets go of a still mask and reveals it all`, () => {
      const p = project([heldAway()]);
      const { project: done, inverse } = applyCommands(
        p,
        motionPresetCommands(p.sequences[0]!, id(40), { entrance, exit: "none" }, style),
      );
      const next = graphicsAt(done);
      expect(next.maskStill).toBeUndefined();
      expect(pixels(next, 0).some((b) => b !== 0)).toBe(false);
      const span = motionPresetFrames(entrance, createFrameRate(30, 1));
      const { mask: _mask, ...plain } = next;
      expect(pixels(next, span).some((b) => b !== 0)).toBe(true);
      expect(pixels(next, span).equals(pixels(plain, span))).toBe(true);
      expect(applyCommands(done, inverse).project).toEqual(p);
    });

  const size = (frame: number, value: number): Keyframe => ({
    property: "maskScalePermille",
    frame,
    value,
  });
  const resized = (maskScalePermille: number, keyframes?: Keyframe[], still = true) => {
    const { maskStill: _still, ...item } = heldAway(keyframes) as ReturnType<typeof graphicsAt>;
    return {
      ...item,
      range: { in: time(0), out: time(90) },
      transform: { ...item.transform, maskScalePermille },
      ...(still && { maskStill: true }),
    } as TimelineItem;
  };
  const both = { entrance: "rectWipe", exit: "rectWipe" } as const;
  for (const [label, item, choice] of [
    ["entrance, own size", resized(500), { ...both, exit: "none" }],
    ["entrance, one size key", resized(1000, [size(0, 500)]), { ...both, exit: "none" }],
    [
      "entrance, two size keys",
      resized(1000, [size(0, 0), size(5, 500)]),
      { ...both, exit: "none" },
    ],
    ["entrance, mask not still", resized(500, undefined, false), { ...both, exit: "none" }],
    ["exit, own size", resized(500), { ...both, entrance: "none" }],
    ["entrance and exit, own size", resized(500), both],
  ] as const)
    test(`a wipe over a resized mask leaves the item uncut: ${label}`, () => {
      const p = project([item]);
      const { project: done, inverse } = applyCommands(
        p,
        motionPresetCommands(p.sequences[0]!, id(40), choice, style),
      );
      const next = graphicsAt(done);
      const { mask: _mask, ...plain } = next;
      const span = motionPresetFrames("rectWipe", createFrameRate(30, 1));
      const from = choice.entrance === "none" ? 0 : span;
      const to = choice.exit === "none" ? 89 : 89 - span;
      for (const frame of [from, 45, to]) {
        expect(pixels(plain, frame).some((b) => b !== 0)).toBe(true);
        expect(pixels(next, frame).equals(pixels(plain, frame))).toBe(true);
      }
      if (choice.entrance !== "none") expect(pixels(next, 0).some((b) => b !== 0)).toBe(false);
      if (choice.exit !== "none") expect(pixels(next, 89).some((b) => b !== 0)).toBe(false);
      expect(applyCommands(done, inverse).project).toEqual(p);
    });

  // Saved projects can hold a wipe that rests on the old mask's size.
  for (const [added, keyframes] of [
    ["exit", [size(0, 0), size(12, 500)]],
    ["entrance", [size(77, 500), size(89, 0)]],
  ] as const)
    test(`adding an ${added} to a wipe resting at half size opens both fully`, () => {
      const fresh = project([resized(1000)]);
      const { mask } = graphicsAt(
        applyCommands(
          fresh,
          motionPresetCommands(fresh.sequences[0]!, id(40), { ...both, exit: "none" }, style),
        ).project,
      );
      const p = project([{ ...resized(500, [...keyframes], false), mask } as TimelineItem]);
      const choice = { entrance: "none", exit: "none", [added]: "rectWipe" } as const;
      const { project: done, inverse } = applyCommands(
        p,
        motionPresetCommands(p.sequences[0]!, id(40), choice, style),
      );
      const next = graphicsAt(done);
      const { mask: _mask, ...plain } = next;
      const span = motionPresetFrames("rectWipe", createFrameRate(30, 1));
      const [from, to] = added === "exit" ? [12, 89 - span] : [span, 77];
      for (let frame = from; frame <= to; frame++)
        expect(transformAt(next, frame).maskScalePermille).toBe(1000);
      expect(pixels(next, 45).equals(pixels(plain, 45))).toBe(true);
      for (const frame of [0, 89]) expect(pixels(next, frame).some((b) => b !== 0)).toBe(false);
      expect(applyCommands(done, inverse).project).toEqual(p);
    });

  test("a wipe on a still mask with its own size keys names the keys to remove", () => {
    const p = project([heldAway([{ property: "maskScalePermille", frame: 40, value: 500 }])]);
    expect(() =>
      motionPresetCommands(p.sequences[0]!, id(40), { entrance: "circleWipe" }, style),
    ).toThrow("Remove its maskScalePermille keys first");
  });

  test("explicit wipes on a video item fail; from the style default they are skipped", () => {
    const p = project([clip(90)], "video");
    expect(() =>
      motionPresetCommands(p.sequences[0]!, id(30), { entrance: "circleWipe" }, style),
    ).toThrow("circleWipe masks graphics layers; this is a video item");
    const wipeStyle = {
      ...style,
      motion: { ...style.motion, entrance: "chevronWipe", exit: "circleWipe" },
    } as const;
    const commands = motionPresetCommands(p.sequences[0]!, id(30), {}, wipeStyle);
    expect(commands).toHaveLength(1);
    expect(keysOf(applyCommands(p, commands).project)).toEqual([]);
  });

  test("a box past the mask limits fails with the next step", () => {
    const far: TimelineItem = {
      ...graphic(60),
      layers: [
        {
          kind: "rect",
          box: { xPermille: 1_500, yPermille: 0, widthPermille: 500, heightPermille: 500 },
          color: "#ff0000",
        },
      ],
    } as TimelineItem;
    const p = project([far]);
    expect(() =>
      motionPresetCommands(p.sequences[0]!, id(40), { entrance: "chevronWipe" }, style),
    ).toThrow("Shrink or move the item's layers into the frame");
  });

  test("the later piece of a split repeat takes no new move, as it would play before the cut", () => {
    const repeat = { count: 3, step: [50, 0], delayFrames: 4 };
    const sequence = (extra: object) =>
      project([{ ...graphic(60), repeat: { ...repeat, ...extra } } as TimelineItem]).sequences[0]!;
    expect(motionPresetCommands(sequence({}), id(40), {}, style)).toHaveLength(1);
    expect(() => motionPresetCommands(sequence({ startFrame: 9 }), id(40), {}, style)).toThrow(
      `Item ${id(40)} is the later piece of a split repeat`,
    );

    // Following the message's advice works even when keys lie past the piece's end.
    const key = (frame: number, value: number): Keyframe => ({
      property: "opacityPermille",
      frame,
      value,
    });
    const keys = [key(0, 0), key(10, 1_000), key(40, 1_000), key(50, 0)];
    const whole = project([{ ...graphic(60, keys), repeat } as TimelineItem]);
    const split = applyCommands(whole, [
      { type: "splitItem", sequenceId: SEQ, itemId: id(40), frame: 30, newItemId: id(41) },
    ]).project;
    const preset = (p: Project) =>
      motionPresetCommands(p.sequences[0]!, id(41), { entrance: "pop", exit: "none" }, style);
    expect(() => preset(split)).toThrow(/repeat without startFrame and its keyframes/);
    const set = (name: string, value: unknown) =>
      ({ type: "setProperty", target: "item", id: id(41), key: name, value }) as const;
    expect(() => applyCommands(split, [set("repeat", repeat)])).toThrow(
      "Keyframe must be within the item",
    );
    const restarted = applyCommands(split, [
      set("repeat", repeat),
      set("keyframes", keys.slice(0, 2)),
    ]).project;
    expect(() => applyCommands(restarted, preset(restarted))).not.toThrow();
  });
});

describe("a repeat with delayed copies", () => {
  const repeated = (length: number, repeat: object) =>
    project([{ ...graphic(length), repeat: { step: [60, 0], ...repeat } } as TimelineItem]);
  const run = (p: Project, entrance: "pop" | "none", exit: "pop" | "none") =>
    applyCommands(p, motionPresetCommands(p.sequences[0]!, id(40), { entrance, exit }, style))
      .project;
  const copies = (p: Project) =>
    copiesOf(p.sequences[0]!.tracks[0]!.items[0] as Extract<TimelineItem, { kind: "graphics" }>);

  test("every copy finishes the exit by the item's last frame, the last one exactly on it", () => {
    const all = copies(run(repeated(60, { count: 6, delayFrames: 4 }), "none", "pop"));
    expect(all).toHaveLength(6);
    for (const copy of all) expect(transformAt(copy, 59).scaleXPermille).toBe(546);
    expect(transformAt(all[5]!, 58).scaleXPermille).toBeGreaterThan(546);
    // 6-frame pop, 20 frames of stagger: the first copy leaves rest at frame 33.
    expect(transformAt(all[0]!, 33)).toEqual(identity);
  });

  test("a too-short item names the total with the stagger; one frame more fits", () => {
    const at = (length: number, entrance: "pop" | "none", exit: "pop" | "none") => () =>
      run(repeated(length, { count: 6, delayFrames: 4 }), entrance, exit);
    expect(at(26, "none", "pop")).toThrow("pop exit needs 27 frames; the item has 26");
    expect(at(26, "pop", "none")).toThrow("pop entrance needs 27 frames; the item has 26");
    expect(at(32, "pop", "pop")).toThrow("need 33 frames; the item has 32");
    expect(at(32, "pop", "pop")).toThrow("lowering the repeat's delayFrames");
    // Stagger longer than the item.
    expect(at(10, "none", "pop")).toThrow("needs 27 frames; the item has 10");
    for (const copy of copies(at(27, "pop", "none")()))
      expect(transformAt(copy, 26)).toEqual(identity);
    expect(at(33, "pop", "pop")).not.toThrow();
    expect(at(10, "none", "none")).not.toThrow();
  });

  test("a repeat without a delay gets the same keys as a plain item", () => {
    const plain = keysOf(run(project([graphic(60)]), "pop", "pop"));
    expect(keysOf(run(repeated(60, { count: 6 }), "pop", "pop"))).toEqual(plain);
  });
});

describe("mergeKeys", () => {
  const key = (frame: number, value: number, more: Partial<Keyframe> = {}): Keyframe => ({
    property: "opacityPermille",
    frame,
    value,
    ...more,
  });
  const enter = [key(0, 0, { move: "in" }), key(6, 1_000, { move: "in" })];
  const leave = [key(20, 1_000, { move: "out" }), key(26, 0, { move: "out" })];

  test("replaces only keys inside the touched windows, both ends included", () => {
    const old = [0, 2, 6, 7, 19, 20, 30].map((frame) => key(frame, 500));
    expect(mergeKeys(old, enter, leave, 6, 20)).toEqual([
      ...enter,
      key(7, 500),
      key(19, 500),
      ...leave,
    ]);
    expect(mergeKeys(old, [], [], 6, 20)).toEqual(old);
  });

  test("keys before enterFrom and on other properties stay", () => {
    const other = key(3, 40, { property: "positionXPermille" });
    const late = [key(4, 0), key(6, 1_000)];
    expect(mergeKeys([key(3, 7), key(4, 8), other], late, [], 6, 30, 4)).toEqual([
      other,
      key(3, 7),
      ...late,
    ]);
  });

  test("the landing key takes the easing of the existing segment it lands in", () => {
    const old = [key(2, 1_000, { easing: "hold" }), key(9, 800, { easing: "linear" })];
    expect(mergeKeys(old, enter, [], 6, 30)).toEqual([
      enter[0]!,
      { ...enter[1]!, easing: "hold" },
      old[1]!,
    ]);
  });

  test("the landing key is shared with a kept exit it covers, not with a replaced one", () => {
    const old = [key(5, 1_000, { move: "out" }), key(12, 0, { move: "out" })];
    expect(mergeKeys(old, enter, [], 6, 30)).toEqual([
      enter[0]!,
      { ...enter[1]!, move: "both" },
      old[1]!,
    ]);
    expect(mergeKeys(old, enter, leave, 6, 12)).toEqual([...enter, ...leave]);
  });

  test("a kept entrance lands on the first key of an exit that covers its landing", () => {
    const shared = { ...leave[0]!, move: "both" as const };
    for (const landed of [20, 22]) {
      const old = [enter[0]!, key(landed, 1_000, { move: "in" })];
      expect(mergeKeys(old, [], leave, 0, 20)).toEqual([enter[0]!, shared, leave[1]!]);
    }
    // None of the entrance is left, so there is nothing to land.
    expect(mergeKeys([key(22, 0, { move: "in" })], [], leave, 0, 20)).toEqual(leave);
  });

  test("an exit starting on the landing frame shares that key", () => {
    const out = [key(6, 1_000, { move: "out" }), key(12, 0, { move: "out" })];
    expect(mergeKeys([], enter, out, 6, 6)).toEqual([
      enter[0]!,
      { ...enter[1]!, move: "both" },
      out[1]!,
    ]);
  });
});
