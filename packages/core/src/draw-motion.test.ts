import { describe, expect, test } from "bun:test";
import { lottieFrame } from "./index";
import type { GraphicsItem, GraphicsLayer } from "./timeline";
import { t, item, renderAt, pixel } from "./draw-fixtures";

describe("3D turns", () => {
  const S = 200;
  type Shape = Extract<GraphicsItem["layers"][0], { kind: "shape" }>;
  const face = (
    points: ([number, number] | [number, number, number])[],
    stroke = "#ffffff",
  ): Shape => ({
    kind: "shape",
    geometry: { type: "polygon", points },
    stroke,
    strokeWidthPermille: 10,
  });
  // A cube 400..600 permille across and -100..100 deep; the front face (z = -100) is red, drawn last.
  const [a, b, n, f] = [400, 600, -100, 100];
  const cube: Shape[] = [
    face([
      [a, a, f],
      [b, a, f],
      [b, b, f],
      [a, b, f],
    ]),
    face([
      [a, a, n],
      [a, a, f],
      [a, b, f],
      [a, b, n],
    ]),
    face([
      [b, a, n],
      [b, a, f],
      [b, b, f],
      [b, b, n],
    ]),
    face([
      [a, a, n],
      [b, a, n],
      [b, a, f],
      [a, a, f],
    ]),
    face([
      [a, b, n],
      [b, b, n],
      [b, b, f],
      [a, b, f],
    ]),
    face(
      [
        [a, a, n],
        [b, a, n],
        [b, b, n],
        [a, b, n],
      ],
      "#ff0000",
    ),
  ];
  // Eye 100 px from the cube centre, so perspective is strong.
  const turning: GraphicsItem = {
    ...item,
    perspectivePermille: 500,
    layers: cube,
    keyframes: [
      { property: "rotationYMilliDegrees", frame: 0, value: 0, easing: "linear" },
      { property: "rotationYMilliDegrees", frame: 10, value: 90_000 },
    ],
  };
  const at = (frame: number, x: number, y: number) =>
    pixel(renderAt([turning], frame, S, S), x, y, S);

  test("zero-angle keys on a flat item draw exactly as the unkeyed item", () => {
    const flat: GraphicsItem = {
      ...item,
      layers: [
        face([
          [200, 300, 0],
          [700, 250, 0],
          [600, 800, 0],
        ]),
        {
          ...face([
            [100, 100],
            [900, 150],
            [500, 900],
          ]),
          rotationMilliDegrees: 20_000,
        },
        {
          kind: "shape",
          geometry: { type: "arc", centre: [500, 500], radius: 300, startDeg: 0, endDeg: 200 },
          stroke: "#00ff00",
          strokeWidthPermille: 8,
        },
      ],
    };
    const keyed: GraphicsItem = {
      ...flat,
      keyframes: (
        ["rotationXMilliDegrees", "rotationYMilliDegrees", "rotationZMilliDegrees"] as const
      ).map((property) => ({ property, frame: 0, value: 0 })),
    };
    expect(renderAt([keyed], 5, S, S)).toEqual(renderAt([flat], 5, S, S));
  });

  test("a wireframe cube turning about Y draws the same pixels on two runs", () => {
    for (const frame of [0, 3, 5, 10])
      expect(renderAt([turning], frame, S, S)).toEqual(renderAt([turning], frame, S, S));
    expect(renderAt([turning], 3, S, S)).not.toEqual(renderAt([turning], 5, S, S));
  });

  test("at 90 degrees the front face turns edge-on where hand-computed", () => {
    // Front corners (+-20, +-20, -20) px from the centre; after Y 90: x' = 20, z' = x, scale
    // 100 / (100 + x). So the red face spans x = 116.7 (far side) to 125 (near side).
    expect(at(0, 116, 100)).toEqual([255, 255, 255, 255]);
    expect(at(10, 116, 100)).toEqual([255, 0, 0, 255]);
    // The old left face is now in front: its near edge at 100 - 20 * 100 / 80 = 75.
    expect(at(10, 75, 100)).toEqual([255, 255, 255, 255]);
    expect(at(10, 100, 100)[3]).toBe(0);
  });

  test("a ring tilted 60 degrees about X draws a narrower ellipse", () => {
    const ring: GraphicsItem = {
      ...item,
      layers: [
        {
          kind: "shape",
          geometry: { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 },
          stroke: "#ffffff",
          strokeWidthPermille: 10,
        },
      ],
    };
    const extent = (data: Uint8Array) => {
      const rows = new Set<number>();
      const cols = new Set<number>();
      for (let i = 3; i < data.length; i += 4)
        if (data[i]! > 0) {
          rows.add(Math.floor((i - 3) / 4 / S));
          cols.add(((i - 3) / 4) % S);
        }
      return { h: rows.size, w: cols.size };
    };
    const flat = extent(renderAt([ring], 0, S, S));
    const tilted = extent(
      renderAt(
        [{ ...ring, transform: { ...ring.transform, rotationXMilliDegrees: 60_000 } }],
        0,
        S,
        S,
      ),
    );
    expect(tilted.h).toBeLessThan(flat.h * 0.6);
    expect(Math.abs(tilted.w - flat.w)).toBeLessThanOrEqual(flat.w * 0.1);
  });
});

describe("travelling along a path", () => {
  type Path = NonNullable<GraphicsItem["path"]>;
  // A 20 x 8 px bar at the middle of a 100 x 100 frame.
  const traveller = (path: Path): GraphicsItem => ({
    ...item,
    layers: [
      {
        kind: "rect",
        box: { xPermille: 400, yPermille: 460, widthPermille: 200, heightPermille: 80 },
        color: "#ff0000",
      },
    ],
    path,
    keyframes: [
      { property: "pathPermille", frame: 0, value: 0, easing: "linear" },
      { property: "pathPermille", frame: 20, value: 1_000 },
    ],
  });
  // The painted pixels' box: x, y, width, height.
  const painted = (path: Path, frame: number) => {
    const data = renderAt([traveller(path)], frame, 100, 100);
    const [xs, ys]: [number[], number[]] = [[], []];
    for (let n = 0; n < 100 * 100; n++)
      if (data[n * 4 + 3]! > 127) {
        xs.push(n % 100);
        ys.push(Math.floor(n / 100));
      }
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    return [x, y, Math.max(...xs) - x + 1, Math.max(...ys) - y + 1];
  };
  // 20 px across, then 60 px down: the middle of the trip is 20 px below the corner.
  const open: Path = {
    along: {
      type: "line",
      points: [
        [300, 200],
        [500, 200],
        [500, 800],
      ],
    },
  };
  const ring: Path = { along: { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 } };

  test("it draws at the start, middle and end of an open path, level by default", () => {
    expect([0, 10, 20, 25].map((f) => painted(open, f))).toEqual([
      [20, 16, 20, 8],
      [40, 36, 20, 8],
      [40, 76, 20, 8],
      [40, 76, 20, 8],
    ]);
  });

  test("it goes round a closed path and ends where it began", () => {
    expect([0, 5, 10, 15, 20].map((f) => painted(ring, f))).toEqual([
      [40, 16, 20, 8],
      [70, 46, 20, 8],
      [40, 76, 20, 8],
      [10, 46, 20, 8],
      [40, 16, 20, 8],
    ]);
  });

  test("face turns it to its direction of travel", () => {
    expect([0, 10, 20].map((f) => painted({ ...open, face: true }, f))).toEqual([
      [20, 16, 20, 8],
      [46, 30, 8, 20],
      [46, 70, 8, 20],
    ]);
    expect([0, 5, 10, 15].map((f) => painted({ ...ring, face: true }, f))).toEqual([
      [40, 16, 20, 8],
      [76, 40, 8, 20],
      [40, 76, 20, 8],
      [16, 40, 8, 20],
    ]);
  });
});

describe("repeat", () => {
  type Repeat = NonNullable<GraphicsItem["repeat"]>;
  // A small mark up and left of centre, tall enough to show a turn.
  const mark = (color = "#ffffff", text = "7"): GraphicsLayer[] => [
    {
      kind: "rect",
      box: { xPermille: 80, yPermille: 100, widthPermille: 60, heightPermille: 160 },
      color,
    },
    {
      kind: "text",
      box: { xPermille: 80, yPermille: 300, widthPermille: 100, heightPermille: 90 },
      text,
      color: "#36c5ff",
      fontSizePermille: 90,
    },
  ];
  const make = (extra: Partial<GraphicsItem>): GraphicsItem => ({
    ...item,
    range: { in: t(10), out: t(70) },
    layers: mark(),
    ...extra,
  });
  const repeated = (repeat: Repeat, extra: Partial<GraphicsItem> = {}) => [
    make({ ...extra, repeat }),
  ];
  const at = (fields: Partial<GraphicsItem["transform"]>, extra: Partial<GraphicsItem> = {}) =>
    make({ ...extra, transform: { ...item.transform, ...extra.transform, ...fields } });
  const same = (repeat: GraphicsItem[], byHand: GraphicsItem[], frames: number[] = [10]) => {
    const drawn = new Set<string>();
    for (const frame of frames) {
      const got = Buffer.from(renderAt(repeat, frame, 160, 90));
      expect(Buffer.compare(got, renderAt(byHand, frame, 160, 90))).toBe(0);
      expect(Buffer.compare(got, renderAt(repeat, frame, 160, 90))).toBe(0);
      drawn.add(got.toString("base64"));
    }
    return drawn.size;
  };
  const grow: GraphicsItem["keyframes"] = [
    { property: "scaleYPermille", frame: 0, value: 100, easing: "easeOut" },
    { property: "scaleYPermille", frame: 12, value: 1_000 },
  ];

  test("a row steps away from where the item is drawn", () => {
    same(
      repeated({ count: 4, step: [120, 30] }),
      [0, 1, 2, 3].map((i) => at({ positionXPermille: 120 * i, positionYPermille: 30 * i })),
    );
  });

  test("columns wrap the row into a grid", () => {
    same(
      repeated({ count: 5, step: [150, 300], columns: 3 }),
      [0, 1, 2, 3, 4].map((i) =>
        at({ positionXPermille: 150 * (i % 3), positionYPermille: i < 3 ? 0 : 300 }),
      ),
    );
  });

  const ring: GraphicsItem["path"] = {
    along: { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 },
    face: true,
  };
  const line: GraphicsItem["path"] = {
    along: {
      type: "line",
      points: [
        [300, 500],
        [900, 600],
      ],
    },
  };

  test("a closed path spaces copies evenly round one lap", () => {
    same(
      repeated({ count: 4 }, { path: ring }),
      [0, 250, 500, 750].map((pathPermille) => at({ pathPermille }, { path: ring })),
    );
  });

  test("an open path puts the last copy at its end, unless gapPermille says otherwise", () => {
    const byHand = (...shares: number[]) =>
      shares.map((pathPermille) => at({ pathPermille }, { path: line }));
    same(repeated({ count: 5 }, { path: line }), byHand(0, 250, 500, 750, 1_000));
    same(repeated({ count: 3, gapPermille: 200 }, { path: line }), byHand(0, 200, 400));
  });

  test("sizes scale each copy on top of its keys, and cycle", () => {
    const sizes: Repeat["sizes"] = [
      [1_000, 700],
      [500, 1_000],
    ];
    const byHand = [0, 1, 2].map((i) =>
      at(
        { positionXPermille: 150 * i, scaleXPermille: sizes[i % 2]![0] },
        { keyframes: grow.map((k) => ({ ...k, value: (k.value * sizes[i % 2]![1]) / 1_000 })) },
      ),
    );
    const row = repeated({ count: 3, step: [150, 0], sizes }, { keyframes: grow });
    expect(same(row, byHand, [10, 22, 40])).toBe(2);
  });

  test("colors and texts fill in their marks, copy by copy", () => {
    const row = repeated(
      { count: 3, step: [150, 0], colors: ["#ff0000", "#00ff00"], texts: ["1", "$&", ""] },
      { layers: mark("each", "Q{each}") },
    );
    same(
      row,
      [
        ["#ff0000", "Q1"],
        ["#00ff00", "Q$&"],
        ["#ff0000", "Q"],
      ].map(([color, text], i) =>
        at({ positionXPermille: 150 * i }, { layers: mark(color, text) }),
      ),
    );
    const bare = { layers: mark("#ffffff", "{each}").slice(1) };
    const labels = renderAt(repeated({ count: 2, step: [150, 0], texts: [""] }, bare), 10, 160, 90);
    expect(labels.some((b) => b !== 0)).toBe(false);
  });

  test("delayFrames starts each copy's keys in turn; until then it holds the first key", () => {
    const byHand = [0, 1, 2].map((i) =>
      at(
        { positionXPermille: 150 * i },
        { keyframes: grow.map((k) => ({ ...k, frame: k.frame + 5 * i })) },
      ),
    );
    const row = repeated({ count: 3, step: [150, 0], delayFrames: 5 }, { keyframes: grow });
    const frames = Array.from({ length: 40 }, (_, i) => 10 + i);
    expect(same(row, byHand, frames)).toBe(23);
  });

  test("a delayed copy's Lottie waits on its first frame", () => {
    const layer = {
      kind: "lottie" as const,
      assetId: "a",
      box: { xPermille: 0, yPermille: 0, widthPermille: 1, heightPermille: 1 },
    };
    expect(lottieFrame({ ...layer, startFrame: 7 }, -12, 30, 30, 60)).toBe(7);
    expect(lottieFrame({ ...layer, startFrame: 7, loop: true }, -12, 30, 30, 60)).toBe(7);
  });
});
