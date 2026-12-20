// The fast graphics path (blur region, bottom snapshot) against the plain reference path: frames
// must be byte-equal on seeded fixtures of keyframed items, captions, Lottie, shadows and masks.
// The 480x270 size lives in render-graphics-large.test.ts.
import { beforeAll, expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET, NO_MOTION_BLUR, type OverlayItem } from "@ummea/core";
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
