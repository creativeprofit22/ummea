// Text along a path, as drawn: its fills, where letters overlap, and with the other effects.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_STYLE_PRESET,
  type MotionBlur,
  NO_MOTION_BLUR,
  type OverlayItem,
} from "@ummea/core";
import { type Card, openCard, resetCard } from "./gpu";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { BLURS, framesOf, id, IDENTITY, t } from "./render-graphics-fuzz";

type Item = Extract<OverlayItem, { kind: "graphics" }>;
type Layer = Extract<Item["layers"][number], { kind: "text" }>;
type Letters = NonNullable<Layer["letters"]>;
type Extra = Partial<Omit<Layer, "kind">>;

const [W, H] = [320, 180];
const ring = {
  type: "ellipse" as const,
  centre: [500, 500] as [number, number],
  rx: 300,
  ry: 300,
};
const text = (extra: Extra = {}): Layer => ({
  kind: "text",
  onPath: { along: ring },
  text: "Wimmi office",
  color: "#ffffff",
  fontSizePermille: 140,
  align: "centre",
  ...extra,
});
const item = (layer: Item["layers"][number], transform: object = {}, extra: object = {}): Item => ({
  id: id(1),
  kind: "graphics",
  range: { in: t(0), out: t(12) },
  transform: { ...IDENTITY, ...transform },
  layers: [layer],
  ...extra,
});
const travelling = (extra: Extra = {}, transform: object = {}, end = 8) =>
  item(text(extra), transform, {
    keyframes: [
      { property: "textPathPermille", frame: 0, value: 0, easing: "linear" },
      { property: "textPathPermille", frame: end, value: 400 },
    ],
  });
const GRADIENT = (end: string) => ({
  kind: "linearGradient" as const,
  colors: ["#ff0000", end],
});

type Options = {
  size?: [number, number];
  start?: number;
  blur?: MotionBlur;
  card?: Card | null;
  light?: boolean;
};
async function frameOf(
  items: OverlayItem[],
  { size = [W, H], start = 0, blur = NO_MOTION_BLUR, card = null, light = false }: Options = {},
): Promise<Uint8Array> {
  const source = graphicsFrames({
    items,
    startFrame: start,
    endFrame: start + 1,
    width: size[0],
    height: size[1],
    blur,
    style: DEFAULT_STYLE_PRESET,
    fps: 30,
    light,
    card,
  });
  for await (const px of source.frames) return px.slice(light ? size[0] * size[1] * 4 : 0);
  throw new Error("No frame");
}
const still = (extra: Extra = {}, transform: object = {}) =>
  frameOf([item(text(extra), transform)]);

// The furthest any pixel is apart, laid over black or in how solid it is.
function furthest(a: Uint8Array, b: Uint8Array): number {
  let most = 0;
  for (let i = 0; i < a.length; i += 4) {
    const [p, q] = [a[i + 3]!, b[i + 3]!];
    most = Math.max(most, Math.abs(p - q));
    for (const k of [0, 1, 2]) most = Math.max(most, Math.abs(a[i + k]! * p - b[i + k]! * q) / 255);
  }
  return most;
}
const solids = (px: Uint8Array) => px.filter((_, i) => i % 4 === 3);
const mostSolid = (px: Uint8Array) => solids(px).reduce((most, v) => Math.max(most, v), 0);
const ink = (px: Uint8Array) => solids(px).reduce((sum, v) => sum + v, 0) / 255;

beforeAll(() => registerFonts(() => {}));

const MOVES: Letters[] = [
  { move: "rise" },
  { move: "rise", by: "word" },
  { move: "wave" },
  { move: "scatter", seed: 3 },
  { move: "stretch", letter: "o" },
];
const shadow = { color: "#ff0000", blurPermille: 20, offsetXPermille: 5, offsetYPermille: 15 };
const outline = { color: "#ff0000", widthPermille: 60 };

test("along a level line it is the plain text, but for smoothed edges", async () => {
  // Full size: plain text snaps to whole pixels, which a small frame shows as a difference.
  const size: [number, number] = [1_920, 1_080];
  const words = { text: "AVATAR HILT", align: "left" as const };
  const box = { xPermille: 100, yPermille: 300, widthPermille: 850, heightPermille: 400 };
  const plain = solids(await frameOf([item(text({ ...words, box, onPath: undefined }))], { size }));
  // The lowest full row: the points of V and A smudge the one below their line.
  const y = ((Math.floor(plain.lastIndexOf(255) / size[0]) + 1) * 1_000) / size[1];
  const along = {
    type: "line" as const,
    points: [
      [100, y],
      [950, y],
    ] as [number, number][],
  };
  const bent = solids(await frameOf([item(text({ ...words, onPath: { along } }))], { size }));
  let [ink, apart] = [0, 0];
  plain.forEach((v, i) => {
    ink += v;
    apart += Math.abs(v - bent[i]!);
  });
  expect(ink / 255).toBeGreaterThan(10_000);
  // Half a pixel out of place gives 0.03.
  expect(apart / ink).toBeLessThan(0.025);
});

test("a gradient runs across the whole ring of words, and stays put as they travel", async () => {
  const layer = { text: "HHHHHHHHHHHHHH", texture: GRADIENT("#0000ff") };
  const lines = [await still(layer), await still(layer, { textPathPermille: 120 })];
  for (const px of lines) {
    const seen: [number, number][] = [];
    for (let i = 0; i < px.length; i += 4)
      if (px[i + 3] === 255) seen.push([(i / 4) % W, px[i + 2]!]);
    expect(seen.length).toBeGreaterThan(200);
    // Blue grows with x alone, over the ring and a letter's height on both sides of it.
    const [left, wide] = [W / 2 - 0.44 * H, 0.88 * H];
    for (const [x, blue] of seen)
      expect(Math.abs(blue - (255 * (x + 0.5 - left)) / wide)).toBeLessThan(6);
  }
});

describe("where letters overlap", () => {
  const letters: Letters = { move: "stretch", letter: "H", stagger: 0, easing: "linear" };
  const piled: Extra = { text: "H", fontSizePermille: 300, letters };
  // 128 of 255, and one level of rounding.
  const half = (most: number) => {
    expect(most).toBeGreaterThanOrEqual(126);
    expect(most).toBeLessThanOrEqual(130);
  };

  test("a see-through colour, gradient, outline or item stays even", async () => {
    const at = { lettersPermille: 500 };
    half(mostSolid(await still({ ...piled, color: "#ffffff80" }, at)));
    const texture = { kind: "linearGradient" as const, colors: ["#ff000080", "#0000ff80"] };
    half(mostSolid(await still({ ...piled, texture }, at)));
    half(mostSolid(await still(piled, { ...at, opacityPermille: 500 })));
    const faint = { color: "#ffffff00", outline: { ...outline, color: "#ff000080" } };
    half(mostSolid(await still({ ...piled, ...faint }, at)));
  });

  test("a shadow stays even", async () => {
    const below = {
      color: "#00000080",
      blurPermille: 0,
      offsetXPermille: 0,
      offsetYPermille: 700,
    };
    const px = await still({ ...piled, shadow: below }, { lettersPermille: 500 });
    half(mostSolid(px.slice(130 * W * 4)));
  });
});

test("every letter move ends at rest, with no jump", async () => {
  for (const extra of [{}, { outline }, { shadow }, { texture: GRADIENT("#0000ff") }] as Extra[]) {
    const plain = await still(extra);
    for (const letters of MOVES) {
      const at = (lettersPermille: number) => still({ ...extra, letters }, { lettersPermille });
      expect(Buffer.compare(await at(1_000), plain)).toBe(0);
      expect(furthest(await at(500), plain)).toBeGreaterThan(100);
      expect(furthest(await at(999.9), plain)).toBeLessThanOrEqual(3);
    }
  }
});

test("dots form words along a path, whatever fills them", async () => {
  const area = { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 };
  for (const extra of [{}, { texture: GRADIENT("#0000ff") }, { color: "#ffffff80" }] as Extra[]) {
    const form = {
      kind: "particles" as const,
      shape: "form" as const,
      seed: 1,
      from: { kind: "area" as const, box: area },
      to: text(extra),
    };
    const at = (formPermille: number) => frameOf([item(form, { formPermille })]);
    expect(Buffer.compare(await at(1_000), await still(extra))).toBe(0);
    expect(ink(await at(600))).toBeGreaterThan(50);
  }
});

describe("with motion", () => {
  const TILT = { rotationYMilliDegrees: 35_000, rotationXMilliDegrees: 8_000 };
  const blur = BLURS[1]![1];
  const WAYS = [
    ["flat", {}, blur],
    ["tilted", TILT, { ...blur, samples: 2 }],
  ] as const;

  for (const [name, transform, shutter] of WAYS)
    test(`${name}: words travel on every frame, then hold, and draw alike the slow way`, async () => {
      const items = [travelling({}, transform, 3)];
      const slow = await framesOf(items, 6, 64, 36, shutter, true);
      const fast = await framesOf(items, 6, 64, 36, shutter, false, true);
      fast.frames.forEach((f, n) => expect(Buffer.compare(f, slow.frames[n]!)).toBe(0));
      const seen = fast.frames.map((f) => Buffer.from(f).toString("base64"));
      expect(new Set(seen.slice(0, 3)).size).toBe(3);
      expect(new Set(seen.slice(4)).size).toBe(1);
    });

  // Windows' software card; elsewhere there is no card to test.
  describe.if(process.platform === "win32")("on the software card, as on the canvas", () => {
    let card: Card;
    beforeAll(async () => {
      resetCard();
      card = await openCard({ log: () => {}, adapter: "Microsoft" });
    }, 30_000);
    beforeEach(() => card.release());
    afterAll(() => resetCard());

    for (const [name, transform, shutter] of WAYS) {
      // The limits in docs/research/gpu.md.
      test(`${name}: motion blur with a gradient and a shadow`, async () => {
        const items = [travelling({ shadow, texture: GRADIENT("#0000ff") }, transform)];
        const options = { start: 3, blur: shutter };
        const [mine, today] = [
          await frameOf(items, { ...options, card }),
          await frameOf(items, options),
        ];
        expect(mostSolid(today)).toBeGreaterThan(100);
        let over = 0;
        for (let i = 0; i < mine.length; i += 4)
          if (furthest(mine.subarray(i, i + 4), today.subarray(i, i + 4)) > 8) over++;
        expect((400 * over) / mine.length).toBeLessThanOrEqual(0.5);
      });

      test(`${name}: glow`, async () => {
        const glow = { strengthPermille: 1_500, reachPermille: 200, hotPermille: 700 };
        const items = [travelling({ glow, color: "#ffcc33" }, transform)];
        const options = { start: 4, blur: shutter, light: true };
        const [mine, today] = [
          await frameOf(items, { ...options, card }),
          await frameOf(items, options),
        ];
        const total = (px: Uint8Array) =>
          px.reduce((sum, v, i) => (i % 4 === 3 ? sum : sum + v), 0);
        expect(total(today)).toBeGreaterThan(10_000);
        expect(Math.abs(total(mine) / total(today) - 1)).toBeLessThan(0.002);
      });
    }
  });
});
