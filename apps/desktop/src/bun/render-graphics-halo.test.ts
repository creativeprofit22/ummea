// Halos (a shadow of several colours) as rendered: moving, blurred, tilted and at the frame's edges.
import { beforeAll, describe, expect, test } from "bun:test";
import { leaderAttacher, NO_MOTION_BLUR, type OverlayItem } from "@ummea/core";
import { registerFonts } from "./render-fonts";
import { AUTO_BLUR, BLURS, framesOf, id, IDENTITY, t } from "./render-graphics-fuzz";

type Item = Extract<OverlayItem, { kind: "graphics" }>;
const [W, H] = [160, 90];
const shadow = {
  color: "#000000",
  colors: ["#ff0000", "#00ff00", "#0000ff"],
  blurPermille: 120,
  offsetXPermille: 0,
  offsetYPermille: 0,
};
const box = (x: number, y: number, w: number, h: number) => ({
  xPermille: x,
  yPermille: y,
  widthPermille: w,
  heightPermille: h,
});
const rect = (extra: object = {}) => ({
  kind: "rect",
  box: box(350, 350, 300, 300),
  color: "#ffffff",
  shadow,
  ...extra,
});
const ring = (extra: object = {}) => ({
  kind: "shape",
  geometry: { type: "ellipse", centre: [500, 500], rx: 200, ry: 200 },
  stroke: "#ffffff",
  strokeWidthPermille: 30,
  fill: "#ffffff",
  shadow,
  ...extra,
});
const word = (extra: object = {}) => ({
  kind: "text",
  box: box(200, 350, 600, 300),
  text: "Halo",
  color: "#ffffff",
  fontSizePermille: 250,
  align: "centre",
  shadow,
  ...extra,
});
const LAYERS = { rect: rect(), ring: ring(), word: word() };
const item = (layer: object, transform: object = {}, extra: object = {}): Item =>
  ({
    id: id(1),
    kind: "graphics",
    range: { in: t(0), out: t(12) },
    transform: { ...IDENTITY, ...transform },
    layers: [layer],
    ...extra,
  }) as Item;
const keys = (property: string, from: number, to: number) => [
  { property, frame: 0, value: from, easing: "linear" },
  { property, frame: 8, value: to },
];
const TURN = { rotationYMilliDegrees: 35_000 };
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
const pixels = async (items: OverlayItem[]) =>
  (await framesOf(items, 1, W, H, NO_MOTION_BLUR, false)).frames[0]!;
const at = (px: Uint8Array, x: number, y: number) => [
  ...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4),
];

// What the pixel adds to a ground: colours count for as much as they show.
const shown = (px: Uint8Array, x: number, y: number) => {
  const [r, g, b, a] = at(px, x, y) as [number, number, number, number];
  return [(r * a) / 255, (g * a) / 255, (b * a) / 255, a];
};

// The largest difference between a and b, moved `left` pixels to the left.
const furthest = (a: Uint8Array, b: Uint8Array, left = 0) => {
  let most = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W - left; x++) {
      const other = shown(b, x + left, y);
      shown(a, x, y).forEach((v, k) => (most = Math.max(most, Math.abs(v - other[k]!))));
    }
  return most;
};

const fastEqualsReference = async (items: OverlayItem[], blur = NO_MOTION_BLUR, end = 4) => {
  const fast = (await framesOf(items, end, W, H, blur, false)).frames;
  const reference = (await framesOf(items, end, W, H, blur, true)).frames;
  fast.forEach((px, f) => {
    if (!same(px, reference[f]!)) throw new Error(`frame ${f} differs`);
  });
  return fast;
};

beforeAll(() => registerFonts(() => {}));

for (const [name, layer] of Object.entries(LAYERS))
  describe(`a ${name}'s halo`, () => {
    for (const [how, transform] of [
      ["flat", {}],
      ["tilted", TURN],
    ] as const) {
      test(`flows ${how}: every frame is new, and fast frames equal reference frames`, async () => {
        const flowing = item(layer, transform, { keyframes: keys("flowPermille", 0, 1_000) });
        const frames = await fastEqualsReference([flowing], AUTO_BLUR);
        for (let f = 1; f < frames.length; f++)
          expect(same(frames[f]!, frames[f - 1]!)).toBe(false);
      });

      test(`is whole under motion blur, ${how}`, async () => {
        const sliding = item(layer, transform, {
          keyframes: keys("positionXPermille", -600, 600),
        });
        await fastEqualsReference([sliding], BLURS[1]![1], 6);
      });
    }

    test("turning through edge-on, fast frames equal reference frames", async () => {
      const turning = item(
        layer,
        {},
        { keyframes: keys("rotationYMilliDegrees", 60_000, 120_000) },
      );
      await fastEqualsReference([turning], BLURS[1]![1], 6);
    });

    test("is the same near the frame's edge", async () => {
      const middle = await pixels([item(layer)]);
      // 48 whole pixels to the left.
      const aside = await pixels([item(layer, { positionXPermille: -300 })]);
      expect(furthest(aside, middle, 48)).toBeLessThan(2.5);
    });

    test("shows softened under a camera out of focus", async () => {
      const camera = { focusPermille: 0, blurPermille: 40 };
      const deep = item(layer, {}, { depthPermille: 900, keyframes: keys("flowPermille", 0, 500) });
      const filmed = leaderAttacher([deep], camera)(deep) as OverlayItem;
      const frames = await fastEqualsReference([filmed], NO_MOTION_BLUR, 2);
      const coloured = frames[0]!.some(
        (v, i, px) => i % 4 === 0 && px[i + 3]! > 20 && Math.abs(v - px[i + 2]!) > 60,
      );
      expect(coloured).toBe(true);
    });
  });

test("fades with its layer, which hides it as when solid", async () => {
  const px = await pixels([item(rect(), { opacityPermille: 500 })]);
  const [r, g, b, a] = at(px, W / 2, H / 2);
  expect([r, g, b]).toEqual([255, 255, 255]);
  expect(Math.abs(a! - 128)).toBeLessThanOrEqual(1);
});

test("just past the frame's edge, only the halo reaches in", async () => {
  const px = await pixels([item(rect({ box: box(-300, 350, 299, 300) }))]);
  expect(at(px, 0, H / 2)[3]).toBeGreaterThan(80);
  expect(at(px, 40, H / 2)[3]).toBe(0);
});

test("the same colour twice is that one-colour shadow", async () => {
  const color = "#3060c0";
  // Counting, as a plain word's one-colour shadow is drawn by the canvas's text code, a little fainter.
  const counting = (extra: object) =>
    word({ text: "{count}", count: { from: 0, to: 888 }, ...extra });
  for (const layer of [rect, ring, counting]) {
    const one = await pixels([item(layer({ shadow: { ...shadow, colors: undefined, color } }))]);
    const two = await pixels([item(layer({ shadow: { ...shadow, colors: [color, color] } }))]);
    expect(furthest(one, two)).toBeLessThan(2.5);
  }
});

test("a word on a path with a see-through gradient keeps both its fill and its halo", async () => {
  const curved = word({
    box: undefined,
    onPath: {
      along: {
        type: "line",
        points: [
          [200, 600],
          [800, 600],
        ],
      },
    },
    texture: { kind: "linearGradient", colors: ["#ffff00", "#ffff0080"] },
  });
  delete (curved as { box?: unknown }).box;
  const px = await pixels([item(curved)]);
  let [filled, haloed] = [0, 0];
  for (let i = 0; i < px.length; i += 4) {
    if (px[i]! > 200 && px[i + 1]! > 200 && px[i + 3]! > 200) filled++;
    if (px[i + 3]! > 20 && px[i + 3]! < 120) haloed++;
  }
  expect(filled).toBeGreaterThan(30);
  expect(haloed).toBeGreaterThan(300);
});
