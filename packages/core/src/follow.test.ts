import { describe, expect, test } from "bun:test";
import { leaderAttacher, leaderKey, leaderMoves, placements, type Leader } from "./follow";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import { copiesOf } from "./repeat";
import type { GraphicsItem, Keyframe, Transform } from "./timeline";
import { TRANSFORM_PROPERTIES } from "./timeline-items";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const W = 1_000;
const H = 500;
const item = (
  n: number,
  transform: Partial<Transform> = {},
  extra: Partial<GraphicsItem> = {},
): GraphicsItem => ({
  id: id(n),
  kind: "graphics",
  range: { in: t(0), out: t(60) },
  transform: { ...IDENTITY_TRANSFORM, ...transform },
  layers: [],
  ...extra,
});
const follow = (n: number, upright?: boolean) => ({
  follow: { itemId: id(n), ...(upright === undefined ? {} : { upright }) },
});
const slide: Keyframe[] = [
  { property: "positionXPermille", frame: 0, value: 0, easing: "linear" },
  { property: "positionXPermille", frame: 10, value: 100 },
];
const attach = (items: GraphicsItem[], n: number) =>
  leaderAttacher(items)(items.find((i) => i.id === id(n))!);

// Where a point drawn at (x, y) from the frame centre lands, also from the centre.
function lands(on: GraphicsItem & { leader?: Leader }, frame: number, x = 0, y = 0) {
  for (const p of placements(on, transformAt(on, frame), frame, W, H).reverse()) {
    const [sx, sy] = [x * p.scaleX, y * p.scaleY];
    x = p.x - W / 2 + sx * Math.cos(p.radians) - sy * Math.sin(p.radians);
    y = p.y - H / 2 + sx * Math.sin(p.radians) + sy * Math.cos(p.radians);
  }
  return [Math.round(x * 1e6) / 1e6 + 0, Math.round(y * 1e6) / 1e6 + 0];
}

describe("placements", () => {
  test("a follower rides its leader and keeps its own offset", () => {
    const f = attach(
      [item(1, {}, { keyframes: slide }), item(2, { positionYPermille: 100 }, follow(1))],
      2,
    );
    expect([0, 5, 10].map((frame) => lands(f, frame))).toEqual([
      [0, 50],
      [50, 50],
      [100, 50],
    ]);
  });

  test("its own keys add on top of the leader's", () => {
    const f = attach(
      [item(1, {}, { keyframes: slide }), item(2, {}, { ...follow(1), keyframes: slide })],
      2,
    );
    expect(lands(f, 5)).toEqual([100, 0]);
  });

  test("the leader's turn and uneven scale carry the follower's offset and content", () => {
    const leader = item(1, {
      rotationMilliDegrees: 90_000,
      scaleXPermille: 2_000,
      scaleYPermille: 500,
    });
    const f = attach([leader, item(2, { positionXPermille: 100 }, follow(1))], 2);
    // x 100 px doubles to 200, then turns to point down; y 10 px halves, then points left.
    expect(lands(f, 0)).toEqual([0, 200]);
    expect(lands(f, 0, 0, 10)).toEqual([-5, 200]);
  });

  test("a leader can follow another leader", () => {
    const items = [
      item(1, { rotationMilliDegrees: 90_000 }),
      item(2, { positionXPermille: 100, rotationMilliDegrees: 90_000 }, follow(1)),
      item(3, { positionXPermille: 50 }, follow(2)),
    ];
    expect(lands(attach(items, 3), 0)).toEqual([-50, 100]);
  });

  test("upright takes the leader's point only, at either level", () => {
    const top = item(1, { rotationMilliDegrees: 90_000, scaleXPermille: 2_000 });
    const items = [
      top,
      item(2, { positionXPermille: 100 }, follow(1, true)),
      item(3, { positionXPermille: 50 }, follow(2)),
      item(4, { positionXPermille: 100 }, follow(1)),
      item(5, { positionXPermille: 50 }, follow(4, true)),
    ];
    // The point rides the turn, its content stays level and at its own size.
    expect(lands(attach(items, 2), 0)).toEqual([0, 200]);
    expect(lands(attach(items, 2), 0, 10, 0)).toEqual([10, 200]);
    expect(lands(attach(items, 3), 0)).toEqual([50, 200]);
    expect(lands(attach(items, 5), 0)).toEqual([0, 300]);
    expect(lands(attach(items, 5), 0, 10, 0)).toEqual([10, 300]);
  });

  test("the leader's drift carries the follower", () => {
    const drift = {
      startFrame: 0,
      endFrame: 60,
      easing: "linear",
      scalePermille: 2_000,
      xPermille: 0,
      yPermille: 0,
      pivotXPermille: 0,
      pivotYPermille: 0,
    };
    const f = attach([item(1, {}, { drift }), item(2, { positionXPermille: 100 }, follow(1))], 2);
    expect(lands(f, 30)).toEqual([150, 0]);
    expect(leaderMoves(f)).toBe(true);
  });

  test("outside the leader's range its first or last pose holds", () => {
    const leader = item(1, {}, { keyframes: slide, range: { in: t(20), out: t(30) } });
    const f = attach([leader, item(2, {}, follow(1))], 2);
    expect([0, 20, 25, 30, 59].map((frame) => lands(f, frame)[0])).toEqual([0, 0, 50, 100, 100]);
  });

  const drifts = (startFrame: number, endFrame: number) => ({
    startFrame,
    endFrame,
    easing: "linear",
    scalePermille: 1_000,
    xPermille: 600,
    yPermille: 0,
    pivotXPermille: 0,
    pivotYPermille: 0,
  });

  test("a drifting leader holds its pose once it has ended", () => {
    const leader = item(1, {}, { drift: drifts(0, 60), range: { in: t(0), out: t(30) } });
    // The middle leader outlives the top one, and each stops at its own end.
    const middle = item(
      2,
      {},
      { ...follow(1), drift: drifts(0, 60), range: { in: t(0), out: t(45) } },
    );
    const items = [leader, middle, item(3, {}, follow(1)), item(4, {}, follow(2))];
    const [f, chained] = [attach(items, 3), attach(items, 4)];
    expect([15, 30, 45, 59].map((frame) => lands(f, frame)[0])).toEqual([150, 300, 300, 300]);
    expect([15, 30, 45, 59].map((frame) => lands(chained, frame)[0])).toEqual([300, 600, 750, 750]);
    expect(leaderKey(f, 59)).toBe(leaderKey(f, 30));
    expect(leaderKey(f, 29)).not.toBe(leaderKey(f, 30));
    expect(leaderKey(chained, 40)).not.toBe(leaderKey(chained, 45));
    expect(leaderKey(chained, 59)).toBe(leaderKey(chained, 45));
  });

  test("a leader already drifting at its start holds that pose before it", () => {
    const leader = item(1, {}, { drift: drifts(-30, 30), range: { in: t(30), out: t(60) } });
    const f = attach([leader, item(2, {}, follow(1))], 2);
    expect([0, 15, 30, 45].map((frame) => lands(f, frame)[0])).toEqual([300, 300, 300, 450]);
    expect(leaderKey(f, 0)).toBe(leaderKey(f, 30));
  });
});

describe("paths", () => {
  // From the centre, 200 px right, then 200 px down.
  const bend = {
    type: "line" as const,
    points: [
      [500, 500],
      [700, 500],
      [700, 900],
    ] as [number, number][],
  };
  const trip: Keyframe[] = [
    { property: "pathPermille", frame: 0, value: 0, easing: "linear" },
    { property: "pathPermille", frame: 10, value: 1_000 },
  ];
  const travel = { path: { along: bend }, keyframes: trip };
  const facing = { path: { along: bend, face: true }, keyframes: trip };

  test("own position, turn and scale apply on top; facing turns the offset too", () => {
    const own = { positionYPermille: 100, scaleXPermille: 2_000 };
    const [flat, faced] = [item(1, own, travel), item(1, own, facing)];
    expect([0, 5, 10].map((f) => lands(flat, f))).toEqual([
      [0, 50],
      [200, 50],
      [200, 250],
    ]);
    expect(lands(flat, 10, 10, 0)).toEqual([220, 250]);
    expect(lands(faced, 0)).toEqual([0, 50]);
    expect(lands(faced, 10)).toEqual([150, 200]);
    expect(lands(faced, 10, 10, 0)).toEqual([150, 220]);
    const turned = item(1, { rotationMilliDegrees: 90_000 }, facing);
    expect(lands(turned, 10, 10, 0)).toEqual([190, 200]);
  });

  test("a follower rides a facing leader; upright takes its point only", () => {
    const items = [
      item(1, {}, facing),
      item(2, { positionXPermille: 50 }, follow(1)),
      item(3, { positionXPermille: 50 }, follow(1, true)),
    ];
    const [rider, upright] = [attach(items, 2), attach(items, 3)];
    expect([0, 10].map((f) => lands(rider, f))).toEqual([
      [50, 0],
      [200, 250],
    ]);
    expect(lands(rider, 10, 10, 0)).toEqual([200, 260]);
    expect(lands(upright, 10)).toEqual([200, 250]);
    expect(lands(upright, 10, 10, 0)).toEqual([210, 250]);
    expect(leaderMoves(rider)).toBe(true);
    expect(leaderKey(rider, 4)).not.toBe(leaderKey(rider, 5));
    expect(leaderKey(rider, 10)).toBe(leaderKey(rider, 20));
  });

  test("an item can travel inside the leader it follows", () => {
    const leader = item(1, { rotationMilliDegrees: 90_000, positionXPermille: 100 });
    const f = attach([leader, item(2, {}, { ...travel, ...follow(1) })], 2);
    expect([0, 5, 10].map((frame) => lands(f, frame))).toEqual([
      [100, 0],
      [100, 200],
      [-100, 200],
    ]);
  });
});

describe("attaching leaders", () => {
  test("the key follows the whole chain's pose, and only position, scale and angle", () => {
    const fade: Keyframe[] = [
      { property: "opacityPermille", frame: 0, value: 0 },
      { property: "opacityPermille", frame: 10, value: 1_000 },
    ];
    const items = [
      item(1, {}, { keyframes: slide }),
      item(2, {}, { ...follow(1), keyframes: fade }),
      item(3, {}, follow(2)),
    ];
    const f = attach(items, 3);
    expect(leaderKey(f, 4)).not.toBe(leaderKey(f, 5));
    expect(leaderKey(f, 10)).toBe(leaderKey(f, 20));
    expect(leaderKey(attach([items[1]!, item(1), items[2]!], 3), 2)).toBe(
      leaderKey(attach([items[1]!, item(1), items[2]!], 3), 5),
    );
    expect(leaderMoves(attach([item(1), item(2, {}, follow(1))], 2))).toBe(false);
  });

  test("a leader moves its followers only by keys they inherit, at any level", () => {
    const moves = (property: Keyframe["property"]) => {
      const keyframes: Keyframe[] = [
        { property, frame: 0, value: 0 },
        { property, frame: 10, value: 500 },
      ];
      const items = [item(1, {}, { keyframes }), item(2, {}, follow(1)), item(3, {}, follow(2))];
      const [direct, chained] = [attach(items, 2), attach(items, 3)];
      expect(leaderMoves(chained)).toBe(leaderMoves(direct));
      expect(leaderKey(direct, 0) !== leaderKey(direct, 10)).toBe(leaderMoves(direct));
      return leaderMoves(direct);
    };
    expect(TRANSFORM_PROPERTIES.filter(moves)).toEqual([
      "positionXPermille",
      "positionYPermille",
      "scaleXPermille",
      "scaleYPermille",
      "rotationMilliDegrees",
      "rotationXMilliDegrees",
      "rotationYMilliDegrees",
      "rotationZMilliDegrees",
      "pathPermille",
    ]);
  });

  test("a morph moves followers only of a turned leader that morphs, as it moves its middle", () => {
    const morphing: Keyframe[] = [
      { property: "morphPermille", frame: 0, value: 0, easing: "linear" },
      { property: "morphPermille", frame: 10, value: 1_000 },
    ];
    const blob: GraphicsItem["layers"] = [
      {
        kind: "shape",
        geometry: { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 },
        morphTo: { type: "ellipse", centre: [700, 500], rx: 100, ry: 100 },
        stroke: "#ffffff",
        strokeWidthPermille: 5,
      },
    ];
    const rider = (leader: Partial<Transform>, layers = blob) =>
      attach([item(1, leader, { keyframes: morphing, layers }), item(2, {}, follow(1))], 2);
    const turned = { rotationYMilliDegrees: 40_000 };
    expect(leaderMoves(rider(turned))).toBe(true);
    expect(leaderKey(rider(turned), 0)).not.toBe(leaderKey(rider(turned), 5));
    for (const still of [rider({}), rider(turned, [])]) {
      expect(leaderMoves(still)).toBe(false);
      expect(leaderKey(still, 0)).toBe(leaderKey(still, 5));
    }
  });

  test("an item that follows nothing is returned as it is", () => {
    const plain = item(1);
    expect(leaderAttacher([plain])(plain)).toBe(plain);
    expect(leaderKey(plain, 0)).toBe("");
  });

  test("drawing a follower without its leader fails instead of misplacing it", () => {
    const lost = item(2, {}, follow(1));
    expect(() => placements(lost, lost.transform, 0, W, H)).toThrow(`follow, ${id(1)}`);
    expect(() => leaderAttacher([lost])(lost)).toThrow("can't be followed");
  });
});

describe("repeat and follow", () => {
  const turned = item(1, { positionXPermille: 100, rotationMilliDegrees: 90_000 });
  const row = { repeat: { count: 3, step: [100, 0] as [number, number] } };
  const places = (upright?: boolean) =>
    copiesOf(attach([turned, item(2, {}, { ...follow(1, upright), ...row })], 2)).map((copy) => {
      const [x, y] = lands(copy, 0);
      const [right, below] = lands(copy, 0, 10);
      return [x, y, right! - x!, below! - y!];
    });

  test("copies ride a turning leader as one row, or stay level with upright", () => {
    expect(places()).toEqual([
      [100, 0, 0, 10],
      [100, 100, 0, 10],
      [100, 200, 0, 10],
    ]);
    expect(places(true)).toEqual([
      [100, 0, 10, 0],
      [100, 100, 10, 0],
      [100, 200, 10, 0],
    ]);
  });

  test("a follower rides a repeated leader's first copy, at that copy's size and time", () => {
    const sizes: [number, number][] = [
      [500, 500],
      [1_000, 1_000],
    ];
    const lead = (startFrame?: number) =>
      item(
        1,
        {},
        {
          keyframes: slide,
          repeat: { ...row.repeat, sizes, delayFrames: 4, ...(startFrame && { startFrame }) },
        },
      );
    const rider = (startFrame?: number) =>
      attach([lead(startFrame), item(2, { positionYPermille: 100 }, follow(1))], 2);
    for (const startFrame of [undefined, 5])
      for (const frame of [0, 3, 8, 59])
        expect(lands(rider(startFrame), frame)).toEqual(
          lands(copiesOf(lead(startFrame))[0]!, frame, 0, 50),
        );
    expect(lands(rider(), 5)).toEqual([50, 25]);
    expect(lands(rider(5), 0)).toEqual([50, 25]);
    expect(leaderKey(rider(5), 0)).toBe(leaderKey(rider(), 5));
  });
});
