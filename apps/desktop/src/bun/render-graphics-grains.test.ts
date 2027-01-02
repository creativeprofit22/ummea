// Soft particles as drawn: the processor's and the software card's pictures side by side, and that each
// frame shows one clean streak whichever way it is asked for.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_STYLE_PRESET,
  type Keyframe,
  type MotionBlur,
  NO_MOTION_BLUR,
  type OverlayItem,
  leaderAttacher,
} from "@ummea/core";
import { type Card, openCard, resetCard } from "./gpu";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { AUTO_BLUR, id, IDENTITY, t } from "./render-graphics-fuzz";

type Item = Extract<OverlayItem, { kind: "graphics" }>;
type Layer = Item["layers"][number];
const [W, H] = [320, 180];
const BLUR: MotionBlur = { samples: 8, shutter: 0.5, start: "centred" };

beforeAll(() => registerFonts(() => {}));

const box = (x: number, y: number, w: number, h: number) => ({
  xPermille: x,
  yPermille: y,
  widthPermille: w,
  heightPermille: h,
});
const FULL = box(0, 0, 1_000, 1_000);
const OVAL: NonNullable<Item["mask"]> = { type: "ellipse", centre: [500, 500], rx: 200, ry: 300 };
const rect = (color: string, at = box(300, 200, 400, 600), extra: object = {}): Layer => ({
  kind: "rect",
  box: at,
  color,
  ...extra,
});
const stream = (extra: object = {}): Layer => ({
  kind: "particles",
  seed: 4,
  source: { type: "line", from: [100, 0], to: [100, 1_000] },
  ratePerSecond: 90,
  lifetimeMs: 1_200,
  speedPermille: 1_400,
  directionDeg: 0,
  spreadDeg: 40,
  sizePermille: [70, 30],
  opacityPermille: [1_000, 0],
  colors: ["#ff7a1a", "#fff1c1", "#36c5ff"],
  shape: "dot",
  softnessPermille: 700,
  ...extra,
});
const leaves = (extra: object = {}) =>
  stream({ shape: "leaf", softnessPermille: 300, sizePermille: [160, 120], ...extra });
// Round the frame, far at the top and near at the bottom.
const around = (extra: object = {}): Layer => ({
  kind: "particles",
  seed: 4,
  path: {
    points: [
      [150, 500, 400],
      [500, 200, 0],
      [850, 500, 500],
      [500, 800, 1_000],
    ],
    closed: true,
  },
  ratePerSecond: 150,
  lifetimeMs: 1_500,
  sizePermille: [30, 160],
  opacityPermille: [0, 1_000, 1_000, 0],
  colors: ["#ff7a1a", "#fff1c1", "#36c5ff"],
  shape: "dot",
  softnessPermille: 700,
  ...extra,
});
const word: Layer = {
  kind: "text",
  box: box(100, 300, 800, 400),
  text: "Brindle",
  color: "#ffffff",
  fontSizePermille: 300,
  weight: 700,
  align: "centre",
};
const form = (extra: object = {}): Layer =>
  ({
    kind: "particles",
    shape: "form",
    seed: 4,
    from: { kind: "area", box: FULL },
    to: word,
    softnessPermille: 800,
    count: 900,
    ...extra,
  }) as Layer;
// Off one word, round the frame and onto another, which spare grains then cling to.
const swept = (extra: object = {}): Layer =>
  form({
    from: { ...word, text: "Velora", color: "#36c5ff", box: box(100, 0, 800, 300) },
    path: {
      points: [
        [150, 300, 300],
        [500, 50, 100],
        [900, 400, 1_000],
        [500, 800, 600],
        [50, 450, 200],
      ],
      closed: true,
    },
    sizePermille: [8, 50],
    lingerPermille: 300,
    count: 350,
    ...extra,
  });
const item = (layers: Layer[], extra: Partial<Item> = {}, transform: object = {}): Item => ({
  id: id(1),
  kind: "graphics",
  range: { in: t(0), out: t(40) },
  transform: { ...IDENTITY, ...transform },
  layers,
  ...extra,
});
const keys = (property: Keyframe["property"], from: number, to: number, [a, b] = [8, 24]) => [
  { property, frame: a!, value: from, easing: "linear" as const },
  { property, frame: b!, value: to },
];
const flight = { keyframes: keys("formPermille", 0, 1_000) };
const slide = keys("positionXPermille", -300, 300);

type Options = {
  on?: Card | null;
  start?: number;
  end?: number;
  blur?: MotionBlur;
  streak?: MotionBlur;
  reference?: boolean;
  size?: readonly [number, number];
};
async function draw(items: readonly OverlayItem[], options: Options = {}) {
  const { on = null, start = 16, blur = BLUR, streak, size = [W, H], ...rest } = options;
  const source = graphicsFrames({
    items,
    startFrame: start,
    endFrame: options.end ?? start + 1,
    width: size[0],
    height: size[1],
    blur,
    style: DEFAULT_STYLE_PRESET,
    fps: 30,
    card: on,
    ...(streak && { streak: { blur: streak, blurByDefault: true } }),
    ...(rest.reference !== undefined && { reference: rest.reference }),
  });
  const frames: Uint8Array[] = [];
  for await (const px of source.frames) frames.push(px.slice());
  return { frames, draws: source.draws() };
}
const one = async (items: readonly OverlayItem[], options?: Options) =>
  (await draw(items, options)).frames[0]!;
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
const inked = (px: Uint8Array) => {
  let n = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i]! > 8) n++;
  return n;
};
const seen = (px: Uint8Array, i: number, k: number) =>
  128 + ((px[i + k]! - 128) * px[i + 3]!) / 255;
// Percent of pixels over so many of 255 apart, over mid grey.
function apart(a: Uint8Array, b: Uint8Array, by = 8): number {
  let over = 0;
  for (let i = 0; i < a.length; i += 4)
    if ([0, 1, 2].some((k) => Math.abs(seen(a, i, k) - seen(b, i, k)) > by)) over++;
  return (400 * over) / a.length;
}

describe("one streak a frame", () => {
  test.each<[string, Item]>([
    ["dots", item([stream()])],
    ["leaves", item([leaves()])],
    ["dots on a sliding item", item([stream()], { keyframes: slide })],
    ["a form in flight", item([form({ count: 300 })], flight)],
    ["leaves round a path", item([around({ shape: "leaf" })], { keyframes: slide })],
    [
      "a form round a path, thinning out",
      item([swept()], { keyframes: keys("formPermille", 700, 1_000, [12, 21]) }),
    ],
    ["a hard-edged form round a path", item([swept({ softnessPermille: undefined })], flight)],
  ])(
    "%s: a draft shows the export's, and each is drawn once a frame",
    async (name, it) => {
      const span = { start: 12, end: 20 };
      const sharp = await draw([it], { ...span, blur: NO_MOTION_BLUR, streak: BLUR });
      for (const blur of [BLUR, AUTO_BLUR]) {
        const made = await draw([it], { ...span, blur, streak: BLUR });
        made.frames.forEach((px, n) => expect(same(px, sharp.frames[n]!), `frame ${n}`).toBe(true));
        expect(made.draws).toBe(sharp.draws);
      }
      const still = await draw([it], { ...span, blur: NO_MOTION_BLUR });
      // Spare grains drift too slowly to streak.
      if (!name.endsWith("thinning out"))
        expect(apart(still.frames[4]!, sharp.frames[4]!)).toBeGreaterThan(1);
    },
    30_000,
  );

  test("beside a moving layer the streak is no longer than alone", async () => {
    const mover = item([rect("#22446600"), stream()], { keyframes: slide });
    const alone = item([stream()], { keyframes: slide });
    expect(apart(await one([mover]), await one([alone]), 3)).toBe(0);
  });

  test("an item that opts out of blur is soft with no streak", async () => {
    const off = await one([item([stream()], { motionBlur: false })]);
    expect(same(off, await one([item([stream()])], { blur: NO_MOTION_BLUR }))).toBe(true);
  });

  test("the item's own slide lengthens the streak", async () => {
    const slow = stream({ speedPermille: 0 });
    const still = inked(await one([item([slow])]));
    expect(inked(await one([item([slow], { keyframes: slide })]))).toBeGreaterThan(still * 1.2);
  });

  test.each<[string, Item]>([
    ["a slide", item([stream({ ratePerSecond: 30 })], { keyframes: slide })],
    ["a flight", item([form({ count: 300 })], flight)],
    [
      "a slide in flight",
      item([form({ count: 300 })], { keyframes: [...slide, ...flight.keyframes] }),
    ],
    [
      "leaves by a still word",
      item([word, leaves({ ratePerSecond: 20 })], { keyframes: keys("opacityPermille", 0, 1_000) }),
    ],
    [
      "a path in two copies round a still word",
      item([
        around({ shape: "leaf", emitMs: 400, show: "far" }),
        word,
        around({ shape: "leaf", emitMs: 400, show: "near" }),
      ]),
    ],
    ["a form round a path that lingers briefly", item([swept({ lingerPermille: 40 })], flight)],
    [
      "a form in two copies round a still layer",
      item([swept({ show: "far" }), rect("#224466"), swept({ show: "near" })], flight),
    ],
  ])(
    "%s: reused frames are the ones drawn afresh, from start to end",
    async (_name, it) => {
      const span = { start: 6, end: 26, size: [160, 90] as const };
      const fast = await draw([it], span);
      const afresh = await draw([it], { ...span, reference: true });
      fast.frames.forEach((px, n) => expect(same(px, afresh.frames[n]!), `frame ${n}`).toBe(true));
      const late = await draw([it], { ...span, start: 17, end: 19 });
      expect(same(late.frames[0]!, fast.frames[11]!)).toBe(true);
    },
    30_000,
  );

  test.each([
    ["in flight", form(), 500],
    ["round a path", swept(), 500],
    ["swapping", swept(), 720],
    ["thinning out", swept(), 850],
  ])("a form held part-way is drawn once: %s", async (_name, layer, formPermille) => {
    const { draws } = await draw([item([layer], {}, { formPermille })], { start: 4, end: 10 });
    expect(draws).toBe(1);
  });
});

describe("round a path", () => {
  test("its two copies over each other are the whole layer", async () => {
    const whole = await one([item([around()])]);
    const halves = [around({ show: "far" }), around({ show: "near" })];
    // Laid on in two goes, colours round twice.
    expect(apart(await one([item(halves)]), whole, 3)).toBe(0);
    for (const half of halves) expect(inked(await one([item([half])]))).toBeLessThan(inked(whole));
  });

  test.each([
    ["at rest on the old word", 0],
    ["as the old word swaps", 40],
    ["in flight", 400],
    ["landing", 600],
    ["as the new word swaps", 740],
    ["thinning out", 850],
    ["at rest on the new word", 1_000],
  ])("a form's two copies over each other are the whole form: %s", async (_name, formPermille) => {
    const at = (...layers: Layer[]) => one([item(layers, {}, { formPermille })]);
    const whole = await at(swept());
    const [far, near] = [swept({ show: "far" }), swept({ show: "near" })];
    expect(inked(whole)).toBeGreaterThan(1_000);
    expect(apart(await at(far, near), whole, 3)).toBe(0);
    if (formPermille === 400) expect(inked(await at(near))).toBeGreaterThan(200);
    if (formPermille < 80 || formPermille > 700) expect(inked(await at(near))).toBe(0);
  });

  test("an item between the copies hides the far ones and not the near", async () => {
    const plate = rect("#224466", FULL);
    const near = await one([item([plate, around({ show: "near" })])]);
    const both = [around({ show: "far" }), plate, around({ show: "near" })];
    expect(same(await one([item(both)]), near)).toBe(true);
    expect(apart(near, await one([item([plate])]))).toBeGreaterThan(1);
  });
});

describe("with the item's other settings", () => {
  test("a mask cuts it where it cuts a layer", async () => {
    const px = await one([item([stream()], { mask: OVAL })]);
    const whole = await one([item([stream()])]);
    const at = (x: number, y: number) => (y * W + x) * 4 + 3;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const out = ((x + 0.5 - W / 2) / H) ** 2 / 0.04 + ((y + 0.5) / H - 0.5) ** 2 / 0.09;
        if (out > 1.1) expect(px[at(x, y)]).toBe(0);
        if (out < 0.9) expect(Math.abs(px[at(x, y)]! - whole[at(x, y)]!)).toBeLessThanOrEqual(1);
      }
    expect(inked(px)).toBeGreaterThan(200);
  });

  test("a half-faded item is half as solid, overlaps and all", async () => {
    const thick = stream({ sizePermille: [200, 200], opacityPermille: [1_000, 1_000] });
    const [full, half] = [
      await one([item([thick])]),
      await one([item([thick], {}, { opacityPermille: 500 })]),
    ];
    for (let i = 3; i < full.length; i += 4)
      expect(Math.abs(half[i]! - full[i]! / 2)).toBeLessThanOrEqual(2);
  });

  test("a widened item stretches its grains with it", async () => {
    const middle = { type: "area", box: box(500, 500, 0, 0) };
    const still = {
      source: middle,
      speedPermille: 0,
      softnessPermille: 1_000,
      sizePermille: [150, 150],
    };
    const wide = await one([item([stream(still)], {}, { scaleXPermille: 2_000 })]);
    const plain = await one([item([stream(still)])]);
    expect(inked(wide) / inked(plain)).toBeCloseTo(2, 1);
  });
});

describe.if(process.platform === "win32")("the software card", () => {
  let on: Card;
  beforeAll(async () => {
    resetCard();
    on = await openCard({ log: () => {}, adapter: "Microsoft" });
    if (on.name !== "microsoft-basic-render-driver") throw new Error(`Got ${on.name}.`);
  }, 30_000);
  beforeEach(() => on.release());
  afterAll(() => resetCard());

  const TURN = { rotationXMilliDegrees: 8_000, rotationYMilliDegrees: 35_000 };
  const glow = { strengthPermille: 1_000, reachPermille: 60 };
  const backdrop = { ...item([rect("#224466", FULL)]), id: id(50) };
  const softly = (items: Item[]) =>
    items.map(
      (i) => leaderAttacher(items, { focusPermille: 0, blurPermille: 25 })(i) as OverlayItem,
    );
  const cases: [string, OverlayItem[], Options?][] = [
    ["soft dots", [item([stream()])]],
    ["hard-edged dots", [item([stream({ softnessPermille: 0 })])]],
    ["tiny dots", [item([stream({ sizePermille: [6, 2] })])]],
    ["dots without a streak", [item([stream()])], { blur: NO_MOTION_BLUR }],
    ["leaves", [item([leaves()])]],
    ["leaves, no streak", [item([leaves()])], { blur: NO_MOTION_BLUR }],
    ["a form in flight", [backdrop, item([form()], flight)]],
    ["a form about to land", [backdrop, item([form()], flight)], { start: 22, size: [960, 540] }],
    ["a form in the layer's colours", [item([form({ from: rect("#ff5a36") })], flight)]],
    ["between other layers", [backdrop, item([rect("#ff5a36"), stream(), leaves(), word])]],
    [
      "sliding, turning, uneven and mirrored",
      [
        item(
          [leaves()],
          { keyframes: slide },
          { scaleXPermille: 1_600, scaleYPermille: -700, rotationMilliDegrees: 25_000 },
        ),
      ],
    ],
    ["fading", [backdrop, item([word, stream()], {}, { opacityPermille: 400 })]],
    ["a fading form", [backdrop, item([form()], flight, { opacityPermille: 400 })]],
    ["behind a mask", [item([stream()], { mask: OVAL })]],
    ["glowing", [item([stream({ glow })])]],
    ["a glowing form", [item([form({ glow })], flight)]],
    ["on a tilted item", [backdrop, item([rect("#ff5a36"), leaves(), word], {}, TURN)]],
    [
      "a tilted, sliding form",
      [backdrop, item([form()], { keyframes: [...slide, ...flight.keyframes] }, TURN)],
    ],
    ["beside a moving layer", [item([rect("#ff5a36"), stream()], { keyframes: slide })]],
    ["dots round a path", [item([around()])]],
    ["hard leaves round a path", [item([around({ shape: "leaf", softnessPermille: 0 })])]],
    ["a path's near copy, glowing", [item([around({ show: "near", glow })])]],
    ["a path behind a mask", [item([around()], { mask: OVAL })]],
    [
      "a path on a tilted item",
      [
        backdrop,
        item(
          [around({ shape: "leaf", show: "far" }), word, around({ shape: "leaf", show: "near" })],
          {},
          TURN,
        ),
      ],
    ],
    ["a form round a path", [backdrop, item([swept()], flight)]],
    ["a form thinning out", [backdrop, item([swept()], flight)], { start: 21, size: [960, 540] }],
    ["a form's near copy, glowing", [item([swept({ show: "near", glow })], flight)]],
    ["a glowing form thinning out", [item([swept({ glow })], flight)], { start: 21 }],
    ["a form on a path behind a mask", [item([swept()], { ...flight, mask: OVAL })]],
    ["a fading form on a path", [backdrop, item([swept()], flight, { opacityPermille: 400 })]],
    [
      "a fading form thinning out",
      [backdrop, item([swept()], flight, { opacityPermille: 400 })],
      { start: 21 },
    ],
    [
      "a form on a path on a tilted item",
      [
        backdrop,
        item([swept({ show: "far" }), rect("#ff5a36"), swept({ show: "near" })], flight, TURN),
      ],
    ],
    [
      "a form on a path out of focus",
      softly([
        { ...backdrop, depthPermille: 0 },
        item([swept()], { ...flight, depthPermille: -300 }),
      ]),
    ],
    [
      "a path out of focus",
      softly([{ ...backdrop, depthPermille: 0 }, item([around()], { depthPermille: -300 })]),
    ],
    [
      "out of focus",
      softly([
        { ...backdrop, depthPermille: 0 },
        item([rect("#ff5a36"), stream()], { depthPermille: -300 }),
      ]),
    ],
  ];
  test.each(cases)("%s is as the processor paints it", async (_name, items, options = {}) => {
    const mine = await one(items, { ...options, on });
    const theirs = await one(items, options);
    expect(inked(theirs)).toBeGreaterThan(100);
    expect(apart(mine, theirs)).toBeLessThanOrEqual(0.5);
  });

  test("the same frame twice, and asked for on its own, is the same bytes", async () => {
    const it = [backdrop, item([leaves(), form()], flight)];
    const run = await draw(it, { on, start: 12, end: 18 });
    const again = await draw(it, { on, start: 15 });
    expect(same(run.frames[3]!, again.frames[0]!)).toBe(true);
  });
});
