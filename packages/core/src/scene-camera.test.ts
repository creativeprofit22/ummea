import { describe, expect, test } from "bun:test";
import {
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
import { cameraMoves, type Camera } from "./scene-camera";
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
    for (const camera of [undefined, {}, { zPermille: 200 }, { keyframes: [key(0), key(9_999)] }])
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
    expect(refused({ keyframes: [key(0, { easing: "wobble" })] })![0]).toContain("Unknown easing");
    expect(refused({}, { depthPermille: 0.5 })![0]).toContain("Invalid depthPermille");
  });
});
