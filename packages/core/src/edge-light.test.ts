import { describe, expect, test } from "bun:test";
import { createCanvas, DOMMatrix, type SKRSContext2D } from "@napi-rs/canvas";
import { DEFAULT_STYLE_PRESET, drawGraphicsFrame, type TexturePaint } from "./index";
import type { ShapeLayer } from "./draw-shape";
import { edgeField, edgePixels } from "./edge-light";
import { graphicsLayerSchema } from "./graphics-layer";
import { roundCorners } from "./round-corners";
import type { GraphicsItem, Transform } from "./timeline";
import { item, pixel } from "./draw-fixtures";

const S = 200;
const palette = DEFAULT_STYLE_PRESET.colour.palette;

// The desktop's painter without its cache.
const paint: TexturePaint = () => "#000000";
paint.edge = (c, path, { colors, ...stroke }, flow) => {
  const ctx = c as unknown as SKRSContext2D;
  const m = ctx.getTransform();
  const field = edgeField(path, stroke, m, ctx.canvas.width, ctx.canvas.height);
  if (!field) return "#000000";
  const picture = createCanvas(field.width, field.height);
  const pctx = picture.getContext("2d");
  const data = pctx.createImageData(field.width, field.height);
  data.data.set(edgePixels(field, colors, palette, flow));
  pctx.putImageData(data, 0, 0);
  const pattern = ctx.createPattern(picture, "no-repeat")!;
  const at = new DOMMatrix([m.a, m.b, m.c, m.d, m.e, m.f]);
  pattern.setTransform(at.inverse().translate(field.x, field.y));
  return pattern;
};

type Extra = Partial<ShapeLayer>;
// A drawn shape's size and pixels, read once: each read copies the whole canvas.
type Picture = { width: number; data: Uint8Array };
const draw = (layer: Extra, transform: Partial<Transform> = {}, size = S): Picture => {
  const shape = { kind: "shape", stroke: "#ffffff", strokeWidthPermille: 60, ...layer };
  const drawn: GraphicsItem = {
    ...item,
    transform: { ...item.transform, ...transform },
    layers: [graphicsLayerSchema.parse(shape)],
  };
  const canvas = createCanvas(size, size);
  drawGraphicsFrame(canvas.getContext("2d"), [drawn], size, size, { paint });
  return { width: size, data: canvas.data() };
};
const at = ({ data, width }: Picture, x: number, y: number) => pixel(data, x, y, width);
const near = (got: number[], want: number[], by = 6) =>
  want.forEach((v, i) =>
    expect(Math.abs(got[i]! - v), `${got} near ${want}`).toBeLessThanOrEqual(by),
  );

// The most any pixel's alpha differs.
const alphaGap = (a: Picture, b: Picture) => {
  const [p, q] = [a.data, b.data];
  let most = 0;
  for (let i = 3; i < p.length; i += 4) most = Math.max(most, Math.abs(p[i]! - q[i]!));
  return most;
};

const ring: Extra = { geometry: { type: "ellipse", centre: [500, 500], rx: 400, ry: 400 } };
const line: Extra = {
  geometry: {
    type: "line",
    points: [
      [100, 500],
      [900, 500],
    ],
  },
};
const square = [
  [200, 200],
  [800, 200],
  [800, 800],
  [200, 800],
] as [number, number][];
const card: Extra = { geometry: { type: "polygon", points: square, radiusPermille: 100 } };
const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];
const strokeColors = ["#ff0000", "#00ff00", "#0000ff", "#ffffff"];
// The ring at each quarter, clockwise from the top.
const QUARTERS = [
  [100, 20],
  [180, 100],
  [100, 180],
  [20, 100],
] as const;

describe("colours along an outline", () => {
  test("run round a ring from the top, and flow moves them on", () => {
    const wanted = [RED, GREEN, BLUE, [255, 255, 255, 255]];
    for (const [flowPermille, on] of [
      [undefined, 0],
      [250, 1],
      [-250, 3],
      [1000, 0],
    ] as const) {
      const px = draw({ ...ring, strokeColors }, { flowPermille });
      QUARTERS.forEach(([x, y], i) => near(at(px, x, y), wanted[(i + 4 - on) % 4]!));
    }
    // Halfway between two colours.
    const eighth = Math.round(100 + 80 * Math.SQRT1_2);
    near(at(draw({ ...ring, strokeColors }), eighth, 200 - eighth), [128, 128, 0, 255], 8);
  });

  test("run first to last along a line", () => {
    const px = draw({ ...line, strokeColors: ["#ff0000", "#0000ff"] });
    near(at(px, 21, 100), RED);
    near(at(px, 100, 100), [128, 0, 128, 255]);
    near(at(px, 178, 100), BLUE);
  });

  test("leave no seam where a closed outline starts, nor a doubled edge when see-through", () => {
    const arc: Extra = {
      geometry: { type: "arc", centre: [500, 500], radius: 400, startDeg: 0, endDeg: 360 },
    };
    const two = { strokeColors: ["#ff0000", "#0000ff"] };
    for (const shape of [ring, arc]) {
      const px = draw({ ...shape, ...two });
      for (let x = 92; x < 108; x++) near(at(px, x, 20), at(px, x + 1, 20), 6);
    }
    // The card starts where its first corner does, 20 px down its left side.
    const edge = draw({ ...card, ...two });
    for (let y = 52; y < 72; y++) near(at(edge, 40, y), at(edge, 40, y + 1), 6);
    const faded = draw({ ...card, ...two }, { opacityPermille: 500 });
    const plain = draw(card, { opacityPermille: 500 });
    expect(alphaGap(faded, plain)).toBeLessThanOrEqual(1);
  });

  test("reach mitred corners and square caps", () => {
    const spike: Extra = {
      geometry: {
        type: "line",
        points: [
          [200, 800],
          [300, 300],
          [400, 800],
        ],
      },
      cap: "square",
    };
    expect(
      alphaGap(draw({ ...spike, strokeColors: ["#ff0000", "#0000ff"] }), draw(spike)),
    ).toBeLessThanOrEqual(1);
  });

  test("a see-through colour takes its neighbour's, not a grey", () => {
    const px = draw({ ...line, strokeColors: ["#ff0000", "#00000000"] });
    // Read back multiplied by its alpha.
    near(at(px, 100, 100), [128, 0, 0, 128], 4);
  });

  test("keep their place on a card as it turns", () => {
    const flat = draw({ ...card, strokeColors });
    const turned = draw({ ...card, strokeColors }, { rotationYMilliDegrees: 60_000 });
    // The middle of the card's sides: about its upright axis the top and bottom stay in place.
    near(at(turned, 100, 40), at(flat, 100, 40), 12);
    near(at(turned, 100, 160), at(flat, 100, 160), 12);
  });
});

describe("a drawn part that starts anywhere", () => {
  const lit = (px: Picture, [x, y]: readonly [number, number]) => at(px, x, y)[3]! > 200;
  const shown = (start: number | undefined, drawPermille = 200) => {
    const px = draw(ring, { drawPermille, drawStartPermille: start });
    return QUARTERS.map((q) => lit(px, q));
  };

  test("travels round a ring and past its start", () => {
    expect(shown(150)).toEqual([false, true, false, false]);
    expect(shown(400)).toEqual([false, false, true, false]);
    expect(shown(900)).toEqual([true, false, false, false]);
    expect(shown(-100)).toEqual([true, false, false, false]);
    expect(shown(1_900)).toEqual([true, false, false, false]);
    expect(shown(700, 1_000)).toEqual([true, true, true, true]);
  });

  test("goes over the outline's own start as one piece, on a side and on a corner", () => {
    const sharp: Extra = { geometry: { type: "polygon", points: square } };
    const whole = draw(sharp, { opacityPermille: 500 });
    const over = draw(sharp, {
      drawPermille: 200,
      drawStartPermille: 900,
      opacityPermille: 500,
    });
    // The first corner, its mitre tip included.
    for (let y = 34; y < 60; y++)
      for (let x = 34; x < 60; x++) expect(at(over, x, y)).toEqual(at(whole, x, y));
    // From the second corner on: nothing before it, all of the side after it.
    const from = draw(sharp, { drawPermille: 200, drawStartPermille: 250 });
    expect(lit(from, [140, 40])).toBe(false);
    expect(lit(from, [160, 60])).toBe(true);
  });

  test("slides on and off a line's ends", () => {
    const px = (drawStartPermille: number, drawPermille = 200) =>
      draw({ ...line, cap: "round" }, { drawPermille, drawStartPermille });
    const inked = (c: Picture) => c.data.some((v) => v !== 0);
    expect(inked(px(-200))).toBe(false);
    expect(inked(px(1_000))).toBe(false);
    expect(lit(px(-100), [25, 100])).toBe(true);
    expect(lit(px(-100), [50, 100])).toBe(false);
    expect(lit(px(900), [175, 100])).toBe(true);
    expect(lit(px(300, 1_000), [40, 100])).toBe(false);
    expect(lit(px(300, 1_000), [170, 100])).toBe(true);
  });

  test("keeps its colours when they flow at the same speed", () => {
    const lights = ["#ff0000", "#0000ff"];
    const head = (move: number) =>
      draw(
        { ...ring, strokeColors: lights },
        { drawPermille: 200, drawStartPermille: move, flowPermille: move },
      );
    near(at(head(150), 180, 100), at(head(400), 100, 180), 8);
  });
});

describe("ends that fade", () => {
  const FADE = { startPermille: 400, endPermille: 200 };
  const alphaAt = (px: Picture, x: number, y: number) => at(px, x, y)[3]!;
  // The line's coverage down a column, in pixels, and its brightest pixel there.
  const column = (px: Picture, x: number) => {
    const all = Array.from({ length: px.width }, (_, y) => alphaAt(px, x, y) / 255);
    return { wide: all.reduce((a, b) => a + b, 0), bright: Math.max(...all) };
  };
  const ink = (px: Picture) => {
    let all = 0;
    for (let i = 3; i < px.data.length; i += 4) all += px.data[i]! / 255;
    return all;
  };
  const thick = { ...line, strokeWidthPermille: 100 };

  test("narrow, dim or both to nothing at each end, and leave the middle as it was", () => {
    const plain = draw(thick);
    for (const only of ["width", "brightness", undefined] as const)
      for (const colours of [{}, { strokeColors: ["#ff0000", "#0000ff"] }]) {
        const px = draw({ ...thick, ...colours, strokeFade: { ...FADE, only } });
        // The line runs from 20 to 180: its start fades over 64 px, its end over 32.
        for (const [tip, half, full] of [
          [20, 52, 90],
          [179, 163, 140],
        ] as const) {
          const [end, mid] = [column(px, tip), column(px, half)];
          // The last pixel holds the first 1/32 of a rise at most: a mean of 0.025.
          expect(end.wide).toBeLessThan(0.025 * 20);
          // Halfway in, a quarter sine is 0.71 and a smoothstep 0.5.
          const wide = only === "brightness" ? 20 : 20 * Math.SQRT1_2;
          const bright = only === "width" ? 1 : 0.5;
          expect(Math.abs(mid.bright - bright)).toBeLessThan(0.04);
          expect(Math.abs(mid.wide - wide * bright)).toBeLessThan(0.7);
          for (let y = 80; y < 120; y++) expect(alphaAt(px, full, y)).toBe(alphaAt(plain, full, y));
        }
      }
  });

  test("absent or 0, change nothing", () => {
    const plain = draw({ ...card, strokeColors }, { drawPermille: 600 });
    for (const strokeFade of [{}, { startPermille: 0, endPermille: 0 }])
      expect(draw({ ...card, strokeColors, strokeFade }, { drawPermille: 600 }).data).toEqual(
        plain.data,
      );
  });

  test("that would meet still leave full strength between them", () => {
    const px = draw({ ...thick, strokeFade: { startPermille: 1_000, endPermille: 1_000 } });
    expect(column(px, 100).wide).toBeGreaterThan(19.5);
    expect(column(px, 60).wide).toBeCloseTo(column(px, 139).wide, 1);
  });

  test("follow the drawn part over a closed outline's start without a seam", () => {
    // Half a lap apart, so one part crosses the start and the other is the same turned half round.
    const mirrored = (layer: Extra) => {
      const [over, clear] = [900, 400].map((drawStartPermille) =>
        draw(layer, { drawPermille: 250, drawStartPermille }),
      ) as [Picture, Picture];
      const data = clear.data.map((_, i) => clear.data[(S * S - 1 - (i >> 2)) * 4 + (i % 4)]!);
      return alphaGap(over, { width: S, data });
    };
    for (const colours of [{}, { strokeColors: ["#ffffff", "#ffffff"] }]) {
      const faded = { ...ring, ...colours, strokeFade: FADE };
      // The canvas's own curves differ a little between the two.
      expect(mirrored(faded)).toBeLessThanOrEqual(mirrored(ring) + 1);
      const tilted = draw(faded, {
        drawPermille: 250,
        drawStartPermille: 900,
        rotationYMilliDegrees: 40_000,
      });
      expect(alphaAt(tilted, 100, 20)).toBeGreaterThan(200);
      for (let x = 92; x < 108; x++)
        expect(Math.abs(alphaAt(tilted, x, 20) - alphaAt(tilted, x + 1, 20))).toBeLessThan(12);
    }
  });

  test("work on a whole lap, where a comet's head keeps its soft edge", () => {
    const comet = { ...ring, strokeFade: { startPermille: 1_000 } };
    const px = draw(comet);
    expect(alphaAt(px, 97, 20)).toBeGreaterThan(245);
    expect(alphaAt(px, 103, 20)).toBeLessThan(10);
    expect(draw(comet, { drawStartPermille: 0 }).data).toEqual(px.data);
  });

  test("a very short part never vanishes, flips or outshines the blunt one as it slides", () => {
    for (const long of [1, 5, 12]) {
      const inks = Array.from({ length: 21 }, (_, i) => {
        const part = { drawPermille: long, drawStartPermille: 500 + i * 0.625 };
        const faded = draw({ ...thick, strokeFade: FADE }, part);
        const blunt = draw(thick, part);
        expect(ink(faded)).toBeLessThan(ink(blunt));
        return ink(faded);
      });
      expect(Math.min(...inks)).toBeGreaterThan(0.2 * 20 * 0.16 * long);
      expect(Math.max(...inks) / Math.min(...inks)).toBeLessThan(1.25);
    }
    // 8 px long: the end that fades faster stays the steeper one.
    const px = draw(
      { ...thick, strokeFade: { startPermille: 800, endPermille: 200 } },
      {
        drawPermille: 50,
        drawStartPermille: 500,
      },
    );
    const wide = Array.from({ length: 8 }, (_, i) => column(px, 100 + i).wide);
    expect(wide.indexOf(Math.max(...wide))).toBeGreaterThanOrEqual(5);
    expect(wide[0]).toBeLessThan(wide[2]!);
    expect(wide[2]).toBeLessThan(wide[4]!);
  });

  test("a corner in a taper keeps its join", () => {
    const corner = (join: "miter" | "round" | "bevel") =>
      draw({
        geometry: {
          type: "line",
          points: [
            [100, 800],
            [500, 800],
            [500, 100],
          ],
        },
        strokeWidthPermille: 120,
        join,
        strokeFade: { startPermille: 800, only: "width" },
      });
    // The corner is 80 px along 220, so the line is 0.65 of its 24 px there: 7.8 px each way.
    const [miter, round, bevel] = [corner("miter"), corner("round"), corner("bevel")];
    expect(alphaAt(miter, 106, 166)).toBeGreaterThan(250);
    expect(alphaAt(miter, 109, 169)).toBe(0);
    expect(alphaAt(round, 106, 166)).toBeLessThan(90);
    expect(alphaAt(round, 104, 164)).toBeGreaterThan(250);
    expect(alphaAt(bevel, 104, 164)).toBeLessThan(90);
    expect(alphaAt(bevel, 102, 162)).toBeGreaterThan(250);
  });

  test("an end just past a corner leaves no notch in it", () => {
    const points: [number, number][] = [
      [100, 500],
      [500, 500],
      [500, 525],
    ];
    for (const cap of ["butt", "round", "square"] as const)
      for (const [way, strokeFade] of [
        [points, { startPermille: 300 }],
        [[...points].reverse(), { endPermille: 300 }],
      ] as const) {
        const bent: Extra = { ...thick, geometry: { type: "line", points: way }, cap };
        const [plain, px] = [draw(bent), draw({ ...bent, strokeFade })];
        for (let x = 70; x < 120; x++)
          for (let y = 80; y < 125; y++)
            expect(Math.abs(alphaAt(px, x, y) - alphaAt(plain, x, y))).toBeLessThanOrEqual(2);
      }
  });

  test("a faint tail leaves no hole in the bright line it crosses", () => {
    const px = draw({
      geometry: {
        type: "line",
        points: [
          [100, 500],
          [900, 500],
          [900, 150],
          [500, 150],
          [500, 900],
        ],
      },
      strokeFade: { endPermille: 600 },
    });
    for (let x = 80; x < 120; x++)
      for (let y = 95; y < 105; y++) expect(alphaAt(px, x, y)).toBe(255);
    expect(alphaAt(px, 100, 130)).toBeLessThan(150);
  });

  test("taper evenly in proportion on a shape scaled unevenly", () => {
    const px = draw({ ...thick, strokeFade: { ...FADE, only: "width" } }, { scaleYPermille: 500 });
    expect(Math.abs(column(px, 52).wide - 10 * Math.SQRT1_2)).toBeLessThan(0.4);
    expect(column(px, 100).wide).toBeCloseTo(10, 1);
  });

  test("are checked as shares, with one of two things to fade", () => {
    const parse = (strokeFade: object) =>
      graphicsLayerSchema.safeParse({
        kind: "shape",
        stroke: "#ffffff",
        strokeWidthPermille: 5,
        ...line,
        strokeFade,
      }).success;
    expect(parse({ startPermille: 300, endPermille: 1_000, only: "width" })).toBe(true);
    for (const bad of [
      { startPermille: 1_001 },
      { endPermille: -1 },
      { only: "colour" },
      { to: 1 },
    ])
      expect(parse(bad)).toBe(false);
  });
});

describe("rounded polygon corners", () => {
  test("lie on a rect's of the same radius, one too large making a pill", () => {
    const [left, top, right, bottom] = [20, 60, 180, 140];
    const box = [
      [left, top],
      [right, top],
      [right, bottom],
      [left, bottom],
    ];
    // How far outside the rounded rect a point is.
    const outside = ([x, y]: readonly number[], r: number) => {
      const dx = Math.abs(x! - 100) - (80 - r);
      const dy = Math.abs(y! - 100) - (40 - r);
      return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
    };
    for (const [asked, r] of [
      [20, 20],
      [400, 40],
    ] as const) {
      const points = roundCorners(box, asked, 99);
      points.forEach((p, i) => {
        const q = points[(i + 1) % points.length]!;
        const middle = [(p[0]! + q[0]!) / 2, (p[1]! + q[1]!) / 2];
        expect(Math.abs(outside(p, r))).toBeLessThan(1e-9);
        expect(Math.abs(outside(middle, r))).toBeLessThan(0.01);
      });
    }
    const sharp = draw({ geometry: { type: "polygon", points: square } });
    expect(at(sharp, 40, 40)[3]).toBe(255);
    expect(at(draw(card), 40, 40)[3]).toBe(0);
  });

  test("stay round on points with depth, and morph from up to 1,000 points", () => {
    const deep = square.map(([x, y]) => [x, y, 0]) as [number, number, number][];
    const flat = { geometry: { ...card.geometry!, points: square } } as Extra;
    const tilt = { rotationXMilliDegrees: 30_000 };
    const solid = { geometry: { ...card.geometry!, points: deep } } as Extra;
    expect(draw(solid, tilt).data).toEqual(draw(flat, tilt).data);
    const many = Array.from({ length: 1_000 }, (_, i): [number, number] => {
      const a = (i * Math.PI) / 500;
      return [500 + 300 * Math.cos(a), 500 + 300 * Math.sin(a)];
    });
    const blob: Extra = {
      geometry: { type: "polygon", points: many, radiusPermille: 5 },
      morphTo: { type: "ellipse", centre: [500, 500], rx: 200, ry: 200 },
    };
    expect(() => draw(blob, { morphPermille: 500 })).not.toThrow();
  });

  test("clash with smooth and matched points, saying which to drop", () => {
    const layer = { kind: "shape", stroke: "#ffffff", strokeWidthPermille: 5, ...card };
    const message = (extra: object) =>
      graphicsLayerSchema.safeParse({ ...layer, ...extra }).error?.issues[0]?.message;
    expect(message({ smooth: true })).toContain("drop smooth or radiusPermille");
    const morphTo = { type: "polygon", points: square };
    expect(message({ morphTo, morphMatch: "points" })).toContain(
      "drop morphMatch or radiusPermille",
    );
    expect(message({ morphTo })).toBeUndefined();
  });
});
