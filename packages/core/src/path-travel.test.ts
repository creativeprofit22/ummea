import { describe, expect, test } from "bun:test";
import { pathPose } from "./path-travel";
import type { PathTravel } from "./timeline-items";

const [W, H] = [1_000, 500];
const line = (points: [number, number][], extra: Partial<PathTravel> = {}): PathTravel => ({
  along: { type: "line", points },
  ...extra,
});
const square: PathTravel = {
  along: {
    type: "polygon",
    points: [
      [100, 200],
      [300, 200],
      [300, 600],
      [100, 600],
    ],
  },
};
const ring: PathTravel = { along: { type: "ellipse", centre: [500, 500], rx: 400, ry: 200 } };
const at = (path: PathTravel, permille: number) => {
  const { x, y } = pathPose(path, permille, W, H);
  return [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6];
};
const degrees = (path: PathTravel, permille: number) => {
  const turn = (pathPose(path, permille, W, H).radians * 180) / Math.PI;
  return ((turn % 360) + 360) % 360;
};
const wave: [number, number][] = [
  [100, 700],
  [400, 300],
  [450, 600],
  [900, 200],
];

describe("position", () => {
  test("speed is even in pixels over uneven segments, and open ends stop", () => {
    // 100 px across, then 300 px down.
    const bend = line([
      [100, 200],
      [200, 200],
      [200, 800],
    ]);
    expect([0, 250, 500, 1_000].map((p) => at(bend, p))).toEqual([
      [100, 100],
      [200, 100],
      [200, 200],
      [200, 400],
    ]);
    expect([at(bend, -300), at(bend, 1_700)]).toEqual([at(bend, 0), at(bend, 1_000)]);
  });

  test("a closed path goes round again, forwards and backwards", () => {
    expect([0, 250, 500, 750, 1_000].map((p) => at(square, p))).toEqual([
      [100, 100],
      [300, 100],
      [300, 300],
      [100, 300],
      [100, 100],
    ]);
    expect(at(square, 2_250)).toEqual(at(square, 250));
    expect(at(square, -250)).toEqual(at(square, 750));
  });

  test("every shape can be a path", () => {
    expect([0, 250, 500, 750].map((p) => at(ring, p))).toEqual([
      [500, 150],
      [700, 250],
      [500, 350],
      [300, 250],
    ]);
    const arc = { type: "arc" as const, centre: [500, 500] as [number, number], radius: 200 };
    const half: PathTravel = { along: { ...arc, startDeg: 0, endDeg: 180 } };
    expect([0, 500, 1_000, 1_500].map((p) => at(half, p))).toEqual([
      [500, 150],
      [600, 250],
      [500, 350],
      [500, 350],
    ]);
    const hexagon: PathTravel = {
      along: { type: "regularPolygon", centre: [500, 500], radius: 200, sides: 6 },
    };
    expect(at(hexagon, 500)).toEqual([500, 350]);
  });

  test("repeated points, depth and a first point listed twice change nothing", () => {
    const [a, b, c, d] = square.along.type === "polygon" ? square.along.points : [];
    const messy: PathTravel = {
      along: { type: "polygon", points: [a!, a!, [b![0], b![1], 300], c!, c!, d!, a!] },
    };
    for (let p = 0; p < 1_000; p += 90) {
      expect(at(messy, p)).toEqual(at(square, p));
      expect(at({ ...messy, smooth: true }, p)).toEqual(at({ ...square, smooth: true }, p));
    }
  });

  test("smooth passes through every point at even speed", () => {
    for (const type of ["line", "polygon"] as const) {
      const path: PathTravel = { along: { type, points: wave }, smooth: true };
      const run = Array.from({ length: 4_001 }, (_, i) => pathPose(path, i / 4, W, H));
      for (const [x, y] of wave) {
        const near = Math.min(...run.map((p) => Math.hypot(p.x - x, p.y - y / 2)));
        expect(near).toBeLessThan(0.5);
      }
      const steps = run.slice(1).map((p, i) => Math.hypot(p.x - run[i]!.x, p.y - run[i]!.y));
      const mean = steps.reduce((s, l) => s + l, 0) / steps.length;
      expect(Math.max(...steps)).toBeLessThan(mean * 1.01);
    }
    // Off the straight lines in between.
    expect(at(line(wave, { smooth: true }), 150)).not.toEqual(at(line(wave), 150));
  });

  test("the same path is measured again for another frame size", () => {
    const [draft, full] = [pathPose(ring, 100, W, H), pathPose(ring, 100, W * 2, H * 2)];
    expect(full.x).toBeCloseTo(draft.x * 2, 6);
    expect(full.y).toBeCloseTo(draft.y * 2, 6);
  });
});

describe("heading", () => {
  test("a straight-edged path turns at its corners", () => {
    expect([0, 249, 250, 499, 500, 750, 1_000].map((p) => Math.round(degrees(square, p)))).toEqual([
      0, 0, 90, 90, 180, 270, 0,
    ]);
    const back = line([
      [800, 500],
      [200, 500],
    ]);
    expect([0, 1_000, 2_000].map((p) => Math.round(degrees(back, p)))).toEqual([180, 180, 180]);
  });

  test("round a circle it turns evenly, seam included", () => {
    const circle: PathTravel = {
      along: { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 },
    };
    const arc: PathTravel = {
      along: { type: "arc", centre: [500, 500], radius: 300, startDeg: 0, endDeg: 360 },
    };
    for (const path of [circle, arc])
      for (let p = 0; p < 1_000; p += 0.7) {
        const off = Math.abs(degrees(path, p) - (p * 360) / 1_000);
        expect(Math.min(off, 360 - off)).toBeLessThan(0.001);
      }
    expect(Math.cos(pathPose(arc, 1_000, W, H).radians)).toBeCloseTo(1, 9);
  });

  test("on a smooth path it never jumps", () => {
    for (const type of ["line", "polygon"] as const) {
      const path: PathTravel = { along: { type, points: wave }, smooth: true };
      // Steps this fine turn little even in the tightest bend, so a jump would stand out.
      let most = 0;
      for (let p = 0; p < 1_000; p += 0.01) {
        const turn = Math.abs(degrees(path, p + 0.01) - degrees(path, p));
        most = Math.max(most, Math.min(turn, 360 - turn));
      }
      expect(most).toBeLessThan(1);
    }
  });
});
