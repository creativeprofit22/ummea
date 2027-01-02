// Tilted items drawn on Windows' software card against today's canvas drawing. Elsewhere there is no card
// to test, and the canvas tests stand.
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import {
  DEFAULT_STYLE_PRESET,
  deviceLayers,
  leaderAttacher,
  type MotionBlur,
  NO_MOTION_BLUR,
  type OverlayItem,
} from "@ummea/core";
import { BUFFER, type Card, onCard, openCard, resetCard } from "./gpu";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { cardTilts } from "./render-graphics-card";
import {
  AUTO_BLUR,
  BLURS,
  fixture,
  framesOf,
  GROWN_CASES,
  id,
  IDENTITY,
  SIZES,
  t,
} from "./render-graphics-fuzz";

type Item = Extract<OverlayItem, { kind: "graphics" }>;
type Layer = Item["layers"][number];
type Shape = Extract<Layer, { kind: "shape" }>["geometry"];

const [W, H] = [320, 180];
const LOTTIE = id(9);
const lottie = { [LOTTIE]: resolve(import.meta.dir, "fixtures/lottie-square.json") };
const box = (
  xPermille: number,
  yPermille: number,
  widthPermille: number,
  heightPermille: number,
) => ({
  xPermille,
  yPermille,
  widthPermille,
  heightPermille,
});
const CARD = box(200, 200, 600, 600);
const card = (color = "#ff0000", extra: object = {}): Layer => ({
  kind: "rect",
  box: CARD,
  color,
  ...extra,
});
const text = (words: string, at = CARD, extra: object = {}): Layer => ({
  kind: "text",
  box: at,
  text: words,
  color: "#ffffff",
  fontSizePermille: 90,
  ...extra,
});
const shape = (geometry: Shape, extra: object = {}): Layer => ({
  kind: "shape",
  geometry,
  stroke: "#36c5ff",
  strokeWidthPermille: 12,
  ...extra,
});
const DOT: Shape = { type: "ellipse", centre: [500, 500], rx: 120, ry: 120 };
const TURN = { rotationXMilliDegrees: 8_000, rotationYMilliDegrees: 35_000 };
const item = (n: number, layers: Layer[], transform: object = {}, extra: object = {}): Item => ({
  id: id(n),
  kind: "graphics",
  range: { in: t(0), out: t(12) },
  transform: { ...IDENTITY, ...transform },
  layers,
  ...extra,
});
const keys = (property: string, from: number, to: number, end = 8) => [
  { property, frame: 0, value: from, easing: "linear" },
  { property, frame: end, value: to },
];
const turning = { keyframes: keys("rotationYMilliDegrees", -40_000, 40_000) };
const backdrop = item(50, [
  card("#224466", {
    box: box(0, 0, 1_000, 1_000),
    texture: { kind: "linearGradient", colors: ["#224466", "#663355"] },
  }),
]);
const embers = (extra: object = {}): Layer => ({
  kind: "particles",
  seed: 4,
  source: { type: "line", from: [100, 0], to: [100, 1_000] },
  ratePerSecond: 90,
  lifetimeMs: 1_800,
  speedPermille: 850,
  directionDeg: 0,
  spreadDeg: 34,
  sizePermille: [30, 10],
  opacityPermille: [1_000, 0],
  colors: ["#ff7a1a", "#fff1c1"],
  shape: "dot",
  ...extra,
});
const caption: OverlayItem = {
  id: id(60),
  kind: "caption",
  range: { in: t(0), out: t(12) },
  text: "one two three",
  words: ["one", "two", "three"].map((word, n) => ({
    text: word,
    startFrame: n * 3,
    endFrame: n * 3 + 2,
  })),
};
const device = (kind: "phone" | "window") =>
  deviceLayers(
    { kind, layers: [card("#00aa66", { box: box(0, 0, 1_000, 1_000) }), text("Hello there")] },
    { width: W, height: H },
    DEFAULT_STYLE_PRESET.type,
  );

async function draw(
  items: readonly OverlayItem[],
  on: Card | null,
  {
    start = 0,
    end = 1,
    blur = NO_MOTION_BLUR as MotionBlur,
    blurByDefault = true,
    width = W,
    height = H,
  } = {},
) {
  const source = graphicsFrames({
    items,
    startFrame: start,
    endFrame: end,
    width,
    height,
    blur,
    blurByDefault,
    style: DEFAULT_STYLE_PRESET,
    lottie,
    fps: 30,
    card: on,
  });
  const out: Uint8Array[] = [];
  for await (const px of source.frames) out.push(px.slice());
  return out;
}

// Laid over mid grey, so unseen pixels' colours don't count.
const seen = (px: Uint8Array, i: number, k: number) =>
  128 + ((px[i + k]! - 128) * px[i + 3]!) / 255;
// The largest difference as seen, or in how solid a pixel is.
function furthest(a: readonly Uint8Array[], b: readonly Uint8Array[]): number {
  expect(a).toHaveLength(b.length);
  let most = 0;
  a.forEach((px, n) => {
    for (let i = 0; i < px.length; i += 4) {
      for (const k of [0, 1, 2])
        most = Math.max(most, Math.abs(seen(px, i, k) - seen(b[n]!, i, k)));
      most = Math.max(most, Math.abs(px[i + 3]! - b[n]![i + 3]!));
    }
  });
  return most;
}
// Percent of pixels over 8/255 apart.
function apart(a: Uint8Array, b: Uint8Array): number {
  let over = 0;
  for (let i = 0; i < a.length; i += 4)
    if ([0, 1, 2].some((k) => Math.abs(seen(a, i, k) - seen(b, i, k)) > 8)) over++;
  return (400 * over) / a.length;
}
const expectSame = (a: readonly Uint8Array[], b: readonly Uint8Array[]) => {
  expect(a).toHaveLength(b.length);
  a.forEach((px, n) => {
    if (Buffer.compare(px, b[n]!) !== 0) throw new Error(`frame ${n} differs`);
  });
};
// The rule in docs/research/gpu.md.
const TOLERANCE = 0.5;
const AVERAGED = 2;
const BLURRED = 6;

describe.if(process.platform === "win32")("on the software card", () => {
  let on: Card;
  beforeAll(async () => {
    registerFonts(() => {});
    resetCard();
    on = await openCard({ log: () => {}, adapter: "Microsoft" });
    if (on.name !== "microsoft-basic-render-driver") throw new Error(`Got ${on.name}.`);
  }, 30_000);
  beforeEach(() => on.release());
  afterAll(() => resetCard());

  const expectClose = async (items: OverlayItem[], options: Parameters<typeof draw>[2] = {}) => {
    expect(items.some(cardTilts)).toBe(true);
    const [mine, today] = [await draw(items, on, options), await draw(items, null, options)];
    expect(today.some((px) => px.some((v) => v !== 0))).toBe(true);
    const worst = Math.max(...mine.map((px, n) => apart(px, today[n]!)));
    expect(worst).toBeLessThanOrEqual(TOLERANCE);
    return mine;
  };

  test("frames with nothing tilted or blurred are the same bytes, and the card isn't used", async () => {
    const work = spyOn(on, "work");
    try {
      const { frames, count, width, height } = SIZES[0]!;
      const items = fixture(1, frames, count);
      const options = { end: frames, width, height };
      expectSame(await draw(items, on, options), await draw(items, null, options));
      expect(work).not.toHaveBeenCalled();
      const blur = BLURS[1]![1];
      const blurred = { ...options, blur };
      const [mine, today] = [await draw(items, on, blurred), await draw(items, null, blurred)];
      expect(furthest(mine, today)).toBeLessThanOrEqual(AVERAGED);
      expect(work).toHaveBeenCalled();
    } finally {
      work.mockRestore();
    }
  });

  const shadow = {
    color: "#000000cc",
    blurPermille: 40,
    offsetXPermille: 10,
    offsetYPermille: 30,
  };
  const halo = { ...shadow, colors: ["#4f7cff", "#a34bff", "#ff5fb0"] };
  const point = (x: number, y: number): [number, number] => [x, y];
  const texture = (kind: object) => card("#101418", { texture: kind });
  const SHAPES: Shape[] = [
    { type: "line", points: [point(150, 300), point(500, 700), point(850, 300)] },
    { type: "polygon", points: [point(300, 250), point(700, 350), point(500, 800)] },
    { type: "regularPolygon", centre: point(500, 500), sides: 6, radius: 250 },
    DOT,
    { type: "arc", centre: point(500, 500), radius: 250, startDeg: 20, endDeg: 250 },
  ];
  const SCENES: [string, OverlayItem[]][] = [
    ["text", [backdrop, item(1, [text("Designed type, set small and tilted")], TURN)]],
    ...SHAPES.map((s): [string, OverlayItem[]] => [
      `a ${s.type} on a card`,
      [item(1, [card("#101418"), shape(s, { fill: "#ff5a3680" })], TURN)],
    ]),
    [
      "a gradient",
      [
        item(
          1,
          [
            texture({
              kind: "linearGradient",
              colors: ["#f85", "#75f"].map((c) => c + c.slice(1)),
            }),
          ],
          TURN,
        ),
      ],
    ],
    [
      "noise",
      [
        item(
          1,
          [texture({ kind: "noise", seed: 9, scalePermille: 60, colors: ["#101418", "#ff5a36"] })],
          TURN,
        ),
      ],
    ],
    [
      "stripes",
      [
        item(
          1,
          [
            texture({
              kind: "stripes",
              scalePermille: 80,
              angleDeg: 30,
              colors: ["#ffffff", "#ffd400"],
            }),
          ],
          TURN,
        ),
      ],
    ],
    [
      "a halo",
      [
        backdrop,
        item(1, [card("#ffffff", { shadow: halo }), text("Halo", CARD, { shadow: halo })], TURN),
      ],
    ],
    [
      "a shape's halo beside a tilted card",
      [backdrop, item(1, [card("#101418"), shape(DOT, { fill: "#ffffff", shadow: halo })], TURN)],
    ],
    ["a shadow", [backdrop, item(1, [card("#ffffff", { shadow, radiusPermille: 40 })], TURN)]],
    [
      "particles over a card",
      [item(1, [card("#334455"), embers()], TURN, { range: { in: t(-20), out: t(12) } })],
    ],
    [
      "a Lottie",
      [item(1, [card(), { kind: "lottie", assetId: LOTTIE, box: CARD, loop: true }], TURN)],
    ],
    ["a caption over a card", [item(1, [card("#334455")], TURN), caption]],
    ["a phone", [backdrop, item(1, device("phone"), TURN)]],
    ["an app window", [backdrop, item(1, device("window"), TURN)]],
    [
      "a masked card beside a tilted one",
      [
        item(1, [card()], TURN, {
          mask: { type: "ellipse", centre: [500, 500], rx: 200, ry: 200 },
        }),
        item(2, [card("#ffd400", { box: box(600, 300, 300, 300) })], TURN),
      ],
    ],
  ];
  for (const [name, items] of SCENES)
    test(`${name}: as today's, within the tolerance`, async () => void (await expectClose(items)));

  for (const { name, widths } of GROWN_CASES)
    test(`${name}, enlarged, is as sharp as drawn at that size`, async () => {
      const { grown, atSize } = await widths(on);
      expect(Math.abs(grown - atSize)).toBeLessThan(0.25);
    });

  test("items below, between and above tilted cards, and shapes between flat layers, keep their order", async () => {
    const flat = (n: number, color: string, at: ReturnType<typeof box>) =>
      item(n, [card(color, { box: at })]);
    const mixed = [
      card("#ffffff"),
      shape(DOT, { fill: "#00ff00" }),
      card("#0000ff", { box: box(450, 450, 100, 100) }),
    ];
    const [px] = await expectClose([
      flat(2, "#ff00ff", box(0, 400, 1_000, 200)),
      item(1, mixed, TURN),
      flat(3, "#00ffff", box(450, 0, 100, 480)),
      item(4, [card("#ff8800", { box: box(300, 300, 150, 150) })], TURN),
      flat(5, "#000000", box(300, 380, 60, 60)),
    ]);
    const at = (x: number, y: number) => {
      const i = (Math.round((y * H) / 1_000) * W + Math.round((x * W) / 1_000)) * 4;
      return `#${Buffer.from(px!.subarray(i, i + 3)).toString("hex")}`;
    };
    expect(at(50, 500)).toBe("#ff00ff");
    expect(at(500, 520)).toBe("#0000ff");
    expect(at(500, 590)).toBe("#00ff00");
    expect(at(500, 460)).toBe("#00ffff");
    expect(at(330, 410)).toBe("#000000");
  });

  test("a phone fading in never jumps", async () => {
    const items = [
      backdrop,
      item(1, device("phone"), TURN, { keyframes: keys("opacityPermille", 0, 1_000, 6) }),
    ];
    const frames = await expectClose(items, { end: 8 });
    const middle = ((H / 2) * W + W / 2) * 4 + 1;
    const greens = frames.map((px) => px[middle]!);
    const steps = greens.slice(1).map((g, n) => Math.abs(g - greens[n]!));
    expect(Math.max(...steps.slice(0, 6)) - Math.min(...steps.slice(0, 6))).toBeLessThanOrEqual(3);
    expect(steps[6]).toBe(0);
  });

  test("a turning card with motion blur, over and under moving items", async () => {
    const slide = { keyframes: keys("positionXPermille", -200, 200) };
    const items = [
      backdrop,
      item(2, [card("#ffd400", { box: box(300, 100, 100, 800) })], {}, slide),
      item(1, [card("#ffffff", { shadow }), text("Turning")], {}, turning),
      item(3, [text("Above", box(100, 700, 500, 200))], {}, slide),
    ];
    await expectClose(items, { start: 2, end: 4, blur: BLURS[1]![1] });
  });

  test("halos sliding and flowing average as today's, flat and tilted", async () => {
    const moving = {
      keyframes: [...keys("positionXPermille", -200, 200), ...keys("flowPermille", 0, 1_000)],
    };
    const layers = [card("#ffffff", { shadow: halo }), shape(DOT, { shadow: halo })];
    const options = { start: 2, end: 4, blur: BLURS[1]![1] };
    const flat = [backdrop, item(1, layers, {}, moving)];
    const [mine, today] = [await draw(flat, on, options), await draw(flat, null, options)];
    expect(furthest(mine, today)).toBeLessThanOrEqual(AVERAGED);
    await expectClose([backdrop, item(1, layers, TURN, moving)], options);
  });

  for (const samples of [5, 8, 64])
    test(`${samples} samples average as today's: see-through, dim and solid movers`, async () => {
      const slide = (from: number, to: number) => ({
        keyframes: keys("positionXPermille", from, to),
      });
      const items = [
        item(1, [card("#ffd400", { box: box(300, 100, 100, 800) })], {}, slide(-300, 300)),
        item(2, [card("#0a0604", { box: box(100, 300, 500, 300) })], {}, slide(200, -200)),
        item(
          3,
          [card("#36c5ff", { box: box(200, 200, 90, 500) })],
          { opacityPermille: 40 },
          slide(-100, 700),
        ),
        item(
          4,
          [text("Dim", CARD), card("#ff5a3630", { box: box(0, 700, 400, 200) })],
          { opacityPermille: 500 },
          slide(0, 400),
        ),
        caption,
      ];
      const options = {
        start: 2,
        end: 5,
        blur: { samples, shutter: 0.9, start: "centred" } as const,
      };
      const [mine, today] = [await draw(items, on, options), await draw(items, null, options)];
      expect(furthest(mine, today)).toBeLessThanOrEqual(AVERAGED);
    });

  test("automatic blur averages as today's: slow, fast, tilted and turning items together", async () => {
    const slide = (from: number, to: number) => ({
      keyframes: keys("positionXPermille", from, to),
    });
    const items = [
      item(1, [card("#ffd400", { box: box(300, 100, 100, 300) })], {}, slide(-10, 10)),
      item(2, [card("#36c5ff", { box: box(200, 500, 40, 300) })], {}, slide(-600, 900)),
      item(3, [text("Slow", box(100, 400, 500, 200))], {}, slide(0, 12)),
      caption,
    ];
    const options = { start: 2, end: 5, blur: AUTO_BLUR };
    const [mine, today] = [await draw(items, on, options), await draw(items, null, options)];
    expect(furthest(mine, today)).toBeLessThanOrEqual(AVERAGED);
    // As a slow item is beside set samples, whatever moves next to it.
    const slow = await draw([items[0]!], on, { ...options, blur: BLURS[1]![1] });
    const top = (px: Uint8Array) => px.subarray(0, W * Math.floor(H * 0.35) * 4);
    expect(furthest(mine.map(top), slow.map(top))).toBeLessThanOrEqual(AVERAGED);
    await expectClose([backdrop, item(5, [card("#ffffff")], {}, turning), ...items], options);
  });

  describe("focus blur", () => {
    const CAMERA = { xPermille: 200, focusPermille: 0, blurPermille: 40 };
    const deep = (n: number, layers: Layer[], transform: object = {}, extra: object = {}) =>
      item(n, layers, transform, { depthPermille: 900, ...extra });
    const still = { type: "ellipse", centre: [600, 500], rx: 200, ry: 200 } as const;
    const FOCUS: [string, Item[]][] = [
      ["a flat card", [deep(1, [card("#ff0000", { box: box(300, 300, 300, 300) }), text("Soft")])]],
      ["a card run off the frame", [deep(1, [card("#ffd400", { box: box(-200, 500, 900, 900) })])]],
      ["shapes", [deep(1, [shape(DOT, { fill: "#ff5a3680" }), shape(SHAPES[0]!)])]],
      ["a solid", [deep(1, [shape(SHAPES[1]!, { fill: "#ff5a36" })], TURN)]],
      ["particles", [deep(1, [embers()], {}, { range: { in: t(-20), out: t(12) } })]],
      ["a card fading as one", [deep(1, [card(), text("Fade")], { opacityPermille: 400 })]],
      ["a moving mask", [deep(1, [card()], { maskScalePermille: 800 }, { mask: still })]],
      ["a tilted masked card", [deep(1, [card()], TURN, { mask: still })]],
      ["a still mask", [deep(1, [card()], {}, { mask: still, maskStill: true })]],
      ["a tilted card", [deep(1, [card(), text("Tilted")], TURN)]],
      [
        "a tilted phone fading",
        [deep(1, device("phone") as Layer[], { ...TURN, opacityPermille: 600 })],
      ],
      [
        "a card tilted through the focus",
        [deep(1, [card()], { rotationYMilliDegrees: 60_000 }, { depthPermille: 0 })],
      ],
    ];
    const filmed = (items: Item[]) =>
      items.map((i) => leaderAttacher(items, CAMERA)(i) as OverlayItem);
    for (const [name, items] of FOCUS)
      test(`${name}: as today's`, async () => {
        const shown = [backdrop, ...filmed(items)];
        const [mine, today] = [await draw(shown, on), await draw(shown, null)];
        expect(furthest(mine, today)).toBeLessThanOrEqual(BLURRED);
      });
  });

  test("sharp items, still ones and counting numbers are as today's beside a blurred one, also once it stops", async () => {
    const slide = { keyframes: keys("positionXPermille", -300, 300) };
    const count = { from: 0, to: 900, decimals: 0 };
    const items = [
      item(1, [card("#224466")]),
      item(
        2,
        [card("#ffd400", { box: box(300, 100, 80, 300) })],
        {},
        { ...slide, motionBlur: false },
      ),
      item(
        3,
        [card("#36c5ff", { box: box(300, 600, 80, 300) })],
        {},
        { ...slide, motionBlur: true },
      ),
      item(
        4,
        [text("{count}", box(100, 400, 800, 200), { count })],
        { countPermille: 0 },
        {
          keyframes: keys("countPermille", 0, 1_000),
        },
      ),
    ];
    for (const blurByDefault of [true, false]) {
      const options = { end: 11, blur: BLURS[1]![1], blurByDefault };
      const [mine, today] = [await draw(items, on, options), await draw(items, null, options)];
      expect(furthest(mine, today)).toBeLessThanOrEqual(AVERAGED);
    }
  });

  test("two renders give the same bytes, and a range gives the whole's", async () => {
    const soft = item(3, [card("#ffd400", { box: box(0, 0, 300, 300) })], TURN, {
      depthPermille: 600,
      keyframes: keys("positionXPermille", 0, 300),
    });
    const camera = {
      focusPermille: 0,
      blurPermille: 30,
      keyframes: [
        { property: "focusPermille" as const, frame: 0, value: 0 },
        { property: "focusPermille" as const, frame: 6, value: 600 },
      ],
    };
    const filmed = leaderAttacher([soft], camera)(soft) as OverlayItem;
    const items = [backdrop, item(1, device("phone"), {}, turning), filmed, caption];
    const blur = { ...BLURS[1]![1], samples: 3 };
    const whole = await draw(items, on, { end: 6, blur });
    expectSame(await draw(items, on, { end: 6, blur }), whole);
    expectSame(await draw(items, on, { start: 3, end: 5, blur }), whole.slice(3, 5));
  });

  test("what holds still is uploaded once, and release leaves nothing on the card", async () => {
    let live = 0;
    const make = on.device.createTexture.bind(on.device);
    const made = spyOn(on.device, "createTexture").mockImplementation((descriptor) => {
      const texture = make(descriptor);
      const destroy = texture.destroy.bind(texture);
      live++;
      texture.destroy = () => (live--, destroy());
      return texture;
    });
    const sent = spyOn(on.device.queue, "writeTexture");
    try {
      await draw([backdrop, item(1, [text("Still")], TURN), item(2, [card()], {}, turning)], on, {
        end: 6,
      });
      expect(sent).toHaveBeenCalledTimes(3);
      expect(live).toBe(7);
      await on.release();
      expect(live).toBe(0);
      const deep = item(3, [card()], TURN, { depthPermille: 900 });
      const camera = { xPermille: 200, focusPermille: 0, blurPermille: 40 };
      await draw([leaderAttacher([deep], camera)(deep) as OverlayItem], on);
      expect(live).toBeGreaterThan(7);
      await on.release();
      expect(live).toBe(0);
    } finally {
      made.mockRestore();
      sent.mockRestore();
    }
  });

  test("each stage's time is counted once, also while finding where a mover draws", async () => {
    const slide = { keyframes: keys("positionXPermille", -300, 300) };
    const mover = item(1, [card("#ffd400", { box: box(300, 100, 100, 800) })], {}, slide);
    // Every reading of the clock is 1 ms after the last.
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => ++now);
    try {
      const { stats } = await framesOf([mover], 1, W, H, BLURS[1]![1], false, false, true, on);
      // Only finding where the mover draws blends here, so blendMs shows that it ran.
      expect(stats).toMatchObject({ drawMs: 5, readMs: 2, blendMs: 1 });
      expect(now).toBe(10);
    } finally {
      clock.mockRestore();
    }
  });

  test("a drawing error that isn't the card's is passed on, and the card still works", async () => {
    const missing = item(1, [{ kind: "lottie", assetId: "gone", box: CARD, loop: true }], TURN);
    await expect(draw([missing], on)).rejects.toThrow("No Lottie file for asset gone");
    await expectClose([item(1, [card()], TURN)]);
  });

  const swarm = (extra: object = {}): Layer => ({
    kind: "particles",
    shape: "form",
    seed: 3,
    count: 600,
    from: { ...text("Brindle"), fontSizePermille: 260, weight: 700 } as Extract<
      Layer,
      { kind: "text" }
    >,
    to: shape(DOT, { fill: "#36c5ff" }) as Extract<Layer, { kind: "shape" }>,
    ...extra,
  });
  const flying = { keyframes: keys("formPermille", 0, 1_000, 11) };
  const SWARMS: [string, OverlayItem[]][] = [
    ["from a word to a shape", [backdrop, item(1, [swarm()], {}, flying)]],
    [
      "gathering, in the layer's colours, over and under other layers",
      [
        item(
          1,
          [
            card("#224466"),
            swarm({
              from: { kind: "area", box: box(0, 0, 1_000, 1_000) },
              colors: ["#ff7a1a", "#fff1c1"],
            }),
            text("Hello"),
          ],
          {},
          flying,
        ),
        caption,
      ],
    ],
    [
      "see-through, turned, moved and enlarged",
      [
        backdrop,
        item(
          1,
          [card("#224466"), swarm()],
          {
            opacityPermille: 600,
            rotationMilliDegrees: 25_000,
            scalePermille: 1_300,
            positionXPermille: 60,
          },
          flying,
        ),
      ],
    ],
  ];
  const outline = { strokeFixed: true, strokeWidthPermille: 20 };
  SWARMS.push([
    "to a line of fixed width, shrinking",
    [
      backdrop,
      item(
        1,
        [swarm({ to: shape(DOT, outline) })],
        {},
        {
          keyframes: [
            ...flying.keyframes,
            ...keys("scaleXPermille", 1_500, 500, 11),
            ...keys("scaleYPermille", 1_500, 500, 11),
          ],
        },
      ),
    ],
  ]);
  test.each(SWARMS)("a swarm %s is as the canvas draws it", async (_, items) => {
    const options = { start: 4, end: 6, width: 640, height: 360, blur: BLURS[1]![1] };
    const buffers = spyOn(on, "buffer");
    const mine = await draw(items, on, options);
    const swarms = buffers.mock.calls.filter(([{ usage }]) => usage & BUFFER.VERTEX);
    buffers.mockRestore();
    // One for each of 2 frames' samples, of which a flying swarm gets more.
    expect(swarms).toHaveLength(2 * 24);
    const today = await draw(items, null, options);
    for (const [n, px] of mine.entries()) {
      expect(px.some((v) => v !== 0)).toBe(true);
      expect(apart(px, today[n]!)).toBeLessThanOrEqual(TOLERANCE);
    }
  });

  const swarmsDrawn = async (items: OverlayItem[], end = 6) => {
    const options = { start: 4, end, width: 640, height: 360, blur: BLURS[1]![1] };
    const buffers = spyOn(on, "buffer");
    const mine = await draw(items, on, options);
    const count = buffers.mock.calls.filter(([{ usage }]) => usage & BUFFER.VERTEX).length;
    buffers.mockRestore();
    return { mine, today: await draw(items, null, options), count };
  };

  test.each<[string, object]>([
    ["layer", { to: shape(DOT, { fill: "#36c5ff80", stroke: "#36c5ff80" }) }],
    ["colour in flight", { colors: ["#ff7a1a80"] }],
  ])("a swarm with a see-through %s is left to the canvas", async (_, extra) => {
    const { mine, today, count } = await swarmsDrawn([
      backdrop,
      item(1, [swarm(extra)], {}, flying),
    ]);
    expect(count).toBe(0);
    for (const [n, px] of mine.entries())
      expect(apart(px, today[n]!)).toBeLessThanOrEqual(TOLERANCE);
  });

  const camera = { focusPermille: 0, blurPermille: 40 };
  const filmed = (extra: object) => {
    const soft = item(1, [swarm()], {}, { ...flying, depthPermille: 300, ...extra });
    return [leaderAttacher([soft], camera)(soft) as OverlayItem];
  };
  test("the card draws a swarm softened by the camera's focus", async () => {
    expect((await swarmsDrawn(filmed({}), 5)).count).toBeGreaterThan(0);
  });

  test("a moving mask cuts a swarm softened by the camera's focus", async () => {
    const mask = { type: "ellipse", centre: [500, 500], rx: 200, ry: 200 };
    const { mine, today, count } = await swarmsDrawn(filmed({ mask }), 5);
    expect(count).toBe(0);
    // Far outside the mask, with room for the blur.
    for (const [n, px] of mine.entries()) {
      expect(px.some((v) => v !== 0)).toBe(true);
      expect(apart(px, today[n]!)).toBeLessThanOrEqual(TOLERANCE);
      for (let y = 0; y < 360; y++)
        for (let x = 0; x < 160; x++) expect(px[(y * 640 + x) * 4 + 3]).toBe(0);
    }
  });

  // Last, as it loses the card.
  test("a card lost while a swarm flies gives the CPU's bytes", async () => {
    const items = [backdrop, item(1, [swarm()], {}, flying)];
    const options = { start: 3, end: 7, blur: BLURS[1]![1] };
    const lines: string[] = [];
    let drawn = 0;
    const mine = await onCard({
      log: (line) => lines.push(line),
      card: async (c) => {
        const { frames } = graphicsFrames({
          items,
          startFrame: 3,
          endFrame: 7,
          width: W,
          height: H,
          blur: BLURS[1]![1],
          style: DEFAULT_STYLE_PRESET,
          fps: 30,
          card: c,
        });
        const out: Uint8Array[] = [];
        for await (const px of frames) {
          out.push(px.slice());
          if (++drawn === 2) c.device.destroy();
        }
        return out;
      },
      cpu: () => draw(items, null, options),
    });
    expect(drawn).toBe(2);
    expect(lines).toEqual([expect.stringContaining("the graphics card was lost")]);
    expectSame(mine, await draw(items, null, options));
  });
});
