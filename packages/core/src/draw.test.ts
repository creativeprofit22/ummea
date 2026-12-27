import { describe, expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import { DEFAULT_STYLE_PRESET, drawGraphicsFrame, lottieFrame, type LottieDrawer } from "./index";
import { timelineItemSchema } from "./timeline";
import type { CaptionItem, GraphicsItem } from "./timeline";
import { t, item, render, renderAt, pixel, textItem } from "./draw-fixtures";

const fadeIn: GraphicsItem = {
  ...item,
  keyframes: [
    { property: "opacityPermille", frame: 10, value: 0, easing: "linear" },
    { property: "opacityPermille", frame: 20, value: 1_000 },
  ],
};

const LONG = "Unbelievably extraordinary headline";
const heroItem = (box: object, extra: object = {}) =>
  textItem({ box, text: LONG, fontSizePermille: undefined, role: "display", step: 3, ...extra });

function drawBig(items: GraphicsItem[], width: number, height: number, layout?: object) {
  const canvas = createCanvas(width, height);
  drawGraphicsFrame(canvas.getContext("2d"), items, width, height, {
    layout: { ...DEFAULT_STYLE_PRESET.layout, ...layout },
  });
  return canvas.data();
}

// Furthest painted pixel right and down, or -1 when nothing is painted.
function inkBounds(data: Uint8Array, width: number) {
  let right = -1;
  let bottom = -1;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] === 0) continue;
    const p = (i - 3) / 4;
    right = Math.max(right, p % width);
    bottom = Math.max(bottom, Math.floor(p / width));
  }
  return { right, bottom };
}

test("a rect lands where its permille box says, and nothing else is drawn", () => {
  const px = render(64, 36, [item]);
  expect(px(20, 22)).toEqual([255, 0, 0, 255]); // inside x 16..32, y 18..27
  expect(px(10, 22)).toEqual([0, 0, 0, 0]);
  expect(px(20, 30)).toEqual([0, 0, 0, 0]);
});

test("draft and full canvases draw the same relative layout", () => {
  const moved = {
    ...item,
    transform: { ...item.transform, positionXPermille: 250, opacityPermille: 500 },
  };
  const full = render(128, 72, [moved]);
  const draft = render(64, 36, [moved]);
  for (const [x, y] of [
    [24, 13],
    [40, 22],
    [60, 30],
    [5, 5],
  ] as const)
    expect(draft(x, y)).toEqual(full(x * 2 + 1, y * 2 + 1));
  expect(draft(40, 22)[3]).toBe(128);
});

test("an opacity keyframe pair gives half alpha at the midpoint and holds outside", () => {
  expect(pixel(renderAt([fadeIn], 15), 20, 22)[3]).toBe(128);
  expect(pixel(renderAt([fadeIn], 0), 20, 22)[3]).toBe(0);
  expect(pixel(renderAt([fadeIn], 29), 20, 22)).toEqual([255, 0, 0, 255]);
});

test("a position key moves the rect", () => {
  const slide: GraphicsItem = {
    ...item,
    keyframes: [{ property: "positionXPermille", frame: 0, value: 500 }],
  };
  const moved = renderAt([slide], 0);
  expect(pixel(moved, 20, 22)).toEqual([0, 0, 0, 0]);
  expect(pixel(moved, 52, 22)).toEqual([255, 0, 0, 255]); // x 48..64
});

test("a keyed caption fades with its key, an unkeyed one draws as before", () => {
  const caption: CaptionItem = {
    id: "00000000-0000-4000-8000-000000000002",
    kind: "caption",
    range: { in: t(0), out: t(30) },
    text: "Hi",
  };
  const faded = {
    ...caption,
    keyframes: [{ property: "opacityPermille" as const, frame: 0, value: 0 }],
  };
  expect(renderAt([faded], 5).every((v) => v === 0)).toBe(true);
  expect(renderAt([caption], 5)).toEqual(renderAt([caption]));
});

test("items without keyframes draw byte-identical pixels with and without a frame", () => {
  expect(renderAt([item], 12, 128, 72)).toEqual(renderAt([item], undefined, 128, 72));
});

test("a text layer without role or step draws byte-identically whatever the type group", () => {
  const draw = (type?: typeof DEFAULT_STYLE_PRESET.type) => {
    const canvas = createCanvas(128, 72);
    drawGraphicsFrame(canvas.getContext("2d"), [textItem({})], 128, 72, { type });
    return canvas.data();
  };
  const other = { ...DEFAULT_STYLE_PRESET.type, ratio: 2, displayTrackingPercent: 20 };
  expect(Buffer.compare(draw(), draw(other))).toBe(0);
  expect(draw().some((v) => v > 0)).toBe(true);
});

test("a role and step layer draws differently from the plain one", () => {
  const plain = renderAt([textItem({})], undefined, 128, 72);
  const scaled = renderAt([textItem({ role: "display", step: 4 })], undefined, 128, 72);
  expect(Buffer.compare(plain, scaled)).not.toBe(0);
});

for (const [width, height] of [
  [1080, 1920],
  [1920, 1080],
] as const) {
  test(`a long hero string shrinks to fit its box on ${width}x${height}`, () => {
    const box = { xPermille: 100, yPermille: 100, widthPermille: 300, heightPermille: 150 };
    const ctx = createCanvas(8, 8).getContext("2d");
    const hero = 0.04 * (height > width ? 1 : 0.75) * 1.5 ** 3 * Math.min(width, height);
    ctx.font = `${hero}px "Inter"`;
    // Unfitted, the first word alone is wider than the box.
    expect(ctx.measureText("Unbelievably").width).toBeGreaterThan((300 * width) / 1000);
    const data = drawBig([heroItem(box)], width, height);
    const { right, bottom } = inkBounds(data, width);
    expect(right).toBeGreaterThan(0);
    expect(right).toBeLessThanOrEqual((400 * width) / 1000 + 2);
    expect(bottom).toBeLessThanOrEqual((250 * height) / 1000 + 2);
    expect(Buffer.compare(data, drawBig([heroItem(box)], width, height))).toBe(0);
  });
}

test("short hero text keeps its size whatever the box", () => {
  const short = (box: object) => heroItem(box, { text: "Hi" });
  const small = { xPermille: 50, yPermille: 50, widthPermille: 400, heightPermille: 200 };
  const huge = { xPermille: 50, yPermille: 50, widthPermille: 950, heightPermille: 950 };
  expect(Buffer.compare(drawBig([short(small)], 360, 640), drawBig([short(huge)], 360, 640))).toBe(
    0,
  );
});

test("text outside every safe area still draws", () => {
  const corner = { xPermille: 0, yPermille: 0, widthPermille: 300, heightPermille: 100 };
  expect(drawBig([heroItem(corner, { text: "Edge" })], 360, 640).some((v) => v > 0)).toBe(true);
});

test("a layer's align overrides the style's", () => {
  const left = drawBig([textItem({})], 128, 72);
  const centred = drawBig([textItem({ align: "centre" })], 128, 72);
  expect(Buffer.compare(left, centred)).not.toBe(0);
  expect(Buffer.compare(drawBig([textItem({})], 128, 72, { align: "centre" }), centred)).toBe(0);
  expect(
    Buffer.compare(drawBig([textItem({ align: "left" })], 128, 72, { align: "centre" }), left),
  ).toBe(0);
});

test("centred text sits on the box centre even when the box is wider than maxTextWidth", () => {
  const full = { xPermille: 0, yPermille: 100, widthPermille: 1000, heightPermille: 800 };
  const data = drawBig([textItem({ box: full, align: "centre" })], 128, 72);
  let left = 128;
  let right = -1;
  for (let p = 0; p < 128 * 72; p++) {
    if (data[p * 4 + 3] === 0) continue;
    left = Math.min(left, p % 128);
    right = Math.max(right, p % 128);
  }
  expect(right).toBeGreaterThan(left);
  expect(Math.abs(left - (127 - right))).toBeLessThanOrEqual(2);
});

describe("palette colours on graphics layers", () => {
  const named: GraphicsItem = {
    ...item,
    layers: [
      {
        ...(item.layers[0] as Extract<GraphicsItem["layers"][number], { kind: "rect" }>),
        color: "accent",
      },
      {
        kind: "shape",
        // 16 x 9 px square at 64 x 36; the 7.2 px stroke covers x 0..3.6, leaving (8, 4) filled.
        geometry: {
          type: "polygon",
          points: [
            [0, 0],
            [250, 0],
            [250, 250],
            [0, 250],
          ],
        },
        stroke: "ink",
        strokeWidthPermille: 200,
        fill: "accent2",
      },
    ],
  };
  const paint = (palette: typeof DEFAULT_STYLE_PRESET.colour.palette) => {
    const canvas = createCanvas(64, 36);
    const ctx = canvas.getContext("2d");
    const { type, layout, captionLook } = DEFAULT_STYLE_PRESET;
    drawGraphicsFrame(ctx, [named], 64, 36, { type, layout, captionLook, palette });
    const data = canvas.data();
    return (x: number, y: number) => [...data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)];
  };
  const base = DEFAULT_STYLE_PRESET.colour.palette;

  test("the same item recolours with the palette", () => {
    const warm = paint({ ...base, accent: "#ff0000", accent2: "#00ff00", ink: "#ffffff" });
    const cool = paint({ ...base, accent: "#0000ff", accent2: "#ffff00", ink: "#ff00ff" });
    expect(warm(20, 22)).toEqual([255, 0, 0, 255]);
    expect(cool(20, 22)).toEqual([0, 0, 255, 255]);
    expect(warm(8, 4)).toEqual([0, 255, 0, 255]);
    expect(cool(8, 4)).toEqual([255, 255, 0, 255]);
    expect(warm(1, 4)).toEqual([255, 255, 255, 255]);
    expect(cool(1, 4)).toEqual([255, 0, 255, 255]);
  });

  test("graphics colours accept hex, hex with alpha and palette names only", () => {
    const parse = (color: string) =>
      timelineItemSchema.safeParse({ ...item, layers: [{ ...item.layers[0], color }] }).success;
    for (const ok of ["accent", "accent2", "bg", "#ff000080", "#FF0000"])
      expect(parse(ok)).toBe(true);
    for (const bad of ["red", "Accent", "#ff00", "accent3"]) expect(parse(bad)).toBe(false);
  });
});

describe("bleed, layer rotation and shadow", () => {
  function recordItems(items: GraphicsItem[], width = 128, height = 72) {
    const log: string[] = [];
    const state: Record<string, unknown> = {};
    const ctx = new Proxy(state, {
      get(_t, key: string) {
        if (key in state) return state[key];
        if (key === "measureText")
          return (s: string) => ({
            width: s.length * parseFloat(/([\d.]+)px/.exec(String(state.font))![1]!) * 0.5,
          });
        return (...args: unknown[]) => log.push(`${key}(${args.join(",")})`);
      },
      set(_t, key: string, value) {
        state[key] = value;
        log.push(`${key}=${value}`);
        return true;
      },
    }) as unknown as Parameters<typeof drawGraphicsFrame>[0];
    drawGraphicsFrame(ctx, items, width, height);
    return log;
  }
  const lastSize = (log: string[]) =>
    parseFloat(/([\d.]+)px/.exec(log.filter((l) => l.startsWith("font=")).at(-1)!)![1]!);
  const wall = (box: object) =>
    textItem({ box, text: "LOLOLOL", fontSizePermille: 500, align: "centre" });
  const bleed = { xPermille: -300, yPermille: 100, widthPermille: 1_600, heightPermille: 800 };
  const inFrame = { xPermille: 50, yPermille: 100, widthPermille: 900, heightPermille: 800 };

  test("a bleeding text wall keeps its size and crops at both frame edges", () => {
    expect(lastSize(recordItems([wall(bleed)]))).toBe(36);
    expect(lastSize(recordItems([wall(inFrame)]))).toBeLessThan(36);
    const data = renderAt([wall(bleed)], undefined, 128, 72);
    const inkInColumn = (x: number) =>
      Array.from({ length: 72 }, (_, y) => pixel(data, x, y, 128)[3]!).some((a) => a > 0);
    expect(inkInColumn(0)).toBe(true);
    expect(inkInColumn(127)).toBe(true);
  });

  test("an old box running past the right edge now crops instead of shrinking", () => {
    // Valid before GFX-3 (x 500 + width 800); the text used to shrink into the 64 px left.
    const box = { xPermille: 500, yPermille: 100, widthPermille: 800, heightPermille: 800 };
    const log = recordItems([
      textItem({ box, text: "LOLOL", fontSizePermille: 500, align: "centre" }),
    ]);
    expect(lastSize(log)).toBe(36);
    expect(log.filter((l) => l.startsWith("fillText("))).toEqual(["fillText(LOLOL,115.2,7.2)"]);
  });

  const card: GraphicsItem = {
    ...item,
    layers: [
      {
        kind: "rect",
        box: { xPermille: 300, yPermille: 250, widthPermille: 400, heightPermille: 500 },
        color: "#ff0000",
        rotationMilliDegrees: 7_000,
        shadow: { color: "#000000", blurPermille: 30, offsetXPermille: 40, offsetYPermille: 80 },
      },
    ],
  };

  test("a 7° tilted card pivots on its own centre and casts a shadow", () => {
    const data = renderAt([card], undefined, 128, 72);
    const at = (x: number, y: number) => pixel(data, x, y, 128);
    // Unrotated top-right corner is now outside; just past the unrotated right edge is inside.
    expect(at(88, 18)).not.toEqual([255, 0, 0, 255]);
    expect(at(90, 25)).toEqual([255, 0, 0, 255]);
    const shade = at(70, 59);
    expect(shade.slice(0, 3)).toEqual([0, 0, 0]);
    expect(shade[3]).toBeGreaterThan(0);
    expect(shade[3]).toBeLessThan(255);
    const log = recordItems([card]);
    const rotate = log.indexOf(`rotate(${(7 / 180) * Math.PI})`);
    expect(rotate).toBeGreaterThan(log.lastIndexOf("save()"));
    expect(log.slice(rotate - 1, rotate + 2)).toEqual([
      "translate(64,36)",
      `rotate(${(7 / 180) * Math.PI})`,
      "translate(-64,-36)",
    ]);
    expect(log).toContain(`shadowBlur=${(30 * 72) / 1000}`);
    expect(log).toContain("shadowColor=#000000");
    expect(log.indexOf("fillRect(38.4,18,51.2,36)")).toBeLessThan(log.lastIndexOf("restore()"));
  });

  test("an in-frame layer without the new fields draws as before", () => {
    const plain: GraphicsItem = {
      ...item,
      layers: [...item.layers, ...textItem({ box: inFrame }).layers],
    };
    const zeroed: GraphicsItem = {
      ...plain,
      layers: plain.layers.map((l) => ({ ...l, rotationMilliDegrees: 0 })),
    };
    const a = renderAt([plain], undefined, 128, 72);
    expect(Buffer.compare(a, renderAt([zeroed], undefined, 128, 72))).toBe(0);
    expect(a.some((v) => v > 0)).toBe(true);
    const log = recordItems([plain]);
    expect(log.filter((l) => l === "save()").length).toBe(1);
    expect(log.some((l) => /^(shadow|rotate)/.test(l))).toBe(false);
  });
});

describe("rounded rect corners", () => {
  const card = (radiusPermille?: number): GraphicsItem => ({
    ...item,
    layers: [
      {
        kind: "rect",
        box: { xPermille: 250, yPermille: 250, widthPermille: 500, heightPermille: 500 },
        color: "#ff0000",
        ...(radiusPermille === undefined ? {} : { radiusPermille }),
      },
    ],
  });

  test("a radius cuts the corners; 0 draws the same pixels as none", () => {
    const square = renderAt([card()], undefined, 128, 72);
    const round = renderAt([card(200)], undefined, 128, 72);
    expect(pixel(square, 33, 19, 128)).toEqual([255, 0, 0, 255]);
    expect(pixel(round, 33, 19, 128)[3]).toBe(0);
    expect(pixel(round, 64, 36, 128)).toEqual([255, 0, 0, 255]);
    expect(Buffer.compare(square, renderAt([card(0)], undefined, 128, 72))).toBe(0);
  });
});

describe("lottie layers", () => {
  const layer = {
    kind: "lottie" as const,
    assetId: "00000000-0000-4000-8000-000000000009",
    box: { xPermille: 250, yPermille: 500, widthPermille: 500, heightPermille: 250 },
  };
  const fx: GraphicsItem = { ...item, range: { in: t(10), out: t(70) }, layers: [layer] };

  test("lottieFrame maps sequence frames by fps ratio, offset and speed", () => {
    expect(lottieFrame(layer, 15, 30, 60, 1000)).toBe(30);
    expect(lottieFrame({ ...layer, startFrame: 7 }, 15, 30, 30, 1000)).toBe(22);
    expect(lottieFrame({ ...layer, speedPermille: 500 }, 15, 30, 30, 1000)).toBe(7.5);
    expect(lottieFrame(layer, 1, 30, 25, 1000)).toBe(0.833);
  });

  test("lottieFrame wraps when looping and holds the last frame otherwise", () => {
    expect(lottieFrame({ ...layer, loop: true }, 35, 30, 30, 30)).toBe(5);
    expect(lottieFrame(layer, 35, 30, 30, 30)).toBe(29);
    expect(lottieFrame({ ...layer, loop: true, startFrame: 25 }, 10, 30, 30, 30)).toBe(5);
  });

  test("drawGraphicsFrame hands the drawer the pixel box and item-relative frame", () => {
    const canvas = createCanvas(200, 100);
    const calls: unknown[] = [];
    const drawer: LottieDrawer = (_ctx, l, box, rel) => calls.push([l.assetId, box, rel]);
    drawGraphicsFrame(canvas.getContext("2d"), [fx], 200, 100, { frame: 25, lottie: drawer });
    drawGraphicsFrame(canvas.getContext("2d"), [fx], 200, 100, { lottie: drawer });
    const box = { x: 50, y: 50, width: 100, height: 25 };
    expect(calls).toEqual([
      [layer.assetId, box, 15],
      [layer.assetId, box, 0],
    ]);
  });

  test("without a drawer a lottie layer draws nothing", () => {
    const px = render(64, 36, [fx]);
    for (let y = 0; y < 36; y += 3) for (let x = 0; x < 64; x += 3) expect(px(x, y)[3]).toBe(0);
  });
});

test("an item that follows nothing is placed with one set of canvas calls", () => {
  const ctx = createCanvas(200, 100).getContext("2d");
  const calls: unknown[][] = [];
  for (const name of ["translate", "rotate", "scale"] as const) {
    const real = ctx[name].bind(ctx) as (...args: number[]) => void;
    ctx[name] = (...args: number[]) => {
      calls.push([name, ...args]);
      real(...args);
    };
  }
  const transform = { ...item.transform, positionXPermille: 100, scaleYPermille: 500 };
  const placed = (rotationMilliDegrees: number) => {
    calls.length = 0;
    const turned = { ...item, transform: { ...transform, rotationMilliDegrees } };
    drawGraphicsFrame(ctx, [turned], 200, 100, { frame: 0 });
    return [...calls];
  };
  const [centre, scale, back] = [
    ["translate", 120, 50],
    ["scale", 1, 0.5],
    ["translate", -100, -50],
  ];
  expect(placed(0)).toEqual([centre, scale, back]);
  expect(placed(180_000)).toEqual([centre, ["rotate", Math.PI], scale, back]);
});
