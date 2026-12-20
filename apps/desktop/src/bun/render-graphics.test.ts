// The fast graphics path (blur region, bottom snapshot) against the plain reference path: frames
// must be byte-equal on seeded fixtures of keyframed items, captions, Lottie, shadows and masks.
// The 480x270 size lives in render-graphics-large.test.ts.
import { beforeAll, describe, expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET, NO_MOTION_BLUR, type OverlayItem } from "@ummea/core";

type GraphicsLayer = Extract<OverlayItem, { kind: "graphics" }>["layers"][number];
type TextTexture = Extract<GraphicsLayer, { kind: "text" }>["texture"];
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import {
  BLURS,
  SIZES,
  emberSweep,
  fastEqualsReference,
  fixture,
  framesOf,
  t,
} from "./render-graphics-fuzz";

beforeAll(() => registerFonts(() => {}));

const size = SIZES[0]!;
for (const [name, blur] of BLURS)
  test(`fast frames equal reference frames at ${size.width}x${size.height}, ${name}`, () =>
    fastEqualsReference(size, blur));
test(`fast frames equal reference frames at ${size.width}x${size.height}, blur off by default`, () =>
  fastEqualsReference(size, BLURS[1]![1], false));

test("frames with nothing shown are transparent, and an aborted render stops", async () => {
  const items = fixture(3, 8, 1).map((i) => ({ ...i, range: { in: t(4), out: t(6) } }));
  const { frames } = await framesOf(items, 8, 16, 9, NO_MOTION_BLUR, false);
  expect(frames).toHaveLength(8);
  for (const f of [0, 3, 6, 7]) expect(frames[f]!.every((b) => b === 0)).toBe(true);
  const abort = new AbortController();
  abort.abort();
  const source = graphicsFrames({
    items,
    endFrame: 8,
    width: 16,
    height: 9,
    signal: abort.signal,
    blur: NO_MOTION_BLUR,
    style: DEFAULT_STYLE_PRESET,
  });
  let count = 0;
  for await (const _ of source.frames) count++;
  expect(count).toBe(0);
});

test("a graphics item with motionBlur false draws as if blur were off", async () => {
  const slide = (motionBlur?: boolean): OverlayItem => ({
    id: "00000000-0000-4000-8000-000000000001",
    kind: "graphics",
    range: { in: t(0), out: t(6) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1000,
      scaleYPermille: 1000,
      rotationMilliDegrees: 0,
      opacityPermille: 1000,
    },
    layers: [
      {
        kind: "rect",
        box: { xPermille: 0, yPermille: 0, widthPermille: 500, heightPermille: 1000 },
        color: "#ff5a36",
      },
    ],
    keyframes: [
      { property: "positionXPermille", frame: 0, value: -500, easing: "linear" },
      { property: "positionXPermille", frame: 6, value: 500 },
    ],
    ...(motionBlur === undefined ? {} : { motionBlur }),
  });
  const blur = BLURS[1]![1];
  const plain = await framesOf([slide()], 6, 64, 36, NO_MOTION_BLUR, false);
  const sharp = await framesOf([slide(false)], 6, 64, 36, blur, false);
  const blurred = await framesOf([slide()], 6, 64, 36, blur, false);
  for (let f = 0; f < 6; f++) expect(Buffer.compare(sharp.frames[f]!, plain.frames[f]!)).toBe(0);
  expect(blurred.frames.some((px, f) => Buffer.compare(px, plain.frames[f]!) !== 0)).toBe(true);
});

test("captions follow blurByDefault false: blur on draws them as if blur were off", async () => {
  const caption: OverlayItem = {
    id: "00000000-0000-4000-8000-000000000002",
    kind: "caption",
    range: { in: t(0), out: t(6) },
    text: "one two three",
    words: ["one", "two", "three"].map((text, w) => ({
      text,
      startFrame: w * 2,
      endFrame: w * 2 + 2,
      ...(w === 1 ? { lift: true as const } : {}),
    })),
    keyframes: [
      { property: "positionXPermille", frame: 0, value: -300, easing: "linear" },
      { property: "positionXPermille", frame: 6, value: 300 },
    ],
  };
  const blur = BLURS[1]![1];
  const plain = await framesOf([caption], 6, 64, 36, NO_MOTION_BLUR, false);
  const sharp = await framesOf([caption], 6, 64, 36, blur, false, false, false);
  const blurred = await framesOf([caption], 6, 64, 36, blur, false);
  for (let f = 0; f < 6; f++) expect(Buffer.compare(sharp.frames[f]!, plain.frames[f]!)).toBe(0);
  expect(blurred.frames.some((px, f) => Buffer.compare(px, plain.frames[f]!) !== 0)).toBe(true);
});

test("particles: seeking to frame 90 equals playing there, repeats match, a new seed differs", async () => {
  const run = async (items: OverlayItem[], startFrame: number, endFrame: number) => {
    const source = graphicsFrames({
      items,
      startFrame,
      endFrame,
      width: 96,
      height: 54,
      blur: NO_MOTION_BLUR,
      style: DEFAULT_STYLE_PRESET,
    });
    const out: Uint8Array[] = [];
    for await (const px of source.frames) out.push(px.slice());
    return out;
  };
  const sweep = emberSweep(120);
  const played = await run(sweep, 0, 91);
  const [seeked] = await run(sweep, 90, 91);
  expect(Buffer.compare(seeked!, played[90]!)).toBe(0);
  expect(Buffer.compare(played[89]!, played[90]!)).not.toBe(0);
  const [again] = await run(sweep, 90, 91);
  expect(Buffer.compare(again!, seeked!)).toBe(0);
  const [reseeded] = await run(emberSweep(120, 5), 90, 91);
  expect(Buffer.compare(reseeded!, seeked!)).not.toBe(0);
});

describe("texture fills", () => {
  const W = 200;
  const H = 100;
  const card = (layers: GraphicsLayer[]): OverlayItem => ({
    id: "00000000-0000-4000-8000-000000000002",
    kind: "graphics",
    range: { in: t(0), out: t(1) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1000,
      scaleYPermille: 1000,
      rotationMilliDegrees: 0,
      opacityPermille: 1000,
    },
    layers,
  });
  const full = { xPermille: 0, yPermille: 0, widthPermille: 1000, heightPermille: 1000 };
  const still = async (layers: GraphicsLayer[]) => {
    const source = graphicsFrames({
      items: [card(layers)],
      endFrame: 1,
      width: W,
      height: H,
      blur: NO_MOTION_BLUR,
      style: DEFAULT_STYLE_PRESET,
    });
    for await (const px of source.frames) return px.slice();
    throw new Error("no frame");
  };
  const alpha = (px: Uint8Array, x: number, y: number) => px[(y * W + x) * 4 + 3]!;

  test("halftone dots sit one spacing apart from the layer box origin", async () => {
    const px = await still([
      {
        kind: "rect",
        box: full,
        color: "#000000",
        texture: { kind: "halftone", scalePermille: 200, dotPermille: 500, colors: ["#ff0000"] },
      },
    ]);
    for (const [x, y] of [
      [10, 10],
      [30, 10],
      [50, 30],
      [190, 90],
    ])
      expect(alpha(px, x!, y!)).toBe(255);
    for (const [x, y] of [
      [0, 0],
      [20, 20],
      [40, 0],
      [10, 20],
    ])
      expect(alpha(px, x!, y!)).toBe(0);
  });

  test("a noise fill renders the same bytes every run", async () => {
    const layers: GraphicsLayer[] = [
      {
        kind: "rect",
        box: full,
        color: "#000000",
        texture: { kind: "noise", seed: 11, scalePermille: 20, colors: ["#101010", "#f0e0d0"] },
      },
    ];
    const a = await still(layers);
    expect(Buffer.compare(a, await still(layers))).toBe(0);
    expect(new Set(a.filter((_, i) => i % 4 === 0)).size).toBeGreaterThan(20);
  });

  test("textured text covers exactly the pixels solid text does", async () => {
    const text = (texture?: TextTexture) =>
      still([
        {
          kind: "text",
          box: { xPermille: 50, yPermille: 100, widthPermille: 900, heightPermille: 800 },
          text: "GRAIN",
          // Skia tunes glyph edges to a solid colour's brightness; mid grey is its neutral, as a pattern gets.
          color: "#808080",
          fontSizePermille: 500,
          weight: 900,
          ...(texture ? { texture } : {}),
        },
      ]);
    const solid = await text();
    const grainy = await text({
      kind: "noise",
      seed: 4,
      scalePermille: 10,
      colors: ["#202020", "#f0f0f0"],
    });
    const alphas = (px: Uint8Array) => px.filter((_, i) => i % 4 === 3);
    expect(alphas(solid).some((a) => a > 0)).toBe(true);
    expect(Buffer.compare(alphas(grainy), alphas(solid))).toBe(0);
    expect(Buffer.compare(grainy, solid)).not.toBe(0);
  });
});
