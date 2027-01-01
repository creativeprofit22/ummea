import { describe, expect, test } from "bun:test";
import { angleOf, bendSight, seenThrough, softnessAt, STILL } from "./bend";
import {
  focusOf,
  leaderAttacher,
  leaderKey,
  panelMagnification,
  panelMatrix,
  placements,
  type Leader,
} from "./follow";
import { glowMoments, glowRoom, glowSteps } from "./glow";
import { applyCommands, projectSchema, type Command, type Project } from "./index";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import { extentOnDrum, isBentMatrix, projectPanel, throughPanel, type BentMatrix } from "./panel";
import type { Pt3 } from "./project-3d";
import { copiesOf } from "./repeat";
import type { Camera } from "./scene-camera";
import type { Pt } from "./shape-morph";
import type { GraphicsItem, GraphicsLayer, Keyframe, Transform } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const [W, H] = [1_920, 1_080];
const MIDDLE: Pt = [960, 540];
const rect = (x: number, width: number, y = 250, height = 500): GraphicsLayer => ({
  kind: "rect",
  box: { xPermille: x, yPermille: y, widthPermille: width, heightPermille: height },
  color: "#ffffff",
});
const card = rect(250, 500);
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
const attach = (items: GraphicsItem[], camera?: Camera): GraphicsItem & { leader?: Leader } =>
  leaderAttacher(items, camera)(items.at(-1)!);
const matrixFor = (items: GraphicsItem[], frame = 0, camera?: Camera) => {
  const it = attach(items, camera);
  return panelMatrix(it, transformAt(it, frame), frame, W, H);
};
const bentFor = (...from: Parameters<typeof matrixFor>): BentMatrix => {
  const matrix = matrixFor(...from);
  if (!isBentMatrix(matrix)) throw new Error("not bent");
  return matrix;
};
const seen = (items: GraphicsItem[], ...points: Pt[]) =>
  projectPanel(
    points.map(([x, y]): Pt3 => [x, y, 0]),
    matrixFor(items),
  )!;
const TILT = { rotationXMilliDegrees: 8_000, rotationYMilliDegrees: 35_000 };
const near = (got: readonly number[], want: readonly number[], digits = 6) =>
  got.forEach((v, n) => expect(v).toBeCloseTo(want[n]!, digits));
const keys = (property: Keyframe["property"], from: number, to: number): Keyframe[] => [
  { property, frame: 0, value: from, easing: "linear" },
  { property, frame: 20, value: to },
];

describe("the drum", () => {
  test("plus turns both sides away, minus brings them nearer, and the middle stays", () => {
    const sides: Pt[] = [[480, 270], [1_440, 270], MIDDLE];
    const [left, right, middle] = seen([item(1, {}, { bendPermille: 1_000 })], ...sides);
    expect(left![0]).toBeGreaterThan(480);
    expect(left![1]).toBeGreaterThan(270);
    near([right![0]], [1_920 - left![0]]);
    near(middle!, MIDDLE);
    const [inner, , stays] = seen([item(1, {}, { bendPermille: -1_000 })], ...sides);
    expect(inner![1]).toBeLessThan(270);
    near(stays!, MIDDLE);
  });

  test("nearly flat, it lands where the tilted plane does", () => {
    const places: Pt[] = [[480, 270], [1_440, 810], [700, 600], MIDDLE];
    for (const tilt of [{}, TILT])
      for (const bendPermille of [100_000, -100_000]) {
        const bent = seen([item(1, tilt, { bendPermille })], ...places);
        // A turn too slight to see gives the flat one its perspective.
        const flat = seen([item(1, { rotationXMilliDegrees: 1, ...tilt })], ...places);
        bent.forEach(([x, y], n) =>
          expect(Math.hypot(x - flat[n]![0], y - flat[n]![1])).toBeLessThan(1),
        );
      }
  });

  test("the arctangent is right to 3e-8 all round", () => {
    for (let n = -1_000; n <= 1_000; n++) {
      const a = (n / 1_000) * Math.PI;
      const [y, x] = [Math.sin(a), Math.cos(a)];
      expect(Math.abs(angleOf(y, x) - Math.atan2(y, x))).toBeLessThan(3e-8);
    }
    expect(angleOf(0, 0)).toBe(0);
  });

  test("a pixel leads back to the place of the item it shows, and its steps are right", () => {
    const camera: Camera = { rotationYMilliDegrees: 15_000, zPermille: 300 };
    const chains: [GraphicsItem[], Camera?][] = [500, -900, 100_000, -100_000].flatMap(
      (bendPermille): [GraphicsItem[], Camera?][] => [
        [[item(1, {}, { bendPermille })]],
        [[item(1, TILT, { bendPermille })]],
        [[item(1, TILT, { bendPermille, depthPermille: 200 })], camera],
        [
          [
            item(1, { rotationZMilliDegrees: 90_000 }, { bendPermille }),
            item(2, { positionXPermille: 90, rotationMilliDegrees: 30_000 }, ride(1)),
          ],
        ],
      ],
    );
    const out = new Float64Array(6);
    for (const [items, lens] of chains) {
      const matrix = bentFor(items, 0, lens);
      const sight = bendSight(matrix, MIDDLE, STILL)!;
      for (const at of [MIDDLE, [900, 400], [1_050, 700]] as Pt[]) {
        const [x, y, w] = throughPanel(matrix, [...at, 0]);
        expect(seenThrough(sight, x / w, y / w, out)).toBe(true);
        near([...out.subarray(0, 2)], at, 2);
        const [u, v, ...steps] = out as unknown as number[];
        for (const [k, step] of [
          [0, [0.01, 0]],
          [1, [0, 0.01]],
        ] as const) {
          seenThrough(sight, x / w + step[0]!, y / w + step[1]!, out);
          near([(out[0]! - u!) / 0.01, (out[1]! - v!) / 0.01], steps.slice(2 * k, 2 * k + 2), 1);
        }
      }
    }
  });

  test("a line of sight past the drum's edge shows nothing", () => {
    const sight = bendSight(bentFor([item(1, {}, { bendPermille: 300 })]), MIDDLE, STILL)!;
    const out = new Float64Array(6);
    expect(seenThrough(sight, 960 + 280, 540, out)).toBe(true);
    expect(seenThrough(sight, 960 + 290, 540, out)).toBe(false);
  });

  test("the box round it holds its curved sides", () => {
    for (const bendPermille of [700, -700]) {
      const matrix = bentFor([item(1, { rotationXMilliDegrees: 50_000 }, { bendPermille })]);
      const outline: Pt[] = [
        [480, 270],
        [1_440, 270],
        [1_440, 810],
        [480, 810],
      ];
      const box = extentOnDrum(outline, matrix)!;
      for (let n = 0; n <= 1_000; n++)
        for (const y of [270, 810]) {
          const [x, v, w] = throughPanel(matrix, [480 + 0.96 * n, y, 0]);
          expect(x / w).toBeGreaterThanOrEqual(box.x);
          expect(x / w).toBeLessThanOrEqual(box.x + box.width);
          expect(v / w).toBeGreaterThanOrEqual(box.y);
          expect(v / w).toBeLessThanOrEqual(box.y + box.height);
        }
    }
    // Wrapped round the inside of a wide drum, it passes the eye.
    const round = bentFor([item(1, { scaleXPermille: 1_000 }, { bendPermille: -1_500 })]);
    expect(
      extentOnDrum(
        [
          [-6_000, 0],
          [6_000, 0],
          [6_000, 9],
          [-6_000, 9],
        ],
        round,
      ),
    ).toBeUndefined();
  });
});

describe("what lies on the drum", () => {
  const drum = (extra: Partial<GraphicsItem> = {}, turn: Partial<Transform> = {}) =>
    item(1, turn, { bendPermille: 800, layers: [], ...extra });

  test("a follower slides, turns and grows on the same surface as its leader", () => {
    for (const turn of [{}, TILT]) {
      const moved = { positionXPermille: 200, positionYPermille: 100, scaleXPermille: 500 };
      const [at] = seen([drum({}, turn), item(2, moved, ride(1))], [960 + 100, 540]);
      near(at!, seen([drum({}, turn)], [960 + 384 + 50, 540 + 108])[0]!);
      const spun = { ...moved, scaleXPermille: 1_000, rotationMilliDegrees: 90_000 };
      const [on] = seen([drum({}, turn), item(2, spun, ride(1))], [960 + 100, 540]);
      near(on!, seen([drum({}, turn)], [960 + 384, 540 + 108 + 100])[0]!);
      const chain = [
        drum({}, turn),
        item(3, moved, { ...ride(1), layers: [] }),
        item(2, {}, ride(3)),
      ];
      near(seen(chain, [960 + 100, 540])[0]!, at!);
    }
  });

  test("an item that moves takes its own drum along", () => {
    const still = seen([drum()], [1_200, 300])[0]!;
    const moved = seen([drum({}, { positionXPermille: 100 })], [1_200, 300])[0]!;
    near(moved, [still[0] + 192, still[1]]);
  });

  test("copies share a drum in the middle of the frame, turned together though they start apart", () => {
    const turn = keys("rotationYMilliDegrees", 0, 40_000);
    const row = item(
      1,
      {},
      {
        bendPermille: 800,
        keyframes: turn,
        layers: [rect(0, 100)],
        repeat: { count: 4, step: [200, 0], delayFrames: 3 },
      },
    );
    const copies = copiesOf(row);
    const clear = drum({ keyframes: turn });
    const whole = panelMatrix(clear, transformAt(clear, 10), 10, W, H);
    for (const [n, copy] of copies.entries()) {
      const matrix = panelMatrix(copy, transformAt(copy, 10), 10, W, H);
      const got = projectPanel([[50, 540, 0]], matrix)![0]!;
      near(got, projectPanel([[50 + n * 384, 540, 0]], whole)![0]!);
    }
    // The drum's turn is read at another time than the copy's own keys, so it has to be in the key.
    expect(leaderKey(copies[2]!, 10)).not.toBe(leaderKey(copies[2]!, 11));
  });

  test("an upright follower is flat and full size at its place on the curve, hidden round the edge", () => {
    const at = (positionXPermille: number) => {
      const it = attach([drum(), item(2, { positionXPermille }, ride(1, true))]);
      return placements(it, it.transform, 0, W, H);
    };
    const [place, ...rest] = at(200);
    expect(rest).toHaveLength(0);
    near([place!.x, place!.y], seen([drum()], [960 + 384, 540])[0]!);
    expect(place).toMatchObject({ radians: 0, scaleX: 1, scaleY: 1 });
    expect(at(800)[0]).toMatchObject({ scaleX: 0, scaleY: 0 });
  });

  test("the top leader's drum is the one when an old project bends twice", () => {
    const twice = [drum(), item(2, { positionXPermille: 50 }, { ...ride(1), bendPermille: -70 })];
    near(seen(twice, [900, 500])[0]!, seen([drum()], [996, 500])[0]!);
  });

  test("keys follow the leader's drum, its turn and the middle a morph moves", () => {
    const keyOf = (extra: Partial<GraphicsItem>, turn = {}, frame = 0) =>
      leaderKey(attach([drum(extra, turn), item(2, {}, ride(1))]), frame);
    const flat = { bendPermille: undefined } as unknown as Partial<GraphicsItem>;
    const all = [
      keyOf({}),
      keyOf({ bendPermille: 900 }),
      keyOf({ bendPermille: -800 }),
      keyOf({}, TILT),
      keyOf(flat),
    ];
    expect(new Set(all).size).toBe(all.length);
    const line = (x: number): [number, number][] => [
      [100, 500],
      [x, 500],
    ];
    const morphs: Partial<GraphicsItem> = {
      layers: [
        {
          kind: "shape",
          geometry: { type: "line", points: line(400) },
          morphTo: { type: "line", points: line(900) },
          stroke: "#ffffff",
          strokeWidthPermille: 4,
        },
      ],
      keyframes: keys("morphPermille", 0, 1_000),
    };
    expect(keyOf(morphs, {}, 1)).not.toBe(keyOf(morphs, {}, 2));
  });

  test("the picture is painted as large as the nearest part that shows", () => {
    const wide = (bendPermille: number) =>
      panelMagnification(item(1, {}, { bendPermille, layers: [rect(0, 1_000)] }), W, H);
    expect(wide(100_000)).toBeCloseTo(1, 1);
    expect(wide(1_500)).toBeCloseTo(1, 2);
    expect(wide(-1_500)).toBeGreaterThan(1.15);
    // Its ends pass the eye, but off the frame, so they don't count.
    const long = item(1, {}, { bendPermille: -1_500, layers: [rect(-2_000, 5_000)] });
    expect(panelMagnification(long, W, H)).toBeLessThan(2);
  });

  test("a glowing band's middle counts for its light, as its ends hardly move at the drum's edge", () => {
    const glow = { strengthPermille: 1_000, reachPermille: 200 };
    const momentsOf = (x: number, width: number) => {
      const slide = { keyframes: keys("positionXPermille", -300, 300) };
      const layers = [{ ...rect(x, width), glow } as GraphicsLayer];
      const band = attach([
        drum({ bendPermille: 300 }),
        item(2, {}, { ...ride(1), ...slide, layers }),
      ]);
      const [step] = glowSteps([band]);
      const times = Array.from({ length: 32 }, (_, n) => 10 + n / 64);
      return glowMoments(step!, times, glowRoom([band], W, H)).length;
    };
    const small = momentsOf(490, 20);
    expect(small).toBeGreaterThan(4);
    // From one edge of the drum to the other.
    expect(momentsOf(240, 520)).toBe(small);
  });

  describe("a shape that morphs to a wider form", () => {
    const polygon = (from: number, to: number) => ({
      type: "polygon" as const,
      points: [
        [from, 400],
        [to, 400],
        [to, 600],
        [from, 600],
      ] as [number, number][],
    });
    const [small, wide] = [polygon(450, 550), polygon(50, 950)];
    const glow = { strengthPermille: 1_000, reachPermille: 200 };
    const shape = (geometry: typeof wide, morphTo?: typeof wide): GraphicsLayer[] => [
      {
        kind: "shape",
        geometry,
        stroke: "#ffffff",
        strokeWidthPermille: 4,
        fill: "#ffffff",
        glow,
        ...(morphTo ? { morphTo } : {}),
      },
    ];
    const bent = (layers: GraphicsLayer[], morphPermille?: number, keyframes?: Keyframe[]) =>
      item(1, morphPermille === undefined ? {} : { morphPermille }, {
        bendPermille: -900,
        layers,
        ...(keyframes ? { keyframes } : {}),
      });
    const most = (it: GraphicsItem) => panelMagnification(it, W, H);
    const plain = most(bent(shape(wide)));

    test("is painted as large as the form it shows", () => {
      expect(plain).toBeGreaterThan(most(bent(shape(small))) + 0.1);
      expect(most(bent(shape(small, wide), 1_000))).toBeCloseTo(plain, 9);
      // Past its last form it stays on it.
      expect(most(bent(shape(small, wide), 5_000))).toBeCloseTo(plain, 9);
      for (const [from, to] of [
        [0, 1_000],
        [1_000, 0],
      ] as const) {
        const keyed = bent(shape(small, wide), undefined, keys("morphPermille", from, to));
        expect(most(keyed)).toBeGreaterThanOrEqual(plain - 1e-9);
      }
    });

    test("keeps as many moments of its light as that form", () => {
      const turn: Keyframe[] = [
        { property: "rotationYMilliDegrees", frame: 0, value: 0, easing: "linear" },
        { property: "rotationYMilliDegrees", frame: 29, value: 160_000 },
      ];
      const times = Array.from({ length: 32 }, (_, n) => 10 + n / 64);
      const momentsOf = (layers: GraphicsLayer[], morph?: number) => {
        const it = attach([bent(layers, morph, turn)]);
        return glowMoments(glowSteps([it])[0]!, times, glowRoom([it], W, H)).length;
      };
      const want = momentsOf(shape(wide));
      expect(want).toBeGreaterThan(momentsOf(shape(small)));
      expect(momentsOf(shape(small, wide), 1_000)).toBe(want);
    });
  });

  describe("the camera's focus", () => {
    const BLUR = (40 * H) / 1_000;
    const softAt = (items: GraphicsItem[], lens: Camera, frame = 0) => {
      const it = attach(items, { blurPermille: 40, ...lens });
      const soft = focusOf(it, transformAt(it, frame), frame, frame, W, H)!;
      return (x: number, y: number) =>
        "way" in soft ? softnessAt(soft, x, y) : soft[0] * x + soft[1] * y + soft[2];
    };
    // The eye is 2160 px before the plane looked at.
    const EYE = 2 * H;
    const wall = (bendPermille: number, tilt: Partial<Transform> = {}) =>
      item(1, tilt, { bendPermille, depthPermille: 100 });
    const SPOTS: Pt[] = [[500, 300], [800, 700], MIDDLE, [1_400, 500]];

    test("is as strong at each pixel as the place seen there is far", () => {
      const moving: Camera = {
        rotationYMilliDegrees: 9_000,
        zPermille: 200,
        keyframes: keys("xPermille" as never, -200, 300) as never,
      };
      const sideways = { rotationZMilliDegrees: 90_000 };
      const chains: [GraphicsItem[], Camera?, number?][] = [1_200, -1_200].flatMap(
        (bend): [GraphicsItem[], Camera?, number?][] => [
          [[wall(bend)]],
          [[wall(bend, TILT)], { focusPermille: 250 }],
          [[wall(bend, sideways)]],
          [[wall(bend, TILT), item(2, { positionXPermille: 90 }, ride(1))], moving, 13],
        ],
      );
      for (const [items, lens = {}, frame = 0] of chains) {
        const soft = softAt(items, lens, frame);
        const matrix = bentFor(items, frame, { blurPermille: 40, ...lens });
        const sharp = EYE + (((lens.focusPermille ?? 0) - (lens.zPermille ?? 0)) * H) / 1_000;
        for (const spot of SPOTS) {
          const [x, y, w] = throughPanel(matrix, [...spot, 0]);
          near([soft(x / w, y / w)], [BLUR * (1 - sharp / (w * EYE))]);
        }
      }
    });

    test("is sharp in the middle and soft at both sides, or the other way round", () => {
      const places = [300, 960, 1_620];
      const seenAt = (focusPermille: number) =>
        places.map((x) => Math.abs(softAt([wall(1_200)], { focusPermille })(x, 540)));
      const [left, middle, right] = seenAt(100);
      expect(middle).toBeCloseTo(0, 6);
      expect(Math.min(left!, right!)).toBeGreaterThan(3);
      near([left!], [right!]);
      const [l, m] = seenAt(320);
      expect(m!).toBeGreaterThan(l! + 2);
    });

    test("nearly flat, runs as along the tilted plane", () => {
      for (const bend of [100_000, -100_000]) {
        const flat = item(1, TILT, { depthPermille: 100 });
        const [curve, line] = [softAt([wall(bend, TILT)], {}), softAt([flat], {})];
        for (const [x, y] of SPOTS) expect(Math.abs(curve(x, y) - line(x, y))).toBeLessThan(0.1);
      }
    });

    test("goes on past the drum's edge from what it is there", () => {
      const soft = softAt([wall(500)], {});
      let most = 0;
      for (let x = 960; x < 1_919; x++)
        most = Math.max(most, Math.abs(soft(x + 1, 540) - soft(x, 540)));
      expect(most).toBeLessThan(0.5);
      expect(soft(1_919, 540)).toBeGreaterThan(2);
    });
  });
});

describe("new edits", () => {
  const [DRUM, RIDER, CHILD] = [id(1), id(2), id(3)];
  const solid: GraphicsLayer = {
    kind: "shape",
    geometry: {
      type: "line",
      points: [
        [100, 100, 0],
        [200, 200, 50],
      ],
    },
    stroke: "#ffffff",
    strokeWidthPermille: 4,
  };
  const dust: GraphicsLayer = {
    kind: "particles",
    seed: 1,
    source: { type: "line", from: [0, 0], to: [0, 1_000] },
    ratePerSecond: 10,
    lifetimeMs: 500,
    speedPermille: 100,
    directionDeg: 0,
    spreadDeg: 10,
    sizePermille: [5, 5],
    opacityPermille: [1_000, 0],
    colors: ["#ffffff"],
    shape: "dot",
  };
  const project = (rider: Partial<GraphicsItem> = {}): Project =>
    projectSchema.parse({
      activeSequenceId: id(91),
      id: id(90),
      name: "Bend",
      assets: [],
      sequences: [
        {
          id: id(91),
          name: "Main",
          width: 1_920,
          height: 1_080,
          rate: { numerator: 30, denominator: 1 },
          audioSampleRate: 48_000,
          tracks: [
            {
              id: id(92),
              kind: "graphics",
              items: [
                item(1, {}, { bendPermille: 900 }),
                item(2, {}, { ...ride(1), ...rider }),
                item(3, {}, ride(2)),
              ],
            },
          ],
        },
      ],
    });
  const set = (itemId: string, key: string, value: unknown): Command => ({
    type: "setProperty",
    target: "item",
    id: itemId,
    key,
    value,
  });
  const turned = { ...IDENTITY_TRANSFORM, rotationYMilliDegrees: 5_000 };

  test("what can't bend is refused, naming the item and the fix; undo and old projects aren't", () => {
    const refused: [Command, string, string][] = [
      [set(RIDER, "transform", turned), RIDER, `turn item ${DRUM} instead, or set follow.upright`],
      [
        set(CHILD, "keyframes", keys("rotationXMilliDegrees", 0, 9_000)),
        CHILD,
        `turn item ${DRUM} instead`,
      ],
      [set(RIDER, "bendPermille", 500), RIDER, "Remove one of the two"],
      [set(RIDER, "layers", [solid]), RIDER, "Set follow.upright, or move them"],
      [set(CHILD, "layers", [dust]), CHILD, "Set follow.upright, or move them"],
      [set(DRUM, "layers", [solid]), DRUM, "Move them to an item that doesn't follow it"],
      [set(DRUM, "layers", [dust]), DRUM, "remove bendPermille"],
    ];
    for (const [command, who, fix] of refused) {
      expect(() => applyCommands(project(), [command])).toThrow(fix);
      expect(() => applyCommands(project(), [command])).toThrow(`Item ${who}`);
      const saved = applyCommands(project(), [command], { replay: true }).project;
      expect(() => applyCommands(saved, [set(DRUM, "bendPermille", 901)])).not.toThrow();
    }
  });

  test("an upright follower may do all of it, and bending a leader checks those already on it", () => {
    const up = project({ ...ride(1, true), transform: turned, layers: [solid, dust] });
    expect(() => applyCommands(up, [set(DRUM, "bendPermille", 400)])).not.toThrow();
    const { project: flat } = applyCommands(project(), [set(DRUM, "bendPermille", undefined)]);
    const { project: tilted } = applyCommands(flat, [set(RIDER, "transform", turned)]);
    expect(() => applyCommands(tilted, [set(DRUM, "bendPermille", 400)])).toThrow(RIDER);
  });

  test("the range is checked, and 0 says how to get a flat item", () => {
    for (const ok of [50, -50, 100_000, -100_000])
      expect(() => applyCommands(project(), [set(DRUM, "bendPermille", ok)])).not.toThrow();
    for (const bad of [0, 49, -49, 100_001, 500.5, "500"])
      expect(() => applyCommands(project(), [set(DRUM, "bendPermille", bad)])).toThrow(
        "Leave it out for flat",
      );
  });

  test("a bend undoes and redoes exactly", () => {
    const before = project();
    const bent = applyCommands(before, [set(DRUM, "bendPermille", -2_000)]);
    const back = applyCommands(bent.project, bent.inverse, { replay: true });
    expect(back.project).toEqual(before);
    expect(applyCommands(back.project, back.inverse, { replay: true }).project).toEqual(
      bent.project,
    );
  });
});
