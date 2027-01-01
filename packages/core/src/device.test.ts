// The phone and app window: their measured shape, which side shows when turned, and what fits the screen.
import { describe, expect, test } from "bun:test";
import { deviceLayers, deviceSchema, deviceScreen } from "./device";
import { pastScreen } from "./device-screen";
import { PHONE_SHAPE } from "./device-shape";
import { item, renderAt } from "./draw-fixtures";
import { createCanvas } from "@napi-rs/canvas";
import { drawGraphicsFrame } from "./draw";
import { panelMatrix } from "./follow";
import { graphicsLayerSchema } from "./graphics-layer";
import { projectPanel } from "./panel";
import type { ParticlesLayer } from "./particles";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import { gradientFill, isGradient } from "./texture";
import type { GraphicsLayer } from "./timeline";
import { typeSize } from "./type-scale";

type Look = Parameters<typeof deviceLayers>[0];
type RectLayer = Extract<GraphicsLayer, { kind: "rect" }>;
type ShapeLayer = Extract<GraphicsLayer, { kind: "shape" }>;
const WIDE = { width: 1_920, height: 1_080 };
const ASSET = "00000000-0000-4000-8000-000000000007";
const { type } = DEFAULT_STYLE_PRESET;
const build = (look: Look, frame = WIDE) => deviceLayers(look, frame, type);
const isRect = (l: GraphicsLayer): l is RectLayer => l.kind === "rect";
const isShape = (l: GraphicsLayer): l is ShapeLayer => l.kind === "shape";

// A box in pixels of the frame.
const pixels = ({ box: b, radiusPermille = 0 }: RectLayer, { width, height } = WIDE) => ({
  x: (b.xPermille * width) / 1_000,
  y: (b.yPermille * height) / 1_000,
  w: (b.widthPermille * width) / 1_000,
  h: (b.heightPermille * height) / 1_000,
  radius: (radiusPermille * height) / 1_000,
});
const picture = (layers: GraphicsLayer[]) =>
  layers.filter(isRect).find((l) => l.texture?.kind === "image")!;
// The first rect only casts the shadow; the next is the whole front.
const front = (layers: GraphicsLayer[]) => layers.filter(isRect)[1]!;

describe("the phone", () => {
  test("its body, corners, screen and camera have the measured proportions", () => {
    for (const frame of [WIDE, { width: 1_080, height: 1_920 }]) {
      const layers = build({ kind: "phone", assetId: ASSET, heightPermille: 700 }, frame);
      const body = pixels(front(layers), frame);
      const screen = pixels(picture(layers), frame);
      const share = (n: number) => n / body.h;
      expect(body.h).toBeCloseTo(0.7 * frame.height, 1);
      expect(body.h / body.w).toBeCloseTo(PHONE_SHAPE.aspect, 3);
      expect(share(body.radius)).toBeCloseTo(PHONE_SHAPE.cornerRadius, 4);
      expect(share(screen.x - body.x)).toBeCloseTo(PHONE_SHAPE.screen.x, 4);
      expect(share(screen.y - body.y)).toBeCloseTo(PHONE_SHAPE.screen.y, 4);
      expect(share(screen.w)).toBeCloseTo(PHONE_SHAPE.screen.width, 4);
      expect(share(screen.h)).toBeCloseTo(PHONE_SHAPE.screen.height, 4);
      const hole = pixels(layers.slice(layers.indexOf(picture(layers)) + 1).find(isRect)!, frame);
      expect(share(hole.w)).toBeCloseTo(PHONE_SHAPE.camera.diameter, 4);
      expect(share(hole.y - body.y)).toBeCloseTo(PHONE_SHAPE.camera.top, 4);
      expect(hole.x + hole.w / 2).toBeCloseTo(frame.width / 2, 1);
    }
  });

  test("the numbers are the ones measured", () => {
    expect(PHONE_SHAPE).toMatchObject({
      aspect: 2.17,
      cornerRadius: 0.0674,
      screen: { x: 0.0167, y: 0.0173, width: 0.428, height: 0.9579 },
    });
  });

  // Where the front and the deepest part of the body end on screen, left and right.
  const edges = (rotationYMilliDegrees: number) => {
    const layers = build({ kind: "phone", assetId: ASSET });
    const it = { ...item, layers, transform: { ...item.transform, rotationYMilliDegrees } };
    const matrix = panelMatrix(it, it.transform, 0, 1_920, 1_080);
    const across = (points: [number, number, number][]) => {
      const xs = projectPanel(points, matrix)!.map((p) => p[0]);
      return [Math.min(...xs), Math.max(...xs)] as const;
    };
    const side = ({ x, y, w, h }: ReturnType<typeof pixels>) =>
      across(
        [x, x + w].flatMap((a) => [y, y + h].map((b) => [a, b, 0] as [number, number, number])),
      );
    const walls = layers
      .filter(isShape)
      .flatMap((l) => ("points" in l.geometry ? l.geometry.points : []));
    const depth = Math.max(...walls.map((p) => p[2] ?? 0));
    const at = (z: number) =>
      across(
        walls
          .filter((p) => p[2] === z)
          .map((p) => [p[0] * 1.92, p[1] * 1.08, z * 1.08] as [number, number, number]),
      );
    return {
      body: side(pixels(front(layers))),
      screen: side(pixels(picture(layers))),
      near: at(0),
      back: at(depth),
    };
  };

  test("turned either way, the side facing the eye shows and the other stays hidden", () => {
    for (const degrees of [15, 40, 70]) {
      const right = edges(degrees * 1_000);
      expect(right.back[0]).toBeLessThan(right.body[0] - 5);
      expect(right.back[1]).toBeLessThan(right.body[1]);
      const left = edges(-degrees * 1_000);
      expect(left.back[1]).toBeGreaterThan(left.body[1] + 5);
      expect(left.back[0]).toBeGreaterThan(left.body[0]);
    }
  });

  test("the wall meets the front, and the screen stays inside it, at any turn", () => {
    for (const degrees of [-70, -25, 0, 25, 70]) {
      const { body, near, screen } = edges(degrees * 1_000);
      for (const i of [0, 1]) expect(Math.abs(body[i]! - near[i]!)).toBeLessThan(0.5);
      expect(screen[0]).toBeGreaterThan(body[0]);
      expect(screen[1]).toBeLessThan(body[1]);
    }
  });

  test("seen front on, no side shows past the front, only its buttons", () => {
    const [W, H] = [480, 270];
    const layers = build({ kind: "phone" }, { width: W, height: H }).slice(1);
    const data = renderAt([{ ...item, layers }], undefined, W, H);
    const box = pixels(layers.find(isRect)!, {
      width: W,
      height: H,
    });
    const nubs = PHONE_SHAPE.buttons.map(({ side, top, length }) => ({
      side,
      from: box.y + top * box.h,
      to: box.y + (top + length) * box.h,
    }));
    const seen = { left: 0, right: 0 };
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const side = x + 1 < box.x ? "left" : x > box.x + box.w ? "right" : undefined;
        const past = side || y + 1 < box.y || y > box.y + box.h;
        // A few in 255 is only the smoothing of an edge.
        if (!past || data[(y * W + x) * 4 + 3]! < 8) continue;
        expect(nubs.some((n) => n.side === side && y > n.from - 2 && y < n.to + 2)).toBe(true);
        seen[side!]++;
      }
    expect(seen.left).toBeGreaterThan(0);
  });

  test("its colour is the metal's, and every layer is one the user could have made", () => {
    const [plain, gold] = [build({ kind: "phone" }), build({ kind: "phone", color: "#d9c7a8" })];
    expect(gold).toHaveLength(plain.length);
    expect(gold).not.toEqual(plain);
    for (const layer of [...plain, ...build({ kind: "window", assetId: ASSET, color: "#101216" })])
      expect(graphicsLayerSchema.safeParse(layer).error).toBeUndefined();
  });
});

test("the body's gradients are still, and the user's own is not", () => {
  const texture = { kind: "linearGradient" as const, colors: ["#ff0000", "#0000ff"] };
  const box = { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 500 };
  const own: GraphicsLayer = { kind: "rect", box, color: "#ff0000", texture };
  for (const look of [
    { kind: "phone" },
    { kind: "window" },
    { kind: "window", color: "#101216" },
  ] as const) {
    const stills = (layers: GraphicsLayer[]) =>
      layers.flatMap((l) =>
        "texture" in l && l.texture && isGradient(l.texture) ? [l.texture.still] : [],
      );
    const body = stills(build(look));
    // The two long sides and the front, at least.
    expect(body.length).toBeGreaterThanOrEqual(3);
    expect(body.every((still) => still === true)).toBe(true);
    const all = stills(build({ ...look, layers: [own] }));
    expect(all.filter((still) => still === undefined)).toHaveLength(1);
    expect(all).toHaveLength(body.length + 1);
  }
});

describe("the phone's front, painted large", () => {
  const [W, H] = [1_000, 2_000];
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  // Without its shadow, so whatever is not phone stays empty.
  const layers = build({ kind: "phone", heightPermille: 1_000 }, { width: W, height: H }).slice(1);
  drawGraphicsFrame(ctx, [{ ...item, layers }], W, H, {
    paint: (c, texture, bounds) => {
      if (texture.kind !== "linearGradient") throw new Error("gradients only");
      return gradientFill(c, texture, bounds, DEFAULT_STYLE_PRESET.colour.palette);
    },
  });
  const { data } = ctx.getImageData(0, 0, W, H);
  const at = (x: number, y: number) => (Math.floor(y) * W + Math.floor(x)) * 4;
  const alpha = (x: number, y: number) => data[at(x, y) + 3]!;
  const light = (x: number, y: number) => {
    const i = at(x, y);
    return 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
  };
  const left = (W - H / PHONE_SHAPE.aspect) / 2;
  const { rim, bezel, camera, buttons } = PHONE_SHAPE;
  const rimAt = (share: number) => light(left + share * rim.left * H, H / 2);
  const bezelAt = (share: number) => light(left + (rim.left + share * bezel.left) * H, H / 2);
  const shares = Array.from({ length: 49 }, (_, i) => 0.02 + i * 0.02);

  test("the rim is brightest a third of the way in and darkest at its inner edge", () => {
    const seen = shares.map(rimAt);
    const brightest = shares[seen.indexOf(Math.max(...seen))]!;
    expect(brightest).toBeGreaterThan(0.24);
    expect(brightest).toBeLessThan(0.4);
    expect(rimAt(0.2)).toBeLessThan(0.85 * rimAt(0.32));
    expect(rimAt(0.55)).toBeLessThan(0.85 * rimAt(0.32));
    expect(rimAt(0.03)).toBeLessThan(rimAt(0.2));
    expect(rimAt(0.96)).toBe(Math.min(...seen));
  });

  test("the bezel is lightest by the rim and ends in a dark seam at the screen", () => {
    expect(bezelAt(0.2)).toBeGreaterThan(bezelAt(0.6));
    expect(bezelAt(0.95)).toBeLessThan(bezelAt(0.6));
    const screen = light(left + (PHONE_SHAPE.screen.x + 0.002) * H, H / 2);
    expect(bezelAt(0.95)).toBeLessThan(screen);
  });

  test("each button is brighter in its middle than at its outer edge, with round outer corners", () => {
    for (const { side, top, length, depth } of buttons) {
      const across = (share: number) =>
        side === "left" ? left - (1 - share) * depth * H : W - left + (1 - share) * depth * H;
      const middle = (top + length / 2) * H;
      expect(light(across(0.42), middle)).toBeGreaterThan(1.2 * light(across(0.08), middle));
      // Set back in depth it sits a little nearer the middle, so its ends are found, not assumed.
      const rows = Array.from({ length: Math.round(1.2 * length * H) }, (_, i) =>
        Math.round((top - 0.1 * length) * H + i),
      ).filter((y) => alpha(across(0.5), y) > 200);
      expect(rows.length).toBeGreaterThan(0.95 * length * H);
      for (const y of [rows[0]!, rows.at(-1)!]) expect(alpha(across(0.1), y)).toBeLessThan(40);
    }
  });

  test("the lens has a ring lighter than its glass, and two glints on the glass", () => {
    const radius = (camera.diameter / 2) * H;
    const lens = (x: number, y: number) =>
      light(W / 2 + x * radius, camera.top * H + radius + y * radius);
    const glass = lens(0, 0.35);
    expect(lens(0, 0.54)).toBeGreaterThan(glass + 4);
    expect(lens(0, 0.54)).toBeGreaterThan(lens(0, 0.8) + 4);
    expect(lens(0, 0.97)).toBeLessThan(lens(0, 0.8));
    // Up and left, and down and right.
    expect(lens(-0.2, -0.2)).toBeGreaterThan(glass + 20);
    expect(lens(0.14, 0.22)).toBeGreaterThan(glass + 20);
    expect(lens(0.2, -0.2)).toBeLessThan(glass + 6);
  });

  test("a blank one stays small enough to send to the agent", () => {
    expect(build({ kind: "phone" }).length).toBeLessThanOrEqual(55);
  });
});

describe("the app window", () => {
  const size = (look: Look, frame = WIDE) => pixels(front(build(look, frame)), frame);

  test("16:10 and light unless told otherwise, and inside the frame either way up", () => {
    const { w, h } = size({ kind: "window" });
    expect(w / h).toBeCloseTo(1.6, 3);
    const portrait = size({ kind: "window", aspect: 0.75, heightPermille: 500 });
    expect(portrait.h).toBeCloseTo(540, 1);
    expect(portrait.w).toBeCloseTo(405, 1);
    const tall = { width: 1_080, height: 1_920 };
    for (const kind of ["window", "phone"] as const)
      expect(size({ kind }, tall).w).toBeLessThan(1_080);
    const panel = (color?: string) =>
      build({ kind: "window", ...(color && { color }) }).filter(isRect)[2]!.color;
    expect([panel(), panel("#101216")]).toEqual(["#f4f5f7", "#101216"]);
  });

  test("the smallest and narrowest are still layers the user could have made", () => {
    const box = { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 };
    const full: GraphicsLayer[] = [{ kind: "rect", box, color: "#123456" }];
    const looks: Look[] = [0.2, 1, 1.6, 5].flatMap((aspect) =>
      [50, 100, 200, 268].map((heightPermille) => ({ kind: "window", aspect, heightPermille })),
    );
    for (const look of [...looks, { kind: "phone", heightPermille: 50 } as const])
      for (const layers of [undefined, full])
        for (const layer of build({ ...look, layers }))
          expect(graphicsLayerSchema.safeParse(layer).error).toBeUndefined();
  });

  test("one too wide to draw says what would fit", () => {
    expect(() => build({ kind: "window", aspect: 5, heightPermille: 1_000 })).toThrow(
      "device.heightPermille: 1000 makes it 2.8 frames wide; use 675 or less.",
    );
  });
});

describe("layers drawn on the screen", () => {
  const box = (x: number, y: number, w: number, h: number) => ({
    xPermille: x,
    yPermille: y,
    widthPermille: w,
    heightPermille: h,
  });
  const fill = (b: ReturnType<typeof box>, extra: object = {}): RectLayer => ({
    kind: "rect",
    box: b,
    color: "#123456",
    ...extra,
  });
  const blank = build({ kind: "phone", heightPermille: 800 });
  // The screen's own share of the frame's height: 0.9579 of 800.
  const scale = 0.76632;
  const shown = build({ kind: "phone", heightPermille: 800, assetId: ASSET });
  const screen = pixels(picture(shown));
  // The lens is whatever is drawn over the screen.
  const lens = shown.length - 1 - shown.indexOf(picture(shown));
  const own = (...layers: GraphicsLayer[]) =>
    build({ kind: "phone", heightPermille: 800, layers }).slice(blank.length - lens, -lens);

  test("places, text and strokes are sized to the screen, under the camera hole", () => {
    const line: ShapeLayer = {
      kind: "shape",
      geometry: {
        type: "line",
        points: [
          [0, 500],
          [1_000, 500, 40],
        ],
      },
      stroke: "#ffffff",
      strokeWidthPermille: 10,
    };
    const text: GraphicsLayer = {
      kind: "text",
      box: box(100, 250, 500, 100),
      text: "Hi",
      color: "ink",
      fontSizePermille: 100,
    };
    const { fontSizePermille: _, ...sized } = text;
    const [words, stepped, stroke] = own(text, { ...sized, step: 1, role: "display" }, line) as [
      typeof text,
      typeof text,
      ShapeLayer,
    ];
    expect(words.fontSizePermille).toBe(77);
    expect((words.box!.xPermille * 1_920) / 1_000).toBeCloseTo(screen.x + 0.1 * screen.w, 1);
    expect((words.box!.yPermille * 1_080) / 1_000).toBeCloseTo(screen.y + 0.25 * screen.h, 1);
    expect(stepped).toMatchObject({ role: "display" });
    expect(stepped.step).toBeUndefined();
    expect(stepped.fontSizePermille).toBe(
      Math.round((typeSize(1, type, 1_920, 1_080) / 1.08) * scale),
    );
    expect(stroke.strokeWidthPermille).toBeCloseTo(10 * scale, 3);
    const [from, to] = (stroke.geometry as { points: number[][] }).points;
    expect(from![0]! * 1.92).toBeCloseTo(screen.x, 1);
    expect(to![0]! * 1.92).toBeCloseTo(screen.x + screen.w, 1);
    expect(to![2]).toBe(31);
  });

  test("a polygon's corner radius is sized to the screen, as a rect's is", () => {
    const polygon = (extra: object = {}): ShapeLayer => ({
      kind: "shape",
      geometry: {
        type: "polygon",
        points: [
          [200, 200],
          [800, 200],
          [500, 600],
        ],
        ...extra,
      },
      stroke: "#ffffff",
      strokeWidthPermille: 10,
    });
    const radiusPermille = 100;
    const [rect, rounded, sharp] = own(
      fill(box(200, 200, 600, 400), { radiusPermille }),
      polygon({ radiusPermille }),
      polygon(),
    ) as [RectLayer, ShapeLayer, ShapeLayer];
    expect(rect.radiusPermille).toBeCloseTo(100 * scale, 2);
    expect(rounded.geometry).toHaveProperty("radiusPermille", rect.radiusPermille);
    expect(sharp.geometry).not.toHaveProperty("radiusPermille");
  });

  test("a full rect takes the screen's corners, and one over a corner is cut to it", () => {
    const [full, header, inside, sheet, off] = [
      ...own(fill(box(0, 0, 1_000, 1_000))),
      ...own(fill(box(0, 0, 1_000, 100))),
      ...own(fill(box(100, 100, 200, 100), { radiusPermille: 20 })),
      ...own(fill(box(-50, 900, 1_100, 200), { radiusPermille: 40 })),
      ...own(fill(box(1_100, 0, 100, 100))),
    ];
    expect(pixels(full as RectLayer)).toEqual(screen);
    expect(pixels(inside as RectLayer).radius).toBeCloseTo((20 * scale * 1_080) / 1_000, 1);
    expect(off).toBeUndefined();
    for (const cut of [header, sheet] as ShapeLayer[]) {
      const points = (cut.geometry as { points: [number, number][] }).points;
      const { x, y, w, h, radius: r } = screen;
      for (const [px, py] of points.map(([a, b]) => [a * 1.92, b * 1.08] as const)) {
        const [dx, dy] = [
          Math.max(x + r - px, px - (x + w - r), 0),
          Math.max(y + r - py, py - (y + h - r), 0),
        ];
        expect(Math.hypot(dx, dy)).toBeLessThan(r + 0.05);
      }
      const ys = points.map((p) => p[1] * 1.08);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.1 * h, 0);
      expect(graphicsLayerSchema.safeParse(cut).error).toBeUndefined();
    }
  });

  test("text along a path is sized and placed with the screen", () => {
    const onPath = {
      along: { type: "ellipse" as const, centre: [500, 500] as [number, number], rx: 100, ry: 100 },
      gapPermille: 10,
      reverse: true,
    };
    const words = { kind: "text" as const, onPath, text: "Hi", color: "ink", fontSizePermille: 50 };
    const [bent] = own(words) as [typeof words];
    const ring = { kind: "shape" as const, geometry: onPath.along, stroke: "ink" };
    const [drawn] = own({ ...ring, strokeWidthPermille: 10 }) as [ShapeLayer];
    expect(bent.onPath).toMatchObject({ along: drawn.geometry, reverse: true });
    expect(bent.onPath.gapPermille / 10).toBeCloseTo(bent.fontSizePermille / 50, 1);
    expect(graphicsLayerSchema.safeParse(bent).error).toBeUndefined();
    const phone = deviceScreen({ kind: "phone" }, WIDE);
    const wide = { ...words, onPath: { ...onPath, along: { ...onPath.along, rx: 400 } } };
    expect(pastScreen([words, wide], phone, WIDE, type)).toEqual([1]);
  });

  test("a step along a path is checked at the size it is drawn, on the style's own scale", () => {
    const along = { type: "ellipse" as const, centre: [500, 500] as [number, number] };
    const words = { kind: "text" as const, text: "Hi", color: "ink" };
    const onPath = { along: { ...along, rx: 100, ry: 100 } };
    const phone = deviceScreen({ kind: "phone" }, WIDE);
    const large = { ...type, baseWide: type.baseWide * 3 };
    const small = { ...type, baseWide: type.baseWide / 2 };
    for (const [step, scale, past] of [
      [4, type, [0]],
      [2, type, []],
      [2, large, [0]],
      [4, small, []],
    ] as const) {
      const size = (typeSize(step, scale, WIDE.width, WIDE.height) / WIDE.height) * 1_000;
      const check = (layer: GraphicsLayer) => pastScreen([layer], phone, WIDE, scale);
      expect(check({ ...words, onPath, step })).toEqual([...past]);
      expect(check({ ...words, onPath, fontSizePermille: size })).toEqual([...past]);
    }
  });

  test("particles fly between layers fitted to the screen", () => {
    const area = { kind: "area" as const, box: box(0, 0, 1_000, 1_000) };
    const target = fill(box(250, 250, 500, 100));
    const [alone] = own(target);
    const [formed] = own({ kind: "particles", shape: "form", seed: 1, from: area, to: target });
    expect(formed).toMatchObject({ to: alone! });
    const spread = (formed as unknown as { from: RectLayer }).from.box;
    expect(spread.heightPermille).toBeLessThan(1_000);
    const words = { kind: "text", box: box(0, 900, 1_000, 200), text: "Go", color: "#ffffff" };
    const past = { kind: "particles", shape: "form", seed: 1, from: area, to: words };
    const phone = { kind: "phone" as const };
    expect(pastScreen([past as GraphicsLayer], deviceScreen(phone, WIDE), WIDE, type)).toEqual([0]);
  });

  test("a form along a path is sized and placed with the screen", () => {
    const area = { kind: "area" as const, box: box(0, 0, 1_000, 1_000) };
    const points: [number, number, number][] = [
      [0, 0, 0],
      [1_000, 1_000, 900],
    ];
    const plain = { kind: "particles" as const, shape: "form" as const, seed: 1, from: area };
    const layer = { ...plain, to: fill(box(250, 250, 500, 100)), path: { points } };
    const [formed, same, stream] = own(
      layer,
      { ...layer, spreadPermille: 60, sizePermille: [4, 28] },
      {
        kind: "particles",
        shape: "dot",
        seed: 1,
        path: { points },
        ratePerSecond: 20,
        lifetimeMs: 1_000,
        sizePermille: [4, 28],
        opacityPermille: [1_000, 0],
        colors: ["ink"],
      },
    );
    const { path, spreadPermille, sizePermille } = stream as ParticlesLayer;
    expect(formed).toMatchObject({ path: path!, spreadPermille: spreadPermille!, sizePermille });
    expect(same).toEqual(formed!);
    expect(path!.points[0]![0]).toBeGreaterThan(0);
    expect(sizePermille[1]).toBeLessThan(28);
    expect(graphicsLayerSchema.safeParse(formed).error).toBeUndefined();
  });

  test("a stream along a path is sized and placed with the screen", () => {
    const points: [number, number, number][] = [
      [0, 0, 0],
      [1_000, 500, 1_000],
      [500, 1_000, 400],
    ];
    const stream = {
      kind: "particles" as const,
      shape: "dot" as const,
      seed: 1,
      path: { points, closed: true },
      ratePerSecond: 20,
      lifetimeMs: 1_000,
      sizePermille: [0.001, 40] as [number, number],
      opacityPermille: [1_000, 0],
      colors: ["ink"],
    };
    const along = points.map(([x, y]): [number, number] => [x, y]);
    const [fitted, wide, drawn] = own(
      stream,
      { ...stream, spreadPermille: 120 },
      {
        kind: "shape",
        geometry: { type: "line", points: along },
        stroke: "ink",
        strokeWidthPermille: 9,
      },
    ) as [typeof stream, typeof stream, ShapeLayer];
    const { points: placed } = drawn.geometry as { points: [number, number][] };
    expect(fitted.path).toEqual({
      points: placed.map(([x, y], i) => [x, y, points[i]![2]]),
      closed: true,
    });
    expect(fitted.sizePermille[0]).toBe(0.001);
    expect(fitted.sizePermille[1]).toBeCloseTo(40 * scale, 2);
    const widths = [fitted, wide].map((l) => (l as { spreadPermille?: number }).spreadPermille);
    // Left out, its width is still a share of the screen, not of the frame.
    expect(widths[0]! / widths[1]!).toBeCloseTo(60 / 120, 2);
    expect(widths[1]).toBeCloseTo(120 * scale, 2);
    expect(graphicsLayerSchema.safeParse(fitted).error).toBeUndefined();
  });

  test("a glow is sized to the screen, and stays on a rect cut to it", () => {
    const glow = { strengthPermille: 1_000, reachPermille: 100, hotPermille: 400 };
    const [inside, cut, plain] = own(
      fill(box(100, 100, 200, 100), { glow }),
      fill(box(-50, 400, 300, 100), { glow }),
      fill(box(-50, 400, 300, 100)),
    );
    expect([inside!.kind, cut!.kind, plain!.kind]).toEqual(["rect", "shape", "shape"]);
    expect((cut as ShapeLayer).geometry.type).toBe("polygon");
    expect(plain).not.toHaveProperty("glow");
    for (const layer of [inside!, cut!]) {
      expect(layer.glow!.strengthPermille).toBe(1_000);
      expect(layer.glow!.hotPermille).toBe(400);
      expect(layer.glow!.reachPermille).toBeCloseTo(100 * scale, 2);
      expect(graphicsLayerSchema.safeParse(layer).error).toBeUndefined();
    }
  });

  test("names the layers that run past it, by place in the list", () => {
    const words = (b: ReturnType<typeof box>): GraphicsLayer => ({
      kind: "text",
      box: b,
      text: "Hi",
      color: "ink",
      fontSizePermille: 30,
    });
    const photo = { texture: { kind: "image", assetId: ASSET, fit: "cover" } };
    const past = (layers: GraphicsLayer[], look: Look = { kind: "phone" }) =>
      pastScreen(layers, deviceScreen(look, WIDE), WIDE, type);
    expect(
      past([
        fill(box(-20, 0, 1_040, 90)),
        words(box(100, 100, 950, 50)),
        words(box(100, 100, 800, 50)),
        fill(box(0, 0, 1_000, 300), photo),
        fill(box(0, 0, 1_000, 1_000), photo),
        fill(box(0, 100, 1_000, 300), photo),
      ]),
    ).toEqual([1, 3]);

    const shape = (geometry: ShapeLayer["geometry"], extra: Partial<ShapeLayer> = {}) =>
      ({
        kind: "shape",
        geometry,
        stroke: "#ff0000",
        strokeWidthPermille: 2,
        ...extra,
      }) as ShapeLayer;
    const circle = (r: number) =>
      ({ type: "ellipse", centre: [500, 500], rx: r, ry: r }) satisfies ShapeLayer["geometry"];
    const bar = (y: number) =>
      ({
        type: "line",
        points: [
          [0, y],
          [1_000, y],
        ],
      }) satisfies ShapeLayer["geometry"];
    const shadow = { color: "#000000", blurPermille: 10, offsetXPermille: 0, offsetYPermille: 4 };
    // The phone's screen is 447 thousandths of its own height across.
    const runsPast: GraphicsLayer[] = [
      shape(circle(500)),
      shape(circle(230)),
      shape({ type: "arc", centre: [500, 500], radius: 300, startDeg: 0, endDeg: 180 }),
      shape({ type: "regularPolygon", centre: [500, 500], radius: 300, sides: 6 }),
      shape(circle(100), { morphTo: [circle(200), circle(300), circle(100)] }),
      shape(bar(0), { strokeWidthPermille: 20 }),
      shape(bar(500), { strokeWidthPermille: 20, cap: "round" }),
      shape(
        {
          type: "line",
          points: [
            [500, 300],
            [500, 900],
          ],
        },
        { rotationMilliDegrees: 90_000 },
      ),
      fill(box(5, 2, 990, 300), { shadow }),
      fill(box(100, 400, 800, 300), { rotationMilliDegrees: 45_000 }),
      { ...words(box(0, 400, 1_000, 200)), rotationMilliDegrees: 30_000 } as GraphicsLayer,
    ];
    expect(past(runsPast)).toEqual(runsPast.map((_, i) => i));
    expect(
      past([
        shape(circle(220)),
        // The right half of a circle whose left half would run past.
        shape({ type: "arc", centre: [100, 500], radius: 300, startDeg: 0, endDeg: 180 }),
        shape(circle(100), { morphTo: [circle(200), circle(50)] }),
        shape(bar(500), { strokeWidthPermille: 20 }),
        fill(box(5, 2, 990, 300), { shadow, radiusPermille: 80 }),
        fill(box(0, 0, 1_000, 1_000), { shadow }),
        fill(box(-20, 0, 1_040, 90)),
        fill(box(300, 400, 400, 100), { shadow, rotationMilliDegrees: 45_000 }),
        words(box(0, 0, 1_000, 1_000)),
      ]),
    ).toEqual([]);
    // A window is wider than it is high, and its corners are tighter.
    const window: Look = { kind: "window" };
    expect(past([shape(circle(490)), fill(box(20, 20, 960, 300), { shadow })], window)).toEqual([]);
    expect(past([shape(circle(510))], window)).toEqual([0]);
  });
});

test("the fields say which one is wrong and what to use", () => {
  const problem = (extra: object) => {
    const { error } = deviceSchema.safeParse({ kind: "phone", itemId: ASSET, ...extra });
    const issue = error?.issues[0];
    return issue && `${issue.path.join(".")}: ${issue.message}`;
  };
  expect(problem({})).toBeUndefined();
  expect(problem({ kind: "tablet" })).toBe("kind: Use phone or window");
  expect(problem({ color: "red" })).toBe("color: Use #rrggbb");
  expect(problem({ aspect: 2 })).toBe("aspect: A phone has its own; drop it, or use kind window");
  expect(problem({ assetId: ASSET, layers: [] })).toBe("layers: Give assetId or layers, not both");
  expect(problem({ screen: ASSET })).toContain('Unrecognized key: "screen"');
});
