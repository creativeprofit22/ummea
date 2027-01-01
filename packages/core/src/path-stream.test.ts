import { describe, expect, test } from "bun:test";
import { layerBounds } from "./draw-shape";
import type { FlownGrain } from "./grain-streak";
import { streamGrains, type ParticlesLayer } from "./particles";

const [W, H] = [1_920, 1_080];
const ring: [number, number, number][] = [
  [200, 500, 300],
  [500, 200, 0],
  [800, 500, 500],
  [500, 800, 1_000],
];
const bend: [number, number, number][] = [
  [-100, 800, 100],
  [450, 750, 300],
  [500, 200, 500],
  [550, 750, 800],
  [1_100, 300, 1_000],
];
const leaves: ParticlesLayer = {
  kind: "particles",
  seed: 7,
  path: { points: ring, closed: true },
  ratePerSecond: 120,
  lifetimeMs: 3_000,
  lifetimeSpreadPermille: 300,
  sizePermille: [8, 60],
  opacityPermille: [0, 1_000, 0],
  colors: ["#ff8a00", "accent"],
  shape: "leaf",
  softnessPermille: 500,
};
const sparks: ParticlesLayer = { ...leaves, path: { points: bend }, shape: "dot", emitMs: 2_500 };
// One grain at a time on the path itself: no width, and a steady life.
const lone = (over: Partial<ParticlesLayer> = {}): ParticlesLayer => ({
  ...sparks,
  ratePerSecond: 1,
  lifetimeMs: 4_000,
  lifetimeSpreadPermille: 0,
  spreadPermille: 0,
  emitMs: 1,
  ...over,
});
const at = (layer: ParticlesLayer, frame: number, shutter = 0.5, [w, h] = [W, H]) =>
  streamGrains(layer, (frame - shutter / 2) / 30, (frame + shutter / 2) / 30, w, h);
const middle = ({ from, to }: FlownGrain) => [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
const step = ({ from, to }: FlownGrain) => [to[0] - from[0], to[1] - from[1]];
const travel = ({ from, to }: FlownGrain) => Math.hypot(to[0] - from[0], to[1] - from[1]);

test("any frame can be asked for first, and the seed decides it", () => {
  for (const layer of [leaves, sparks]) {
    const first = at({ ...layer, path: { ...layer.path! } }, 47);
    for (let f = 0; f < 47; f++) at(layer, f);
    expect(at(layer, 47)).toEqual(first);
    expect(first.length).toBeGreaterThan(50);
    expect(at({ ...layer, seed: 8 }, 47)).not.toEqual(first);
  }
});

test("a draft and an export place, size and soften alike", () => {
  const [small, large] = [at(leaves, 50, 0.5, [960, 540]), at(leaves, 50)];
  expect(small).toHaveLength(large.length);
  small.forEach((g, n) => {
    const big = large[n]!;
    for (const k of [0, 1] as const) {
      expect(g.from[k] * 2).toBeCloseTo(big.from[k], 6);
      expect(g.to[k] * 2).toBeCloseTo(big.to[k], 6);
    }
    expect(g.r * 2).toBeCloseTo(big.r, 6);
    expect(g.soft).toBe(big.soft!);
  });
});

test("on an open path a grain runs start to end in its life, slowest far away", () => {
  const near = (px: readonly number[], [x, y]: [number, number, number]) =>
    Math.hypot(px[0]! - (x * W) / 1_000, px[1]! - (y * H) / 1_000);
  const [born] = streamGrains(lone(), 0, 0, W, H);
  const [dying] = streamGrains(lone(), 3.9999, 3.9999, W, H);
  expect(near(born!.from, bend[0]!)).toBeLessThan(1);
  expect(near(dying!.from, bend.at(-1)!)).toBeLessThan(5);
  expect(streamGrains(lone(), 4, 4, W, H)).toEqual([]);
  const gone = (from: number) => {
    const [a, b] = [from, from + 0.1].map((s) => streamGrains(lone(), s, s, W, H)[0]!.from);
    return Math.hypot(b![0] - a![0], b![1] - a![1]);
  };
  expect(gone(3.8) / gone(0.1)).toBeGreaterThan(5);
});

test("a closed path has no seam: its grains never jump", () => {
  // Uneven lives would only blur the count.
  const flat = ring.map(([x, y]): [number, number, number] => [x, y, 500]);
  const even = { ...leaves, path: { points: flat, closed: true }, lifetimeSpreadPermille: 0 };
  const joined = { ...even, emitMs: 500, lifetimeMs: 4_000 };
  let last: number[][] = [];
  for (let f = 20; f < 115; f++) {
    // Nearness is fixed here, so the order is too.
    const now = streamGrains(joined, f / 30, f / 30, W, H).map(middle);
    expect(now).toHaveLength(60);
    if (last.length)
      now.forEach(([x, y], n) =>
        expect(Math.hypot(x! - last[n]![0]!, y! - last[n]![1]!)).toBeLessThan(0.05 * H),
      );
    last = now;
  }
});

test("a tight bend neither folds the stream nor lengthens its steps", () => {
  const wide = lone({ ratePerSecond: 300, emitMs: 1_000, spreadPermille: 120 });
  for (let f = 30; f < 130; f++) {
    const line = at(lone({ ratePerSecond: 300, emitMs: 1_000 }), f);
    const around = at(wide, f);
    expect(around).toHaveLength(line.length);
    // Same seed and order: each keeps within its own shift of where the path has it.
    around.forEach((g, n) => {
      const [[x, y], [px, py]] = [middle(g), middle(line[n]!)];
      expect(Math.abs(x! - px!)).toBeLessThanOrEqual(0.12 * 1.8 * H + 1e-6);
      expect(Math.abs(y! - py!)).toBeLessThanOrEqual(0.12 * 1.8 * H + 1e-6);
      const [own, way] = [step(g), step(line[n]!)];
      const length = travel(line[n]!);
      // Waves bend its way a little; it never turns back.
      expect(travel(g)).toBeLessThan(1.5 * length + 0.005 * H);
      if (length > 0.01 * H) expect(own[0]! * way[0]! + own[1]! * way[1]!).toBeGreaterThan(0);
    });
  }
});

test("nearer grains are larger and softer, and lie over farther ones", () => {
  const grains = at({ ...leaves, sizePermille: [10, 90] }, 80);
  const sizes = grains.map((g) => g.r);
  const softs = grains.map((g) => g.soft!);
  for (const rising of [sizes, softs]) expect(rising).toEqual([...rising].sort((a, b) => a - b));
  expect(Math.min(...sizes)).toBeCloseTo((10 * H) / 2_000, 6);
  expect(Math.max(...sizes)).toBeCloseTo((90 * H) / 2_000, 6);
  expect(grains[0]!.soft).toBeCloseTo(0.25, 6);
  expect(grains.at(-1)!.soft).toBeCloseTo(0.5, 6);
});

test("far grains show part of their travel, near ones all of it", () => {
  const level = (near: number): ParticlesLayer => ({
    ...sparks,
    path: {
      points: [
        [0, 500, near],
        [1_000, 500, near],
      ],
    },
    spreadPermille: 0,
    lifetimeSpreadPermille: 0,
  });
  const shown = (near: number) => at(level(near), 60, 1).filter((g) => g.ended - g.began === 1);
  // The whole path in 3 seconds is this far in the time the shutter is open.
  const whole = W / 90;
  const shares = (near: number) => shown(near).map((g) => travel(g) / whole);
  for (const share of shares(900)) expect(share).toBeCloseTo(1, 2);
  expect(Math.min(...shares(0))).toBeCloseTo(0.35, 2);
  expect(Math.max(...shares(0))).toBeLessThan(0.6);
});

test("births stop, and the rest live out their lives", () => {
  const short = { ...sparks, lifetimeSpreadPermille: 0, emitMs: 1_000 };
  const { emitMs: _, ...endless } = short;
  expect(at(short, 29)).toEqual(at(endless, 29));
  expect(at(short, 60)).toHaveLength(120);
  expect(at(short, 119).length).toBeGreaterThan(0);
  expect(at(short, 121)).toEqual([]);
  expect(at(endless, 121).length).toBeGreaterThan(300);
});

describe("the far and near copies", () => {
  const written = (grains: FlownGrain[]) => grains.map((g) => JSON.stringify(g));
  test.each<[string, ParticlesLayer]>([
    ["a closed path", leaves],
    ["an open path", sparks],
    [
      "a path all far",
      {
        ...sparks,
        path: {
          points: [
            [0, 0, 0],
            [900, 900, 0],
          ],
        },
      },
    ],
    [
      "a path all near",
      {
        ...sparks,
        path: {
          points: [
            [0, 0, 1_000],
            [900, 900, 1_000],
          ],
        },
      },
    ],
  ])("%s: together hold each of the layer's grains once, at every frame", (_name, layer) => {
    for (const seed of [1, 2_147_483_647])
      for (const shutter of [0, 0.5])
        for (let f = 0; f <= 130; f++) {
          const show = (which?: "far" | "near") =>
            written(
              at({ ...layer, ratePerSecond: 60, seed, ...(which && { show: which }) }, f, shutter),
            );
          const [whole, far, near] = [show(), show("far"), show("near")];
          expect(new Set(whole).size).toBe(whole.length);
          // Nearest last, so the near ones are the end of the list.
          expect([...far, ...near].join()).toBe(whole.join());
        }
  });

  test("both are there on a path that crosses between", () => {
    expect(at({ ...leaves, show: "far" }, 60).length).toBeGreaterThan(20);
    expect(at({ ...leaves, show: "near" }, 60).length).toBeGreaterThan(5);
  });
});

test("its bounds hold every grain, the same for both copies", () => {
  for (const layer of [leaves, sparks]) {
    const { x, y, width, height } = layerBounds(layer, W, H);
    for (const show of ["far", "near"] as const)
      expect(layerBounds({ ...layer, show }, W, H)).toEqual({ x, y, width, height });
    for (let f = 0; f < 150; f += 3)
      for (const g of at(layer, f))
        for (const [px, py] of [g.from, g.to]) {
          expect(px - g.r).toBeGreaterThanOrEqual(x);
          expect(py - g.r).toBeGreaterThanOrEqual(y);
          expect(px + g.r).toBeLessThanOrEqual(x + width);
          expect(py + g.r).toBeLessThanOrEqual(y + height);
        }
  }
});
