import { describe, expect, test } from "bun:test";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import {
  DEFAULT_STYLE_PRESET,
  drawGraphicsFrame,
  type TexturePaint,
  type ParticlesLayer,
  type ShadowGroup,
} from "./index";
import { type ShapeLayer } from "./draw-shape";
import { particlesAt } from "./particles";
import { gradientFill, isGradient } from "./texture";
import { timelineItemSchema } from "./timeline";
import type { GraphicsItem, GraphicsLayer } from "./timeline";
import { t, item } from "./draw-fixtures";

describe("particle layers", () => {
  const sparks: GraphicsItem = {
    ...item,
    range: { in: t(0), out: t(120) },
    layers: [
      {
        kind: "particles",
        seed: 11,
        source: {
          type: "area",
          box: { xPermille: 0, yPermille: 300, widthPermille: 300, heightPermille: 400 },
        },
        ratePerSecond: 150,
        lifetimeMs: 1_200,
        lifetimeSpreadPermille: 300,
        speedPermille: 400,
        directionDeg: -10,
        spreadDeg: 40,
        sizePermille: [20, 6],
        opacityPermille: [200, 1_000, 0],
        colors: ["#ff8a00", "#ffd27a", "accent"],
        shape: "shard",
      },
    ],
  };
  const frameAt = (items: GraphicsItem[], frame: number) => {
    const canvas = createCanvas(160, 90);
    drawGraphicsFrame(canvas.getContext("2d"), items, 160, 90, { frame });
    return [...canvas.data()];
  };
  const withSeed = (seed: number): GraphicsItem => ({
    ...sparks,
    layers: sparks.layers.map((l) => (l.kind === "particles" ? { ...l, seed } : l)),
  });

  test("the layer parses, and the same frame draws pixel-identical", () => {
    expect(timelineItemSchema.safeParse(sparks).success).toBe(true);
    const a = frameAt([sparks], 45);
    expect(a.some((v) => v !== 0)).toBe(true);
    expect(frameAt([sparks], 45)).toEqual(a);
    expect(frameAt([withSeed(12)], 45)).not.toEqual(a);
    expect(frameAt([sparks], 46)).not.toEqual(a);
  });

  const kinds: Record<string, Partial<ParticlesLayer>> = {
    lightning: {
      ratePerSecond: 3,
      lifetimeMs: 600,
      speedPermille: 1_500,
      directionDeg: 90,
      sizePermille: [6, 6],
    },
    glass: { ratePerSecond: 80, lifetimeMs: 3_000, gravityPermille: 500, spreadDeg: 360 },
    smoke: {
      ratePerSecond: 40,
      lifetimeMs: 2_500,
      sizePermille: [60, 200],
      colors: ["#9a9aa6", "accent"],
    },
  };
  for (const [shape, extra] of Object.entries(kinds))
    test(`${shape} draws, pixel-identical twice, and another seed differs`, () => {
      const layer = { ...sparks.layers[0]!, ...extra, shape } as ParticlesLayer;
      const at = (seed: number): GraphicsItem => ({ ...sparks, layers: [{ ...layer, seed }] });
      expect(timelineItemSchema.safeParse(at(11)).success).toBe(true);
      const a = frameAt([at(11)], 15);
      expect(a.some((v) => v !== 0)).toBe(true);
      expect(frameAt([at(11)], 15)).toEqual(a);
      expect(frameAt([at(12)], 15)).not.toEqual(a);
    });

  test("glass needs an area, and smoke and glass have lower caps", () => {
    const base = sparks.layers[0] as ParticlesLayer;
    const parse = (l: Partial<ParticlesLayer>) =>
      timelineItemSchema.safeParse({ ...sparks, layers: [{ ...base, ...l }] }).success;
    expect(parse({ shape: "glass", source: { type: "line", from: [0, 0], to: [500, 500] } })).toBe(
      false,
    );
    expect(parse({ shape: "glass", ratePerSecond: 700, lifetimeMs: 100 })).toBe(false);
    expect(parse({ shape: "glass", ratePerSecond: 600, lifetimeMs: 10_000 })).toBe(true);
    expect(parse({ shape: "smoke", ratePerSecond: 200, lifetimeMs: 2_500 })).toBe(false);
  });

  test("particles fill once per colour and opacity step", () => {
    const log: string[] = [];
    const state: Record<string, unknown> = {};
    const ctx = new Proxy(state, {
      get: (_t, key: string) =>
        key in state ? state[key] : (...args: unknown[]) => log.push(`${key}(${args.length})`),
      set(_t, key: string, value) {
        state[key] = value;
        log.push(`${key}=${value}`);
        return true;
      },
    }) as unknown as Parameters<typeof drawGraphicsFrame>[0];
    drawGraphicsFrame(ctx, [sparks], 160, 90, { frame: 60 });
    const live = particlesAt(sparks.layers[0] as ParticlesLayer, 2, 160, 90);
    const groups = new Set(
      live.flatMap((p) => {
        const step = Math.round(p.opacity * 32);
        return step > 0 ? [`${p.colour}|${step}`] : [];
      }),
    );
    expect(live.length).toBeGreaterThan(groups.size * 2);
    expect(log.filter((l) => l === "fill(0)").length).toBe(groups.size);
    expect(log.filter((l) => l === "beginPath(0)").length).toBe(groups.size);
  });
});

describe("texture fills", () => {
  const noise = {
    kind: "noise" as const,
    seed: 3,
    scalePermille: 4,
    colors: ["#00ff00", "#0000ff"],
  };
  function pixelsWith(items: GraphicsItem[], paint?: TexturePaint) {
    const canvas = createCanvas(200, 100);
    drawGraphicsFrame(canvas.getContext("2d"), items, 200, 100, { frame: 0, paint });
    return new Uint8Array(canvas.data());
  }
  function paintWith(items: GraphicsItem[], paint?: TexturePaint) {
    const data = pixelsWith(items, paint);
    return (x: number, y: number) => [...data.subarray((y * 200 + x) * 4, (y * 200 + x) * 4 + 4)];
  }
  const rect = { ...item.layers[0]!, texture: noise } as GraphicsItem["layers"][number];
  const shape = {
    kind: "shape" as const,
    geometry: {
      type: "polygon" as const,
      points: [
        [100, 100],
        [400, 100],
        [400, 400],
      ] as [number, number][],
    },
    stroke: "#ffffff00",
    strokeWidthPermille: 1,
    texture: noise,
  };

  test("the painter gets the layer box, or a shape's bounds, and fills with its style", () => {
    const calls: unknown[] = [];
    const paint: TexturePaint = (_ctx, texture, bounds) => {
      calls.push([texture.kind, bounds]);
      return "#00ffff";
    };
    const px = paintWith([{ ...item, layers: [rect, shape] }], paint);
    expect(calls[0]).toEqual(["noise", { x: 50, y: 50, width: 50, height: 25 }]);
    const [kind, bounds] = calls[1] as [string, Record<"x" | "y" | "width" | "height", number>];
    expect(kind).toBe("noise");
    expect(bounds.x).toBeCloseTo(20 - 0.05);
    expect(bounds.y).toBeCloseTo(10 - 0.05);
    expect(bounds.width).toBeCloseTo(60.1);
    expect(bounds.height).toBeCloseTo(30.1);
    expect(px(60, 60)).toEqual([0, 255, 255, 255]);
  });

  test("a shape turned in 3D gives a cover image what shows, a tiled one its flat bounds", () => {
    const points = [
      [500, 200, -500],
      [500, 200, 500],
      [500, 800, 500],
      [500, 800, -500],
    ];
    const widthFor = (texture: object) => {
      let width = -1;
      const layer = { ...shape, geometry: { type: "polygon", points }, texture };
      const transform = { ...item.transform, rotationYMilliDegrees: 60_000 };
      paintWith([{ ...item, transform, layers: [layer as typeof shape] }], (_ctx, _t, bounds) => {
        width = bounds.width;
        return "#00ffff";
      });
      return width;
    };
    const image = { kind: "image", assetId: "photo" };
    expect(widthFor({ ...image, fit: "cover" })).toBeGreaterThan(50);
    expect(widthFor({ ...image, scalePermille: 200 })).toBeLessThan(1);
  });

  test.each([
    { kind: "image", assetId: "photo", fit: "cover" },
    { kind: "linearGradient", colors: ["#ff0000", "#0000ff"] },
  ])("a stroked shape's $kind fill keeps its bounds as a 3D turn starts", (texture) => {
    const boundsAt = (rotationYMilliDegrees: number) => {
      const seen: Parameters<TexturePaint>[2][] = [];
      const layer: object = {
        ...shape,
        geometry: { type: "ellipse", centre: [500, 500], rx: 260, ry: 260 },
        strokeWidthPermille: 80,
        texture,
      };
      const transform = { ...item.transform, rotationYMilliDegrees };
      paintWith([{ ...item, transform, layers: [layer as typeof shape] }], (_ctx, _t, bounds) => {
        seen.push(bounds);
        return "#00ffff";
      });
      expect(seen).toHaveLength(1);
      return seen[0]!;
    };
    const [flat, turned] = [boundsAt(0), boundsAt(1)];
    for (const key of ["x", "y", "width", "height"] as const)
      expect(Math.abs(turned[key] - flat[key])).toBeLessThan(0.1);
  });

  test("without a painter a textured rect keeps its colour and a fill-less shape takes the first texture colour", () => {
    const px = paintWith([{ ...item, layers: [rect, shape] }]);
    expect(px(60, 60)).toEqual([255, 0, 0, 255]);
    expect(px(70, 20)).toEqual([0, 255, 0, 255]);
  });

  describe("gradients", () => {
    const paint: TexturePaint = (ctx, texture, bounds, flow) => {
      if (!isGradient(texture)) throw new Error("gradients only");
      return gradientFill(ctx, texture, bounds, DEFAULT_STYLE_PRESET.colour.palette, flow);
    };
    const redToBlue = { kind: "linearGradient" as const, colors: ["#ff0000", "#0000ff"] };
    // Premultiplied pixels, each channel within a few levels.
    const near = (got: number[], want: number[]) =>
      got.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThanOrEqual(6));
    const drawn = (layer: object, transform: object = {}) =>
      paintWith(
        [
          {
            ...item,
            transform: { ...item.transform, ...transform },
            layers: [layer as GraphicsItem["layers"][number]],
          },
        ],
        paint,
      );
    // The first and last solid pixels of a row.
    const ends = (px: (x: number, y: number) => number[], y: number) => {
      const row = Array.from({ length: 200 }, (_, x) => px(x, y)).filter((p) => p[3] === 255);
      return [row[0]!, row.at(-1)!] as const;
    };

    test("a rect's gradient spans its box once, along its angle", () => {
      const across = drawn({ ...rect, texture: redToBlue });
      near(across(50, 60), [255, 0, 0, 255]);
      near(across(75, 60), [128, 0, 128, 255]);
      near(across(99, 60), [0, 0, 255, 255]);
      const down = drawn({ ...rect, texture: { ...redToBlue, angleDeg: 90 } });
      near(down(60, 50), [250, 0, 5, 255]);
      near(down(90, 50), [250, 0, 5, 255]);
      near(down(60, 74), [5, 0, 250, 255]);
    });

    test("a fade to clear black keeps its colour and halves its alpha midway", () => {
      const px = drawn({ ...rect, texture: { ...redToBlue, colors: ["#ff0000", "#00000000"] } });
      near(px(75, 60), [128, 0, 0, 128]);
      near(px(99, 60), [0, 0, 0, 0]);
    });

    test("a shape's gradient spans its bounds", () => {
      const px = drawn({ ...shape, texture: redToBlue });
      near(px(24, 10), [236, 0, 19, 255]);
      near(px(50, 15), [128, 0, 128, 255]);
      near(px(78, 30), [6, 0, 249, 255]);
    });

    test("text takes one gradient across its box, not one per letter", () => {
      const px = drawn({
        kind: "text",
        box: { xPermille: 0, yPermille: 0, widthPermille: 1000, heightPermille: 1000 },
        text: "HHHH",
        color: "#ffffff",
        fontSizePermille: 600,
        texture: redToBlue,
      });
      const solid: { x: number; p: number[] }[] = [];
      for (let y = 0; y < 100; y++)
        for (let x = 0; x < 200; x++) if (px(x, y)[3] === 255) solid.push({ x, p: px(x, y) });
      expect(solid.length).toBeGreaterThan(100);
      for (const { x, p } of solid) near(p, [255 - (x * 255) / 200, 0, (x * 255) / 200, 255]);
    });

    test("a shape turned in 3D spans what shows, even when flat it has no width", () => {
      const side = {
        ...shape,
        geometry: {
          type: "polygon" as const,
          points: [
            [500, 200, -500],
            [500, 200, 500],
            [500, 800, 500],
            [500, 800, -500],
          ],
        },
        texture: redToBlue,
      };
      const [first, last] = ends(drawn(side, { rotationYMilliDegrees: 60_000 }), 50);
      near(first, [252, 0, 3, 255]);
      near(last, [3, 0, 252, 255]);
    });

    // rect sits at 50 to 100 across, 50 to 75 down: a radius of 12.5 px from 75, 62.5.
    test("a round fill runs from its centre to the nearest edge and stays clear past it", () => {
      const px = drawn({
        ...rect,
        texture: { kind: "radialGradient", colors: ["#ff0000", "#00000000"] },
      });
      near(px(75, 62), [245, 0, 0, 245]);
      near(px(75, 74), [10, 0, 0, 10]);
      for (const x of [55, 95]) expect(px(x, 62)).toEqual([0, 0, 0, 0]);
      const solid = drawn({ ...rect, texture: { ...redToBlue, kind: "radialGradient" } });
      near(solid(75, 62), [245, 0, 10, 255]);
      near(solid(52, 62), [0, 0, 255, 255]);
    });

    const HHHH = {
      kind: "text",
      box: { xPermille: 0, yPermille: 0, widthPermille: 1000, heightPermille: 1000 },
      text: "HHHH",
      color: "#ffffff",
      fontSizePermille: 600,
    };
    const ellipse = {
      ...shape,
      geometry: { type: "ellipse", centre: [500, 500], rx: 400, ry: 400 },
    };
    for (const [name, layer] of [
      ["text", HHHH],
      ["a rect", rect],
      ["a shape", ellipse],
    ] as const)
      for (const kind of ["linearGradient", "radialGradient"] as const)
        test(`${name}'s ${kind} moves and loops without a jump`, () => {
          const at = (flowPermille?: number) => {
            const flowing = { ...layer, texture: { ...redToBlue, kind } } as GraphicsLayer;
            const transform = { ...item.transform, flowPermille };
            return pixelsWith([{ ...item, transform, layers: [flowing] }], paint);
          };
          const still = at(0);
          const most = (a: Uint8Array, b: Uint8Array) =>
            a.reduce((top, v, i) => Math.max(top, Math.abs(v - b[i]!)), 0);
          expect(Buffer.compare(at(1_000), still)).toBe(0);
          // Letters aside, whose edges it draws a little lighter or heavier, keying it from 0 changes nothing.
          if (name !== "text") expect(most(at(), still)).toBeLessThanOrEqual(1);
          expect(most(at(1), still)).toBeLessThanOrEqual(3);
          expect(most(at(999), still)).toBeLessThanOrEqual(3);
          // Half a loop swaps the two colours.
          expect(most(at(500), still)).toBeGreaterThan(150);
          expect(most(at(250), at(500))).toBeGreaterThan(80);
        });

    test("a still gradient keeps its pixels while the one beside it flows", () => {
      const half = (xPermille: number, still?: true) =>
        ({
          kind: "rect",
          box: { xPermille, yPermille: 0, widthPermille: 500, heightPermille: 1000 },
          color: "#ffffff",
          texture: { ...redToBlue, ...(still && { still }) },
        }) as GraphicsLayer;
      const at = (flowPermille?: number) => {
        const transform = { ...item.transform, flowPermille };
        const px = paintWith([{ ...item, transform, layers: [half(0, true), half(500)] }], paint);
        const side = (from: number) =>
          Array.from({ length: 100 }, (_, x) => [10, 50, 90].map((y) => px(from + x, y)));
        return { still: side(0), flowing: side(100) };
      };
      const unset = at();
      expect(unset.still[10]![0]![3]).toBe(255);
      expect(at(0).still).toEqual(unset.still);
      expect(at(250).still).toEqual(unset.still);
      expect(at(250).flowing).not.toEqual(unset.flowing);
    });

    test("letters keep their weight as colours move through them", () => {
      for (const [kind, ...colors] of [
        ["linearGradient", "#ffffff", "#000000", "#ffd400"],
        ["radialGradient", "#ffffff", "#000000", "#ffd400"],
        ["radialGradient", "#0000ff", "#ffffff"],
        ["radialGradient", "#101010", "#36c5ff", "#101010", "#ffffff"],
      ]) {
        const layer = { ...HHHH, texture: { kind, colors } } as GraphicsLayer;
        const alphas = (flowPermille: number) =>
          pixelsWith(
            [{ ...item, transform: { ...item.transform, flowPermille }, layers: [layer] }],
            paint,
          ).filter((_, i) => i % 4 === 3);
        const first = alphas(0);
        for (let flow = 50; flow <= 1_000; flow += 50)
          expect(Buffer.compare(alphas(flow), first), `${kind} at ${flow}`).toBe(0);
      }
    });

    test("colours run along the angle, or outwards from the centre; negative runs back", () => {
      // A quarter loop is half the span of two colours.
      const across = (flowPermille: number) =>
        drawn({ ...rect, texture: redToBlue }, { flowPermille });
      near(across(250)(75, 60), [250, 0, 5, 255]);
      near(across(250)(99, 60), [130, 0, 125, 255]);
      near(across(-250)(75, 60), [5, 0, 250, 255]);
      const round = drawn(
        { ...rect, texture: { ...redToBlue, kind: "radialGradient" } },
        { flowPermille: 250 },
      );
      near(round(75, 62), [138, 0, 117, 255]);
      near(round(81, 62), [250, 0, 5, 255]);
      near(round(52, 62), [128, 0, 128, 255]);
    });
  });
});

describe("shape layer shadows", () => {
  const S = 100;
  let calls = 0;
  const group: ShadowGroup = (ctx, _bounds, _reach, paint) => {
    calls++;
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
  const shadow = { color: "#00000080", blurPermille: 0, offsetXPermille: 0, offsetYPermille: 400 };
  const square: ShapeLayer = {
    kind: "shape",
    geometry: {
      type: "polygon",
      points: [
        [200, 100],
        [800, 100],
        [800, 400],
        [200, 400],
      ],
    },
    stroke: "#0000ff",
    strokeWidthPermille: 100,
    fill: "#ff0000",
  };
  const draw = (layers: GraphicsLayer | GraphicsLayer[], extra: object = {}) => {
    const canvas = createCanvas(S, S);
    const shapes: GraphicsItem = {
      ...item,
      layers: [layers].flat(),
      transform: { ...item.transform, ...extra },
    };
    drawGraphicsFrame(canvas.getContext("2d"), [shapes], S, S, { frame: 0, group });
    const data = canvas.data();
    return {
      data,
      at: (x: number, y: number) => [...data.subarray((y * S + x) * 4, (y * S + x) * 4 + 4)],
    };
  };

  test("fill and stroke cast one shadow, and the stroke does not shade the fill", () => {
    const plain = draw(square);
    const { at } = draw({ ...square, shadow });
    // Where the stroke's and fill's shadows would overlap: one shadow's alpha, not two.
    expect(at(50, 52)[3]).toBe(128);
    expect(at(23, 52)[3]).toBe(128);
    expect(at(50, 25)).toEqual(plain.at(50, 25));
    expect(at(23, 25)).toEqual(plain.at(23, 25));
  });

  test("morphing and half-drawn shapes cast", () => {
    const morphing: ShapeLayer = {
      ...square,
      morphTo: { type: "ellipse", centre: [500, 250], rx: 200, ry: 200 },
    };
    expect(draw({ ...morphing, shadow }, { morphPermille: 500 }).at(50, 65)[3]).toBe(128);
    const half = { ...square, fill: undefined, shadow };
    expect(draw(half, { drawPermille: 500 }).at(50, 50)[3]).toBe(128);
  });

  test("between later forms, the shadow falls under the in-between shape", () => {
    const wide = (left: number, right: number): [number, number][] => [
      [left, 100],
      [right, 100],
      [right, 400],
      [left, 400],
    ];
    const layer: ShapeLayer = {
      ...square,
      shadow,
      morphMatch: "points",
      morphTo: [
        { type: "polygon", points: wide(200, 800) },
        { type: "polygon", points: wide(400, 600) },
      ],
    };
    const shade = (morphPermille: number) =>
      [20, 30, 50].map((x) => draw(layer, { morphPermille }).at(x, 65)[3]);
    expect(shade(1_000)).toEqual([128, 128, 128]);
    expect(shade(1_500)).toEqual([0, 128, 128]);
    expect(shade(2_000)).toEqual([0, 0, 128]);
    const { at } = draw(layer, { morphPermille: 1_500 });
    expect(at(50, 25)).toEqual([255, 0, 0, 255]);
    expect(at(30, 25)).toEqual([0, 0, 255, 255]);
  });

  test("a shape turned in 3D casts none", () => {
    const turned = { rotationYMilliDegrees: 30_000 };
    calls = 0;
    const with3d = draw({ ...square, shadow }, turned).data;
    expect(Buffer.compare(with3d, draw(square, turned).data)).toBe(0);
    expect(calls).toBe(0);
  });

  test("a flat shape beside one with z points casts none", () => {
    const line = (z: number[]): ShapeLayer => ({
      kind: "shape",
      geometry: {
        type: "line",
        points: [[200, 900], [800, 900, ...z] as [number, number]],
      },
      stroke: "#0000ff",
      strokeWidthPermille: 10,
    });
    calls = 0;
    draw([{ ...square, shadow }, line([])]);
    expect(calls).toBe(1);
    calls = 0;
    const deep = draw([{ ...square, shadow }, line([100])]).data;
    expect(Buffer.compare(deep, draw([square, line([100])]).data)).toBe(0);
    expect(calls).toBe(0);
  });

  test("a counting layer casts one shadow, and no digit shades its neighbour", () => {
    const counting: GraphicsLayer = {
      kind: "text",
      box: { xPermille: 0, yPermille: 100, widthPermille: 1000, heightPermille: 500 },
      text: "{count}",
      count: { from: 0, to: 888 },
      color: "#ff0000",
      fontSizePermille: 500,
    };
    const tight = { ...shadow, offsetXPermille: 150, offsetYPermille: 0 };
    calls = 0;
    const plain = draw(counting).data;
    expect(calls).toBe(0);
    const cast = draw({ ...counting, shadow: tight }).data;
    expect(calls).toBe(1);
    let solid = 0;
    for (let i = 0; i < plain.length; i += 4) {
      if (plain[i + 3] === 255) {
        solid++;
        expect([...cast.subarray(i, i + 4)]).toEqual([...plain.subarray(i, i + 4)]);
      } else if (plain[i + 3] === 0) expect(cast[i + 3]).toBeLessThanOrEqual(128);
    }
    expect(solid).toBeGreaterThan(50);
  });

  test("a shape without a shadow never uses the group", () => {
    calls = 0;
    draw(square);
    expect(calls).toBe(0);
  });
});
