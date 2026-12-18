// The fast graphics path (blur region, bottom snapshot) against the plain reference path: frames
// must be byte-equal on seeded fixtures of keyframed items, captions, Lottie, shadows and masks.
// The 480x270 size lives in render-graphics-large.test.ts.
import { beforeAll, expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET, NO_MOTION_BLUR } from "@ummea/core";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { BLURS, SIZES, fastEqualsReference, fixture, framesOf, t } from "./render-graphics-fuzz";

beforeAll(() => registerFonts(() => {}));

const size = SIZES[0]!;
for (const [name, blur] of BLURS)
  test(`fast frames equal reference frames at ${size.width}x${size.height}, ${name}`, () =>
    fastEqualsReference(size, blur));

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
