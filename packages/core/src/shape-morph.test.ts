import { expect, test } from "bun:test";
import {
  alignPair,
  morphPoints,
  outline,
  resample,
  residual,
  type MorphGeometry,
  type Pt,
} from "./shape-morph";

const W = 1920;
const H = 1080;
const square: MorphGeometry = {
  type: "polygon",
  points: [
    [400, 300],
    [600, 300],
    [600, 700],
    [400, 700],
  ],
};
const hexagon: MorphGeometry = {
  type: "regularPolygon",
  centre: [500, 500],
  radius: 250,
  sides: 6,
};
const line: MorphGeometry = {
  type: "line",
  points: [
    [100, 100],
    [300, 400],
    [700, 200],
  ],
};
const circle: MorphGeometry = { type: "ellipse", centre: [500, 500], rx: 200, ry: 200 };
const ALL = [line, square, hexagon, circle];

const has = (points: readonly Pt[], p: Pt) =>
  points.some(([x, y]) => Math.abs(x - p[0]) < 1e-9 && Math.abs(y - p[1]) < 1e-9);

function cross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

test("resampling gives the asked count and keeps every vertex", () => {
  const o = outline(square, W, H);
  const r = resample(o.points, true, 128);
  expect(r).toHaveLength(128);
  expect(r.at(-1)).toEqual(r[0]!);
  for (const p of o.points) expect(has(r, p)).toBe(true);
  const l = outline(line, W, H);
  const rl = resample(l.points, false, 50);
  expect(rl).toHaveLength(50);
  for (const p of l.points) expect(has(rl, p)).toBe(true);
  expect(() => resample(o.points, true, 4)).toThrow();
});

test("0 and 1000 give the exact start and end shapes", () => {
  const start = morphPoints(square, hexagon, 0, W, H);
  expect(start.points).toEqual(resample(outline(square, W, H).points, true, 128));
  const end = morphPoints(square, hexagon, 1000, W, H);
  for (const p of outline(hexagon, W, H).points) expect(has(end.points, p)).toBe(true);
  expect(end.closed).toBe(true);
});

test("square to hexagon does not twist, and the chosen start has the least residual", () => {
  const mid = morphPoints(square, hexagon, 500, W, H).points;
  const n = mid.length - 1;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      expect(cross(mid[i]!, mid[i + 1]!, mid[j]!, mid[j + 1]!)).toBe(false);
    }
  const a = resample(outline(square, W, H).points, true, 128);
  const b = resample(outline(hexagon, W, H).points, true, 128);
  const chosen = alignPair(a, true, b, true);
  const best = residual(a, chosen.b);
  for (let shift = 0; shift < 127; shift++)
    for (const reverse of [false, true]) {
      const walked = Array.from(
        { length: 128 },
        (_, i) => b[(((shift + (reverse ? -i : i)) % 127) + 127) % 127]!,
      );
      expect(residual(a, walked)).toBeGreaterThanOrEqual(best);
    }
});

test("every pair of line, polygon, regular polygon and ellipse morphs", () => {
  for (const from of ALL)
    for (const to of ALL) {
      const m = morphPoints(from, to, 500, W, H);
      expect(m.points.length).toBeGreaterThanOrEqual(128);
      expect(m.points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
      expect(m.closed).toBe(from.type !== "line" && to.type !== "line");
    }
});

test("an open line to a closed shape closes its gap at 1000", () => {
  const end = morphPoints(line, circle, 1000, W, H).points;
  expect(end.at(-1)).toEqual(end[0]!);
});

test("two runs give identical points", () => {
  const a = JSON.stringify(ALL.map((g) => morphPoints(g, square, 333, W, H)));
  const b = JSON.stringify(ALL.map((g) => morphPoints(g, square, 333, W, H)));
  expect(a).toBe(b);
});

// The relay Lanes band, sweep to corner: both list their corners in the same order.
const sweep: MorphGeometry = {
  type: "polygon",
  points: [
    [690, 1100],
    [345, 1100],
    [1076, -200],
    [1421, -200],
  ],
};
const corner: MorphGeometry = {
  type: "polygon",
  points: [
    [690, 410],
    [583, 220],
    [819, -200],
    [1033, -200],
  ],
};

test("the default morph keeps its exact points", () => {
  // Lines and polygons only: circles use trigonometry, which can differ by platform.
  const short: MorphGeometry = {
    type: "line",
    points: [
      [900, 900],
      [100, 500],
    ],
  };
  const pairs: [MorphGeometry, MorphGeometry][] = [
    [sweep, corner],
    [square, sweep],
    [line, square],
    [square, line],
    [line, short],
  ];
  const all = pairs.flatMap(([a, b]) => [0, 333, 500, 1000].map((t) => morphPoints(a, b, t, W, H)));
  expect(new Bun.CryptoHasher("sha256").update(JSON.stringify(all)).digest("hex")).toBe(
    "13b23bf15050e0e20a389e4b26a7af78b6d2107c4d81bf883a252d03ec609104",
  );
});

const crossesItself = (points: readonly Pt[]) => {
  const n = points.length - 1;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++)
      if (
        !(i === 0 && j === n - 1) &&
        cross(points[i]!, points[i + 1]!, points[j]!, points[j + 1]!)
      )
        return true;
  return false;
};

test("points match moves each listed point straight to its partner", () => {
  const bent: MorphGeometry = {
    type: "line",
    points: [
      [900, 900],
      [500, 0],
      [100, 500],
    ],
  };
  for (const [from, to] of [
    [line, bent],
    [sweep, corner],
  ] as const) {
    const a = outline(from, W, H).points;
    const b = outline(to, W, H).points;
    for (const t of [0, 500, 1000]) {
      const m = morphPoints(from, to, t, W, H, "points");
      const mix = a.map(([x, y], i): Pt => [
        x + ((b[i]![0] - x) * t) / 1000,
        y + ((b[i]![1] - y) * t) / 1000,
      ]);
      expect(m.closed).toBe(from.type === "polygon");
      expect(m.points).toEqual(m.closed ? [...mix, mix[0]!] : mix);
    }
  }
});

test("points match keeps the relay band's long edges at 45 degrees and never crosses itself", () => {
  for (let t = 0; t <= 1000; t += 50) {
    const { points } = morphPoints(sweep, corner, t, W, H, "points");
    expect(crossesItself(points)).toBe(false);
    for (const [i, j] of [
      [1, 2],
      [3, 0],
    ] as const) {
      const slope = Math.abs((points[j]![1] - points[i]![1]) / (points[j]![0] - points[i]![0]));
      expect(Math.abs((Math.atan(slope) * 180) / Math.PI - 45)).toBeLessThan(0.5);
    }
  }
});

test("the two match modes don't share a cached pair", () => {
  const count = (match?: "points") => morphPoints(sweep, corner, 400, W, H, match).points.length;
  expect([count(), count("points"), count(), count("points")]).toEqual([128, 5, 128, 5]);
});
