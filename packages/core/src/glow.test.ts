import { describe, expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import { item, pixel, renderAt } from "./draw-fixtures";
import {
  drawGraphicsFrame,
  glowGrain,
  glowNoise,
  GRAIN,
  glowRoom,
  glowSizes,
  glowSteps,
  type OverlayItem,
  softLimit,
} from "./index";
import { glowShrink } from "./glow";
import { copiesOf } from "./repeat";
import type { GraphicsItem, GraphicsLayer } from "./timeline";

const glow = { strengthPermille: 1_000, reachPermille: 100 };
const rect = (color: string, x: number, extra: object = {}): GraphicsLayer => ({
  kind: "rect",
  box: { xPermille: x, yPermille: 200, widthPermille: 200, heightPermille: 600 },
  color,
  ...extra,
});
const shown = (layers: GraphicsLayer[], extra: object = {}): GraphicsItem => ({
  ...item,
  layers,
  ...extra,
});

describe("what gives off light and what covers it", () => {
  const read = (items: OverlayItem[]) =>
    glowSteps(items).map(({ source, over }) => ({
      source: source.map((i) => i.part),
      over: over.map((i) => (i.kind === "graphics" && i.part) || i.id),
    }));

  test("each glowing layer is covered by itself and by what comes after it, up to the next", () => {
    const layers = [
      rect("#111111", 0),
      rect("#222222", 0, { glow }),
      rect("#333333", 0),
      rect("#444444", 0),
      rect("#555555", 0, { glow: { ...glow, reachPermille: 50 } }),
    ];
    const above = { ...item, id: "above" };
    expect(read([item, shown(layers), above])).toEqual([
      { source: [[1, 2]], over: [[2, 4]] },
      { source: [[4, 5]], over: ["above"] },
    ]);
  });

  test("no strength, set or keyed, is no light, and the layer still covers", () => {
    const dark = shown([rect("#222222", 0, { glow: { ...glow, strengthPermille: 0 } })]);
    const dimmed = shown([rect("#222222", 0, { glow })], {
      transform: { ...item.transform, glowPermille: 0 },
    });
    expect(read([dark, dimmed])).toEqual([]);
    expect(read([shown([rect("#222222", 0, { glow })]), dimmed])[0]!.over).toEqual([item.id]);
  });

  test("the item's strength multiplies the layer's, and its shadow never shines", () => {
    const shadow = { color: "#ffffff", blurPermille: 9, offsetXPermille: 0, offsetYPermille: 0 };
    const [step] = glowSteps([
      shown([rect("#222222", 0, { glow: { ...glow, strengthPermille: 500 }, shadow })], {
        transform: { ...item.transform, glowPermille: 3_000 },
      }),
    ]);
    expect(step!.light).toEqual({ strength: 1.5, reachPermille: 100, hot: 0 });
    expect(step!.source[0]!.layers[0]).not.toHaveProperty("shadow");
  });

  test("copies of one item share a light, unless something lies between them", () => {
    const repeat = { count: 3, step: [100, 0] as [number, number] };
    const copies = (layers: GraphicsLayer[]) => copiesOf(shown(layers, { repeat }));
    expect(glowSteps(copies([rect("#222222", 0, { glow })]))).toHaveLength(1);
    expect(glowSteps(copies([rect("#222222", 0, { glow }), rect("#333333", 0)]))).toHaveLength(3);
  });
});

test("part of an item is drawn as it is in the whole: same pivot, same place in the stagger", () => {
  const line = (y: number): GraphicsLayer => ({
    kind: "shape",
    geometry: {
      type: "line",
      points: [
        [100, y],
        [900, y],
      ],
    },
    stroke: "#ffffff",
    strokeWidthPermille: 60,
  });
  const whole = shown([line(200), line(500), line(800)], {
    drawStaggerPermille: 500,
    transform: {
      ...item.transform,
      drawPermille: 700,
      rotationXMilliDegrees: 50_000,
      rotationYMilliDegrees: 20_000,
    },
  });
  const all = renderAt([whole], 0);
  const parts = createCanvas(64, 36);
  const items = [0, 1, 2].map((n) => ({ ...whole, part: [n, n + 1] as const }));
  drawGraphicsFrame(parts.getContext("2d"), items, 64, 36, { frame: 0 });
  expect(Buffer.compare(parts.data(), all)).toBe(0);
  expect(pixel(renderAt([items[1]!], 0), 10, 7)).toEqual([0, 0, 0, 0]);
});

describe("the light's sizes", () => {
  test("an export and its draft work on one grid, never below 540 lines", () => {
    expect([360, 540, 720, 1_080, 1_350, 1_920, 2_160].map(glowShrink)).toEqual([
      1, 1, 1, 2, 2, 2, 4,
    ]);
    const lit = [shown([rect("#ffffff", 0, { glow })])];
    expect(glowRoom(lit, 1_920, 1_080)).toEqual(glowRoom(lit, 960, 540));
    expect(glowRoom(lit, 1_920, 1_080).margin).toBeGreaterThan(54);
  });

  test("weights keep all the light, fall to the side, and each reach has sizes that double", () => {
    for (const reach of [2, 5.4, 30, 65, 100, 270]) {
      const { weights, shares } = glowSizes(reach);
      expect(weights[0]! + 2 * weights.slice(1).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      weights.slice(1).forEach((w, n) => expect(w).toBeLessThan(weights[n]!));
      expect(weights.length).toBeLessThanOrEqual(8);
      expect(shares.length).toBe(reach < 8 ? 1 : 1 + Math.floor(Math.log2(reach / 4)));
    }
  });

  test("strong light nears full and never passes it, and faint light is left alone", () => {
    expect(softLimit(0)).toBe(1);
    expect(softLimit(0.001)).toBeCloseTo(1, 2);
    for (const most of [0.5, 2, 9, 100]) expect(most * softLimit(most)).toBeLessThanOrEqual(1);
    expect(9 * softLimit(9)).toBeGreaterThan(3 * softLimit(3));
  });

  test("noise is even, and the same every time", () => {
    const all = Array.from({ length: 65_536 }, (_, n) => glowNoise(n % 256, n >> 8, 1));
    expect(Math.min(...all.slice(0, 5_000))).toBeGreaterThanOrEqual(0);
    expect(Math.max(...all.slice(0, 5_000))).toBeLessThan(1);
    expect(all.reduce((a, b) => a + b, 0) / all.length).toBeCloseTo(0.5, 2);
    expect(glowNoise(300, 5, 0)).toBe(glowNoise(44, 5, 0));
  });

  test("grain neither brightens nor darkens as a whole, and its colour is two pixels wide", () => {
    const all = Array.from({ length: 65_536 }, (_, n) => glowGrain(n % 256, n >> 8, 2));
    expect(all.reduce((a, b) => a + b, 0) / all.length).toBeCloseTo(0, 1);
    expect(Math.max(...all.slice(0, 5_000).map(Math.abs))).toBeLessThan(2 * GRAIN);
    const tint = (x: number, y: number) => glowGrain(x, y, 0) - glowGrain(x, y, 2);
    expect(tint(6, 8)).toBeCloseTo(tint(7, 9), 9);
    expect(tint(6, 8)).not.toBeCloseTo(tint(8, 8), 3);
  });
});
