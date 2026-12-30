import { describe, expect, test } from "bun:test";
import { pathPose, pathRun } from "./path-travel";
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

describe("measured beside the path", () => {
  const TAU = 2 * Math.PI;
  const circle = (extra = {}) => ({
    along: { type: "ellipse" as const, centre: [500, 500] as [number, number], rx: 400, ry: 400 },
    ...extra,
  });
  const arc = (startDeg: number, endDeg: number) => ({
    along: {
      type: "arc" as const,
      centre: [500, 500] as [number, number],
      radius: 400,
      startDeg,
      endDeg,
    },
  });
  const run = (path: Parameters<typeof pathRun>[0], offset = 0) =>
    pathRun(path, [offset, offset], W, H);

  test("a circle of 200 px is as long as one of 230 outside it and 170 inside it", () => {
    for (const [offset, radius] of [
      [0, 200],
      [30, 230],
      [-30, 170],
    ] as const) {
      expect(run(circle(), offset).length / (TAU * radius)).toBeCloseTo(1, 3);
      expect(run(arc(0, 90), offset).length / ((TAU * radius) / 4)).toBeCloseTo(1, 3);
      // The other way round, left of the path is inside.
      expect(run(circle({ reverse: true }), -offset).length / (TAU * radius)).toBeCloseTo(1, 3);
    }
  });

  test("a band is as long as its shorter edge, whichever way the path bends", () => {
    const length = (path: Parameters<typeof pathRun>[0]) => pathRun(path, [10, 60], W, H).length;
    expect(length(circle()) / (TAU * 210)).toBeCloseTo(1, 3);
    expect(length(circle({ reverse: true })) / (TAU * 140)).toBeCloseTo(1, 3);
  });

  test("even steps beside a circle are even turns round it", () => {
    const outside = run(circle(), 30);
    for (const share of [0.1, 0.25, 0.6]) {
      const { x, y, radians } = outside.at(share * outside.length);
      expect(x).toBeCloseTo(500 + 200 * Math.sin(share * TAU), 0);
      expect(y).toBeCloseTo(250 - 200 * Math.cos(share * TAU), 0);
      expect(radians).toBeCloseTo(share * TAU, 3);
    }
  });

  test("a straight line is as long on both sides, and corners count plainly", () => {
    const flat = line([
      [100, 200],
      [700, 200],
    ]);
    for (const offset of [0, 40, -40]) {
      expect(run(flat, offset).length).toBeCloseTo(600, 9);
      expect(run(square, offset).length).toBeCloseTo(800, 9);
    }
  });

  test("a share of the path stays at the same place, whatever the offset", () => {
    for (const path of [circle(), arc(-60, 130), line(wave, { smooth: true })])
      for (const permille of [0, 130, 500, 870])
        for (const offset of [0, 12, -12]) {
          const beside = run(path, offset);
          const [got, want] = [beside.at(beside.from(permille)), pathPose(path, permille, W, H)];
          expect(Math.hypot(got.x - want.x, got.y - want.y)).toBeLessThan(1e-6);
        }
  });

  test("reverse starts a line at its end and a circle at its top, facing back", () => {
    const back = run({
      ...line([
        [100, 200],
        [700, 200],
      ]),
      reverse: true,
    });
    expect(back.at(0)).toMatchObject({ x: 700, y: 100 });
    expect(Math.cos(back.at(10).radians)).toBeCloseTo(-1, 9);
    const round = run(circle({ reverse: true }));
    const [top, quarter] = [round.at(0), round.at(round.length / 4)];
    expect([top.x, top.y]).toEqual([500, 50]);
    expect([quarter.x, quarter.y].map(Math.round)).toEqual([300, 250]);
    // Half-way round it runs left to right along the bottom.
    expect(Math.cos(round.at(round.length / 2).radians)).toBeCloseTo(1, 6);
  });

  test("open ends run straight on, closed ones go round again", () => {
    const quarter = run(arc(0, 90), 20);
    // Level at the top, straight down at the right.
    expect(quarter.at(-50).x).toBeCloseTo(450, 4);
    expect(quarter.at(-50).y).toBeCloseTo(50, 4);
    const past = quarter.at(quarter.length + 50);
    expect([past.x, past.y].map((n) => Math.round(n * 100) / 100)).toEqual([700, 300]);
    expect(quarter.at(quarter.from(-100)).x).toBeCloseTo(500 - (0.1 * TAU * 200) / 4, 1);
    const round = run(circle(), 20);
    const [once, again] = [round.at(100), round.at(round.from(2_000) + 100)];
    expect(again.x).toBeCloseTo(once.x, 6);
    expect(again.y).toBeCloseTo(once.y, 6);
    expect(round.at(-1).x).toBeLessThan(500);
  });

  test("inside a bend tighter than the letters it still runs forwards", () => {
    const tight = line(
      [
        [400, 200],
        [500, 800],
        [600, 200],
      ],
      { smooth: true },
    );
    for (const offset of [150, -150]) {
      const beside = run(tight, offset);
      let before = -1;
      for (let p = 0; p <= 1_000; p += 5) {
        expect(beside.from(p)).toBeGreaterThan(before);
        before = beside.from(p);
      }
    }
  });
});
