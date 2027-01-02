// The light of glowing layers as FFmpeg gets it: colour, falloff, what hides it, and edges.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_STYLE_PRESET,
  glowSizes,
  leaderAttacher,
  type MotionBlur,
  NO_MOTION_BLUR,
  type OverlayItem,
} from "@ummea/core";
import { type Card, openCard, resetCard } from "./gpu";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { AUTO_BLUR, BLURS, id, IDENTITY, t } from "./render-graphics-fuzz";

type Item = Extract<OverlayItem, { kind: "graphics" }>;
type Layer = Item["layers"][number];
const [W, H] = [320, 180];
const glow = { strengthPermille: 1_000, reachPermille: 250 };
// Centre and size in thousandths of the frame.
const rect = (x: number, y: number, w: number, h: number, extra: object = {}): Layer => ({
  kind: "rect",
  box: { xPermille: x - w / 2, yPermille: y - h / 2, widthPermille: w, heightPermille: h },
  color: "#3399ff",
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
const keys = (property: string, from: number, to: number) => [
  { property, frame: 0, value: from, easing: "linear" },
  { property, frame: 8, value: to },
];

type Options = {
  start?: number;
  end?: number;
  blur?: MotionBlur;
  width?: number;
  height?: number;
  card?: Card | null;
  everyMoment?: boolean;
};
async function framesOf(
  items: readonly OverlayItem[],
  {
    start = 0,
    end = start + 1,
    blur = NO_MOTION_BLUR,
    width = W,
    height = H,
    card = null,
    everyMoment = false,
  }: Options = {},
) {
  const source = graphicsFrames({
    items,
    startFrame: start,
    endFrame: end,
    width,
    height,
    blur,
    style: DEFAULT_STYLE_PRESET,
    fps: 30,
    light: true,
    card,
    everyMoment,
  });
  const out: { drawn: Uint8Array; light: Uint8Array }[] = [];
  const size = width * height * 4;
  for await (const px of source.frames) {
    expect(px.length).toBe(2 * size);
    out.push({ drawn: px.slice(0, size), light: px.slice(size) });
  }
  return out;
}
const light = async (items: readonly OverlayItem[], options?: Options) =>
  (await framesOf(items, options)).map((f) => f.light);
// The mean colour of the few pixels around a place, so the fine noise doesn't count.
const at = (px: Uint8Array, x: number, y: number, width = W) =>
  [0, 1, 2].map((k) => {
    let sum = 0;
    for (const dy of [-1, 0, 1])
      for (const dx of [-1, 0, 1]) sum += px[((y + dy) * width + x + dx) * 4 + k]!;
    return sum / 9;
  }) as [number, number, number];
const sum = (c: readonly number[]) => c.reduce((a, b) => a + b, 0);
const total = (px: Uint8Array) => {
  let all = 0;
  for (let i = 0; i < px.length; i += 4) all += px[i]! + px[i + 1]! + px[i + 2]!;
  return all;
};

beforeAll(() => registerFonts(() => {}));

test("a ring's light is blue beside its blue and red beside its red", async () => {
  // The outline starts at the top, with the first colour; the second is half the way round.
  const ring: Layer = {
    kind: "shape",
    geometry: { type: "ellipse", centre: [500, 500], rx: 250, ry: 250 },
    stroke: "#ffffff",
    strokeWidthPermille: 25,
    strokeColors: ["#0000ff", "#ff0000"],
    glow,
  };
  const [px] = await light([item(1, [ring])]);
  const places = [0, 45, 90, 135, 180, 225, 270, 315].map((deg) => {
    const [cos, sin] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const on = (r: number) => at(px!, Math.round(W / 2 + r * cos), Math.round(H / 2 + r * sin));
    return { deg, outside: on(56), inside: on(34) };
  });
  const blueness = ([r, , b]: readonly number[]) => (b! - r!) / (b! + r!);
  for (const { deg, outside, inside } of places)
    for (const colour of [outside, inside]) {
      expect(colour[1]).toBeLessThan(2);
      expect(sum(colour)).toBeGreaterThan(40);
      if (deg === 270) expect(blueness(colour)).toBeGreaterThan(0.8);
      if (deg === 90) expect(blueness(colour)).toBeLessThan(-0.8);
      if (deg === 0 || deg === 180) expect(Math.abs(blueness(colour))).toBeLessThan(0.15);
    }
});

test("a line's light fades with its end", async () => {
  const line = (extra: object): Layer => ({
    kind: "shape",
    geometry: {
      type: "line",
      points: [
        [150, 500],
        [850, 500],
      ],
    },
    stroke: "#ffffff",
    strokeWidthPermille: 30,
    glow: { ...glow, reachPermille: 100 },
    ...extra,
  });
  const beside = async (extra: object) => {
    const [px] = await light([item(1, [line(extra)])]);
    return [60, 160, 260].map((x) => sum(at(px!, x, H / 2 + 8)));
  };
  const blunt = await beside({});
  const faded = await beside({ strokeFade: { startPermille: 400 } });
  expect(faded[0]).toBeLessThan(0.3 * faded[1]!);
  expect(blunt[0]).toBeGreaterThan(0.8 * blunt[1]!);
  expect(Math.abs(faded[2]! / blunt[2]! - 1)).toBeLessThan(0.05);
});

test("light is brightest at the edge, falls smoothly with distance and ends in nothing at the reach", async () => {
  const [width, height] = [960, 540];
  const reach = (glow.reachPermille * height) / 1_000;
  const bar = item(1, [rect(500, 500, 10, 3_000, { glow, color: "#ffffff" })]);
  const [px] = await light([bar], { width, height });
  // Down the whole column, so the noise and the levels average out.
  const along = Array.from({ length: Math.ceil(reach) + 12 }, (_, d) => {
    let all = 0;
    for (let y = 0; y < height; y++) all += px![(y * width + 486 + d) * 4]!;
    return all / height;
  });
  expect(along[0]).toBeGreaterThan(100);
  const steps = along.slice(1).map((v, n) => along[n]! - v);
  // Never brighter further out, and no step stands out from those beside it.
  for (const step of steps) expect(step).toBeGreaterThan(-0.35);
  steps.slice(1, -1).forEach((step, n) => {
    const beside = (steps[n]! + steps[n + 2]!) / 2;
    expect(Math.abs(step - beside)).toBeLessThan(0.15 * beside + 0.6);
  });
  expect(along[Math.round(reach / 2)]).toBeGreaterThan(8);
  expect(along[Math.round(reach * 0.9)]).toBeLessThan(8);
  // One level on a few pixels in a thousand, at most.
  expect(along.at(-1)).toBeLessThan(0.02);
});

test("hot is off unless set, then whitens the middle and leaves the light around it", async () => {
  const bar = (extra: object) => [
    item(1, [rect(500, 500, 60, 600, { glow: { ...glow, ...extra } })]),
  ];
  const [off] = await light(bar({}));
  const [on] = await light(bar({ hotPermille: 1_000 }));
  expect(at(off!, W / 2, H / 2)).toEqual([0, 0, 0]);
  const middle = at(on!, W / 2, H / 2);
  expect(Math.min(...middle)).toBeGreaterThan(200);
  expect(Math.max(...middle) - Math.min(...middle)).toBeLessThan(3);
  const beside = (px: Uint8Array) => at(px, W / 2 + 20, H / 2);
  expect(beside(on!)).toEqual(beside(off!));
});

test("what is in front hides the light, and what is behind takes it", async () => {
  const lamp = rect(400, 500, 60, 300, { glow });
  const card = rect(510, 500, 100, 900, { color: "#202020" });
  const [x, y] = [Math.round(0.48 * W), H / 2];
  const lit = async (items: Item[]) => sum(at((await light(items))[0]!, x, y));
  const open = await lit([item(1, [lamp])]);
  expect(open).toBeGreaterThan(30);
  expect(await lit([item(2, [card]), item(1, [lamp])])).toBe(open);
  expect(await lit([item(1, [card, lamp])])).toBe(open);
  expect(await lit([item(1, [lamp]), item(2, [card])])).toBe(0);
  expect(await lit([item(1, [lamp, card])])).toBe(0);
  const half = await lit([item(1, [lamp]), item(2, [card], { opacityPermille: 500 })]);
  expect(half).toBeGreaterThan(0.4 * open);
  expect(half).toBeLessThan(0.95 * open);
});

const near = { strengthPermille: 1_000, reachPermille: 150 };
const small = rect(500, 500, 150, 300, { glow: near });
const TURN = { rotationXMilliDegrees: 8_000, rotationYMilliDegrees: 45_000 };
const blur = BLURS[1]![1];
const camera = {
  focusPermille: 0,
  blurPermille: 20,
  keyframes: [
    { property: "xPermille" as const, frame: 0, value: -60 },
    { property: "xPermille" as const, frame: 8, value: 60 },
  ],
};
const filmed = (one: Item) => leaderAttacher([one], camera)(one) as OverlayItem;
const CASES: [string, OverlayItem, MotionBlur][] = [
  ["flat", item(1, [small]), NO_MOTION_BLUR],
  ["tilted", item(1, [small], TURN), NO_MOTION_BLUR],
  ["motion-blurred", item(1, [small], {}, { keyframes: keys("positionXPermille", -40, 40) }), blur],
  [
    "tilted and motion-blurred",
    item(1, [small], {}, { keyframes: keys("rotationYMilliDegrees", -40_000, 40_000) }),
    blur,
  ],
  [
    "under a moving camera with focus blur",
    filmed(item(1, [small], TURN, { depthPermille: 300 })),
    blur,
  ],
];

describe("never cut off", () => {
  test("a layer just outside the frame lights the inside", async () => {
    const [px] = await light([item(1, [rect(-30, 500, 40, 600, { glow })])]);
    expect(sum(at(px!, 3, H / 2))).toBeGreaterThan(30);
  });

  // Row by row the light may only fade outwards, and must fade to nothing, not stop.
  const softEnds = (px: Uint8Array) => {
    for (let i = 0; i < W; i++)
      for (const y of [1, H - 2])
        expect(sum(at(px, Math.max(1, Math.min(W - 2, i)), y))).toBeLessThan(6);
    const mid = Array.from({ length: W / 2 - 1 }, (_, x) => sum(at(px, x + 1, H / 2)));
    mid.slice(1).forEach((v, x) => expect(v - mid[x]!).toBeLessThan(60));
    expect(Math.max(...mid)).toBeGreaterThan(30);
  };
  for (const [name, one, shutter] of CASES)
    test(name, async () => softEnds((await light([one], { start: 4, blur: shutter }))[0]!));
});

test("strength can be keyed: light swells, and at 0 there is none", async () => {
  const frames = await light(
    [
      item(
        1,
        [rect(500, 500, 100, 200, { glow })],
        {},
        { keyframes: keys("glowPermille", 0, 2_000) },
      ),
    ],
    { end: 9 },
  );
  const totals = frames.map(total);
  expect(totals[0]).toBe(0);
  totals.slice(1).forEach((v, n) => expect(v).toBeGreaterThan(totals[n]!));
});

test("a draft and its export glow alike, in strength and in reach", async () => {
  const layers = [
    rect(300, 400, 40, 300, { glow, rotationMilliDegrees: 20_000 }),
    rect(700, 600, 200, 200, { glow: { ...glow, reachPermille: 60 }, color: "#ff8800" }),
  ];
  const [small] = await framesOf([item(1, layers)], { width: 960, height: 540 });
  const { drawn, light: draft } = small!;
  const [whole] = await light([item(1, layers)], { width: 1_920, height: 1_080 });
  for (let y = 4; y < 536; y += 9)
    for (let x = 4; x < 956; x += 9) {
      const a = at(draft, x, y, 960);
      const four = [-1, 2].flatMap((dy) =>
        [-1, 2].map((dx) => at(whole!, 2 * x + dx, 2 * y + dy, 1_920)),
      );
      const b = a.map((_, k) => sum(four.map((c) => c[k]!)) / 4);
      const apart = Math.max(...a.map((v, k) => Math.abs(v - b[k]!)));
      // The export's sharper edge hides a little more or less than the draft's.
      const solid = [-1, 0, 1].flatMap((dy) =>
        [-1, 0, 1].map((dx) => drawn[((y + dy) * 960 + x + dx) * 4 + 3]!),
      );
      const onEdge = solid.some((v) => v !== solid[0]);
      expect(apart).toBeLessThan(onEdge ? 12 : 3);
    }
});

describe("light drawn at fewer blur moments than the picture", () => {
  const [width, height] = [640, 360];
  const reach = (near.reachPermille * height) / 1_000;
  // The furthest a layer may go in the whole shutter for its light to be drawn 4 times, not 8.
  const furthest = (4 * glowSizes(reach).radius) / 2;
  const thin = rect(500, 500, 4, 500, { glow: near, color: "#ffffff" });
  // Slides that many pixels while the shutter is open.
  const sliding = (px: number, layer = thin, from = 0) => {
    const perFrame = (px / blur.shutter / width) * 1_000;
    return item(
      1,
      [layer],
      {},
      { keyframes: keys("positionXPermille", from, from + 8 * perFrame) },
    );
  };
  const both = async (one: OverlayItem, options: Options = {}) => {
    const shared = { start: 2, blur, width, height, ...options };
    return [
      (await light([one], shared))[0]!,
      (await light([one], { ...shared, everyMoment: true }))[0]!,
    ] as const;
  };
  const furthestApart = (a: Uint8Array, b: Uint8Array) => {
    let most = 0;
    for (let y = 1; y < height - 1; y += 7)
      for (let x = 1; x < width - 1; x++) {
        const [one, other] = [at(a, x, y, width), at(b, x, y, width)];
        most = Math.max(most, ...one.map((v, k) => Math.abs(v - other[k]!)));
      }
    return most;
  };
  // Above and below the bar's rows the light only rises, then falls: separate copies would each be a rise.
  const bumps = (px: Uint8Array) => {
    const row = Array.from({ length: width }, (_, x) => {
      let all = 0;
      for (let y = 120; y < 240; y++) all += px[(y * width + x) * 4]!;
      return all / 120;
    });
    let [rises, low] = [0, 0];
    for (let x = 1, rising = false, high = 0; x < width; x++) {
      const v = row[x]!;
      if (rising) {
        high = Math.max(high, v);
        if (v < high - 1) [rising, low] = [false, v];
      } else {
        low = Math.min(low, v);
        if (v > low + 1) [rising, high, rises] = [true, v, rises + 1];
      }
    }
    return rises;
  };

  for (const share of [0.1, 0.99])
    test(`a thin bar at ${share} of the most speed for that: no separate copies`, async () => {
      const [mine, all] = await both(sliding(share * furthest));
      expect(Buffer.compare(mine, all)).not.toBe(0);
      expect(furthestApart(mine, all)).toBeLessThanOrEqual(2);
      expect(bumps(mine)).toBe(bumps(all));
    });

  test("any faster and every moment is drawn", async () => {
    const [mine, all] = await both(sliding(1.01 * furthest));
    expect(Buffer.compare(mine, all)).toBe(0);
    expect(bumps(mine)).toBe(bumps((await both(sliding(0)))[1]));
  });

  const cases: [string, OverlayItem][] = [
    [
      "a turning card",
      item(1, [small], {}, { keyframes: keys("rotationYMilliDegrees", -20_000, 20_000) }),
    ],
    ["a layer crossing the frame's edge", sliding(6, thin, -505)],
  ];
  for (const [name, one] of cases)
    test(name, async () => {
      const [mine, all] = await both(one);
      expect(total(all)).toBeGreaterThan(10_000);
      expect(Buffer.compare(mine, all)).not.toBe(0);
      expect(furthestApart(mine, all)).toBeLessThanOrEqual(2);
    });
});

test("a slow glow beside a fast item is lit as it is alone", async () => {
  const slow = item(2, [small], {}, { keyframes: keys("positionXPermille", -20, 20) });
  const fast = item(
    1,
    [rect(500, 900, 20, 100)],
    {},
    { keyframes: keys("positionXPermille", -800, 800) },
  );
  const lit = async (items: Item[], blurred: MotionBlur) =>
    (await light(items, { start: 4, blur: blurred }))[0]!;
  const alone = await lit([slow], blur);
  expect(total(alone)).toBeGreaterThan(10_000);
  expect(Buffer.compare(await lit([slow], AUTO_BLUR), alone)).toBe(0);
  expect(Buffer.compare(await lit([fast, slow], AUTO_BLUR), alone)).toBe(0);
});

test("the same frame twice gives the same bytes, and a frame without light is black", async () => {
  const items = [
    item(1, [rect(500, 500, 100, 200, { glow })], {}, { range: { in: t(0), out: t(2) } }),
  ];
  const [first, , gone] = await light(items, { end: 3 });
  expect(Buffer.compare(first!, (await light(items))[0]!)).toBe(0);
  expect(total(gone!)).toBe(0);
  expect(gone!.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
});

// Windows' software card; elsewhere there is no card to test.
describe.if(process.platform === "win32")("on the software card", () => {
  let card: Card;
  beforeAll(async () => {
    resetCard();
    card = await openCard({ log: () => {}, adapter: "Microsoft" });
  }, 30_000);
  beforeEach(() => card.release());
  afterAll(() => resetCard());

  const lamp = { strengthPermille: 1_500, reachPermille: 200, hotPermille: 700 };
  const words: Layer = {
    kind: "text",
    box: { xPermille: 100, yPermille: 300, widthPermille: 800, heightPermille: 300 },
    text: "Bright words",
    color: "#ffcc33",
    fontSizePermille: 200,
    glow: lamp,
  };
  const more: typeof CASES = [
    [
      "hot, half hidden and see-through",
      item(1, [rect(400, 500, 200, 300, { glow: lamp }), rect(520, 500, 100, 900)], {
        opacityPermille: 600,
      }),
      NO_MOTION_BLUR,
    ],
    [
      "fast, with automatic blur",
      item(1, [small], {}, { keyframes: keys("positionXPermille", -700, 700) }),
      AUTO_BLUR,
    ],
    ["words, swelling", item(1, [words], {}, { keyframes: keys("glowPermille", 0, 2_000) }), blur],
    ["past the frame's edge", item(1, [rect(-30, 500, 40, 600, { glow })]), NO_MOTION_BLUR],
    [
      "masked and tilted",
      item(1, [small], TURN, {
        mask: { type: "ellipse", centre: [500, 500], rx: 60, ry: 120 },
      }),
      NO_MOTION_BLUR,
    ],
  ];
  // The two draw a tilted edge a little differently, so there a few pixels may be further apart.
  more.push([
    "one of many layers, tilted",
    item(
      1,
      [
        rect(400, 500, 200, 500, { color: "#223344" }),
        { ...small, rotationMilliDegrees: 20_000 } as Layer,
        rect(560, 400, 80, 200, { color: "#ff8800" }),
      ],
      TURN,
      { keyframes: keys("positionXPermille", -40, 40) },
    ),
    blur,
  ]);
  for (const [name, one, shutter] of [...CASES, ...more])
    test(`as on the canvas: ${name}`, async () => {
      const options = { start: 4, blur: shutter };
      const [mine, today] = [
        (await light([one], { ...options, card }))[0]!,
        (await light([one], options))[0]!,
      ];
      expect(total(today)).toBeGreaterThan(10_000);
      expect(Math.abs(total(mine) / total(today) - 1)).toBeLessThan(0.002);
      const apart = mine.map((v, i) => Math.abs(v - today[i]!));
      expect(apart.filter((v) => v > 3).length / apart.length).toBeLessThan(0.0001);
    });

  test("a run of frames gives the same bytes twice, and black once the light has gone", async () => {
    const items = [
      item(1, [small], {}, { keyframes: keys("rotationYMilliDegrees", -40_000, 40_000) }),
      item(2, [rect(300, 300, 100, 100, { glow: lamp })], {}, { range: { in: t(0), out: t(2) } }),
    ];
    const options = { end: 5, blur, card };
    const first = await light(items, options);
    await card.release();
    const second = await light(items, options);
    first.forEach((px, n) => expect(Buffer.compare(px, second[n]!)).toBe(0));
    const [, , gone] = await light([items[1]!], { end: 3, card });
    expect(total(gone!)).toBe(0);
  });
});
