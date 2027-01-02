// Letters that move on their own, as drawn: where they land, how they overlap, and with the other effects.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_STYLE_PRESET,
  leaderAttacher,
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

const [W, H] = [480, 270];
const box = { xPermille: 100, yPermille: 203, widthPermille: 800, heightPermille: 600 };
const text = (extra: Extra = {}): Layer => ({
  kind: "text",
  box,
  text: "Solve problems",
  color: "#ffffff",
  fontSizePermille: 160,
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
const keys = (property: string, from: number, to: number) => [
  { property, frame: 0, value: from, easing: "linear" },
  { property, frame: 8, value: to },
];

type Options = { start?: number; blur?: MotionBlur; card?: Card | null; light?: boolean };
async function frameOf(
  items: OverlayItem[],
  { start = 0, blur = NO_MOTION_BLUR, card = null, light = false }: Options = {},
): Promise<Uint8Array> {
  const source = graphicsFrames({
    items,
    startFrame: start,
    endFrame: start + 1,
    width: W,
    height: H,
    blur,
    style: DEFAULT_STYLE_PRESET,
    fps: 30,
    light,
    card,
  });
  for await (const px of source.frames) return px.slice(light ? W * H * 4 : 0);
  throw new Error("No frame");
}
const still = (extra: Extra, permille = 1_000, transform: object = {}) =>
  frameOf([item(text(extra), { ...transform, lettersPermille: permille })]);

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
const mostSolid = (px: Uint8Array, fromRow = 0, toRow = H) => {
  let most = 0;
  for (let i = fromRow * W * 4 + 3; i < toRow * W * 4; i += 4) most = Math.max(most, px[i]!);
  return most;
};
function inkOf(px: Uint8Array) {
  let [x0, x1, y0, y1] = [W, -1, H, -1];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (px[(y * W + x) * 4 + 3]! > 127) {
        [x0, x1] = [Math.min(x0, x), Math.max(x1, x)];
        [y0, y1] = [Math.min(y0, y), Math.max(y1, y)];
      }
  return { x0, x1, y0, y1 };
}

beforeAll(() => registerFonts(() => {}));

const MOVES: Letters[] = [
  { move: "rise" },
  { move: "wave" },
  { move: "scatter", seed: 3 },
  { move: "stretch", letter: "o" },
];
const outline = { color: "#ff0000", widthPermille: 60 };
const shadow = {
  color: "#ff0000",
  blurPermille: 30,
  offsetXPermille: 5,
  offsetYPermille: 15,
};

describe("landing on the plain line", () => {
  // How far off the last moment before rest may be: a shadow's soft edge is made a little differently.
  const CASES: [string, Extra, object, number][] = [
    ["plain", {}, {}, 0],
    ["tracked, centred", { role: "display", align: "centre" }, {}, 0],
    ["kerned, with joined pairs", { text: "AVATAR To office fi -> (A)" }, {}, 0],
    ["wrapped, centred", { text: "Some letters that wrap over lines", align: "centre" }, {}, 0],
    [
      "shrunk to fit",
      { text: "Too long to fit", fontSizePermille: 500, box: { ...box, heightPermille: 200 } },
      {},
      0,
    ],
    ["outlined", { outline }, {}, 0],
    [
      "with a suffix",
      { text: "too 359", align: "centre", suffix: { text: "HR", sizePermille: 400 } },
      {},
      0,
    ],
    ["turned", {}, { rotationMilliDegrees: 7_000 }, 0],
    [
      "drawn from paths",
      { text: "Too", fontSizePermille: 1_000, box: { ...box, xPermille: 0 } },
      {},
      0,
    ],
    ["accents and emoji", { text: "cafe\u0301 oo 👨‍👩‍👧" }, {}, 0],
    ["see-through, with an outline", { color: "#ffffff80", outline }, {}, 2],
    ["half faded", { outline }, { opacityPermille: 500 }, 2],
    ["a see-through gradient", { texture: GRADIENT("#0000ff80") }, {}, 3],
    ["shadowed lines", { text: "Two lines\nof shadow", shadow }, {}, 14],
  ];
  for (const [name, extra, transform, most] of CASES)
    test(name, async () => {
      const plain = await still(extra, 1_000, transform);
      expect(mostSolid(plain)).toBeGreaterThan(100);
      for (const letters of MOVES) {
        const at = (permille: number) => still({ ...extra, letters }, permille, transform);
        expect(Buffer.compare(await at(1_000), plain)).toBe(0);
        expect(furthest(await at(500), plain)).toBeGreaterThan(100);
        expect(furthest(await at(999.9), plain)).toBeLessThanOrEqual(most);
      }
    });
});

function GRADIENT(end: string) {
  return { kind: "linearGradient" as const, colors: ["#ff0000", end] };
}

test("rise begins unseen, wave plain, scatter in sight and stretch wide about the middle", async () => {
  const [rise, wave, scatter, stretch] = await Promise.all(
    MOVES.map((letters) => still({ letters, align: "centre", fontSizePermille: 100 }, 0)),
  );
  const plain = await still({ align: "centre", fontSizePermille: 100 });
  expect(mostSolid(rise!)).toBe(0);
  expect(Buffer.compare(wave!, plain)).toBe(0);
  expect(mostSolid(scatter!)).toBe(255);
  const [a, b] = [inkOf(plain), inkOf(stretch!)];
  expect(b.x1 - b.x0).toBeGreaterThan(a.x1 - a.x0 + 30);
  expect(Math.abs(b.x0 + b.x1 - (a.x0 + a.x1))).toBeLessThanOrEqual(2);
});

test("letters slow to a stop: no letter jumps a pixel at the end", async () => {
  const middle = (px: Uint8Array) => {
    let [sum, all] = [0, 0];
    for (let i = 3; i < px.length; i += 4) {
      sum += px[i]! * Math.floor(i / 4 / W);
      all += px[i]!;
    }
    return sum / all;
  };
  const letters: Letters = { move: "rise", easing: "linear" };
  const heights: number[] = [];
  // A letter goes 0.7 of 43 px, so 0.3 px a step.
  for (let p = 800; p <= 1_000; p += 10)
    heights.push(middle(await still({ text: "o", letters }, p)));
  const steps = heights.slice(1).map((y, n) => heights[n]! - y);
  expect(Math.max(...steps)).toBeLessThan(0.75);
  expect(Math.min(...steps)).toBeGreaterThan(-0.2);
});

test("the gradient runs across the whole line, whatever the letters do", async () => {
  const layer = { text: "HHHHHHHHHHHH", texture: GRADIENT("#0000ff") };
  const plain = await still(layer);
  const waving = await still({ ...layer, letters: { move: "wave", amount: 2_000 } }, 500);
  // The mean share of blue in each column's solid pixels.
  const blues = (px: Uint8Array) =>
    Array.from({ length: W }, (_, x) => {
      const solid: number[] = [];
      for (let y = 0; y < H; y++) {
        const i = (y * W + x) * 4;
        if (px[i + 3] === 255) solid.push(px[i + 2]!);
      }
      return solid.length > 9 ? solid.reduce((a, b) => a + b, 0) / solid.length : undefined;
    });
  const [a, b] = [blues(plain), blues(waving)];
  const both = a.flatMap((v, x) => (v === undefined || b[x] === undefined ? [] : [[v, b[x]!]]));
  expect(both.length).toBeGreaterThan(30);
  expect(Math.max(...both.map(([v, w]) => Math.abs(v! - w!)))).toBeLessThan(12);
  expect(both.at(-1)![1]! - both[0]![1]!).toBeGreaterThan(100);
});

describe("where letters overlap", () => {
  // Three copies half over each other.
  const letters: Letters = { move: "stretch", letter: "H", stagger: 0, easing: "linear" };
  const big = { text: "H", fontSizePermille: 300, letters };
  // 128 of 255, and one level of rounding.
  const half = (most: number) => {
    expect(most).toBeGreaterThanOrEqual(126);
    expect(most).toBeLessThanOrEqual(130);
  };

  test("a see-through fill, outline or item stays even", async () => {
    half(mostSolid(await still({ ...big, color: "#ffffff80" }, 500)));
    half(mostSolid(await still(big, 500, { opacityPermille: 500 })));
    const scattered: Letters = { move: "scatter", amount: 400 };
    half(mostSolid(await still({ color: "#ffffff80", letters: scattered }, 0)));
  });

  test("a shadow stays even", async () => {
    const high = { ...box, yPermille: 0 };
    const below = {
      color: "#00000080",
      blurPermille: 0,
      offsetXPermille: 0,
      offsetYPermille: 500,
    };
    half(mostSolid(await still({ ...big, box: high, shadow: below }, 500), 135));
  });

  test("a glow does not brighten", async () => {
    const glow = { strengthPermille: 1_000, reachPermille: 200 };
    const block = { ...big, text: "█", color: "#ffffff60", glow };
    block.letters = { ...letters, letter: "█" };
    const layer = item(text(block), { lettersPermille: 500 });
    const opaque = item(text({ ...block, color: "#ffffff" }), { lettersPermille: 500 });
    const solid = await frameOf([opaque]);
    const { x0, x1, y0, y1 } = inkOf(solid);
    const cover = (x: number, y: number) => solid[(y * W + x) * 4 + 3]! / 255;
    // The block's exact sides, from how much of its edge pixels it covers.
    const [cx, cy] = [(x0 + x1) >> 1, (y0 + y1) >> 1];
    const side = (at: (n: number) => number, from: number, to: number) => {
      const start = from + 1 - at(from) - at(from - 1);
      return [start, to + at(to) + at(to + 1) - start] as const;
    };
    const [left, wide] = side((x) => cover(x, cy), x0, x1);
    const [top, tall] = side((y) => cover(cx, y), y0, y1);
    const same = item({
      kind: "rect",
      box: {
        xPermille: (left * 1_000) / W,
        yPermille: (top * 1_000) / H,
        widthPermille: (wide * 1_000) / W,
        heightPermille: (tall * 1_000) / H,
      },
      color: "#ffffff60",
      glow,
    });
    const [mine, one] = [
      await frameOf([layer], { light: true }),
      await frameOf([same], { light: true }),
    ];
    expect(Math.max(...one.filter((_, i) => i % 4 === 0))).toBeGreaterThan(40);
    expect(furthest(mine, one)).toBeLessThanOrEqual(8);
  });
});

describe("with motion", () => {
  const TILT = { rotationYMilliDegrees: 35_000, rotationXMilliDegrees: 8_000 };
  const moving = (letters: Letters, extra: Extra = {}, transform: object = {}, more: object = {}) =>
    item(text({ letters, ...extra }), transform, {
      keyframes: keys("lettersPermille", 0, 1_000),
      ...more,
    });
  const blur = BLURS[1]![1];

  for (const [name, transform] of [
    ["flat", {}],
    ["tilted", TILT],
  ] as const)
    test(`${name}: every frame is new, then held, and drawn alike the slow way`, async () => {
      const items = [moving({ move: "rise" }, {}, transform)];
      const shutter = name === "tilted" ? { ...blur, samples: 2 } : blur;
      const slow = await framesOf(items, 12, 64, 36, shutter, true);
      const fast = await framesOf(items, 12, 64, 36, shutter, false, true);
      fast.frames.forEach((f, n) => expect(Buffer.compare(f, slow.frames[n]!)).toBe(0));
      const seen = fast.frames.map((f) => Buffer.from(f).toString("base64"));
      expect(new Set(seen.slice(1, 7)).size).toBe(6);
      expect(new Set(seen.slice(9)).size).toBe(1);
    }, 30_000);

  // Windows' software card; elsewhere there is no card to test.
  describe.if(process.platform === "win32")("on the software card, as on the canvas", () => {
    let card: Card;
    beforeAll(async () => {
      resetCard();
      card = await openCard({ log: () => {}, adapter: "Microsoft" });
    }, 30_000);
    beforeEach(() => card.release());
    afterAll(() => resetCard());

    const both = async (items: OverlayItem[], options: Options) => [
      await frameOf(items, { ...options, card }),
      await frameOf(items, options),
    ];
    // Percent of pixels over 8 levels apart.
    const apart = (a: Uint8Array, b: Uint8Array) => {
      let over = 0;
      for (let i = 0; i < a.length; i += 4)
        if (furthest(a.subarray(i, i + 4), b.subarray(i, i + 4)) > 8) over++;
      return (400 * over) / a.length;
    };

    // The limits in docs/research/gpu.md.
    for (const letters of MOVES)
      test(`${letters.move}: motion blur, tilt and focus blur`, async () => {
        const [mine, today] = await both([moving(letters)], { start: 3, blur });
        expect(mostSolid(today!)).toBeGreaterThan(100);
        expect(furthest(mine!, today!)).toBeLessThanOrEqual(2);

        const tilted = [moving(letters, { shadow }, TILT)];
        const [turned, turnedToday] = await both(tilted, {
          start: 3,
          blur: { ...blur, samples: 2 },
        });
        expect(mostSolid(turnedToday!)).toBeGreaterThan(100);
        expect(apart(turned!, turnedToday!)).toBeLessThanOrEqual(0.5);

        const deep = moving(letters, {}, {}, { depthPermille: 900 });
        const camera = { xPermille: 200, focusPermille: 0, blurPermille: 40 };
        const filmed = leaderAttacher([deep], camera)(deep) as OverlayItem;
        const [soft, softToday] = await both([filmed], { start: 3 });
        expect(mostSolid(softToday!)).toBeGreaterThan(20);
        expect(furthest(soft!, softToday!)).toBeLessThanOrEqual(6);
      });

    for (const [name, transform] of [
      ["flat", {}],
      ["tilted", TILT],
    ] as const)
      test(`glow, ${name}`, async () => {
        const glow = { strengthPermille: 1_500, reachPermille: 200, hotPermille: 700 };
        const one = moving({ move: "scatter" }, { glow, color: "#ffcc33" }, transform);
        const shutter = name === "tilted" ? { ...blur, samples: 2 } : blur;
        const [mine, today] = await both([one], { start: 4, blur: shutter, light: true });
        const total = (px: Uint8Array) =>
          px.reduce((sum, v, i) => (i % 4 === 3 ? sum : sum + v), 0);
        expect(total(today!)).toBeGreaterThan(10_000);
        expect(Math.abs(total(mine!) / total(today!) - 1)).toBeLessThan(0.002);
        const off = mine!.filter((v, i) => Math.abs(v - today![i]!) > 3).length;
        expect(off / mine!.length).toBeLessThan(0.0001);
      });
  });
});
