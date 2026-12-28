import { describe, expect, test } from "bun:test";
import { leaderAttacher, panelMagnification, panelMatrix, placements, type Leader } from "./follow";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import { everTurns, matrixOf, outlineOnScreen, projectPanel } from "./panel";
import { project, rotation3d, type Pt3 } from "./project-3d";
import { copiesOf } from "./repeat";
import type { GraphicsItem, GraphicsLayer, Keyframe, Transform } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const [W, H] = [1_920, 1_080];
// 480..1440 by 270..810 px, so its middle is the frame's.
const card: GraphicsLayer = {
  kind: "rect",
  box: { xPermille: 250, yPermille: 250, widthPermille: 500, heightPermille: 500 },
  color: "#ffffff",
};
const corners: Pt3[] = [
  [480, 270, 0],
  [1_440, 270, 0],
  [1_440, 810, 0],
  [480, 810, 0],
];
const item = (
  n: number,
  transform: Partial<Transform> = {},
  extra: Partial<GraphicsItem> = {},
): GraphicsItem => ({
  id: id(n),
  kind: "graphics",
  range: { in: t(0), out: t(30) },
  transform: { ...IDENTITY_TRANSFORM, ...transform },
  layers: [card],
  ...extra,
});
const ride = (n: number, upright?: boolean) => ({
  follow: { itemId: id(n), ...(upright ? { upright } : {}) },
});
const attach = (items: GraphicsItem[]): GraphicsItem & { leader?: Leader } =>
  leaderAttacher(items)(items.at(-1)!);
const onScreen = (items: GraphicsItem[], points: Pt3[], frame = 0) => {
  const it = attach(items);
  return projectPanel(points, panelMatrix(it, transformAt(it, frame), frame, W, H));
};
const close = (got: [number, number][] | undefined, want: [number, number][] | undefined) => {
  expect(got).toHaveLength(want!.length);
  got!.forEach(([x, y], i) => {
    expect(x).toBeCloseTo(want![i]![0], 6);
    expect(y).toBeCloseTo(want![i]![1], 6);
  });
};

const MILD = { rotationXMilliDegrees: 6_000, rotationYMilliDegrees: 20_000 };
const STEEP = {
  rotationXMilliDegrees: 8_000,
  rotationYMilliDegrees: 60_000,
  rotationZMilliDegrees: 15_000,
};
const TILTS = [MILD, STEEP].map((tilt) => [tilt, { rotationZMilliDegrees: 0, ...tilt }] as const);

describe("one turned item", () => {
  test("its corners land where project puts a shape's, at two tilts", () => {
    for (const [
      tilt,
      { rotationXMilliDegrees: x, rotationYMilliDegrees: y, rotationZMilliDegrees: z },
    ] of TILTS) {
      const view = { matrix: rotation3d(x, y, z), pivot: [960, 540, 0] as Pt3, distance: 2 * H };
      close(onScreen([item(1, tilt)], corners), project(corners, view));
    }
  });

  test("its move, scale and spin apply after the perspective", () => {
    const moved = {
      positionXPermille: 100,
      scaleXPermille: 500,
      scaleYPermille: 800,
      rotationMilliDegrees: 90_000,
    };
    const flat = onScreen([item(1, STEEP)], corners)!;
    close(
      onScreen([item(1, { ...STEEP, ...moved })], corners),
      flat.map(([x, y]) => [960 + 192 - (y - 540) * 0.8, 540 + (x - 960) * 0.5]),
    );
  });

  test("it turns about the middle of all its layers", () => {
    const small: GraphicsLayer = {
      ...card,
      box: { xPermille: 0, yPermille: 250, widthPermille: 250, heightPermille: 500 },
    };
    const it = item(1, { rotationYMilliDegrees: 60_000 }, { layers: [card, small] });
    // From 0 to 1440 px: the middle, 720, is all that keeps its place.
    close(onScreen([it], [[720, 540, 0]]), [[720, 540]]);
    expect(onScreen([it], [[960, 540, 0]])![0]![0]).toBeLessThan(900);
  });

  test("edge-on it is a line, and past that its far side shows mirrored", () => {
    const [a, b] = onScreen([item(1, { rotationYMilliDegrees: 90_000 })], corners)!;
    expect(a![0]).toBeCloseTo(b![0], 6);
    const [left, right] = onScreen([item(1, { rotationYMilliDegrees: 150_000 })], corners)!;
    expect(left![0]).toBeGreaterThan(right![0]);
  });

  test("a corner within 1 px of the eye hides it, one just further does not", () => {
    // Turned edge-on, the near side is 480 px closer than the pivot.
    const near = (distance: number) =>
      onScreen(
        [
          item(
            1,
            { rotationYMilliDegrees: 90_000 },
            { perspectivePermille: (distance * 1_000) / H },
          ),
        ],
        corners,
      );
    expect(near(480.9)).toBeUndefined();
    expect(near(481.1)).toBeDefined();
  });

  test("an outline reaching behind the eye is cut there", () => {
    const view = { matrix: rotation3d(0, 90_000, 0), pivot: [960, 540, 0] as Pt3, distance: 100 };
    const flat = { x: 960, y: 540, radians: 0, scaleX: 1, scaleY: 1 };
    const matrix = matrixOf([{ placement: flat, view }], W, H);
    const outline = corners.map(([x, y]): [number, number] => [x, y]);
    const cut = outlineOnScreen(outline, matrix);
    expect(cut).toHaveLength(4);
    expect(cut.flat().every(Number.isFinite)).toBe(true);
    expect(
      outlineOnScreen(
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
        matrix,
      ),
    ).toEqual([]);
  });
});

describe("riding a turned leader", () => {
  const badge = item(
    2,
    { positionXPermille: 100, scaleXPermille: 500, scaleYPermille: 500 },
    ride(1),
  );

  test("a follower lies in its leader's plane", () => {
    for (const [tilt] of TILTS) {
      // The badge's corners sit on the card at half size, 192 px right of its middle.
      const onCard = corners.map(([x, y]): Pt3 => [1_152 + (x - 960) / 2, 540 + (y - 540) / 2, 0]);
      close(onScreen([item(1, tilt), badge], corners), onScreen([item(1, tilt)], onCard));
    }
  });

  test("a chain is one perspective: a middle leader that only moves shifts it in the plane", () => {
    const items = [
      item(1, STEEP),
      item(2, { positionYPermille: 100 }, ride(1)),
      item(3, {}, ride(2)),
    ];
    const down = corners.map(([x, y]): Pt3 => [x, y + 108, 0]);
    close(onScreen(items, corners), onScreen([item(1, STEEP)], down));
  });

  test("a turned follower on a turned leader adds up to both turns, seen once", () => {
    const quarter = { rotationYMilliDegrees: 25_000 };
    close(
      onScreen([item(1, quarter), item(2, quarter, ride(1))], corners),
      onScreen([item(1, { rotationYMilliDegrees: 50_000 })], corners),
    );
  });

  test("the topmost turned leader's perspective wins over the follower's own", () => {
    const matrix = (leader: Partial<GraphicsItem>, own: Partial<GraphicsItem>) => {
      const it = attach([item(1, MILD, leader), item(2, STEEP, { ...ride(1), ...own })]);
      return panelMatrix(it, it.transform, 0, W, H);
    };
    const near = { perspectivePermille: 300 };
    expect(matrix({}, near)).toEqual(matrix({}, {}));
    expect(matrix(near, {})).not.toEqual(matrix({}, {}));
  });

  test("a leader's flat place above the turn moves the finished picture", () => {
    const items = [item(1, { positionXPermille: 100 }), item(2, STEEP, ride(1))];
    close(
      onScreen(items, corners),
      onScreen([item(2, STEEP)], corners)!.map(([x, y]) => [x + 192, y]),
    );
  });

  test("a turned controller with no layers tilts about the frame's middle", () => {
    const items = [item(1, STEEP, { layers: [] }), item(2, {}, ride(1))];
    close(onScreen(items, corners), onScreen([item(1, STEEP)], corners));
  });

  test("an upright follower takes only the point", () => {
    const leader = item(1, STEEP);
    const upright = { ...badge, ...ride(1, true) };
    const [at] = onScreen([leader], [[1_152, 540, 0]])!;
    const it = attach([leader, upright]);
    const [place, ...rest] = placements(it, it.transform, 0, W, H);
    expect(rest).toEqual([]);
    expect(place).toMatchObject({ radians: 0, scaleX: 0.5, scaleY: 0.5 });
    expect(place!.x).toBeCloseTo(at![0], 6);
    expect(place!.y).toBeCloseTo(at![1], 6);
    // Behind the eye there is no point to take.
    const close = item(1, { rotationYMilliDegrees: -90_000 }, { perspectivePermille: 100 });
    const lost = attach([
      close,
      { ...upright, transform: { ...upright.transform, positionXPermille: 300 } },
    ]);
    expect(placements(lost, lost.transform, 0, W, H)[0]).toMatchObject({ scaleX: 0, scaleY: 0 });
  });
});

describe("over an item's life", () => {
  const keys = (property: Keyframe["property"], ...values: number[]): Keyframe[] =>
    values.map((value, i) => ({ property, frame: i * 10, value, easing: "linear" }));

  test("only a turn that is ever not zero counts", () => {
    expect(everTurns(item(1))).toBe(false);
    expect(everTurns(item(1, MILD))).toBe(true);
    expect(everTurns(item(1, {}, { keyframes: keys("rotationXMilliDegrees", 0, 0) }))).toBe(false);
    expect(everTurns(item(1, {}, { keyframes: keys("rotationXMilliDegrees", 0, 900) }))).toBe(true);
    // Keys replace the item's own value.
    expect(everTurns(item(1, MILD, { keyframes: keys("rotationXMilliDegrees", 0) }))).toBe(true);
    const x = { rotationXMilliDegrees: 5_000 };
    expect(everTurns(item(1, x, { keyframes: keys("rotationXMilliDegrees", 0) }))).toBe(false);
  });

  test("the magnification is the largest over the whole range", () => {
    expect(panelMagnification(item(1), W, H)).toBeCloseTo(1, 9);
    const grown = item(1, {}, { keyframes: keys("scaleXPermille", 1_000, 3_000, 1_000) });
    expect(panelMagnification(grown, W, H)).toBeCloseTo(3, 9);
    // A turned card's near side is nearer than flat, so larger.
    expect(panelMagnification(item(1, MILD), W, H)).toBeGreaterThan(1);
  });

  test("a repeat's copies are measured over the frames they show", () => {
    const sizes = (it: GraphicsItem) =>
      copiesOf(it).map((copy) => Number(panelMagnification(copy, W, H).toFixed(6)));
    const shrinks = { keyframes: keys("scaleXPermille", 3_000, 1_000) };
    // The leader has shrunk before the later copies' keys start.
    const riders = item(2, {}, { ...ride(1), repeat: { count: 3, delayFrames: 10 } });
    expect(sizes(attach([item(1, {}, shrinks), riders]))).toEqual([3, 3, 3]);
    // Split 20 frames in, after both copies have shrunk.
    const split = item(
      1,
      {},
      {
        ...shrinks,
        range: { in: t(20), out: t(60) },
        repeat: { count: 2, delayFrames: 5, startFrame: 20 },
      },
    );
    expect(sizes(split)).toEqual([1, 1]);
  });
});
