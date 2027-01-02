// Items on a drum: the processor's drawing by itself, then the card's against it.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_STYLE_PRESET,
  hasGlow,
  leaderAttacher,
  type MotionBlur,
  NO_MOTION_BLUR,
  type OverlayItem,
} from "@ummea/core";
import { type Card, openCard, resetCard } from "./gpu";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { cardTilts } from "./render-graphics-card";
import { id, IDENTITY, t } from "./render-graphics-fuzz";

type Item = Extract<OverlayItem, { kind: "graphics" }>;
type Layer = Item["layers"][number];
type Camera = NonNullable<Parameters<typeof leaderAttacher>[1]>;
const [W, H] = [240, 136];
const box = (x: number, y: number, width: number, height: number) => ({
  xPermille: x,
  yPermille: y,
  widthPermille: width,
  heightPermille: height,
});
const WIDE = box(150, 250, 700, 500);
const rect = (color: string, at = WIDE, extra: object = {}): Layer => ({
  kind: "rect",
  box: at,
  color,
  ...extra,
});
const text = (words: string, at = WIDE, extra: object = {}): Layer => ({
  kind: "text",
  box: at,
  text: words,
  color: "#ffffff",
  fontSizePermille: 130,
  ...extra,
});
const ring = (extra: object = {}): Layer => ({
  kind: "shape",
  geometry: { type: "ellipse", centre: [500, 500], rx: 200, ry: 160 },
  stroke: "#36c5ff",
  strokeWidthPermille: 20,
  ...extra,
});
const zigzag = (extra: object = {}): Layer => ({
  kind: "shape",
  geometry: {
    type: "line",
    points: [
      [150, 300],
      [500, 700],
      [850, 300],
    ],
  },
  stroke: "#ffd400",
  strokeWidthPermille: 20,
  ...extra,
});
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
const TURN = { rotationXMilliDegrees: 8_000, rotationYMilliDegrees: 25_000 };
const shadow = { color: "#000000cc", blurPermille: 30, offsetXPermille: 10, offsetYPermille: 20 };
const mask = { type: "ellipse", centre: [500, 500], rx: 300, ry: 200 };
const on = (n: number, upright = false) => ({
  follow: { itemId: id(n), ...(upright && { upright }) },
});
const backdrop = item(50, [rect("#224466", box(0, 0, 1_000, 1_000))]);
const AVERAGE: MotionBlur = { samples: 4, shutter: 0.5, start: "centred" };
const camera: Camera = {
  rotationYMilliDegrees: 10_000,
  blurPermille: 25,
  focusPermille: 300,
  keyframes: [
    { property: "xPermille", frame: 0, value: -80, easing: "linear" },
    { property: "xPermille", frame: 8, value: 80 },
  ],
};

type Options = {
  start?: number;
  end?: number;
  blur?: MotionBlur;
  reference?: boolean;
  camera?: Camera;
  card?: Card | null;
  width?: number;
  height?: number;
};
async function draw(items: readonly Item[], options: Options = {}) {
  const { start = 0, end = 1, blur = NO_MOTION_BLUR, card = null } = options;
  const { width = W, height = H } = options;
  const source = graphicsFrames({
    items: items.map(leaderAttacher(items, options.camera)),
    startFrame: start,
    endFrame: end,
    width,
    height,
    blur,
    style: DEFAULT_STYLE_PRESET,
    fps: 30,
    reference: options.reference ?? false,
    light: items.some(hasGlow),
    card,
  });
  return Array.fromAsync(source.frames, (px) => px.slice());
}
const expectSame = (a: readonly Uint8Array[], b: readonly Uint8Array[]) => {
  expect(a).toHaveLength(b.length);
  a.forEach((px, n) => {
    if (Buffer.compare(px, b[n]!) !== 0) throw new Error(`frame ${n} differs`);
  });
};
const solidAt = (px: Uint8Array, x: number, y: number) =>
  px[(Math.round((y * H) / 1_000) * W + Math.round((x * W) / 1_000)) * 4 + 3]!;
// Percent of pixels over 8 of 255 apart, as seen over mid grey.
function apart(a: Uint8Array, b: Uint8Array): number {
  const seen = (px: Uint8Array, i: number) => 128 + ((px[i]! - 128) * px[i | 3]!) / 255;
  let over = 0;
  for (let i = 0; i < a.length; i += 4)
    if ([0, 1, 2].some((k) => Math.abs(seen(a, i + k) - seen(b, i + k)) > 8)) over++;
  return (400 * over) / a.length;
}
// The rule in docs/research/gpu.md.
const TOLERANCE = 0.5;

const slide = { keyframes: keys("positionXPermille", -250, 250) };
const SCENES: [string, Item[], Options?][] = [
  [
    "a card with words and a shadow, outside",
    [
      backdrop,
      item(1, [rect("#883322", WIDE, { shadow }), text("Round it")], {}, { bendPermille: 700 }),
    ],
  ],
  [
    "the same inside, tilted",
    [
      backdrop,
      item(1, [rect("#883322", WIDE, { shadow }), text("Round it")], TURN, { bendPermille: -700 }),
    ],
  ],
  [
    "a picture squeezed at a small drum's edge",
    [item(1, [rect("#ffffff"), ring(), zigzag()], TURN, { bendPermille: 250 })],
  ],
  [
    "followers sliding, one upright, one see-through",
    [
      item(1, [], TURN, { bendPermille: 800 }),
      item(2, [rect("#36c5ff"), text("Slide")], { opacityPermille: 600 }, { ...on(1), ...slide }),
      item(3, [rect("#ffd400", box(450, 100, 100, 200))], { positionXPermille: 200 }, on(1, true)),
    ],
    { start: 2, end: 4 },
  ],
  [
    "copies that start apart on a turning drum",
    [
      item(
        1,
        [rect("#36c5ff", box(50, 300, 150, 400))],
        {},
        {
          bendPermille: 800,
          repeat: { count: 5, step: [180, 0], delayFrames: 2 },
          keyframes: [
            ...keys("rotationYMilliDegrees", -20_000, 20_000),
            ...keys("opacityPermille", 0, 1_000),
          ],
        },
      ),
    ],
    { start: 4, end: 7 },
  ],
  [
    "lines drawn on and a shape that morphs",
    [
      item(
        1,
        [
          zigzag({ strokeFixed: true }),
          ring({ morphTo: { type: "regularPolygon", centre: [500, 500], sides: 3, radius: 350 } }),
        ],
        {},
        {
          bendPermille: -900,
          drawStaggerPermille: 500,
          keyframes: [...keys("drawPermille", 0, 1_000), ...keys("morphPermille", 0, 1_000)],
        },
      ),
    ],
    { start: 2, end: 5 },
  ],
  [
    "a mask that grows",
    [
      backdrop,
      item(
        1,
        [rect("#883322"), text("Masked")],
        {},
        { bendPermille: 600, mask, keyframes: keys("maskScalePermille", 0, 1_500) },
      ),
    ],
    { start: 0, end: 4 },
  ],
  [
    "a mask turned inside out, and one held still",
    [
      item(1, [rect("#883322")], {}, { bendPermille: 600, mask, maskInvert: true }),
      item(
        2,
        [rect("#ffd40088"), ring()],
        {},
        { bendPermille: -600, mask, maskStill: true, ...slide },
      ),
    ],
    { start: 2, end: 4 },
  ],
  [
    "motion blur",
    [
      backdrop,
      item(1, [], {}, { bendPermille: 700 }),
      item(
        2,
        [rect("#ffffff"), text("Fast", WIDE, { color: "#101418" })],
        {},
        { ...on(1), ...slide },
      ),
    ],
    { start: 2, end: 4, blur: AVERAGE },
  ],
  [
    "the camera moving, with its focus",
    [
      item(1, [rect("#883322"), text("Near")], {}, { bendPermille: 900, depthPermille: -100 }),
      item(
        2,
        [rect("#336699", box(0, 100, 1_000, 200))],
        {},
        { depthPermille: 400, bendPermille: -900 },
      ),
    ],
    { start: 2, end: 4, camera },
  ],
  [
    "a turned row with a sharp middle and soft sides",
    [
      item(1, [], TURN, { bendPermille: 700, depthPermille: 0 }),
      ...[-300, 0, 300].map((x, n) =>
        item(
          2 + n,
          [rect("#883322", box(370, 250, 260, 500)), text("Soft", box(370, 400, 260, 200))],
          { positionXPermille: x },
          on(1),
        ),
      ),
    ],
    { camera: { blurPermille: 150 } },
  ],
  [
    "the inside sliding past as the focus moves",
    [
      item(1, [], {}, { bendPermille: -900, depthPermille: 0 }),
      item(
        2,
        [rect("#336699", box(-200, 200, 1_400, 600)), text("Inside", box(100, 350, 800, 300))],
        {},
        { ...on(1), ...slide },
      ),
    ],
    {
      start: 2,
      end: 4,
      blur: { ...AVERAGE, samples: 2 },
      camera: {
        blurPermille: 120,
        keyframes: [
          { property: "focusPermille", frame: 0, value: -300, easing: "linear" },
          { property: "focusPermille", frame: 8, value: 200 },
        ],
      },
    },
  ],
  [
    "glow",
    [
      backdrop,
      item(
        1,
        [text("Glow", WIDE, { glow: { strengthPermille: 1_000, reachPermille: 150 } }), ring()],
        {},
        { bendPermille: 700, ...slide },
      ),
    ],
    { start: 2, end: 4, blur: AVERAGE },
  ],
];

beforeAll(() => registerFonts(() => {}));

describe("on the processor", () => {
  for (const [name, items, options] of SCENES)
    test(`${name}: fast frames equal reference frames, and a middle one drawn first is the same`, async () => {
      const whole = await draw(items, options);
      expect(whole.some((px) => px.some((v) => v !== 0))).toBe(true);
      expectSame(whole, await draw(items, { ...options, reference: true }));
      const { start = 0, end = 1 } = options ?? {};
      if (end - start > 1)
        expectSame([whole.at(-1)!], await draw(items, { ...options, start: end - 1, end }));
    });

  test("every part that moves changes the frame", async () => {
    for (const [name, items, options] of SCENES) {
      if (!options?.end) continue;
      const [first, second] = await draw(items, { ...options, blur: NO_MOTION_BLUR });
      if (Buffer.compare(first!, second!) === 0) throw new Error(`${name} froze`);
    }
  });

  test("a half-clear sheet stays even all over, with no ghost of the far side", async () => {
    for (const bendPermille of [300, -300, 60_000]) {
      const sheet = item(1, [rect("#ffffff80", box(-500, 300, 2_000, 400))], TURN, {
        bendPermille,
      });
      const [px] = await draw([sheet]);
      const counts = new Map<number, number>();
      for (let i = 3; i < px!.length; i += 4) counts.set(px![i]!, (counts.get(px![i]!) ?? 0) + 1);
      counts.delete(0);
      const [most] = [...counts].sort((a, b) => b[1] - a[1]);
      expect(most![0]).toBe(128);
      expect(Math.max(...counts.keys())).toBeLessThanOrEqual(129);
    }
  });

  test("too slight a bend to see looks like today's tilt", async () => {
    const layers = [rect("#883322"), text("Nearly flat")];
    const size = { width: 960, height: 540 };
    const [small] = await draw([backdrop, item(1, layers, TURN)]);
    const [large] = await draw([backdrop, item(1, layers, TURN)], size);
    for (const side of [1, -1]) {
      const bent = (bendPermille: number) => [
        backdrop,
        item(1, layers, TURN, { bendPermille: side * bendPermille }),
      ];
      const [flat] = await draw(bent(1e9));
      expect(apart(flat!, small!)).toBeLessThanOrEqual(TOLERANCE);
      // The widest drum allowed still curves a little, which shows at edges: too much of a small frame.
      const [widest] = await draw(bent(100_000), size);
      expect(apart(widest!, large!)).toBeLessThanOrEqual(TOLERANCE);
    }
  });

  test("a mask's straight edge and a drawn line curve with the item", async () => {
    const wide = { bendPermille: 400 };
    const half = {
      type: "polygon",
      points: [
        [0, 0],
        [1_000, 0],
        [1_000, 300],
        [0, 300],
      ],
    };
    const tall = box(250, 0, 500, 1_000);
    const tilt = { rotationXMilliDegrees: -40_000 };
    const edges = async (one: Item) => {
      const [px] = await draw([one]);
      const topAt = (x: number) => {
        for (let y = 999; y >= 0; y -= 2) if (solidAt(px!, x, y) > 128) return y;
        return -1;
      };
      return Math.abs(topAt(500) - topAt(360));
    };
    const line = (z = 0) =>
      zigzag({
        geometry: {
          type: "line",
          points: [
            [250, 500 + z],
            [750, 500 + z],
          ],
        },
      });
    expect(
      await edges(item(1, [rect("#ffffff", tall)], tilt, { ...wide, mask: half })),
    ).toBeGreaterThan(20);
    expect(await edges(item(1, [line()], tilt, wide))).toBeGreaterThan(20);
    expect(await edges(item(1, [line()], tilt))).toBeLessThan(8);
  });

  test("what slides past the drum's edge is hidden, not drawn through the front", async () => {
    const at = async (positionXPermille: number) => {
      const [px] = await draw([
        item(1, [], {}, { bendPermille: 300 }),
        item(2, [rect("#ffffff", box(450, 400, 100, 200))], { positionXPermille }, on(1)),
      ]);
      return px!.some((v) => v !== 0);
    };
    // Half the drum's round is 530 permille of the frame's width.
    expect([await at(0), await at(200), await at(530), await at(1_060)]).toEqual([
      true,
      true,
      false,
      true,
    ]);
  });

  test("the nearer of two drums covers the other, by their middles", async () => {
    const sheet = (n: number, color: string, depthPermille: number) =>
      item(n, [rect(color)], {}, { depthPermille, bendPermille: 900 });
    const items = [sheet(1, "#ff0000", 0), sheet(2, "#0000ff", 300)];
    const [px] = await draw(items, { camera: {} });
    const middle = ((H / 2) * W + W / 2) * 4;
    expect([...px!.subarray(middle, middle + 3)]).toEqual([255, 0, 0]);
  });
});

describe.if(process.platform === "win32")("on the software card, as on the processor", () => {
  let card: Card;
  // blurPermille 200 on a drum: what is shown of thin stripes, 1 for all of them.
  const size = { width: 480, height: 270 };
  const row = (px: Uint8Array, from: number, to: number) =>
    Array.from({ length: to - from }, (_, n) => px[(135 * size.width + from + n) * 4 + 3]!);
  const stripes = Array.from({ length: 40 }, (_, n) =>
    rect("#ffffff", box(100 + 20 * n, 200, 10, 600)),
  );
  const WAYS = ["processor", "card"] as const;
  const drawnBy = (way: (typeof WAYS)[number]) => (way === "card" ? card : null);

  test.each(WAYS)(
    "the focus leaves the middle sharp and both sides soft, or the other way round: %s",
    async (way) => {
      const shown = async (focusPermille: number) => {
        const camera = { blurPermille: 200, focusPermille };
        const wall = item(1, stripes, {}, { bendPermille: 1_200, depthPermille: 0 });
        const [px] = await draw([wall], { ...size, camera, card: drawnBy(way) });
        return [80, 220, 360].map((x) => {
          const here = row(px!, x, x + 40);
          return (Math.max(...here) - Math.min(...here)) / 255;
        });
      };
      const [left, middle, right] = await shown(0);
      expect(middle).toBeGreaterThan(0.9);
      expect(Math.max(left!, right!)).toBeLessThan(0.5);
      const [l, m, r] = await shown(210);
      expect(Math.min(l!, r!)).toBeGreaterThan(m! + 0.3);
    },
  );

  test.each(WAYS)("a solid sheet stays solid where its blurred copies meet: %s", async (way) => {
    for (const bendPermille of [900, -900]) {
      const sheet = item(
        1,
        [rect("#ff0000", box(-500, -500, 2_000, 2_000))],
        {},
        {
          bendPermille,
          depthPermille: 0,
        },
      );
      const [px] = await draw([sheet], {
        ...size,
        camera: { blurPermille: 200 },
        card: drawnBy(way),
      });
      // The outside's own edge is 62 pixels in.
      const from = bendPermille > 0 ? 90 : 0;
      expect(Math.min(...row(px!, from, 480 - from))).toBeGreaterThanOrEqual(252);
    }
  });
  beforeAll(async () => {
    resetCard();
    card = await openCard({ log: () => {}, adapter: "Microsoft" });
  }, 30_000);
  beforeEach(() => card.release());
  afterAll(() => resetCard());

  for (const [name, items, options] of SCENES)
    test(name, async () => {
      const attached = items.map(leaderAttacher(items, options?.camera));
      expect(attached.some(cardTilts)).toBe(true);
      const [mine, today] = [await draw(items, { ...options, card }), await draw(items, options)];
      const worst = Math.max(...mine.map((px, n) => apart(px, today[n]!)));
      expect(worst).toBeLessThanOrEqual(TOLERANCE);
    });
});
