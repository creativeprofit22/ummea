import { describe, expect, test } from "bun:test";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import { item } from "./draw-fixtures";
import { drawGraphicsFrame, leaderAttacher, type OverlayItem, type ShadowGroup } from "./index";
import type { GraphicsItem, GraphicsLayer } from "./timeline";

const S = 200;
const RED = "#ff0000";
const GREEN = "#00ff00";
const BLUE = "#0000ff";
const WHITE = "#ffffff";
const shadow = { color: "#000000", blurPermille: 100, offsetXPermille: 0, offsetYPermille: 0 };
const colors = [RED, GREEN, BLUE, WHITE];

// The halo's colours over the whole canvas, without the softness or the layer.
const coloursOnly: ShadowGroup = (ctx, _bounds, _reach, _paint, halo) => {
  const c = ctx as unknown as SKRSContext2D;
  c.save();
  c.shadowColor = "#00000000";
  c.setTransform(1, 0, 0, 1, 0, 0);
  halo?.(ctx, { x: 0, y: 0, width: S, height: S });
  c.restore();
};
const draw = (
  layers: GraphicsLayer[],
  transform: object = {},
  {
    group = coloursOnly,
    camera,
    ...extra
  }: { group?: ShadowGroup; camera?: object; repeat?: object; depthPermille?: number } = {},
) => {
  const canvas = createCanvas(S, S);
  const one = {
    ...item,
    layers,
    transform: { ...item.transform, ...transform },
    ...extra,
  } as GraphicsItem;
  const shown: OverlayItem = leaderAttacher([one], camera as never)(one);
  drawGraphicsFrame(canvas.getContext("2d"), [shown], S, S, { frame: 0, group });
  const { data } = canvas.getContext("2d").getImageData(0, 0, S, S);
  const at = (x: number, y: number) => [...data.subarray((y * S + x) * 4, (y * S + x) * 4 + 3)];
  return { data, at };
};
const box = (x: number, y: number, w: number, h: number) => ({
  xPermille: x,
  yPermille: y,
  widthPermille: w,
  heightPermille: h,
});
const rect = (extra: object = {}): GraphicsLayer => ({
  kind: "rect",
  box: box(200, 350, 600, 300),
  color: "#808080",
  shadow: { ...shadow, colors },
  ...extra,
});
const ellipse = (extra: object = {}): GraphicsLayer => ({
  kind: "shape",
  geometry: { type: "ellipse", centre: [500, 500], rx: 300, ry: 150 },
  stroke: "#808080",
  strokeWidthPermille: 1,
  shadow: { ...shadow, colors },
  ...extra,
});
const near = (got: number[], wanted: number[], by = 8) =>
  got.forEach((v, i) => expect(Math.abs(v - wanted[i]!)).toBeLessThanOrEqual(by));
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
type Drawn = ReturnType<typeof draw>;
const sides = ({ at }: Drawn, wanted: string[]) =>
  [at(100, 10), at(190, 100), at(100, 190), at(10, 100)].forEach((got, i) =>
    near(got, rgb(wanted[i]!)),
  );
const differ = (a: Drawn, b: Drawn) =>
  a.data.reduce((most, v, i) => Math.max(most, Math.abs(v - b.data[i]!)), 0);

describe("a halo's colours", () => {
  for (const [name, layer] of [
    ["rect", rect],
    ["shape", ellipse],
  ] as const) {
    test(`run clockwise from the top of a ${name}, and flow turns them`, () => {
      sides(draw([layer()]), colors);
      sides(draw([layer()], { flowPermille: 250 }), [WHITE, RED, GREEN, BLUE]);
      sides(draw([layer()], { flowPermille: -250 }), [GREEN, BLUE, WHITE, RED]);
      expect(differ(draw([layer()]), draw([layer()], { flowPermille: 1_000 }))).toBe(0);
    });

    test(`turn with a ${name}'s own rotation`, () => {
      const turned = draw([layer({ rotationMilliDegrees: 90_000 })]);
      sides(turned, [WHITE, RED, GREEN, BLUE]);
    });
  }

  test("move with the shadow's offset", () => {
    const moved = draw([rect({ shadow: { ...shadow, colors, offsetXPermille: 200 } })]);
    near(moved.at(140, 10), rgb(RED));
  });

  test("a colour fading to clear keeps its hue", () => {
    const { at } = draw([rect({ shadow: { ...shadow, colors: [RED, "#00000000"] } })]);
    const [r, g, b] = at(190, 60);
    expect([r! > 240, g! < 8, b! < 8]).toEqual([true, true, true]);
  });

  test("run round a short word, not its wide box", () => {
    const word = (extra: object = {}): GraphicsLayer => ({
      kind: "text",
      box: box(0, 400, 1_000, 200),
      text: "Hi",
      color: WHITE,
      fontSizePermille: 200,
      align: "left",
      shadow: { ...shadow, blurPermille: 20, colors },
      ...extra,
    });
    // The word ends near a fifth of the box, so its middle has left that behind.
    const still = draw([word()]);
    near(still.at(150, 96), rgb(GREEN), 40);
    near(still.at(60, 96), rgb(GREEN), 60);
    const letters = { move: "scatter" };
    for (const lettersPermille of [0, 300, 1_000])
      expect(differ(still, draw([word({ letters })], { lettersPermille }))).toBe(0);
  });

  test("each copy takes its own", () => {
    const layer = rect({
      box: box(100, 350, 200, 300),
      shadow: { ...shadow, colors: ["each", "each"] },
    });
    const seen: number[][] = [];
    const group: ShadowGroup = (ctx, ...rest) => {
      coloursOnly(ctx, ...rest);
      const c = ctx as unknown as SKRSContext2D;
      seen.push([...c.getImageData(5, 5, 1, 1).data.subarray(0, 3)]);
    };
    const repeat = { count: 2, step: [500, 0], colors: [RED, BLUE] };
    draw([layer], {}, { group, repeat });
    expect(seen).toEqual([rgb(RED), rgb(BLUE)]);
  });
});

describe("a shape's halo in 3D", () => {
  const cast = (layer: GraphicsLayer, transform: object, extra: object = {}) => {
    const blurs: number[] = [];
    const group: ShadowGroup = (ctx, ...rest) => {
      blurs.push(ctx.shadowBlur);
      coloursOnly(ctx, ...rest);
    };
    draw([layer], transform, { group, ...extra });
    return blurs;
  };

  test("starts from the flat one and keeps its sides as it tilts", () => {
    const flat = draw([ellipse()]);
    const barely = draw([ellipse()], { rotationYMilliDegrees: 1 });
    expect(differ(flat, barely)).toBeLessThanOrEqual(3);
    sides(draw([ellipse()], { rotationYMilliDegrees: 50_000 }), colors);
  });

  test("seen edge-on, either way and turned, it still has every colour", () => {
    for (const turn of [
      { rotationYMilliDegrees: 90_000 },
      { rotationXMilliDegrees: 90_000 },
      { rotationYMilliDegrees: 90_000, rotationZMilliDegrees: 45_000 },
    ]) {
      const { data } = draw([ellipse()], turn);
      const found = new Set<number>();
      for (let i = 0; i < data.length; i += 4)
        colors.forEach((c, n) => {
          if (rgb(c).every((v, k) => Math.abs(v - data[i + k]!) < 60)) found.add(n);
        });
      expect(found.size).toBe(4);
    }
  });

  test("a solid's side has them round what shows", () => {
    const points = [
      [500, 300, -200],
      [500, 300, 200],
      [500, 700, 200],
      [500, 700, -200],
    ];
    const side = ellipse({ geometry: { type: "polygon", points } });
    sides(draw([side], { rotationYMilliDegrees: 70_000 }), colors);
  });

  test("grows and shrinks with its distance from the camera", () => {
    const [nearer, level, further] = [-500, 0, 500].map(
      (depthPermille) => cast(ellipse(), {}, { depthPermille, camera: {} })[0]!,
    );
    expect(level).toBeCloseTo(20, 5);
    expect(nearer).toBeGreaterThan(level! * 1.2);
    expect(further).toBeLessThan(level! * 0.9);
  });

  test("one colour alone still casts nothing there", () => {
    const plain = ellipse({ shadow });
    expect(cast(plain, { rotationYMilliDegrees: 40_000 })).toEqual([]);
    expect(cast(ellipse(), { rotationYMilliDegrees: 40_000 })).toHaveLength(1);
  });
});
