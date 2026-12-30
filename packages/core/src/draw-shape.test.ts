import { describe, expect, test } from "bun:test";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import { DEFAULT_STYLE_PRESET, drawGraphicsFrame, type ShadowGroup } from "./index";
import { drawShape, shapePoints3d, strokeDraw, type ShapeLayer } from "./draw-shape";
import { timelineItemSchema } from "./timeline";
import type { GraphicsItem } from "./timeline";
import { item, render, renderAt, pixel } from "./draw-fixtures";

describe("shape layers", () => {
  const S = 200;
  type Shape = Extract<GraphicsItem["layers"][number], { kind: "shape" }>;
  const shape = (layer: Omit<Shape, "kind">): GraphicsItem => ({
    ...item,
    layers: [{ kind: "shape", ...layer }],
  });
  const ring = (extra: Partial<Shape> = {}) =>
    shape({
      geometry: { type: "ellipse", centre: [500, 500], rx: 400, ry: 400 },
      stroke: "#ffffff",
      strokeWidthPermille: 5,
      ...extra,
    });
  const alpha = (px: ReturnType<typeof render>, x: number, y: number) => px(x, y)[3]!;

  test("a hairline ring inks the circle and leaves the centre and outside empty", () => {
    const px = render(S, S, [ring()]);
    // Radius 80 px, 1 px stroke: the top of the ring straddles rows 19 and 20.
    expect(alpha(px, 100, 19) + alpha(px, 100, 20)).toBeGreaterThan(100);
    expect(alpha(px, 180, 100) + alpha(px, 179, 100)).toBeGreaterThan(100);
    for (const [x, y] of [
      [100, 100],
      [100, 30],
      [100, 5],
      [195, 100],
    ] as const)
      expect(alpha(px, x, y)).toBe(0);
  });

  test("a dashed circle inks its dashes and leaves the gaps empty", () => {
    // 2 px stroke, 20 px on / 20 px off, starting at 12 o'clock and running clockwise.
    const px = render(S, S, [ring({ strokeWidthPermille: 10, dashPermille: [100, 100] })]);
    const at = (s: number) => {
      const a = s / 80 - Math.PI / 2;
      return [Math.floor(100 + 80 * Math.cos(a)), Math.floor(100 + 80 * Math.sin(a))] as const;
    };
    for (let k = 0; k < 6; k++) {
      expect(alpha(px, ...at(40 * k + 10))).toBeGreaterThan(128);
      expect(alpha(px, ...at(40 * k + 30))).toBe(0);
    }
  });

  test("a filled hexagon fills inside, strokes its vertex and leaves outside its edges empty", () => {
    const hexagon = shape({
      geometry: { type: "regularPolygon", centre: [500, 500], radius: 400, sides: 6 },
      stroke: "#0000ff",
      strokeWidthPermille: 10,
      fill: "#00ff00",
    });
    const px = render(S, S, [hexagon]);
    expect(px(100, 100)).toEqual([0, 255, 0, 255]);
    // Three-quarters of the way to each vertex (top vertex at 12 o'clock) is filled.
    for (let i = 0; i < 6; i++) {
      const a = ((i * 60 - 90) * Math.PI) / 180;
      const x = Math.floor(100 + 60 * Math.cos(a));
      const y = Math.floor(100 + 60 * Math.sin(a));
      expect(px(x, y)).toEqual([0, 255, 0, 255]);
    }
    // Flat sides sit at x = 100 ± 69.3 (left stroke spans 29.7..31.7); the top vertex at y = 20.
    expect(px(30, 100)).toEqual([0, 0, 255, 255]);
    for (const [x, y] of [
      [25, 100],
      [175, 100],
      [100, 10],
      [100, 190],
    ] as const)
      expect(alpha(px, x, y)).toBe(0);
  });

  test("a dashed round-capped shape leaves no stroke state for later layers", () => {
    const canvas = createCanvas(S, S);
    const ctx = canvas.getContext("2d");
    const dashed = ring({ dashPermille: [50, 50], cap: "round", join: "round" });
    drawGraphicsFrame(ctx, [{ ...dashed, layers: [...dashed.layers, ...item.layers] }], S, S);
    expect(ctx.getLineDash()).toEqual([]);
    expect(ctx.lineCap).toBe("butt");
    expect(ctx.lineJoin).toBe("miter");
    expect(ctx.lineWidth).toBe(1);
    const data = canvas.data();
    const at = (x: number, y: number) => [...data.subarray((y * S + x) * 4, (y * S + x) * 4 + 4)];
    expect(at(60, 110)).toEqual([255, 0, 0, 255]);
  });

  test("every geometry draws byte-identically across two runs", () => {
    const layers: Shape[] = [
      {
        kind: "shape",
        geometry: {
          type: "line",
          points: [
            [100, 100],
            [900, 300],
            [400, 900],
          ],
        },
        stroke: "#ff00ff",
        strokeWidthPermille: 12,
        cap: "round",
        join: "bevel",
      },
      {
        kind: "shape",
        geometry: {
          type: "polygon",
          points: [
            [200, 200],
            [800, 250],
            [500, 800],
          ],
        },
        stroke: "#00ffff",
        strokeWidthPermille: 3.5,
        dashPermille: [20, 10],
      },
      {
        kind: "shape",
        geometry: { type: "arc", centre: [500, 500], radius: 300, startDeg: 0, endDeg: 270 },
        stroke: "#ffff00",
        strokeWidthPermille: 20,
        cap: "square",
      },
    ];
    const once = () => {
      const canvas = createCanvas(320, 180);
      drawGraphicsFrame(canvas.getContext("2d"), [{ ...item, layers }], 320, 180);
      return Buffer.from(canvas.data());
    };
    const first = once();
    expect(first.some((b) => b !== 0)).toBe(true);
    expect(once().equals(first)).toBe(true);
  });

  describe("draw-on", () => {
    const drawn = (shapeItem: GraphicsItem, drawPermille: number): GraphicsItem => ({
      ...shapeItem,
      transform: { ...shapeItem.transform, drawPermille },
    });
    // 4 px stroke from x 20 to 180 along y 100.
    const bar = (extra: Partial<Shape> = {}) =>
      shape({
        geometry: {
          type: "line",
          points: [
            [100, 500],
            [900, 500],
          ],
        },
        stroke: "#ffffff",
        strokeWidthPermille: 20,
        ...extra,
      });

    test("a half-drawn line inks its first half only", () => {
      const px = render(S, S, [drawn(bar(), 500)]);
      for (const x of [22, 60, 98]) expect(alpha(px, x, 100)).toBe(255);
      for (const x of [102, 140, 178]) expect(alpha(px, x, 100)).toBe(0);
    });

    test("a half-drawn circle inks the right half, from 12 o'clock clockwise", () => {
      const px = render(S, S, [drawn(ring({ strokeWidthPermille: 10 }), 500)]);
      expect(alpha(px, 180, 100) + alpha(px, 179, 100)).toBeGreaterThan(100);
      // 45 degrees past 12 o'clock is drawn; the mirror point on the left is not.
      const d = Math.round(80 * Math.SQRT1_2);
      expect(alpha(px, 100 + d, 100 - d)).toBeGreaterThan(100);
      for (const [x, y] of [
        [20, 100],
        [19, 100],
        [100 - d, 100 - d],
        [100 - d, 100 + d],
      ] as const)
        expect(alpha(px, x, y)).toBe(0);
    });

    test("draw 0 inks nothing, even with round caps", () => {
      const px = render(S, S, [drawn(bar({ cap: "round" }), 0), drawn(ring(), 0)]);
      for (let y = 0; y < S; y += 2) for (let x = 0; x < S; x += 2) expect(alpha(px, x, y)).toBe(0);
    });

    test("a filled shape at draw 0 still fills, without its stroke", () => {
      const hexagon = shape({
        geometry: { type: "regularPolygon", centre: [500, 500], radius: 400, sides: 6 },
        stroke: "#0000ff",
        strokeWidthPermille: 10,
        fill: "#00ff00",
      });
      const px = render(S, S, [drawn(hexagon, 0)]);
      expect(px(100, 100)).toEqual([0, 255, 0, 255]);
      // Outside the fill edge (x 30.7) only the stroke would ink.
      expect(alpha(px, 29, 100)).toBe(0);
    });

    test("a half-drawn dashed line keeps its gaps and stops at half", () => {
      // 20 px on / 20 px off from x 20: dashes at 20..40 and 60..80, then nothing past 100.
      const px = render(S, S, [drawn(bar({ dashPermille: [100, 100] }), 500)]);
      for (const x of [30, 70]) expect(alpha(px, x, 100)).toBe(255);
      for (const x of [50, 90, 110, 150]) expect(alpha(px, x, 100)).toBe(0);
    });

    // Three 4 px lines from x 20 to 180 along y 60, 100 and 140.
    const stack = (drawStaggerPermille?: number): GraphicsItem => ({
      ...item,
      ...(drawStaggerPermille === undefined ? {} : { drawStaggerPermille }),
      layers: [300, 500, 700].map((y) => ({
        kind: "shape" as const,
        geometry: {
          type: "line" as const,
          points: [
            [100, y],
            [900, y],
          ] as [number, number][],
        },
        stroke: "#ffffff",
        strokeWidthPermille: 20,
      })),
    });
    const pixels = (items: GraphicsItem[]) => {
      const canvas = createCanvas(S, S);
      drawGraphicsFrame(canvas.getContext("2d"), items, S, S);
      return Buffer.from(canvas.data());
    };

    test("staggered lines draw in turn: first full, second half, third hidden", () => {
      const px = render(S, S, [drawn(stack(1000), 500)]);
      for (const x of [22, 100, 178]) expect(alpha(px, x, 60)).toBe(255);
      for (const x of [22, 60, 98]) expect(alpha(px, x, 100)).toBe(255);
      for (const x of [102, 140, 178]) expect(alpha(px, x, 100)).toBe(0);
      for (const x of [22, 100, 178]) expect(alpha(px, x, 140)).toBe(0);
    });

    test("stagger 0 or absent matches the unstaggered render byte for byte", () => {
      for (const draw of [0, 350, 500, 1000]) {
        const base = pixels([drawn(stack(), draw)]);
        expect(base.some((b) => b !== 0)).toBe(draw > 0);
        expect(pixels([drawn(stack(0), draw)]).equals(base)).toBe(true);
      }
    });

    test("strokeDraw windows: hidden before, full after, overlap at half stagger", () => {
      expect(strokeDraw(420, 1, 3, undefined)).toBe(420);
      expect(strokeDraw(420, 1, 3, 0)).toBe(420);
      expect(strokeDraw(420, 0, 1, 1000)).toBe(420);
      // s = 1: windows [0, 333.3], [333.3, 666.7], [666.7, 1000].
      expect(strokeDraw(0, 0, 3, 1000)).toBe(0);
      expect(strokeDraw(1000 / 3, 1, 3, 1000)).toBe(0);
      expect(strokeDraw(1000, 2, 3, 1000)).toBe(1000);
      expect(strokeDraw(1000 / 3, 0, 3, 1000)).toBe(1000);
      // s = 0.5: L = 666.7, the second window starts at 333.3, when the first is half drawn.
      expect(strokeDraw(1000 / 3, 0, 2, 500)).toBe(500);
      expect(strokeDraw(1000 / 3, 1, 2, 500)).toBe(0);
      expect(strokeDraw(500, 0, 2, 500)).toBe(750);
      expect(strokeDraw(500, 1, 2, 500)).toBe(250);
      expect(strokeDraw(1000, 1, 2, 500)).toBe(1000);
    });
  });
  describe("rotation", () => {
    const oval = (rotationMilliDegrees?: number) =>
      shape({
        geometry: { type: "ellipse", centre: [500, 500], rx: 400, ry: 100 },
        stroke: "#ffffff",
        strokeWidthPermille: 5,
        fill: "#ff0000",
        ...(rotationMilliDegrees === undefined ? {} : { rotationMilliDegrees }),
      });
    const pixels = (g: GraphicsItem) => {
      const canvas = createCanvas(S, S);
      drawGraphicsFrame(canvas.getContext("2d"), [g], S, S);
      return canvas.data();
    };

    test("a 90 degree turn stands a wide ellipse upright about its centre", () => {
      const flat = render(S, S, [oval()]);
      expect(alpha(flat, 30, 100)).toBe(255);
      expect(alpha(flat, 100, 30)).toBe(0);
      const upright = render(S, S, [oval(90_000)]);
      expect(alpha(upright, 100, 30)).toBe(255);
      expect(alpha(upright, 30, 100)).toBe(0);
    });

    test("a 45 degree turn lays the long axis along the diagonal", () => {
      const px = render(S, S, [oval(45_000)]);
      expect(alpha(px, 150, 150)).toBe(255);
      expect(alpha(px, 50, 50)).toBe(255);
      expect(alpha(px, 150, 50)).toBe(0);
      expect(alpha(px, 50, 150)).toBe(0);
    });

    test("zero rotation draws byte-identically to no rotation", () => {
      expect(pixels(oval(0)).equals(pixels(oval()))).toBe(true);
    });

    test("a dashed, half-drawn stroke turns with the shape", () => {
      // Turned 90 degrees, the path starts at 3 o'clock: 20 px dashes, half the 503 px circle drawn.
      const g = ring({
        strokeWidthPermille: 10,
        dashPermille: [100, 100],
        rotationMilliDegrees: 90_000,
      });
      const px = render(S, S, [{ ...g, transform: { ...g.transform, drawPermille: 500 } }]);
      const at = (s: number) => {
        const a = s / 80;
        return [Math.floor(100 + 80 * Math.cos(a)), Math.floor(100 + 80 * Math.sin(a))] as const;
      };
      for (let k = 0; k < 6; k++) {
        expect(alpha(px, ...at(40 * k + 10))).toBeGreaterThan(128);
        expect(alpha(px, ...at(40 * k + 30))).toBe(0);
      }
      // The undrawn half (top) stays empty, even where a dash would fall.
      for (let k = 7; k < 12; k++) expect(alpha(px, ...at(40 * k + 10))).toBe(0);
    });

    test("the schema accepts a tilt and rejects one past a full turn", () => {
      const layer = oval(45_000).layers[0] as Shape;
      expect(timelineItemSchema.safeParse(oval(45_000)).success).toBe(true);
      const tooFar = { ...oval(), layers: [{ ...layer, rotationMilliDegrees: 400_000 }] };
      expect(timelineItemSchema.safeParse(tooFar).success).toBe(false);
    });
  });
});

describe("shape morph", () => {
  const S = 200;
  // Square 40..160 px; circle radius 60 px about the centre, inside it.
  const morph: GraphicsItem = {
    ...item,
    layers: [
      {
        kind: "shape",
        geometry: {
          type: "polygon",
          points: [
            [200, 200],
            [800, 200],
            [800, 800],
            [200, 800],
          ],
        },
        morphTo: { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 },
        stroke: "#ffffff",
        strokeWidthPermille: 1,
        fill: "#ffffff",
      },
    ],
    keyframes: [
      { property: "morphPermille", frame: 0, value: 0, easing: "linear" },
      { property: "morphPermille", frame: 10, value: 1_000 },
    ],
  };
  const alphaAt = (frame: number, x: number, y: number) =>
    pixel(renderAt([morph], frame, S, S), x, y, S)[3]!;

  test("square to circle: the corner fills at 0, empties by 1000, and 500 lies between", () => {
    // (45, 45) sits in the square's corner; (52, 52) is outside the circle but inside the halfway shape.
    expect(alphaAt(0, 45, 45)).toBe(255);
    expect(alphaAt(0, 52, 52)).toBe(255);
    expect(alphaAt(5, 45, 45)).toBe(0);
    expect(alphaAt(5, 52, 52)).toBe(255);
    expect(alphaAt(10, 45, 45)).toBe(0);
    expect(alphaAt(10, 52, 52)).toBe(0);
    expect(alphaAt(10, 100, 100)).toBe(255);
  });

  test("the ends draw the true shapes and two runs are byte-identical", () => {
    const plain = (layer: Record<string, unknown>) =>
      renderAt(
        [{ ...morph, keyframes: undefined, layers: [layer as GraphicsItem["layers"][0]] }],
        0,
        S,
        S,
      );
    const { morphTo, ...start } = morph.layers[0] as Extract<
      GraphicsItem["layers"][0],
      { kind: "shape" }
    >;
    expect(renderAt([morph], 0, S, S)).toEqual(plain(start));
    expect(renderAt([morph], 10, S, S)).toEqual(plain({ ...start, geometry: morphTo }));
    expect(renderAt([morph], 5, S, S)).toEqual(renderAt([morph], 5, S, S));
  });
});

describe("shape morph through several forms", () => {
  const S = 200;
  const box = (from: number, to: number) => ({
    type: "polygon" as const,
    points: [
      [from, from],
      [to, from],
      [to, to],
      [from, to],
    ] as [number, number][],
  });
  const circle = {
    type: "ellipse" as const,
    centre: [500, 500] as [number, number],
    rx: 300,
    ry: 300,
  };
  const layerOf = (extra: Partial<ShapeLayer>): ShapeLayer => ({
    kind: "shape",
    geometry: box(200, 800),
    stroke: "#ffffff",
    strokeWidthPermille: 1,
    fill: "#ffffff",
    ...extra,
  });
  const drawn = (morphPermille: number, ...layers: ShapeLayer[]) =>
    renderAt([{ ...item, transform: { ...item.transform, morphPermille }, layers }], 0, S, S);
  const filled = (layer: ShapeLayer, morph: number, at: number, x = at) =>
    pixel(drawn(morph, layer), x, at, S)[3] === 255;

  test("outline matching: each step lands on its exact shape and blends between", () => {
    const layer = layerOf({ morphTo: [circle, box(400, 600)] });
    [box(200, 800), circle, box(400, 600)].forEach((geometry, i) =>
      expect(drawn(i * 1_000, layer)).toEqual(drawn(0, layerOf({ geometry }))),
    );
    // Along the diagonal: inside the square's corner, then only inside the halfway shape.
    expect([0, 500, 1_000].map((m) => filled(layer, m, 45))).toEqual([true, false, false]);
    expect([0, 500, 1_000].map((m) => filled(layer, m, 52))).toEqual([true, true, false]);
    // Down the middle: the circle's top is at 40 px, the small square's at 80.
    expect([1_000, 1_500, 2_000].map((m) => filled(layer, m, 50, 100))).toEqual([
      true,
      false,
      false,
    ]);
    expect([1_000, 1_500, 2_000].map((m) => filled(layer, m, 70, 100))).toEqual([
      true,
      true,
      false,
    ]);
  });

  test("point matching: each step lands on its exact shape and blends between", () => {
    const layer = layerOf({ morphTo: [box(300, 700), box(400, 600)], morphMatch: "points" });
    [box(200, 800), box(300, 700), box(400, 600)].forEach((geometry, i) =>
      expect(drawn(i * 1_000, layer)).toEqual(drawn(0, layerOf({ geometry }))),
    );
    expect([0, 500, 1_000].map((m) => filled(layer, m, 45))).toEqual([true, false, false]);
    expect([0, 500, 1_000].map((m) => filled(layer, m, 55))).toEqual([true, true, false]);
    expect([1_000, 1_500, 2_000].map((m) => filled(layer, m, 65))).toEqual([true, false, false]);
    expect([1_000, 1_500, 2_000].map((m) => filled(layer, m, 75))).toEqual([true, true, false]);
  });

  test("each layer holds its own last form, and a one-entry list is a single morphTo", () => {
    const short = layerOf({ morphTo: circle });
    const long = layerOf({ morphTo: [box(300, 700), box(100, 300)], fill: "#ff0000" });
    const held = layerOf({ geometry: circle });
    expect(drawn(1_500, short, long)).toEqual(drawn(1_500, held, long));
    expect(drawn(5_000, short, long)).toEqual(
      drawn(0, held, layerOf({ geometry: box(100, 300), fill: "#ff0000" })),
    );
    for (const m of [0, 300, 1_000, 1_700])
      expect(drawn(m, layerOf({ morphTo: [circle] }))).toEqual(drawn(m, short));
  });
});

describe("drawShape call paths", () => {
  type Shape = Extract<GraphicsItem["layers"][number], { kind: "shape" }>;
  const base: Shape = {
    kind: "shape",
    geometry: {
      type: "polygon",
      points: [
        [100, 100],
        [900, 100],
        [500, 900],
      ],
    },
    stroke: "#ffffff",
    strokeWidthPermille: 10,
  };
  const identity = { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], pivot: [100, 50, 0], distance: 500 };
  function calls(extra: Partial<Shape>, draw: number, morph = 0, view?: object) {
    const log: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get:
          (_t, k: string) =>
          (...a: unknown[]) =>
            log.push(`${k}(${a.join(",")})`),
        set: (_t, k: string, v) => (log.push(`${k}=${v}`), true),
      },
    ) as Parameters<typeof drawShape>[0];
    const palette = DEFAULT_STYLE_PRESET.colour.palette;
    drawShape(ctx, { ...base, ...extra }, 200, 100, draw, palette, morph, view as never);
    return log;
  }
  const names = (log: string[]) => log.map((l) => l.replace(/[(=].*/, ""));

  test("a shape behind the camera draws nothing, not even a save", () => {
    expect(calls({}, 1000, 0, { ...identity, distance: 0.5 })).toEqual([]);
  });

  test("a projected shape traces its screen points and skips the 2D rotation", () => {
    const log = calls({ rotationMilliDegrees: 30_000 }, 500, 0, identity);
    expect(names(log)).not.toContain("translate");
    expect(names(log).slice(0, 3)).toEqual(["save", "beginPath", "moveTo"]);
    expect(log.filter((l) => l.startsWith("setLineDash"))).toHaveLength(1);
    expect(names(log).at(-1)).toBe("restore");
  });

  test("a rotated flat shape turns about its bounds centre before tracing", () => {
    const n = names(calls({ rotationMilliDegrees: 90_000 }, 1000));
    expect(n.slice(0, 5)).toEqual(["save", "translate", "rotate", "translate", "beginPath"]);
  });

  test("draw 0 (or NaN) fills but sets no stroke state", () => {
    for (const draw of [0, NaN]) {
      const n = names(calls({ fill: "#00ff00" }, draw));
      expect(n).toContain("fill");
      expect(n).not.toContain("stroke");
      expect(n).not.toContain("lineWidth");
    }
  });

  test("a fully drawn dashed stroke keeps its own dashes; a partial one trims them", () => {
    const full = calls({ dashPermille: [100, 50] }, 1000);
    expect(full).toContain("setLineDash(10,5)");
    expect(full).toContain("lineCap=butt");
    expect(full).toContain("lineJoin=miter");
    const part = calls({ dashPermille: [100, 50], cap: "round", join: "bevel" }, 500);
    expect(part.find((l) => l.startsWith("setLineDash"))).not.toBe("setLineDash(10,5)");
    expect(part).toContain("lineCap=round");
  });

  test("mid-morph, a partial stroke trims to the in-between outline's length", () => {
    const morphTo: Shape["geometry"] = { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 };
    const dash = (m: number) => calls({ morphTo }, 500, m).find((l) => l.startsWith("setLineDash"));
    expect(dash(500)).not.toBe(dash(0));
    expect(dash(500)).not.toBe(dash(1000));
  });

  test("mid-morph, morphMatch points traces only the blended corners", () => {
    const morphTo: Shape["morphTo"] = {
      type: "polygon",
      points: [
        [300, 300],
        [700, 100],
        [500, 500],
      ],
    };
    const traced = calls({ morphTo, morphMatch: "points" }, 1000, 500).filter((l) =>
      /^(moveTo|lineTo)/.test(l),
    );
    expect(traced.slice(0, 3)).toEqual(["moveTo(40,20)", "lineTo(160,10)", "lineTo(100,70)"]);
    expect(traced.length).toBeLessThanOrEqual(4);
  });

  test("between later forms, a partial stroke trims to the in-between outline's length", () => {
    const triangle = (right: number): Shape["morphTo"] & object => ({
      type: "polygon",
      points: [
        [100, 100],
        [right, 100],
        [500, 900],
      ],
    });
    const morphTo = [triangle(700), triangle(300)] as Shape["morphTo"];
    const dash = (extra: Partial<Shape>, morph = 0) =>
      calls(extra, 500, morph).find((l) => l.startsWith("setLineDash"));
    const between = dash({ morphTo, morphMatch: "points" }, 1_500);
    expect(between).toBe(dash({ geometry: triangle(500) as Shape["geometry"] }));
    for (const right of [700, 300])
      expect(between).not.toBe(dash({ geometry: triangle(right) as Shape["geometry"] }));
  });
});

describe("smooth shapes", () => {
  type Points = ([number, number] | [number, number, number])[];
  const [W, H] = [1920, 1080];
  const cleft: [number, number] = [500, 330];
  const tip: [number, number] = [500, 900];
  const right: [number, number][] = [
    [545, 215],
    [610, 170],
    [670, 215],
    [698, 340],
    [665, 520],
    [595, 710],
  ];
  const left = right.map(([x, y]): [number, number] => [1000 - x, y]).reverse();
  const shape = (type: "line" | "polygon", points: Points, extra: Partial<ShapeLayer> = {}) =>
    ({
      kind: "shape",
      geometry: { type, points },
      stroke: "#ffffff",
      strokeWidthPermille: 3,
      smooth: true,
      ...extra,
    }) as ShapeLayer;
  const heart = shape("polygon", [cleft, cleft, ...right, tip, tip, ...left], { fill: "#ff0000" });
  const track = shape("line", [
    [40, 800],
    [140, 640],
    [250, 560],
    [370, 600],
    [480, 700],
    [600, 690],
    [700, 540],
    [790, 340],
    [880, 230],
    [970, 200],
  ]);

  function record(layer: ShapeLayer, width: number, height: number, draw = 1000, morph = 0) {
    const log: [string, ...unknown[]][] = [];
    const ctx = new Proxy(
      {},
      {
        get:
          (_t, k: string) =>
          (...a: unknown[]) =>
            log.push([k, ...a]),
        set: (_t, k: string, v) => (log.push([k, v]), true),
      },
    ) as Parameters<typeof drawShape>[0];
    drawShape(ctx, layer, width, height, draw, DEFAULT_STYLE_PRESET.colour.palette, morph);
    const points = log
      .filter(([k]) => k === "moveTo" || k === "lineTo")
      .map(([, x, y]) => [x, y] as [number, number]);
    return { log, points, closed: log.some(([k]) => k === "closePath") };
  }

  // Degrees turned at each drawn point, skipping zero-length pieces.
  function turns({ points, closed }: ReturnType<typeof record>) {
    const path = (closed ? [...points, points[0]!] : points).filter(
      (p, i, all) => i === 0 || p[0] !== all[i - 1]![0] || p[1] !== all[i - 1]![1],
    );
    const angles = path.slice(1).map((q, i) => Math.atan2(q[1] - path[i]![1], q[0] - path[i]![0]));
    return angles.flatMap((a, i) => {
      if (i === 0 && !closed) return [];
      const d = a - angles.at(i - 1)!;
      const deg = Math.abs((Math.atan2(Math.sin(d), Math.cos(d)) * 180) / Math.PI);
      return [{ at: path[i]!, deg }];
    });
  }

  test("a large heart and a thin line from 16 points or fewer turn by 5 degrees at most", () => {
    for (const layer of [heart, track])
      expect((layer.geometry as { points: Points }).points.length).toBeLessThanOrEqual(16);
    const px = ([x, y]: [number, number]) => [(x * W) / 1000, (y * H) / 1000];
    const corners = turns(record(heart, W, H)).filter((t) => t.deg > 5);
    expect(corners.map((t) => t.at)).toEqual([px(cleft), px(tip)] as [number, number][]);
    for (const { deg } of corners) expect(deg).toBeGreaterThan(45);
    expect(turns(record(track, W, H)).filter((t) => t.deg > 5)).toEqual([]);
    expect(turns(record({ ...track, smooth: false }, W, H)).some((t) => t.deg > 5)).toBe(true);
  });

  test("smooth false draws exactly as no smooth at all", () => {
    for (const layer of [heart, track]) {
      const { smooth: _, ...plain } = layer;
      for (const draw of [400, 1000])
        expect(record({ ...layer, smooth: false }, W, H, draw)).toEqual(record(plain, W, H, draw));
      expect(record(plain, W, H).points).toHaveLength(
        (layer.geometry as { points: Points }).points.length,
      );
    }
  });

  test("a half-drawn stroke is trimmed to the curve's own length", () => {
    for (const layer of [heart, track]) {
      const { log, points, closed } = record(layer, W, H, 500);
      const path = closed ? [...points, points[0]!] : points;
      const length = path
        .slice(1)
        .reduce((sum, q, i) => sum + Math.hypot(q[0] - path[i]![0], q[1] - path[i]![1]), 0);
      const [visible, total] = log.find(([k]) => k === "setLineDash")![1] as number[];
      expect(total).toBeCloseTo(length, 6);
      expect(visible).toBeCloseTo(length / 2, 6);
    }
  });

  test("each form of a morph is curved, and so is the way between", () => {
    const layer: ShapeLayer = {
      ...heart,
      morphTo: {
        type: "polygon",
        points: [
          [500, 200],
          [620, 290],
          [670, 500],
          [620, 710],
          [500, 800],
          [380, 710],
          [330, 500],
          [380, 290],
        ],
      },
    };
    for (const morph of [500, 1000]) {
      const drawn = record(layer, W, H, 1000, morph);
      expect(drawn.points.length).toBeGreaterThan(100);
      const sharp = turns(drawn).filter((t) => t.deg > 5);
      expect(sharp.length).toBeLessThanOrEqual(morph === 1000 ? 0 : 4);
    }
  });

  // A lens: its curve swells well past the four listed points' own straight edges.
  const S = 200;
  const lens: Points = [
    [200, 500],
    [500, 250],
    [800, 500],
    [500, 750],
  ];
  const ink = (layer: ShapeLayer, extra: object = {}, group?: ShadowGroup) => {
    const canvas = createCanvas(S, S);
    const drawn = { ...item, layers: [layer], transform: { ...item.transform, ...extra } };
    drawGraphicsFrame(canvas.getContext("2d"), [drawn], S, S, { frame: 0, group });
    return (x: number, y: number) => pixel(canvas.data(), x, y, S);
  };
  // Between the straight edge from (100, 50) to (160, 100) and the curve outside it.
  const swell = [134, 70] as const;

  test("fill and stroke follow the curve", () => {
    const filled = shape("polygon", lens, { stroke: "#00000000", fill: "#ff0000" });
    expect(ink(filled)(...swell)).toEqual([255, 0, 0, 255]);
    expect(ink({ ...filled, smooth: false })(...swell)[3]).toBe(0);
    const { points } = record(filled, S, S);
    const [x, y] = points[48]!.map(Math.round) as [number, number];
    const stroked = shape("polygon", lens, { strokeWidthPermille: 20 });
    expect(ink(stroked)(x, y)[3]).toBe(255);
    expect(ink({ ...stroked, smooth: false })(x, y)[3]).toBe(0);
    expect(ink(stroked)(100, 100)[3]).toBe(0);
  });

  test("the shadow is the curve's, with bounds that hold all of it", () => {
    let bounds: Parameters<ShadowGroup>[1] | undefined;
    const group: ShadowGroup = (ctx, b, _reach, paint) => {
      bounds = b;
      const c = ctx as unknown as SKRSContext2D;
      const scratch = createCanvas(S, S);
      const sctx = scratch.getContext("2d");
      sctx.setTransform(c.getTransform());
      paint(sctx);
      c.save();
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(scratch, 0, 0);
      c.restore();
    };
    const shadow = { color: "#000000", blurPermille: 0, offsetXPermille: 200, offsetYPermille: 0 };
    const cast = shape("polygon", lens, { stroke: "#00000000", fill: "#ff0000", shadow });
    const at = [swell[0] + 40, swell[1]] as const;
    expect(ink(cast, {}, group)(...at)).toEqual([0, 0, 0, 255]);
    const { points } = record(cast, S, S);
    const box = bounds as unknown as { x: number; y: number; width: number; height: number };
    for (const [x, y] of points) {
      expect(x).toBeGreaterThanOrEqual(box.x);
      expect(x).toBeLessThanOrEqual(box.x + box.width);
      expect(y).toBeGreaterThanOrEqual(box.y);
      expect(y).toBeLessThanOrEqual(box.y + box.height);
    }
    expect(ink({ ...cast, smooth: false }, {}, group)(...at)[3]).toBe(0);
  });

  test("it turns about the centre of the curve, not of the listed points", () => {
    // The curve swells past the listed points at the top only.
    const arch: Points = [
      [200, 700],
      [350, 300],
      [650, 300],
      [800, 700],
      [800, 700],
      [200, 700],
      [200, 700],
    ];
    const layer = shape("polygon", arch, { rotationMilliDegrees: 90_000 });
    const { log, points } = record(layer, S, S);
    const ys = points.map((p) => p[1]);
    const [, , cy] = log.find(([k]) => k === "translate")!;
    expect(Math.min(...ys)).toBeLessThan(59);
    expect(cy).toBeCloseTo((Math.min(...ys) + Math.max(...ys)) / 2, 6);
  });

  test("in 3D the curve runs through the points' depth too", () => {
    const deep: Points = lens.map(([x, y], i) => [x, y, i % 2 ? 200 : 0]);
    const { points, closed } = shapePoints3d(shape("polygon", deep), S, S, 0);
    expect([points.length, closed]).toEqual([128, true]);
    deep.forEach(([x, y, z], i) => expect(points[i * 32]).toEqual([x / 5, y / 5, z! / 5]));
    expect(points[16]![2]).toBeCloseTo(20, 6);
    const filled = shape("polygon", lens, { stroke: "#00000000", fill: "#ff0000" });
    const turned = { rotationYMilliDegrees: 5_000 };
    expect(ink(filled, turned)(...swell)[3]).toBe(255);
    expect(ink({ ...filled, smooth: false }, turned)(...swell)[3]).toBe(0);
  });
});

describe("a ring growing under a line of fixed width", () => {
  const [W, H] = [640, 360];
  const WIDTH = 8;
  const grow = (["scaleXPermille", "scaleYPermille"] as const).flatMap((property) => [
    { property, frame: 0, value: 500, easing: "linear" as const },
    { property, frame: 10, value: 2_000 },
  ]);
  const ring = (strokeFixed: boolean, extra: Partial<GraphicsItem> = {}): GraphicsItem => ({
    ...item,
    layers: [
      {
        kind: "shape",
        geometry: { type: "ellipse", centre: [500, 500], rx: 200, ry: 200 },
        stroke: "#ffffff",
        strokeWidthPermille: (WIDTH * 1_000) / H,
        strokeFixed,
      },
    ],
    keyframes: grow,
    ...extra,
  });
  // The line's width and its middle's distance from the centre, along the row through it to the right.
  const lineOf = (one: GraphicsItem, frame: number) => {
    const data = renderAt([one], frame, W, H);
    let [ink, reach] = [0, 0];
    for (let x = W / 2; x < W; x++) {
      const solid = pixel(data, x, H / 2, W)[3]! / 255;
      ink += solid;
      reach += solid * (x + 0.5 - W / 2);
    }
    return { width: ink, radius: reach / ink };
  };

  for (const [frame, scale] of [
    [0, 0.5],
    [5, 1.25],
    [10, 2],
  ] as const)
    test(`keeps its line and stays a true circle at ${scale} times its size`, () => {
      const fixed = lineOf(ring(true), frame);
      expect(Math.abs(fixed.width - WIDTH)).toBeLessThan(0.5);
      expect(Math.abs(fixed.radius - 72 * scale)).toBeLessThan(0.5);
      expect(Math.abs(lineOf(ring(false), frame).width - WIDTH * scale)).toBeLessThan(0.5);
      const turned = ring(true, {
        keyframes: [...grow, { property: "rotationZMilliDegrees", frame: 0, value: 30_000 }],
      });
      expect(Math.abs(lineOf(turned, frame).width - WIDTH)).toBeLessThan(0.5);
    });

  test.each([0, 1_000])("keeps its line as a form's end, at rest at %d", (formPermille) => {
    for (const [scale, strokeFixed, width] of [
      [2_000, true, WIDTH],
      [500, true, WIDTH],
      [2_000, false, 2 * WIDTH],
    ] as const) {
      const end = ring(strokeFixed).layers[0] as ShapeLayer;
      const one = ring(true, {
        layers: [{ kind: "particles", shape: "form", seed: 1, from: end, to: end }],
        keyframes: [],
        transform: {
          ...item.transform,
          scaleXPermille: scale,
          scaleYPermille: scale,
          formPermille,
        },
      });
      expect(Math.abs(lineOf(one, 0).width - width)).toBeLessThan(0.5);
    }
  });

  test("a form's dots are found on the layer as set, whatever its size", () => {
    const end = ring(true).layers[0] as ShapeLayer;
    const layer = { kind: "particles", shape: "form", seed: 1, from: end, to: end } as const;
    const found: unknown[] = [];
    const form = {
      dots: (asked: unknown) => {
        found.push(asked);
        return { dots: [], looseFrom: false, looseTo: false, seeThrough: false };
      },
    } as never;
    const one = ring(true, { layers: [layer] });
    one.transform = { ...one.transform, formPermille: 500 };
    const ctx = createCanvas(W, H).getContext("2d");
    for (const frame of [0, 5, 10]) drawGraphicsFrame(ctx, [one], W, H, { frame, form });
    expect(found).toEqual([layer, layer, layer]);
  });

  // The line's width where the ring's own axes cross it: level (x) and upright (y), before any turn.
  const widthsOf = (extra: Partial<GraphicsItem["transform"]>, layer: object = {}) => {
    const one = ring(true, {
      keyframes: [],
      transform: { ...item.transform, scaleXPermille: 2_000, scaleYPermille: 500, ...extra },
    });
    const data = renderAt(
      [{ ...one, layers: [{ ...one.layers[0]!, ...layer } as never] }],
      0,
      W,
      H,
    );
    let [x, y] = [0, 0];
    for (let i = W / 2; i < W; i++) x += pixel(data, i, H / 2, W)[3]! / 255;
    for (let i = H / 2; i < H; i++) y += pixel(data, W / 2, i, W)[3]! / 255;
    return { x, y };
  };

  test("keeps its line all round when stretched more one way than the other", () => {
    for (const [extra, layer] of [
      [{}, {}],
      [{ rotationMilliDegrees: 90_000 }, {}],
      [{ scaleXPermille: -2_000 }, {}],
      [{}, { rotationMilliDegrees: 90_000 }],
    ] as const) {
      const { x, y } = widthsOf(extra, layer);
      expect(Math.abs(x - WIDTH)).toBeLessThan(0.5);
      expect(Math.abs(y - WIDTH)).toBeLessThan(0.5);
    }
  });

  test("draws on by the same share when stretched unevenly", () => {
    // Clockwise from the top: right and bottom are drawn at 60%, and at 40% only the right.
    const most = widthsOf({ drawPermille: 600 });
    expect(Math.abs(most.x - WIDTH)).toBeLessThan(0.5);
    expect(Math.abs(most.y - WIDTH)).toBeLessThan(0.5);
    const less = widthsOf({ drawPermille: 400 });
    expect(Math.abs(less.x - WIDTH)).toBeLessThan(0.5);
    expect(less.y).toBe(0);
  });

  test("its shadow's bounds hold the whole line when squashed almost flat", () => {
    let tall = 0;
    const group: ShadowGroup = (_ctx, bounds) => void (tall = bounds.height);
    const one = ring(true, {
      transform: { ...item.transform, scaleXPermille: 1_000, scaleYPermille: 1 },
      keyframes: [],
    });
    const shadow = { color: "#000000", blurPermille: 0, offsetXPermille: 0, offsetYPermille: 0 };
    const ctx = createCanvas(W, H).getContext("2d");
    const layers = [{ ...one.layers[0]!, shadow } as never];
    drawGraphicsFrame(ctx as never, [{ ...one, layers }], W, H, { group });
    expect(tall / 1_000).toBeGreaterThan(WIDTH);
  });
});
