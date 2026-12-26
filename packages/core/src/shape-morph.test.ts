import { expect, test } from "bun:test";
import {
  alignPair,
  foldingMorphSteps,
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

// Four letter-like forms; the third lists its corners in another order around the outline.
const letters = (
  [
    [
      [0, 579],
      [171, 390],
      [343, 201],
      [514, 12],
      [534, 139],
      [560, 278],
      [592, 417],
      [631, 544],
      [677, 648],
      [740, 720],
      [800, 670],
      [885, 630],
      [945, 680],
      [960, 800],
      [911, 949],
      [833, 984],
      [651, 972],
      [430, 926],
      [234, 833],
      [80, 700],
    ],
    [
      [0, 625],
      [189, 417],
      [377, 208],
      [566, 0],
      [677, 46],
      [781, 104],
      [859, 139],
      [872, 69],
      [911, 23],
      [977, 23],
      [996, 139],
      [983, 347],
      [977, 579],
      [957, 787],
      [924, 949],
      [885, 984],
      [651, 960],
      [391, 914],
      [195, 810],
      [52, 694],
    ],
    [
      [20, 400],
      [150, 300],
      [330, 190],
      [530, 90],
      [700, 40],
      [846, 46],
      [940, 150],
      [990, 350],
      [985, 600],
      [940, 850],
      [880, 960],
      [700, 940],
      [420, 790],
      [130, 640],
      [20, 600],
      [100, 560],
      [500, 740],
      [760, 560],
      [600, 240],
      [100, 450],
    ],
    [
      [400, 940],
      [340, 830],
      [300, 700],
      [275, 520],
      [275, 330],
      [300, 190],
      [360, 90],
      [440, 45],
      [530, 50],
      [600, 110],
      [640, 230],
      [648, 400],
      [640, 600],
      [615, 800],
      [580, 940],
      [520, 965],
      [470, 960],
      [440, 960],
      [415, 955],
      [405, 950],
    ],
  ] as Pt[][]
).map((points) => ({ type: "polygon" as const, points }));

// Folds with listed corners and with nearest points alike.
type Polygon = { type: "polygon"; points: Pt[] };
const alwaysFolds: [Polygon, Polygon] = [
  {
    type: "polygon",
    points: [
      [886, 505],
      [665, 625],
      [638, 753],
      [562, 887],
      [425, 775],
      [221, 797],
      [271, 553],
      [93, 449],
      [254, 288],
      [396, 272],
      [503, 326],
      [688, 126],
      [836, 226],
      [633, 455],
    ],
  },
  {
    type: "polygon",
    points: [
      [233, 747],
      [288, 542],
      [95, 459],
      [285, 326],
      [410, 353],
      [498, 237],
      [566, 321],
      [654, 364],
      [653, 464],
      [791, 565],
      [843, 719],
      [579, 611],
      [484, 941],
      [328, 826],
    ],
  },
];

test("a step that folds with either matching is reported as folded, and is drawn folded", () => {
  const [geometry, morphTo] = alwaysFolds;
  for (const morphMatch of ["points", undefined] as const) {
    expect(foldingMorphSteps({ geometry, morphTo, morphMatch }, 1000, 1000)).toEqual([
      { step: 1, drawn: "folded" },
    ]);
    const frames = Array.from({ length: 19 }, (_, i) =>
      morphPoints(geometry, morphTo, (i + 1) * 50, 1000, 1000, morphMatch),
    );
    expect(frames.some(({ points }) => crossesItself(points))).toBe(true);
  }
});

test("points steps switched to nearest points are reported as such", () => {
  const [geometry, ...morphTo] = letters as [(typeof letters)[0], ...typeof letters];
  expect(foldingMorphSteps({ geometry, morphTo, morphMatch: "points" }, W, H)).toEqual([
    { step: 2, drawn: "nearest" },
    { step: 3, drawn: "nearest" },
  ]);
  expect(foldingMorphSteps({ geometry, morphTo }, W, H)).toEqual([]);
  const wide = {
    type: "polygon" as const,
    points: [
      [100, 400],
      [900, 400],
      [900, 600],
      [100, 600],
    ] as Pt[],
  };
  expect(
    foldingMorphSteps({ geometry: square, morphTo: wide, morphMatch: "points" }, W, H),
  ).toEqual([]);
});

test("a points step that would fold matches nearest points; the other steps keep their corners", () => {
  for (const [i, to] of letters.slice(1).entries()) {
    const from = letters[i]!;
    const folding = i > 0;
    for (let t = 10; t < 1000; t += 10) {
      const { points } = morphPoints(from, to, t, W, H, "points");
      expect(crossesItself(points)).toBe(false);
      expect(points).toHaveLength(folding ? 128 : 21);
    }
  }
});

test("open lines and forms that already cross themselves are not reported", () => {
  type Layer = Parameters<typeof foldingMorphSteps>[0];
  const fold = (geometry: Layer["geometry"], morphTo: Layer["morphTo"]) =>
    foldingMorphSteps({ geometry, morphTo, morphMatch: "points" }, W, H);
  const [, a, b] = letters;
  expect(fold(a!, b!)).toEqual([{ step: 1, drawn: "nearest" }]);
  expect(fold({ ...a!, type: "line" }, { ...b!, type: "line" })).toEqual([]);
  const points = [...a!.points];
  [points[3], points[12]] = [points[12]!, points[3]!];
  expect(fold({ type: "polygon", points }, b!)).toEqual([]);
});

test("a points step that folds only briefly is caught too", () => {
  // Crosses itself for about 1% of the step.
  const from: Polygon = {
    type: "polygon",
    points: [
      [862, 518],
      [763, 711],
      [642, 784],
      [523, 751],
      [377, 785],
      [233, 713],
      [275, 556],
      [288, 464],
      [136, 259],
      [430, 397],
      [505, 107],
      [621, 101],
      [772, 279],
      [664, 463],
    ],
  };
  const to: Polygon = {
    type: "polygon",
    points: [
      [408, 671],
      [321, 713],
      [191, 577],
      [138, 424],
      [368, 427],
      [313, 245],
      [461, 234],
      [638, 225],
      [810, 206],
      [691, 431],
      [739, 542],
      [748, 632],
      [689, 737],
      [566, 844],
    ],
  };
  for (let t = 10; t < 1000; t += 10)
    expect(crossesItself(morphPoints(from, to, t, 1000, 1000, "points").points)).toBe(false);
  expect(
    foldingMorphSteps({ geometry: from, morphTo: to, morphMatch: "points" }, 1000, 1000),
  ).toEqual([{ step: 1, drawn: "nearest" }]);
});

// The same six points with a corner in another place; a doubled point counts as listed.
const blob = (corner: number, dx = 0): MorphGeometry => {
  const points: Pt[] = [
    [300 + dx, 300],
    [500 + dx, 200],
    [700 + dx, 300],
    [700 + dx, 700],
    [500 + dx, 800],
    [300 + dx, 700],
  ];
  return { type: "polygon", points: points.flatMap((p, i) => (i === corner ? [p, p] : [p])) };
};

test("smooth forms morph curve to curve, by length and by listed point", () => {
  const [from, to] = [blob(1), blob(4, 100)];
  const [a, b] = [from, to].map((g) => outline(g, W, H, true).points) as [Pt[], Pt[]];
  const byPoints = [0, 500, 1000].map((t) => morphPoints(from, to, t, W, H, "points", true));
  expect(byPoints[0]!.points).toEqual([...a, a[0]!]);
  expect(byPoints[2]!.points).toEqual([...b, b[0]!]);
  // Listed point i still meets listed point i, though the corners are in different places.
  for (let i = 0; i < 7; i++)
    expect(byPoints[1]!.points[i * 32]).toEqual([
      a[i * 32]![0] + (b[i * 32]![0] - a[i * 32]![0]) * 0.5,
      a[i * 32]![1] + (b[i * 32]![1] - a[i * 32]![1]) * 0.5,
    ]);
  const start = morphPoints(from, to, 0, W, H, undefined, true).points;
  const end = morphPoints(from, to, 1000, W, H, undefined, true).points;
  for (const p of a) expect(has(start, p)).toBe(true);
  for (const p of b) expect(has(end, p)).toBe(true);
  expect(morphPoints(from, to, 500, W, H, "points").points).toHaveLength(8);
});

test("smooth forms with 1,000 points morph without outgrowing the resample", () => {
  const wave: MorphGeometry = {
    type: "line",
    points: Array.from({ length: 1000 }, (_, i): Pt => [i, 500 + (i % 7)]),
  };
  const { points } = morphPoints(wave, line, 500, W, H, undefined, true);
  expect(points.length).toBeLessThanOrEqual(2048);
  expect(points.length).toBeGreaterThan(1000);
});

test("the fold check sees the curve, not the straight pieces", () => {
  const geometry: Polygon = {
    type: "polygon",
    points: [
      [650, 600],
      [300, 700],
      [250, 600],
      [100, 450],
      [750, 200],
      [800, 700],
    ],
  };
  const morphTo: Polygon = {
    type: "polygon",
    points: [
      [650, 550],
      [550, 600],
      [250, 700],
      [400, 150],
      [600, 150],
      [600, 450],
    ],
  };
  expect(foldingMorphSteps({ geometry, morphTo }, W, H)).toEqual([]);
  expect(foldingMorphSteps({ geometry, morphTo, smooth: true }, W, H)).toEqual([
    { step: 1, drawn: "folded" },
  ]);
});
