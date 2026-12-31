import { describe, expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import { shapeGeometrySchema } from "./timeline-items";
import {
  maskScore,
  rasterPolygon,
  toPermillePoints,
  traceAreas,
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

describe("traceAreas", () => {
  const fieldOf = (inside: (x: number, y: number) => boolean) =>
    Float32Array.from(maskOf(inside), (m) => (m ? -1 : 1));
  // A soft edge one pixel wide, as a drawn picture has.
  const soft = (r: number) =>
    Float32Array.from({ length: SIDE * SIDE }, (_, i) =>
      Math.max(-1, Math.min(1, Math.hypot((i % SIDE) - 99.5, Math.floor(i / SIDE) - 99.5) - r)),
    );
  const drawn = (points: readonly Point[]) => {
    const ctx = createCanvas(SIDE, SIDE).getContext("2d");
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.fill();
    return ctx.getImageData(0, 0, SIDE, SIDE).data.filter((_, i) => i % 4 === 3);
  };

  test("a ring is one polygon with a see-through hole, and a dot inside it is another", () => {
    const target = (x: number, y: number) => (disc(80)(x, y) && !disc(50)(x, y)) || disc(20)(x, y);
    const { areas, extra } = traceAreas(fieldOf(target), SIDE, SIDE);
    expect(areas.map((a) => a.holes)).toEqual([1, 0]);
    expect(extra).toBe(0);
    const [ring, dot] = areas.map((a) => drawn(a.points));
    const seen = Uint8Array.from(ring!, (v, i) => (v + dot![i]! > 127 ? 1 : 0));
    expect(maskScore(maskOf(target), seen).iou).toBeGreaterThan(0.98);
  });

  test("a circle is round to a third of a pixel, without bumps", () => {
    const [circle] = traceAreas(soft(80), SIDE, SIDE).areas;
    const points = circle!.points;
    expect(points.length).toBeLessThanOrEqual(80);
    points.forEach((p, i) => {
      const next = points[(i + 1) % points.length]!;
      const after = points[(i + 2) % points.length]!;
      for (const [x, y] of [p, [(p[0] + next[0]) / 2, (p[1] + next[1]) / 2]] as const)
        expect(Math.abs(Math.hypot(x - 100, y - 100) - 80)).toBeLessThan(0.35);
      const turn =
        (next[0] - p[0]) * (after[1] - next[1]) - (next[1] - p[1]) * (after[0] - next[0]);
      expect(turn).toBeGreaterThan(0);
    });
  });

  test("corners stay sharp", () => {
    const [box] = traceAreas(
      fieldOf((x, y) => x > 40 && x < 160 && y > 60 && y < 140),
      SIDE,
      SIDE,
    ).areas;
    for (const [x, y] of [
      [40, 60],
      [160, 60],
      [160, 140],
      [40, 140],
    ] as const)
      expect(Math.min(...box!.points.map((p) => Math.hypot(p[0] - x, p[1] - y)))).toBeLessThan(1);
  });

  test("keeps the largest, and each polygon within 1000 points, holes counted", () => {
    // A sieve: 361 holes of about 12 points each.
    const sieve = (x: number, y: number) =>
      x > 4 && x < 196 && y > 4 && y < 196 && !(x % 10 < 5 && y % 10 < 5);
    const { areas } = traceAreas(fieldOf(sieve), SIDE, SIDE);
    expect(areas).toHaveLength(1);
    const points = toPermillePoints(areas[0]!.points, frame);
    expect(shapeGeometrySchema.safeParse({ type: "polygon", points }).success).toBe(true);
    const dots = fieldOf((x, y) => x % 40 < 20 && y % 40 < 20);
    expect(traceAreas(dots, SIDE, SIDE, { most: 4 })).toMatchObject({
      extra: 21,
      areas: { length: 4 },
    });
  });

  // Matching every hole to every shape took over 15 s on fewer rings than this.
  test("a region full of rings is traced in one go", () => {
    const side = 1_000;
    const field = Float32Array.from({ length: side * side }, (_, i) => {
      const r = Math.hypot((i % 25) - 12, (Math.floor(i / side) % 25) - 12);
      return r > 5 && r < 10 ? -1 : 1;
    });
    const started = performance.now();
    const { areas, extra } = traceAreas(field, side, side, { most: 4 });
    expect(performance.now() - started).toBeLessThan(4_000);
    expect(areas.map((a) => a.holes)).toEqual([1, 1, 1, 1]);
    expect(extra).toBe(1_596);
  });
});

test("toPermillePoints keeps hundredths and drops repeats", () => {
  const loop: Point[] = [
    [0.333, 1],
    [0.333, 1.0001],
    [960.5, 540],
    [0.333, 1],
  ];
  expect(toPermillePoints(loop, { width: 1920, height: 1080 }, [10, 0])).toEqual([
    [5.38, 0.93],
    [505.47, 500],
  ]);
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
