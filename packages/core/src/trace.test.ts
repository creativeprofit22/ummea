import { describe, expect, test } from "bun:test";
import { shapeGeometrySchema } from "./timeline-items";
import {
  maskScore,
  rasterPolygon,
  toPermillePoints,
  traceField,
  traceMask,
  type Point,
} from "./trace";

const SIDE = 200;
const frame = { width: SIDE, height: SIDE };

const maskOf = (inside: (x: number, y: number) => boolean) => {
  const m = new Uint8Array(SIDE * SIDE);
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++) m[y * SIDE + x] = inside(x + 0.5, y + 0.5) ? 1 : 0;
  return m;
};
const disc = (r: number) => (x: number, y: number) => (x - 100) ** 2 + (y - 100) ** 2 < r * r;
const hexagon: Point[] = Array.from({ length: 6 }, (_, i) => [
  100 + 70 * Math.cos((i * Math.PI) / 3),
  100 + 70 * Math.sin((i * Math.PI) / 3),
]);
const chevron: Point[] = [
  [50, 30],
  [90, 30],
  [150, 100],
  [90, 170],
  [50, 170],
  [110, 100],
];

// Trace, round to permille, then raster the permille polygon back at pixel scale.
function roundTrip(mask: Uint8Array) {
  const loops = traceMask(mask, SIDE, SIDE);
  const points = toPermillePoints(loops[0]!.points, frame);
  const pixels = points.map(([x, y]) => [(x * SIDE) / 1000, (y * SIDE) / 1000] as Point);
  return { loops, points, score: maskScore(mask, rasterPolygon(pixels, SIDE, SIDE)) };
}

describe("traceMask", () => {
  test.each([
    ["circle", maskOf(disc(60)), 40],
    ["hexagon", rasterPolygon(hexagon, SIDE, SIDE), 10],
    ["chevron", rasterPolygon(chevron, SIDE, SIDE), 12],
  ] as const)("%s traces back to IoU >= 0.95 with few points", (_, mask, maxPoints) => {
    const { loops, points, score } = roundTrip(mask);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.hole).toBe(false);
    expect(points.length).toBeLessThanOrEqual(maxPoints);
    expect(score.iou).toBeGreaterThanOrEqual(0.95);
    expect(shapeGeometrySchema.safeParse({ type: "polygon", points }).success).toBe(true);
  });

  test("a ring gives an outer loop and a flagged hole", () => {
    const ring = maskOf((x, y) => disc(60)(x, y) && !disc(30)(x, y));
    const loops = traceMask(ring, SIDE, SIDE);
    expect(loops.map((l) => l.hole)).toEqual([false, true]);
  });

  test("a shape touching the frame edge still closes", () => {
    const { loops, score } = roundTrip(maskOf((x, y) => x < 60 && y > 20 && y < 120));
    expect(loops).toHaveLength(1);
    expect(score.iou).toBeGreaterThanOrEqual(0.95);
  });
});

test("toPermillePoints keeps at most 1000 points", () => {
  const zigzag: Point[] = Array.from({ length: 3000 }, (_, i) => {
    const a = (i * 2 * Math.PI) / 3000;
    const r = i % 2 ? 400 : 390;
    return [500 + r * Math.cos(a), 500 + r * Math.sin(a)];
  });
  const points = toPermillePoints(zigzag, { width: 1000, height: 1000 });
  expect(points.length).toBeLessThanOrEqual(1000);
  expect(shapeGeometrySchema.safeParse({ type: "polygon", points }).success).toBe(true);
});

test("maskScore counts overlap", () => {
  const truth = Uint8Array.from([1, 1, 0, 0]);
  expect(maskScore(truth, Uint8Array.from([1, 0, 1, 0]))).toEqual({
    iou: 1 / 3,
    recall: 0.5,
    precision: 0.5,
  });
});

describe("traceField", () => {
  test("a raw field crosses at the subpixel zero", () => {
    // Inside where sample x < 1.25; samples sit at pixel centres, so the right side is x = 1.75.
    const field = Float32Array.from({ length: 4 * 4 }, (_, i) => (i % 4) - 1.25);
    const [loop] = traceField(field, 4, 4);
    expect(Math.max(...loop!.points.map(([x]) => x))).toBeCloseTo(1.75, 5);
    expect(loop!.hole).toBe(false);
  });

  test.each([
    ["a negative centre joins the inside corners", [-1, 0.5, 0.5, -1], 1],
    ["a positive centre keeps the inside corners apart", [-0.5, 1, 1, -0.5], 2],
  ] as const)("saddle: %s", (_, values, loopCount) => {
    // Diagonal 2x2 saddle; tolerance 0 keeps every point.
    const loops = traceField(Float32Array.from(values), 2, 2, { tolerancePx: 0 });
    expect(loops).toHaveLength(loopCount);
    expect(loops.every((l) => !l.hole && l.area > 0)).toBe(true);
  });
});
