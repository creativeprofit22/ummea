import { describe, expect, test } from "bun:test";
import {
  everBlurs,
  focusOf,
  type FocusLine,
  leaderAttacher,
  leaderKey,
  leaderMoves,
  panelMagnification,
  panelMatrix,
  placements,
} from "./follow";
import { projectSchema } from "./index";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import { projectPanel } from "./panel";
import type { Pt3 } from "./project-3d";
import { copiesOf } from "./repeat";
import { cameraAt, cameraBlurs, cameraMoves, withoutFocus, type Camera } from "./scene-camera";
import type { GraphicsItem, GraphicsLayer, Transform } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
// The eye is 2160 px before the plane looked at.
const [W, H] = [1_920, 1_080];
const card: GraphicsLayer = {
  kind: "rect",
  box: { xPermille: 250, yPermille: 250, widthPermille: 500, heightPermille: 500 },
  color: "#ffffff",
};
const item = (
  n: number,
  extra: Partial<GraphicsItem> = {},
  transform: Partial<Transform> = {},
): GraphicsItem => ({
  id: id(n),
  kind: "graphics",
  range: { in: t(0), out: t(30) },
  transform: { ...IDENTITY_TRANSFORM, ...transform },
  layers: [card],
  ...extra,
});
const middle: Pt3 = [960, 540, 0];
const seen = (camera: Camera, items: GraphicsItem[], points = [middle], frame = 0) => {
  const [it] = copiesOf(leaderAttacher(items, camera)(items.at(-1)!));
  return projectPanel(points, panelMatrix(it!, transformAt(it!, frame), frame, W, H))!;
};
const near = (got: readonly number[], want: readonly number[]) =>
  want.forEach((n, i) => expect(got[i]!).toBeCloseTo(n, 6));

describe("the camera's view", () => {
  test("a sideways move carries a near item further than a far one", () => {
    const moved = (depthPermille: number) =>
      seen({ xPermille: 100 }, [item(1, { depthPermille })])[0]![0] - 960;
    // 192 px to the right, seen from 2160, 3240 and 1620 px away.
    near([moved(0), moved(1_000), moved(-500)], [-192, -128, -256]);
  });

  test("items at one depth keep their relative positions while the camera moves", () => {
    const camera: Camera = {
      keyframes: [
        { property: "xPermille", frame: 0, value: -200, easing: "linear" },
        { property: "xPermille", frame: 20, value: 300 },
        { property: "yPermille", frame: 0, value: 0 },
        { property: "yPermille", frame: 20, value: 80 },
      ],
    };
    const depth = { depthPermille: 700 };
    const gaps = [0, 7, 20].map((frame) => {
      const [a] = seen(camera, [item(1, depth, { positionXPermille: -200 })], [middle], frame);
      const [b] = seen(camera, [item(1, depth, { positionXPermille: 150 })], [middle], frame);
      return [b![0] - a![0], b![1] - a![1]];
    });
    for (const gap of gaps) near(gap, [(672 * 2_160) / (2_160 + 756), 0]);
  });

  test("moving in enlarges the plane looked at, about the point looked at", () => {
    const camera = { xPermille: 100, zPermille: 1_000 };
    const points: Pt3[] = [
      [1_152, 540, 0],
      [1_252, 640, 0],
    ];
    const [at, off] = seen(camera, [item(1, { depthPermille: 0 })], points);
    near(at!, [960, 540]);
    near(off!, [1_160, 740]);
  });

  test("a turn goes round the point looked at, signed as an item's own", () => {
    const camera = { xPermille: 100, rotationYMilliDegrees: 30_000 };
    const points: Pt3[] = [
      [1_152, 540, 0],
      [1_632, 540, 0],
    ];
    const [at, right] = seen(camera, [item(1, { depthPermille: 0 })], points);
    near(at!, [960, 540]);
    // Its right side goes away: 480 px out is 240 px further.
    near(right!, [960 + (480 * Math.cos(Math.PI / 6) * 2_160) / 2_400, 540]);
    const own = seen(
      {},
      [item(1, { depthPermille: 0 }, { rotationYMilliDegrees: 30_000 })],
      [[1_440, 540, 0]],
    );
    near(own[0]!, right!);
  });

  test("a card level with the eye or behind it is not shown", () => {
    const at = (zPermille: number) => seen({ zPermille }, [item(1, { depthPermille: 0 })]);
    expect(at(1_999)).toBeDefined();
    expect(at(2_000)).toBeUndefined();
    expect(at(3_000)).toBeUndefined();
  });

  test("an item without a depth, or in a sequence without a camera, stays as it was", () => {
    const [flat, deep] = [item(1), item(1, { depthPermille: 300 })];
    expect(leaderAttacher([flat], { xPermille: 100 })(flat)).toBe(flat);
    expect(leaderAttacher([deep])(deep)).toBe(deep);
  });

  test("only keys with different values move it, and what is under it", () => {
    const keyed = (...values: number[]): Camera => ({
      keyframes: values.map((value, i) => ({ property: "zPermille", frame: i * 10, value })),
    });
    expect([{}, { xPermille: 5 }, keyed(5), keyed(5, 5), keyed(5, 6)].map(cameraMoves)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
    const deep = item(1, { depthPermille: 0 });
    const items = [deep, item(2, { follow: { itemId: id(1) } }), item(3)];
    const moves = (camera: Camera) =>
      items.map((i) => {
        const it = leaderAttacher(items, camera)(i);
        expect(leaderKey(it, 2) !== leaderKey(it, 8)).toBe(leaderMoves(it));
        return leaderMoves(it);
      });
    expect(moves(keyed(0, 500))).toEqual([true, true, false]);
    expect(moves(keyed(500))).toEqual([false, false, false]);
  });
});

describe("with follow, path and repeat", () => {
  const camera = { xPermille: 120, yPermille: -40, zPermille: 300, rotationYMilliDegrees: 25_000 };
  const lead = item(1, { depthPermille: 400 }, { rotationXMilliDegrees: 20_000 });

  test("a follower lies in its leader's plane, at its depth", () => {
    const rider = item(2, { follow: { itemId: id(1) } }, { positionXPermille: 100 });
    const [corner] = seen(camera, [lead, rider], [[480, 270, 0]]);
    near(corner!, seen(camera, [lead], [[672, 270, 0]])[0]!);
  });

  test("an upright follower takes its leader's point and stays level at its own size", () => {
    const rider = item(
      2,
      { follow: { itemId: id(1), upright: true } },
      { positionXPermille: 100, scaleXPermille: 500, scaleYPermille: 500 },
    );
    const it = leaderAttacher([lead, rider], camera)(rider);
    const [place, ...rest] = placements(it, it.transform, 0, W, H);
    expect(rest).toEqual([]);
    expect(place).toMatchObject({ radians: 0, scaleX: 0.5, scaleY: 0.5 });
    near([place!.x, place!.y], seen(camera, [lead], [[1_152, 540, 0]])[0]!);
  });

  test("a path carries the item in its own plane", () => {
    const along = {
      type: "line" as const,
      points: [
        [500, 500],
        [700, 600],
      ] as [number, number][],
    };
    const depth = { depthPermille: 400 };
    const ridden = seen(camera, [item(1, { ...depth, path: { along } }, { pathPermille: 1_000 })]);
    const placed = { positionXPermille: 200, positionYPermille: 100 };
    near(ridden[0]!, seen(camera, [item(1, depth, placed)])[0]!);
  });

  test("each repeat copy is its own panel, a step along the item's plane", () => {
    const row = item(1, { depthPermille: 400, repeat: { count: 3, step: [150, 0] } });
    const copies = copiesOf(leaderAttacher([row], camera)(row));
    expect(copies).toHaveLength(3);
    copies.forEach((copy, i) => {
      const [at] = projectPanel([middle], panelMatrix(copy, copy.transform, 0, W, H))!;
      const alone = item(1, { depthPermille: 400 }, { positionXPermille: 150 * i });
      near(at!, seen(camera, [alone])[0]!);
    });
  });

  test("delayed copies are sized for the closest the camera is while they show", () => {
    const pullBack: Camera = {
      keyframes: [
        { property: "zPermille", frame: 0, value: 1_000, easing: "linear" },
        { property: "zPermille", frame: 60, value: 0 },
      ],
    };
    const row = item(1, {
      range: { in: t(0), out: t(120) },
      depthPermille: 0,
      repeat: { count: 3, delayFrames: 30 },
    });
    const copies = copiesOf(leaderAttacher([row], pullBack)(row));
    near(
      copies.map((copy) => panelMagnification(copy, W, H)),
      [2, 2, 2],
    );
    expect(copies.map((copy) => copy.range.in.value)).toEqual([0, 30, 60]);
  });
});

describe("focus", () => {
  // 10 permille of the height is 10.8 px at most; the eye is 2160 px before the plane looked at.
  const soft = (extra: Camera = {}): Camera => ({ blurPermille: 10, ...extra });
  const line = (camera: Camera, items: GraphicsItem[], frame = 0, focusFrame = frame) => {
    const it = leaderAttacher(items, camera)(items.at(-1)!);
    return focusOf(it, transformAt(it, frame), frame, focusFrame, W, H) as FocusLine | undefined;
  };
  const blurAt = (camera: Camera, items: GraphicsItem[], [x, y] = [960, 540]) => {
    const [a, b, c] = line(camera, items)!;
    return Math.abs(a * x! + b * y! + c);
  };
  const cube: GraphicsLayer = {
    kind: "shape",
    geometry: {
      type: "polygon",
      points: [
        [400, 400, 0],
        [600, 400, 0],
        [600, 600, 500],
      ],
    },
    stroke: "#ffffff",
    strokeWidthPermille: 2,
    fill: "#ffffff",
  };

  test("zero at the focus, growing either side of it", () => {
    const at = (depthPermille: number) =>
      blurAt(soft({ focusPermille: 500 }), [item(1, { depthPermille })]);
    // 2700 px away is sharp; 3240 and 2160 px are 540 px either side.
    near([at(500), at(1_000), at(0)], [0, (10.8 * 540) / 3_240, (10.8 * 540) / 2_160]);
    expect(at(2_000)).toBeGreaterThan(at(1_000));
    expect(at(-400)).toBeGreaterThan(at(0));
  });

  test("a tilted panel is softer towards its far edge, exactly as far as each point is", () => {
    const tilted = item(1, { depthPermille: 0 }, { rotationYMilliDegrees: 40_000 });
    for (const x of [480, 700, 960, 1_440]) {
      const [at] = seen({}, [tilted], [[x, 540, 0]]);
      const further = (x - 960) * Math.sin((40 * Math.PI) / 180);
      near([blurAt(soft(), [tilted], at)], [Math.abs((10.8 * further) / (2_160 + further))]);
    }
  });

  test("moving in keeps the same thing sharp", () => {
    const card = item(1, { depthPermille: 300 });
    for (const zPermille of [0, 700, -900])
      near([blurAt(soft({ focusPermille: 300, zPermille }), [card])], [0]);
  });

  test("one even blur for an upright follower, a bare shape with depth and particles", () => {
    const lead = item(1, { depthPermille: 600 }, { rotationYMilliDegrees: 50_000 });
    const rider = item(
      2,
      { follow: { itemId: id(1), upright: true } },
      { positionXPermille: 150, scaleXPermille: 500 },
    );
    const badge = item(3, { follow: { itemId: id(2) } }, { positionXPermille: 90 });
    const sits = seen(soft(), [lead], [[1_248, 540, 0]])[0]!;
    const under = blurAt(soft(), [lead], sits);
    expect(under).toBeGreaterThan(1);
    for (const items of [
      [lead, rider],
      [lead, rider, badge],
    ]) {
      const [a, b, c] = line(soft(), items)!;
      near([a, b, Math.abs(c)], [0, 0, under]);
    }
    const dust: GraphicsLayer = {
      kind: "particles",
      seed: 1,
      source: { type: "area", box: card.box },
      ratePerSecond: 10,
      lifetimeMs: 1_000,
      speedPermille: 100,
      directionDeg: 0,
      spreadDeg: 90,
      sizePermille: [40, 40],
      opacityPermille: [1_000, 1_000],
      colors: ["#ffffff"],
      shape: "dot",
    };
    const turn = { rotationYMilliDegrees: 50_000 };
    for (const layers of [[cube], [dust]]) {
      const [a, b, c] = line(soft(), [item(1, { depthPermille: 600, layers }, turn)])!;
      expect([a, b]).toEqual([0, 0]);
      expect(Math.abs(c)).toBeGreaterThan(1);
    }
  });

  test("a shape with depth on a flat layer goes soft along that layer", () => {
    const turn = { rotationYMilliDegrees: 50_000 };
    const solid = [item(1, { depthPermille: 600, layers: [card, cube] }, turn)];
    const [near, far] = seen(soft(), solid, [
      [600, 540, 0],
      [1_320, 540, 0],
    ]);
    expect(blurAt(soft(), solid, far)).toBeGreaterThan(blurAt(soft(), solid, near) + 1);
  });

  test("nothing without a depth, a camera, a strength, or for one blurred evenly behind the eye", () => {
    const deep = item(1, { depthPermille: 900 });
    expect(line(soft(), [item(1)])).toBeUndefined();
    expect(line({ focusPermille: 300 }, [deep])).toBeUndefined();
    expect(line(soft({ zPermille: 3_500 }), [{ ...deep, layers: [cube] }])).toBeUndefined();
    const edgeOn = item(1, { depthPermille: 0 }, { rotationYMilliDegrees: 90_000 });
    expect(line(soft(), [edgeOn])!.every(Number.isFinite)).toBe(true);
    const [it] = [leaderAttacher([deep])(deep)];
    expect(focusOf(it!, it!.transform, 0, 0, W, H)).toBeUndefined();
  });

  const keyed = (property: "focusPermille" | "blurPermille", from: number, to: number) => [
    { property, frame: 0, value: from, easing: "linear" },
    { property, frame: 10, value: to },
  ];

  test("whether it blurs is decided over its whole life, and an overshoot never goes below 0", () => {
    const rising = { keyframes: keyed("blurPermille", 0, 20) };
    expect([{}, { focusPermille: 5 }, rising, soft()].map(cameraBlurs)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(cameraBlurs(soft({ keyframes: keyed("blurPermille", 0, 0) }))).toBe(false);
    const deep = item(1, { depthPermille: 900 });
    const upright = item(2, { follow: { itemId: id(1), upright: true } });
    const attach = leaderAttacher([deep, upright, item(3)], rising);
    expect([deep, upright, item(3)].map((i) => everBlurs(attach(i)))).toEqual([true, true, false]);
    const bouncing: Camera = {
      focusPermille: 400,
      keyframes: [
        { property: "blurPermille", frame: 0, value: 20, easing: "spring(0.3,500)" },
        { property: "blurPermille", frame: 30, value: 0 },
      ],
    };
    const poses = Array.from({ length: 31 }, (_, frame) => cameraAt(bouncing, frame));
    expect(Math.min(...poses.map((p) => p.blurPermille))).toBe(0);
    expect(poses.slice(1, 25).some((p) => p.blurPermille === 0)).toBe(true);
    expect(poses[30]).toMatchObject({ blurPermille: 0, focusPermille: 0 });
  });

  test("a focus change moves it only while something blurs, and is held at the focus frame", () => {
    const pull = keyed("focusPermille", 0, 900);
    const deep = item(1, { depthPermille: 900 });
    expect(cameraMoves({ keyframes: pull })).toBe(false);
    expect(cameraMoves(soft({ keyframes: pull }))).toBe(true);
    expect(cameraMoves(withoutFocus(soft({ keyframes: pull })))).toBe(false);
    const camera = soft({ keyframes: pull });
    const it = leaderAttacher([deep], camera)(deep);
    expect(leaderKey(it, 4)).not.toBe(leaderKey(it, 5));
    expect(leaderKey(it, 4.75, 5)).toBe(leaderKey(it, 5));
    expect(line(camera, [deep], 4.75, 5)).toEqual(line(camera, [deep], 5));
  });
});

describe("saving it", () => {
  const parse = (camera?: unknown, extra: object = {}) =>
    projectSchema.safeParse({
      id: id(99),
      name: "Demo",
      assets: [],
      sequences: [
        {
          id: id(10),
          name: "Main",
          rate: { numerator: 30, denominator: 1 },
          width: W,
          height: H,
          audioSampleRate: 48_000,
          tracks: [{ id: id(20), kind: "graphics", items: [{ ...item(1), ...extra }] }],
          ...(camera === undefined ? {} : { camera }),
        },
      ],
      activeSequenceId: id(10),
    });
  const refused = (camera: unknown, extra?: object) =>
    parse(camera, extra).error?.issues.map((issue) => issue.message);
  const key = (frame: number, extra: object = {}) => ({
    property: "xPermille",
    frame,
    value: 0,
    ...extra,
  });

  test("every field is optional, and keys may run past the items", () => {
    const focus = { focusPermille: -300, blurPermille: 12 };
    const pull = { keyframes: [key(0, { property: "blurPermille", value: 9 })] };
    for (const camera of [
      undefined,
      {},
      { zPermille: 200 },
      { keyframes: [key(0), key(9_999)] },
      focus,
      pull,
    ])
      expect(refused(camera)).toBeUndefined();
    for (const depthPermille of [0, -300, 4_000])
      expect(refused({}, { depthPermille })).toBeUndefined();
  });

  test("a misspelt field, a bad key and an unknown easing are refused by name", () => {
    expect(refused({ zoomPermille: 5 })).toEqual(['Unrecognized key: "zoomPermille"']);
    expect(refused({ keyframes: [key(0, { property: "scaleXPermille" })] })![0]).toContain(
      '"xPermille"',
    );
    expect(refused({ keyframes: [key(5), key(5)] })![0]).toContain("strictly increase");
    expect(refused({ keyframes: [key(0, { value: 2_000_000 })] })).toEqual([
      "Keyframe value is out of range for xPermille",
    ]);
    expect(refused({ blurPermille: -1 })![0]).toContain("Too small");
    expect(refused({ keyframes: [key(0, { property: "blurPermille", value: -1 })] })).toEqual([
      "Keyframe value is out of range for blurPermille",
    ]);
    expect(refused({ keyframes: [key(0, { easing: "wobble" })] })![0]).toContain("Unknown easing");
    expect(refused({}, { depthPermille: 0.5 })![0]).toContain("Invalid depthPermille");
  });
});
