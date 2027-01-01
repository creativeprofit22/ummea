import { describe, expect, test } from "bun:test";
import {
  type Affine,
  type Grain,
  grainCover,
  grainReach,
  partsOf,
  placeGrains,
} from "./grain-streak";

const PLAIN = { a: 1, b: 0, c: 0, d: 1 };
const grain = (over: Partial<Grain> = {}): Grain => ({
  x: 40,
  y: 30,
  dx: 34,
  dy: 12,
  r: 9,
  soft: 0.6,
  colour: [255, 255, 255],
  strength: 1,
  ...over,
});
const SIZE = { width: 120, height: 80 };
const eachPixel = (use: (x: number, y: number) => void) => {
  for (let y = 0; y < SIZE.height; y++) for (let x = 0; x < SIZE.width; x++) use(x + 0.5, y + 0.5);
};
const MOMENTS = 96;
// The grain standing still at each of many moments, averaged.
const averaged = (g: Grain, back: typeof PLAIN) => {
  const stills = Array.from({ length: MOMENTS }, (_, n) => {
    const s = (n + 0.5) / MOMENTS;
    const { turn, flat, ...rest } = g;
    return grainCover(
      {
        ...rest,
        x: g.x + g.dx * s,
        y: g.y + g.dy * s,
        dx: 0,
        dy: 0,
        ...(turn && flat
          ? { turn: [turn[0] + turn[1] * s, 0], flat: [flat[0] + flat[1] * s, 0] }
          : {}),
      },
      back,
    );
  });
  return (x: number, y: number) => stills.reduce((sum, at) => sum + at(x, y), 0) / MOMENTS;
};
// The furthest the streak is from those, of 255.
const furthest = (g: Grain, back: typeof PLAIN) => {
  const [streak, exact] = [grainCover(g, back), averaged(g, back)];
  let most = 0;
  eachPixel((x, y) => (most = Math.max(most, 255 * Math.abs(streak(x, y) - exact(x, y)))));
  return most;
};

describe("a streak against 96 moments averaged", () => {
  const squashed = { a: 1 / 1.4, b: 0.2, c: -0.1, d: 1 / 0.6 };
  test.each<[string, Grain, typeof PLAIN]>([
    ["a soft disc", grain(), PLAIN],
    ["a disc with a clean edge", grain({ soft: 0 }), PLAIN],
    ["the softest disc", grain({ soft: 1 }), PLAIN],
    ["a disc that barely moves", grain({ dx: 0.3, dy: 0.2 }), PLAIN],
    ["a small fast disc", grain({ r: 1.5, soft: 0.3, dx: 60, dy: 8 }), PLAIN],
    ["a disc in an unevenly scaled item", grain(), squashed],
    ["a mirrored disc", grain({ soft: 0.2 }), { ...PLAIN, a: -1 }],
    ["a leaf that turns", grain({ r: 16, turn: [0.4, 0.8], flat: [0.9, -0.3] }), PLAIN],
    [
      "a sharp leaf that turns the other way",
      grain({ r: 16, soft: 0, turn: [2, -0.7], flat: [0.4, 0.3] }),
      PLAIN,
    ],
    [
      "a leaf that turns on the spot",
      grain({ r: 16, dx: 0, dy: 0, turn: [0, 0.8], flat: [1, -0.2] }),
      PLAIN,
    ],
    ["a leaf that only slides", grain({ r: 16, turn: [1, 0], flat: [0.6, 0] }), PLAIN],
    [
      "a turning leaf in an unevenly scaled item",
      grain({ r: 14, turn: [1, 0.5], flat: [0.8, 0] }),
      squashed,
    ],
  ])("%s", (_name, g, back) => {
    expect(furthest(g, back)).toBeLessThanOrEqual(8);
  });

  test("nothing is left outside its reach", () => {
    for (const g of [
      grain(),
      grain({ soft: 1 }),
      grain({ r: 16, soft: 0, turn: [0.4, 0.8], flat: [0.3, 0] }),
      grain({ r: 6, soft: 0, turn: [0.4, 0], flat: [0.2, 0] }),
    ])
      for (const back of [PLAIN, squashed]) {
        const [cover, reach] = [grainCover(g, back), grainReach(g, back)];
        const long = Math.hypot(g.dx, g.dy);
        eachPixel((x, y) => {
          const along = Math.min(1, Math.max(0, ((x - g.x) * g.dx + (y - g.y) * g.dy) / long ** 2));
          const away = Math.hypot(x - g.x - g.dx * along, y - g.y - g.dy * along);
          if (away > reach) expect(cover(x, y)).toBe(0);
        });
      }
  });
});

describe("a grain", () => {
  const light = (g: Grain) => {
    let sum = 0;
    const cover = grainCover(g, PLAIN);
    eachPixel((x, y) => (sum += cover(x, y) * g.strength));
    return sum;
  };
  test("keeps its size however soft it is", () => {
    const disc = Math.PI * 81;
    for (const soft of [0, 0.5, 1]) {
      expect(light(grain({ soft }))).toBeGreaterThan(disc * 0.98);
      expect(light(grain({ soft }))).toBeLessThan(disc * 1.07);
    }
  });

  const place: Affine = { ...PLAIN, e: 0, f: 0 };
  const flown = {
    from: [10, 20] as const,
    to: [30, 20] as const,
    began: 0,
    ended: 1,
    r: 4,
    colour: [255, 0, 0, 255] as const,
    opacity: 1,
  };
  test("seen for part of the shutter is as much fainter", () => {
    const { grains } = placeGrains([{ ...flown, began: 0.5, ended: 0.75 }], place, place, 0)!;
    expect(grains[0]!.strength).toBeCloseTo(0.25, 9);
  });

  test("thinner than a pixel is fainter, not wider", () => {
    const at = (r: number) => {
      const { grains } = placeGrains([{ ...flown, r }], place, place, 0)!;
      return light({ ...grains[0]!, dx: 0, dy: 0, x: 40.5, y: 30.5 });
    };
    expect(at(0.25) / at(0.5)).toBeCloseTo(0.25, 6);
  });

  test("goes along with its item, and turns with it", () => {
    const turned = (turn: number, e: number): Affine => ({
      a: Math.cos(turn),
      b: Math.sin(turn),
      c: -Math.sin(turn),
      d: Math.cos(turn),
      e,
      f: 0,
    });
    const slid = placeGrains([{ ...flown, to: [10, 20] }], place, { ...place, e: 50 }, 0)!;
    expect([slid.grains[0]!.dx, slid.grains[0]!.dy]).toEqual([50, 0]);
    const leaf = { ...flown, turn: [1, 1] as const, flat: [1, 1] as const };
    const { grains } = placeGrains([leaf], turned(0, 0), turned(0.4, 0), 0)!;
    expect(grains[0]!.turn![0]).toBeCloseTo(0.8, 6);
    expect(grains[0]!.turn![1]).toBeCloseTo(0.4, 6);
  });

  test("of an item with no size isn't drawn", () => {
    expect(placeGrains([flown], { ...place, a: 0 }, { ...place, a: 0 }, 0)).toBeUndefined();
  });

  test("splits the shutter by how far it turns", () => {
    const parts = (turn: number, flat = 0) => partsOf({ turn: [0, turn], flat: [1, flat] });
    expect([parts(0.01), parts(0.02), parts(0.5), parts(-0.3, 0.2), parts(3)]).toEqual([
      1, 6, 10, 10, 24,
    ]);
    expect(partsOf({})).toBe(1);
  });
});
