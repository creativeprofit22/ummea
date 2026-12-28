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
import { type Card, openCard, resetCard } from "./gpu";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { cardTilts } from "./render-graphics-card";
import { BLURS, fixture, id, IDENTITY, SIZES, t } from "./render-graphics-fuzz";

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
  { start = 0, end = 1, blur = NO_MOTION_BLUR as MotionBlur, width = W, height = H } = {},
) {
  const source = graphicsFrames({
    items,
    startFrame: start,
    endFrame: end,
    width,
    height,
    blur,
    style: DEFAULT_STYLE_PRESET,
    lottie,
    fps: 30,
    card: on,
  });
  const out: Uint8Array[] = [];
  for await (const px of source.frames) out.push(px.slice());
  return out;
}

// Percent of pixels over 8/255 apart, both laid over mid grey, so unseen pixels' colours don't count.
function apart(a: Uint8Array, b: Uint8Array): number {
  const seen = (px: Uint8Array, i: number, k: number) =>
    128 + ((px[i + k]! - 128) * px[i + 3]!) / 255;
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

describe.if(process.platform === "win32")("on the software card", () => {
  let on: Card;
  beforeAll(async () => {
    registerFonts(() => {});
    resetCard();
    on = await openCard({ log: () => {}, adapter: "Microsoft" });
    if (on.name !== "microsoft-basic-render-driver") throw new Error(`Got ${on.name}.`);
  });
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

  test("frames with nothing tilted are the same bytes, and the card isn't used", async () => {
    const work = spyOn(on, "work");
    try {
      const { frames, count, width, height } = SIZES[0]!;
      for (const [seed, blur] of [
        [1, NO_MOTION_BLUR],
        [2, BLURS[1]![1]],
      ] as const) {
        const items = fixture(seed, frames, count);
        const options = { end: frames, blur, width, height };
        expectSame(await draw(items, on, options), await draw(items, null, options));
      }
      expect(work).not.toHaveBeenCalled();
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

  test("items the focus blurs stay as today's", async () => {
    const items = [
      item(1, [card()], {}, { depthPermille: 0 }),
      item(2, [card("#ffd400", { box: box(0, 0, 300, 300) })], TURN, { depthPermille: 600 }),
    ];
    const camera = { xPermille: 200, focusPermille: 0, blurPermille: 12 };
    const shown = items.map((i) => leaderAttacher(items, camera)(i) as OverlayItem);
    expect(shown.some(cardTilts)).toBe(false);
    const own = item(3, [card("#36c5ff", { box: box(600, 100, 300, 300) })], TURN);
    await expectClose([...shown, own]);
  });

  test("two renders give the same bytes, and a range gives the whole's", async () => {
    const items = [backdrop, item(1, device("phone"), {}, turning), caption];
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
      expect(live).toBe(5);
      await on.release();
      expect(live).toBe(0);
    } finally {
      made.mockRestore();
      sent.mockRestore();
    }
  });

  test("a drawing error that isn't the card's is passed on, and the card still works", async () => {
    const missing = item(1, [{ kind: "lottie", assetId: "gone", box: CARD, loop: true }], TURN);
    await expect(draw([missing], on)).rejects.toThrow("No Lottie file for asset gone");
    await expectClose([item(1, [card()], TURN)]);
  });
});
