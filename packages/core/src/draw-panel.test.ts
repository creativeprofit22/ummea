// How a turned item hands its layers over: which run becomes a picture, what is projected, and what
// stays as it was. The pictures themselves are tested in the desktop's render-graphics.test.ts.
import { describe, expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import {
  drawGraphicsFrame,
  type FocusBlur,
  type FocusLine,
  type OverlayItem,
  type Panel,
  type PanelDrawer,
  type ShadowGroup,
} from "./index";
import { leaderAttacher, panelMatrix } from "./follow";
import { projectPanel } from "./panel";
import type { Camera } from "./scene-camera";
import type { GraphicsItem, GraphicsLayer, Transform } from "./timeline";
import { item, t } from "./draw-fixtures";

const S = 200;
const box = (x: number, y: number, w: number, h: number) => ({
  xPermille: x,
  yPermille: y,
  widthPermille: w,
  heightPermille: h,
});
const card: GraphicsLayer = { kind: "rect", box: box(200, 200, 600, 600), color: "#ff0000" };
const words: GraphicsLayer = {
  kind: "text",
  box: box(250, 250, 500, 200),
  text: "Hi",
  color: "#ffffff",
  fontSizePermille: 100,
};
const outline = (from = 200, to = 800): Extract<GraphicsLayer, { kind: "shape" }> => ({
  kind: "shape",
  geometry: {
    type: "polygon",
    points: [
      [from, from],
      [to, from],
      [to, to],
      [from, to],
    ],
  },
  stroke: "#00ff00",
  strokeWidthPermille: 10,
  fill: "#0000ff",
});
const turned = (layers: GraphicsLayer[], extra: Partial<Transform> = {}): GraphicsItem => ({
  ...item,
  layers,
  transform: { ...item.transform, rotationYMilliDegrees: 60_000, ...extra },
});

// Stands in for the desktop: fills each picture's own box as it lands on screen.
function draw(items: OverlayItem[], frame = 0) {
  const panels: Panel[] = [];
  const panel: PanelDrawer = (ctx, p) => {
    panels.push(p);
    const [layer] = p.layers;
    if (layer?.kind !== "rect") return;
    const { xPermille: x, yPermille: y, widthPermille: w, heightPermille: h } = layer.box;
    const corners = [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ].map(([a, b]): [number, number, number] => [(a! * S) / 1000, (b! * S) / 1000, 0]);
    ctx.fillStyle = layer.color;
    ctx.beginPath();
    projectPanel(corners, p.matrix)!.forEach(([a, b], i) =>
      i ? ctx.lineTo(a, b) : ctx.moveTo(a, b),
    );
    ctx.fill();
  };
  const canvas = createCanvas(S, S);
  drawGraphicsFrame(canvas.getContext("2d"), items, S, S, { frame, panel });
  const data = canvas.data();
  const at = (x: number, y: number) => [...data.subarray((y * S + x) * 4, (y * S + x) * 4 + 4)];
  return { panels, data, at };
}
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

describe("panels", () => {
  test("neighbouring flat layers are one picture, and shapes keep their place between them", () => {
    const top: GraphicsLayer = { ...card, box: box(400, 400, 200, 200), color: "#ffff00" };
    const { panels, at } = draw([turned([card, words, outline(300, 700), top])]);
    expect(panels.map((p) => p.layers)).toEqual([[card, words], [top]]);
    // Halfway down, from the middle outwards: the last rect, the shape, then the first rect.
    expect(at(100, 100)).toEqual([255, 255, 0, 255]);
    expect(at(84, 100)).toEqual([0, 0, 255, 255]);
    expect(at(72, 100)).toEqual([255, 0, 0, 255]);
  });

  test("a flat layer and a shape over the same area land on the same edges", () => {
    for (const rotationYMilliDegrees of [20_000, 60_000]) {
      const tilt = { rotationYMilliDegrees, rotationXMilliDegrees: 8_000 };
      const shape = {
        ...outline(),
        strokeWidthPermille: 0.001,
        fill: "#ff0000",
        stroke: "#ff0000",
      };
      const both = draw([turned([card, shape], tilt)]).data;
      const only = draw([turned([card], tilt)]).data;
      for (let i = 3; i < both.length; i += 4)
        if (only[i] === 0) expect(both[i]).toBeLessThanOrEqual(1);
        else if (only[i] === 255) expect(both[i]).toBe(255);
    }
  });

  test("shapes alone, and items that never turn, need no drawer", () => {
    const bare = (it: GraphicsItem) =>
      drawGraphicsFrame(createCanvas(S, S).getContext("2d"), [it], S, S, { frame: 0 });
    expect(() => bare(turned([outline()]))).not.toThrow();
    expect(() => bare({ ...item, layers: [card, outline()] })).not.toThrow();
    const deep = outline();
    deep.geometry = { type: "line", points: [[100, 100, 200] as never, [900, 900]] };
    expect(() => bare({ ...item, layers: [card, deep] })).not.toThrow();
    expect(() => bare(turned([card]))).toThrow("needs a panel drawer");
  });

  test("beside a flat layer, a shape at depth 0 keeps its size when nothing turns", () => {
    const back = (z: number): GraphicsLayer => ({
      kind: "shape",
      geometry: {
        type: "polygon",
        points: [
          [200, 200, 0],
          [800, 200, 0],
          [800, 800, z],
          [200, 800, z],
        ],
      },
      stroke: "#0000ff",
      fill: "#0000ff",
      strokeWidthPermille: 0.001,
    });
    // The front covers all but what juts out: nothing, as the far edge is smaller.
    const { data } = draw([{ ...item, layers: [back(400), card] }]);
    expect(same(data, draw([{ ...item, layers: [card] }]).data)).toBe(true);
    const alone = draw([{ ...item, layers: [back(400)] }]).at;
    expect(alone(100, 38)[3]).toBeGreaterThan(0);
  });

  test("a shape in a mixed item turns about the middle of all its layers", () => {
    const small = outline(600, 800);
    const alone = draw([turned([small])]);
    const mixed = draw([turned([card, small])]);
    // Alone it turns about 700 permille, 140 px; on the card about the frame's middle.
    expect(alone.at(140, 140)).toEqual([0, 0, 255, 255]);
    expect(mixed.at(140, 140)).not.toEqual([0, 0, 255, 255]);
    expect(mixed.at(118, 137)).toEqual([0, 0, 255, 255]);
  });

  test("it is a panel for its whole life, also before the turn starts", () => {
    const later: GraphicsItem = {
      ...item,
      layers: [card],
      keyframes: [
        { property: "rotationYMilliDegrees", frame: 10, value: 0 },
        { property: "rotationYMilliDegrees", frame: 20, value: 40_000 },
      ],
    };
    expect(draw([later], 0).panels).toHaveLength(1);
    expect(draw([{ ...later, keyframes: later.keyframes!.slice(0, 1) }], 0).panels).toEqual([]);
  });

  test("a corner at the eye hides the panel and its shapes, not its particles", () => {
    const dust: GraphicsLayer = {
      kind: "particles",
      seed: 1,
      source: { type: "area", box: box(0, 0, 1_000, 1_000) },
      ratePerSecond: 200,
      lifetimeMs: 1_000,
      speedPermille: 0,
      directionDeg: 0,
      spreadDeg: 0,
      sizePermille: [40, 40],
      opacityPermille: [1_000, 1_000],
      colors: ["#ffffff"],
      shape: "dot",
    };
    const near = { rotationYMilliDegrees: 90_000 };
    const hidden = { ...turned([card, outline(), dust], near), perspectivePermille: 300 };
    const { panels, data } = draw([hidden], 20);
    expect(panels).toEqual([]);
    expect(same(data, draw([{ ...item, layers: [dust] }], 20).data)).toBe(true);
    expect(data.some((b) => b !== 0)).toBe(true);
  });

  const mask = {
    type: "ellipse" as const,
    centre: [500, 500] as [number, number],
    rx: 200,
    ry: 200,
  };

  test("a travelling mask tilts with the panel and cuts pictures and shapes alike", () => {
    for (const layers of [[card], [card, { ...outline(), fill: "#ff0000", stroke: "#ff0000" }]]) {
      const { at } = draw([{ ...turned(layers), mask }]);
      const matrix = panelMatrix(turned(layers), turned(layers).transform, 0, S, S);
      const [[left], , [, top]] = projectPanel(
        [
          [60, 100, 0],
          [140, 100, 0],
          [100, 60, 0],
        ],
        matrix,
      ) as [[number, number], [number, number], [number, number]];
      // A circle of 40 px, seen turned: about 21 px left of the middle and still 40 above it.
      expect(at(Math.ceil(left) + 1, 100)).toEqual([255, 0, 0, 255]);
      expect(at(Math.floor(left) - 1, 100)[3]).toBe(0);
      expect(at(100, Math.ceil(top) + 1)[3]).toBe(255);
      expect(at(100, Math.floor(top) - 1)[3]).toBe(0);
    }
  });

  test("a mask held still stays flat in the frame", () => {
    const { at } = draw([{ ...turned([card]), mask, maskStill: true }]);
    const wide = draw([turned([card])]);
    // The card shows from about 65 px, which the flat circle from 60 px leaves whole.
    for (const x of [68, 100, 120]) expect(at(x, 100)).toEqual(wide.at(x, 100));
    expect(at(100, 50)[3]).toBe(0);
    expect(wide.at(100, 50)[3]).toBe(255);
  });

  test("a mask turned inside out keeps what is outside the tilted hole", () => {
    const { at } = draw([{ ...turned([card]), mask, maskInvert: true }]);
    expect(at(100, 100)[3]).toBe(0);
    expect(at(72, 100)[3]).toBe(255);
  });
});

const shadow = { color: "#000000", blurPermille: 20, offsetXPermille: 0, offsetYPermille: 10 };
const shadowed: GraphicsItem = { ...item, layers: [{ ...outline(), shadow }] };
// How many shape shadows an item casts.
function shapeShadows(it: OverlayItem): number {
  let calls = 0;
  const group: ShadowGroup = () => calls++;
  drawGraphicsFrame(createCanvas(S, S).getContext("2d"), [it], S, S, { frame: 0, group });
  return calls;
}

describe("on a turned leader", () => {
  const leader = { ...turned([card]), id: "00000000-0000-4000-8000-000000000002" };
  const on = (it: GraphicsItem, upright?: boolean) => {
    const follower = { ...it, follow: { itemId: leader.id, ...(upright ? { upright } : {}) } };
    return leaderAttacher([leader, follower])(follower) as OverlayItem;
  };

  test("flat layers become a picture on its plane, and shapes land as they do on the leader", () => {
    expect(draw([on({ ...item, layers: [words] })]).panels).toHaveLength(1);
    const own = draw([{ ...leader, layers: [card, outline(300, 600)] }]).at;
    const { panels, at } = draw([leader, on({ ...item, layers: [outline(300, 600)] })]);
    expect(panels).toHaveLength(1);
    for (const x of [76, 80, 90, 105, 112]) expect(at(x, 90)).toEqual(own(x, 90));
  });

  test("a stroke scales with the follower, as it does flat", () => {
    const flat = { ...leader, transform: { ...item.transform, rotationYMilliDegrees: 1 } };
    const line: GraphicsLayer = {
      kind: "shape",
      geometry: {
        type: "line",
        points: [
          [0, 500],
          [1_000, 500],
        ],
      },
      stroke: "#ffffff",
      strokeWidthPermille: 40,
    };
    const thin: GraphicsItem = {
      ...item,
      layers: [line],
      transform: { ...item.transform, scaleXPermille: 500, scaleYPermille: 500 },
      follow: { itemId: flat.id },
    };
    const { at } = draw([leaderAttacher([flat, thin])(thin) as OverlayItem]);
    // 8 px at half size: 98 to 102.
    expect([96, 98, 101, 103].map((y) => at(100, y)[3])).toEqual([0, 255, 255, 0]);
  });

  test("a shape follower casts no shadow on its plane, but keeps it when upright", () => {
    expect(shapeShadows(on(shadowed))).toBe(0);
    expect(shapeShadows(on(shadowed, true))).toBe(1);
  });

  test("an upright follower is drawn flat, and a follower with nothing to tilt needs no picture", () => {
    expect(draw([on({ ...item, layers: [card] }, true)]).panels).toEqual([]);
    const { panels } = draw([on({ ...item, layers: [], range: { in: t(0), out: t(9) } })]);
    expect(panels).toEqual([]);
  });
});

describe("under the camera", () => {
  // The eye is 400 px away, so 400 px further back is half the size.
  const under = (it: GraphicsItem, depthPermille: number, camera: Camera = {}) =>
    leaderAttacher([it], camera)({ ...it, depthPermille }) as OverlayItem;
  const alphas = (at: (x: number, y: number) => number[], xs: number[], y = 100) =>
    xs.map((x) => at(x, y)[3]);

  test("flat layers and shapes shrink with depth and shift with the camera", () => {
    const layers = [card, outline(300, 700)];
    const { panels, at } = draw([under({ ...item, layers }, 2_000)]);
    expect(panels).toHaveLength(1);
    // The card's 40..160 px become 70..130, the shape's 60..140 become 80..120.
    expect(alphas(at, [69, 70, 129, 130])).toEqual([0, 255, 255, 0]);
    expect(at(82, 100)).toEqual([0, 0, 255, 255]);
    const moved = draw([under({ ...item, layers }, 2_000, { xPermille: 100 })]);
    expect(alphas(moved.at, [59, 60, 119, 120])).toEqual([0, 255, 255, 0]);
  });

  test("an item outside it stays where it is", () => {
    const flat = { ...item, layers: [card] };
    const camera = { xPermille: 300, zPermille: 500, rotationYMilliDegrees: 30_000 };
    expect(same(draw([under(flat, 0, camera)]).data, draw([flat]).data)).toBe(false);
    const outside = leaderAttacher([flat], camera)(flat) as OverlayItem;
    expect(draw([outside]).panels).toEqual([]);
    expect(same(draw([outside]).data, draw([flat]).data)).toBe(true);
  });

  test("an untilted shape casts no shadow under it, but keeps it with a depth and no camera", () => {
    const deep: GraphicsItem = { ...shadowed, depthPermille: 0 };
    expect(shapeShadows(leaderAttacher([deep])(deep))).toBe(1);
    expect(shapeShadows(under(shadowed, 0))).toBe(0);
  });

  test("only items a camera blurs go through the focus helper, inside their still mask", () => {
    const calls: { id: string; line: FocusLine }[] = [];
    const focus: FocusBlur = (ctx, { id }, line, paint) => {
      calls.push({ id, line: line as FocusLine });
      paint(ctx);
    };
    const left: [number, number][] = [
      [0, 0],
      [500, 0],
      [500, 1_000],
      [0, 1_000],
    ];
    const held = { mask: { type: "polygon" as const, points: left }, maskStill: true };
    const layers = [outline(300, 700)];
    const film = (camera: Camera, focusFrame?: number) => {
      calls.length = 0;
      const canvas = createCanvas(S, S);
      const items: GraphicsItem[] = [
        { ...item, layers },
        { ...item, id: "deep", layers, depthPermille: 2_000, ...held },
      ];
      const shown = items.map((i) => leaderAttacher(items, camera)(i) as OverlayItem);
      const options = { frame: 5, focus, ...(focusFrame === undefined ? {} : { focusFrame }) };
      drawGraphicsFrame(canvas.getContext("2d"), shown, S, S, options);
      return canvas.data();
    };
    const plain = film({});
    expect(calls).toEqual([]);
    expect(same(film({ blurPermille: 10 }), plain)).toBe(true);
    expect(calls.map((c) => c.id)).toEqual(["deep"]);
    // 2 px at most, and half of it at twice the distance.
    expect(calls[0]!.line.map((n) => Math.abs(n))).toEqual([0, 0, 1]);
    const pull: Camera = {
      blurPermille: 10,
      keyframes: [
        { property: "focusPermille", frame: 0, value: 0, easing: "linear" },
        { property: "focusPermille", frame: 10, value: 2_000 },
      ],
    };
    film(pull);
    expect(Math.abs(calls[0]!.line[2]!)).toBeCloseTo(0.5, 9);
    film(pull, 10);
    expect(Math.abs(calls[0]!.line[2]!)).toBeCloseTo(0, 9);
  });

  test("a stroke thins with distance", () => {
    const line: GraphicsLayer = {
      kind: "shape",
      geometry: {
        type: "line",
        points: [
          [0, 500],
          [1_000, 500],
        ],
      },
      stroke: "#ffffff",
      strokeWidthPermille: 80,
    };
    const { at } = draw([under({ ...item, layers: [line] }, 2_000)]);
    // 16 px at half size: 96 to 104.
    expect([95, 96, 103, 104].map((y) => at(100, y)[3])).toEqual([0, 255, 255, 0]);
  });

  test("particles stay level but move and shrink with depth", () => {
    const dust: GraphicsLayer = {
      kind: "particles",
      seed: 1,
      source: { type: "area", box: box(0, 0, 1_000, 1_000) },
      ratePerSecond: 200,
      lifetimeMs: 1_000,
      speedPermille: 100,
      directionDeg: 0,
      spreadDeg: 90,
      sizePermille: [40, 40],
      opacityPermille: [1_000, 1_000],
      colors: ["#ffffff"],
      shape: "dot",
    };
    const it = { ...item, layers: [dust] };
    const half = { scaleXPermille: 500, scaleYPermille: 500, positionXPermille: -50 };
    const flat = draw([{ ...it, transform: { ...item.transform, ...half } }], 20).data;
    expect(flat.some((b) => b !== 0)).toBe(true);
    const level = draw([under(it, 2_000, { xPermille: 100 })], 20).data;
    expect(same(level, flat)).toBe(true);
    // Turned about their own middle they still face the eye.
    const turnedOn = draw([under(it, 2_000, { rotationYMilliDegrees: 0 })], 20).data;
    const edgeOn = { ...it, transform: { ...item.transform, rotationYMilliDegrees: 90_000 } };
    expect(same(draw([under(edgeOn, 2_000)], 20).data, turnedOn)).toBe(true);
    expect(draw([under(it, 0, { zPermille: 2_500 })], 20).data.every((b) => b === 0)).toBe(true);
  });
});
