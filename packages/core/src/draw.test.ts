import { describe, expect, test } from "bun:test";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import {
  DEFAULT_STYLE_PRESET,
  drawGraphicsFrame,
  lottieFrame,
  type LottieDrawer,
  particlesAt,
  type TexturePaint,
  type OverlayItem,
  type ParticlesLayer,
  type ShadowGroup,
} from "./index";
import { drawShape, shapePoints3d, strokeDraw, type ShapeLayer } from "./draw-shape";
import { leaderAttacher } from "./follow";
import { linearGradient } from "./texture";
import { timelineItemSchema } from "./timeline";
import type { CaptionItem, GraphicsItem, GraphicsLayer } from "./timeline";

const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const item: GraphicsItem = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "graphics",
  range: { in: t(0), out: t(30) },
  transform: {
    positionXPermille: 0,
    positionYPermille: 0,
    scaleXPermille: 1_000,
    scaleYPermille: 1_000,
    rotationMilliDegrees: 0,
    opacityPermille: 1_000,
  },
  layers: [
    {
      kind: "rect",
      box: { xPermille: 250, yPermille: 500, widthPermille: 250, heightPermille: 250 },
      color: "#ff0000",
    },
  ],
};

function render(width: number, height: number, items: GraphicsItem[]) {
  const canvas = createCanvas(width, height);
  drawGraphicsFrame(canvas.getContext("2d"), items, width, height);
  const data = canvas.data();
  return (x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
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

const fadeIn: GraphicsItem = {
  ...item,
  keyframes: [
    { property: "opacityPermille", frame: 10, value: 0, easing: "linear" },
    { property: "opacityPermille", frame: 20, value: 1_000 },
  ],
};

function renderAt(items: OverlayItem[], frame?: number, width = 64, height = 36) {
  const canvas = createCanvas(width, height);
  drawGraphicsFrame(canvas.getContext("2d"), items, width, height, "Inter", frame);
  return canvas.data();
}
const pixel = (data: Uint8Array, x: number, y: number, width = 64) => [
  ...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4),
];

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

const textItem = (layer: object): GraphicsItem => ({
  ...item,
  layers: [
    {
      kind: "text",
      box: { xPermille: 50, yPermille: 50, widthPermille: 900, heightPermille: 900 },
      text: "Type scale",
      color: "#ffffff",
      fontSizePermille: 120,
      ...layer,
    },
  ],
});

test("a text layer without role or step draws byte-identically whatever the type group", () => {
  const draw = (type?: Parameters<typeof drawGraphicsFrame>[6]) => {
    const canvas = createCanvas(128, 72);
    drawGraphicsFrame(canvas.getContext("2d"), [textItem({})], 128, 72, "Inter", undefined, type);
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

const LONG = "Unbelievably extraordinary headline";
const heroItem = (box: object, extra: object = {}) =>
  textItem({ box, text: LONG, fontSizePermille: undefined, role: "display", step: 3, ...extra });

function drawBig(items: GraphicsItem[], width: number, height: number, layout?: object) {
  const canvas = createCanvas(width, height);
  drawGraphicsFrame(
    canvas.getContext("2d"),
    items,
    width,
    height,
    "Inter",
    undefined,
    undefined,
    layout === undefined ? undefined : { ...DEFAULT_STYLE_PRESET.layout, ...layout },
  );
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

describe("styled captions", () => {
  const W = 540;
  const H = 960;
  const words = [
    { text: "one", startFrame: 0, endFrame: 8 },
    { text: "two", startFrame: 10, endFrame: 18 },
    { text: "three", startFrame: 20, endFrame: 28 },
  ];
  const caption = (extra: Partial<CaptionItem> = {}): CaptionItem => ({
    id: "00000000-0000-4000-8000-000000000009",
    kind: "caption",
    range: { in: t(100), out: t(200) },
    text: "one two three",
    words,
    ...extra,
  });
  const draw = (items: OverlayItem[], frame?: number) => {
    const canvas = createCanvas(W, H);
    drawGraphicsFrame(canvas.getContext("2d"), items, W, H, "Inter", frame);
    return canvas.data();
  };
  // Mean x of pixels painted exactly in one colour, or NaN when none are.
  const centreOf = (data: Uint8Array, [r, g, b]: number[]) => {
    let sum = 0;
    let n = 0;
    for (let p = 0; p < data.length; p += 4)
      if (data[p] === r && data[p + 1] === g && data[p + 2] === b && data[p + 3] === 255) {
        sum += (p / 4) % W;
        n++;
      }
    return n ? sum / n : Number.NaN;
  };
  const inkRows = (data: Uint8Array) => {
    const rows = new Set<number>();
    for (let p = 3; p < data.length; p += 4) if (data[p]! > 0) rows.add(Math.floor(p / 4 / W));
    return rows.size;
  };
  const ACCENT = [0xff, 0x5a, 0x36];

  test("the active word is drawn in activeFill and the highlight moves with speech", () => {
    const first = centreOf(draw([caption()], 103), ACCENT);
    const second = centreOf(draw([caption()], 113), ACCENT);
    const third = centreOf(draw([caption()], 125), ACCENT);
    expect(first).toBeLessThan(second);
    expect(second).toBeLessThan(third);
    expect(first).toBeLessThan(W / 2);
    expect(third).toBeGreaterThan(W / 2);
    // Past the last word's end and hold, nothing is highlighted.
    expect(centreOf(draw([caption()], 160), ACCENT)).toBeNaN();
  });

  test("an item's own look overrides the preset", () => {
    const data = draw([caption({ look: { activeFill: "#00ff00" } })], 113);
    expect(centreOf(data, [0, 255, 0])).toBeGreaterThan(0);
    expect(centreOf(data, ACCENT)).toBeNaN();
  });

  test("a lifted word draws taller ink once it has lifted", () => {
    const one = (lift: boolean) =>
      caption({
        text: "Big",
        words: [
          { text: "Big", startFrame: 0, endFrame: 20, ...(lift ? { lift: true as const } : {}) },
        ],
      });
    expect(inkRows(draw([one(true)], 150))).toBeGreaterThan(inkRows(draw([one(false)], 150)));
  });

  test("mid-ease drawing is byte-identical across two runs, and a no-frame still is stable", () => {
    expect(draw([caption()], 112.5)).toEqual(draw([caption()], 112.5));
    const still = draw([caption()]);
    expect(still).toEqual(draw([caption()]));
    expect(centreOf(still, ACCENT)).toBeNaN();
  });

  // Left and right edge of the pixels painted exactly in one colour; undefined when none are.
  const edgesOf = (data: Uint8Array, [r, g, b, a = 255]: number[]) => {
    let [left, right] = [W, -1];
    for (let p = 0; p < data.length; p += 4)
      if (data[p] === r && data[p + 1] === g && data[p + 2] === b && data[p + 3] === a) {
        left = Math.min(left, (p / 4) % W);
        right = Math.max(right, (p / 4) % W);
      }
    return right < 0 ? undefined : { left, right };
  };
  const GREEN = [0, 255, 0];
  const boxed = (look: CaptionItem["look"]) =>
    caption({
      look: { boxFill: "#00ff00", boxOpacity: 1, outlineWidth: 0, highlight: "none", ...look },
    });

  test("a line box spans the whole line, a word box only the words shown so far", () => {
    const line = edgesOf(draw([boxed({ box: "line", upcoming: "hide" })], 108), GREEN)!;
    const word = edgesOf(draw([boxed({ box: "word", upcoming: "hide" })], 108), GREEN)!;
    expect(Math.abs(line.left - (W - 1 - line.right))).toBeLessThanOrEqual(2);
    expect(Math.abs(word.left - line.left)).toBeLessThanOrEqual(1);
    expect(word.right).toBeLessThan(W / 2);
    const all = edgesOf(draw([boxed({ box: "word", upcoming: "hide" })], 160), GREEN)!;
    expect(Math.abs(all.right - line.right)).toBeLessThanOrEqual(1);
    expect(edgesOf(draw([boxed({ box: "none" })], 108), GREEN)).toBeUndefined();
  });

  test("boxOpacity fades the box but not the words", () => {
    for (const box of ["line", "word"] as const) {
      const data = draw([boxed({ box, boxOpacity: 0.4, fill: "#ff0000" })], 160);
      // Canvas bytes are premultiplied: 40% of 255 is 102.
      expect(edgesOf(data, [0, 102, 0, 102])).toBeDefined();
      expect(edgesOf(data, GREEN)).toBeUndefined();
      expect(edgesOf(data, [255, 0, 0])).toBeDefined();
    }
  });

  test("the pill sits behind the active word only and moves with speech", () => {
    const pill = boxed({ highlight: "pill", activeFill: "#0000ff", fill: "#ff0000" });
    const at = (frame: number) => edgesOf(draw([pill], frame), [0, 0, 255]);
    const [first, second, third] = [at(108)!, at(117)!, at(127)!];
    expect(first.right).toBeLessThan(W / 2);
    expect(first.left).toBeLessThan(second.left);
    expect(second.left).toBeLessThan(third.left);
    expect(second.right).toBeLessThan(third.right);
    // The word on the pill keeps the normal text colour.
    const red = edgesOf(draw([pill], 108), [255, 0, 0])!;
    expect(red.left).toBeGreaterThan(first.left);
    expect(red.left).toBeLessThan(first.right);
    expect(at(160)).toBeUndefined();
  });
});

describe("text layer styling", () => {
  // Records what the drawing code sets and calls; text measures half its font size per character.
  const measured: string[] = [];
  function record(layer: object, height = 72, width = 128, extra: object = {}) {
    measured.length = 0;
    const log: string[] = [];
    const state: Record<string, unknown> = {};
    const ctx = new Proxy(state, {
      get(_t, key: string) {
        if (key in state) return state[key];
        if (key === "measureText")
          return (s: string) => {
            const size = parseFloat(/([\d.]+)px/.exec(String(state.font))![1]!);
            measured.push(s);
            // The top baseline sits 0.8 of the size above the alphabetic one.
            const ascent = state.textBaseline === "top" ? -0.1 : 0.7;
            return { width: s.length * size * 0.5, actualBoundingBoxAscent: ascent * size };
          };
        return (...args: unknown[]) => log.push(`${key}(${args.join(",")})`);
      },
      set(_t, key: string, value) {
        state[key] = value;
        log.push(`${key}=${value}`);
        return true;
      },
    }) as unknown as Parameters<typeof drawGraphicsFrame>[0];
    const recorded = textItem(layer);
    const transform = { ...recorded.transform, ...extra };
    drawGraphicsFrame(ctx, [{ ...recorded, transform }], width, height);
    return log;
  }
  const type = DEFAULT_STYLE_PRESET.type;
  const tracking = (log: string[]) => log.filter((l) => l.startsWith("letterSpacing="));
  const saves = (log: string[]) => log.filter((l) => l === "save()").length;

  test("a plain layer sets no tracking and adds no save of its own", () => {
    const log = record({});
    expect(tracking(log)).toEqual([]);
    expect(saves(log)).toBe(1);
  });

  test("display role uses display tracking inside its own save", () => {
    const log = record({ role: "display", step: 2 });
    expect(tracking(log).at(-1)).toBe(
      `letterSpacing=${(parseFloat(/([\d.]+)px/.exec(log.filter((l) => l.startsWith("font=")).at(-1)!)![1]!) * type.displayTrackingPercent) / 100}px`,
    );
    expect(saves(log)).toBe(2);
    expect(log.at(-2)).toBe("restore()");
  });

  test("small steps get small tracking, others none", () => {
    expect(tracking(record({ role: "body", step: -1 })).at(-1)).not.toBe("letterSpacing=0px");
    expect(tracking(record({ role: "body", step: 0 })).at(-1)).toBe("letterSpacing=0px");
    expect(tracking(record({ step: 1 })).at(-1)).toBe("letterSpacing=0px");
  });

  test("centred text uses center alignment and lines past the frame bottom are dropped", () => {
    const log = record({
      text: "one\ntwo\nthree\nfour",
      align: "centre",
      box: { xPermille: 0, yPermille: 990, widthPermille: 1000, heightPermille: 10 },
    });
    expect(log).toContain("textAlign=center");
    expect(log.filter((l) => l.startsWith("fillText(")).length).toBe(1);
  });

  test("weight, italic and width style the font used to fit, inside its own save", () => {
    const log = record({ weight: 900, italic: true, width: "expanded" });
    const fonts = log.filter((l) => l.startsWith("font="));
    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.every((f) => /^font=italic 900 [\d.]+px /.test(f))).toBe(true);
    // Setting font resets fontStretch, so each font is followed by the stretch.
    expect(log[log.indexOf(fonts.at(-1)!) + 1]).toBe("fontStretch=expanded");
    expect(saves(log)).toBe(2);
    expect(tracking(log)).toEqual([]);
  });

  test("an outline strokes every line with a round join before filling it", () => {
    const log = record({ text: "one\ntwo", outline: { color: "#ff0000", widthPermille: 50 } });
    const strokes = log.flatMap((l, i) => (l.startsWith("strokeText(") ? [i] : []));
    const fills = log.flatMap((l, i) => (l.startsWith("fillText(") ? [i] : []));
    expect(strokes.length).toBe(2);
    expect(fills.length).toBe(2);
    expect(Math.max(...strokes)).toBeLessThan(Math.min(...fills));
    expect(log).toContain("lineJoin=round");
    expect(log).toContain("strokeStyle=#ff0000");
    const size = parseFloat(
      /([\d.]+)px/.exec(log.filter((l) => l.startsWith("font=")).at(-1)!)![1]!,
    );
    expect(log).toContain(`lineWidth=${(2 * 50 * size) / 1000}`);
    expect(log.at(-2)).toBe("restore()");
  });

  test("a plain layer keeps its legacy font string and sets no stretch or stroke", () => {
    const log = record({});
    expect(log.filter((l) => l.startsWith("font=")).every((f) => /^font=[\d.]+px /.test(f))).toBe(
      true,
    );
    expect(log.some((l) => /^(fontStretch|lineJoin|strokeText)/.test(l))).toBe(false);
  });

  // Drawn text with the font size, alignment and baseline in force at each call.
  function drawn(log: string[], method = "fillText") {
    const now: Record<string, string> = {};
    return log.flatMap((l) => {
      const set = /^(font|textAlign|textBaseline|lineWidth)=(.*)$/.exec(l);
      if (set) now[set[1]!] = set[2]!;
      const call = new RegExp(`^${method}\\((.*),([^,]+),([^,]+)\\)$`).exec(l);
      if (!call) return [];
      return [
        {
          text: call[1]!,
          x: Number(call[2]),
          y: Number(call[3]),
          size: parseFloat(/([\d.]+)px/.exec(now.font!)![1]!),
          align: now.textAlign,
          baseline: now.textBaseline,
          stroke: Number(now.lineWidth),
        },
      ];
    });
  }
  const box = { xPermille: 100, yPermille: 100, widthPermille: 500, heightPermille: 500 };
  const unit = { text: "HR", sizePermille: 250 };
  const value = { text: "359", fontSizePermille: 100, box, suffix: unit };

  test("a suffix follows the last line on the same baseline at its own size", () => {
    const [v, u, ...rest] = drawn(record({ ...value, align: "left" }, 1000, 1000));
    expect(rest).toEqual([]);
    expect(v).toMatchObject({ text: "359", x: 100, y: 100, size: 100, baseline: "top" });
    expect(u).toMatchObject({ text: "HR", x: 250, size: 25, align: "left" });
    expect(u!.baseline).toBe("alphabetic");
    expect(u!.y).toBeCloseTo(180); // 0.8 of 100 below the top
  });

  test("centred, value and suffix are centred as one and earlier lines stay centred", () => {
    const log = record({ ...value, text: "Total\n359", align: "centre" }, 1000, 1000);
    const [first, v, u] = drawn(log);
    expect(first).toMatchObject({ text: "Total", x: 350, align: "center" });
    expect(v).toMatchObject({ text: "359", align: "left", x: 350 - (150 + 25) / 2 });
    expect(u!.x).toBe(v!.x + 150);
  });

  test("the fitted size leaves room for the suffix", () => {
    const wide = { ...value, text: "3590000000", align: "left" };
    const plain = drawn(record({ ...wide, suffix: undefined }, 1000, 1000))[0]!;
    const [v, u] = drawn(record(wide, 1000, 1000));
    expect(plain.size).toBe(100);
    expect(v!.size).toBeLessThan(100);
    expect(u!.x + 2 * u!.size * 0.5).toBeLessThanOrEqual(600);
  });

  test("the last word wraps with its suffix", () => {
    const lines = { ...value, text: "aaaa bbbbb", align: "left" };
    expect(drawn(record({ ...lines, suffix: undefined }, 1000, 1000)).map((d) => d.text)).toEqual([
      "aaaa bbbbb",
    ]);
    expect(drawn(record(lines, 1000, 1000)).map((d) => d.text)).toEqual(["aaaa", "bbbbb", "HR"]);
  });

  test("a suffix outline scales with its size and every stroke comes before any fill", () => {
    const log = record({ ...value, outline: { color: "#ff0000", widthPermille: 50 } }, 1000, 1000);
    expect(drawn(log, "strokeText").map((d) => d.stroke)).toEqual([10, 2.5]);
    expect(log.map((l) => l.startsWith("strokeText(")).lastIndexOf(true)).toBeLessThan(
      log.findIndex((l) => l.startsWith("fillText(")),
    );
  });

  test("a suffix is dropped with its line", () => {
    const low = { ...box, yPermille: 990, heightPermille: 10 };
    const log = record({ ...value, text: "one\ntwo", box: low }, 1000, 1000);
    expect(drawn(log).map((d) => d.text)).toEqual(["one"]);
  });

  test("a layer without a suffix measures and draws as before", () => {
    const log = record({ text: "Hi you", align: "centre" }, 1000, 1000);
    expect(measured).toEqual(["Hi you", "Hi you"]);
    expect(log).toEqual([
      "clearRect(0,0,1000,1000)",
      "save()",
      "translate(500,500)",
      "scale(1,1)",
      "translate(-500,-500)",
      "globalAlpha=1",
      "fillStyle=#ffffff",
      "font=120px Inter",
      "textAlign=center",
      "textBaseline=top",
      "fillText(Hi you,500,50)",
      "restore()",
    ]);
  });

  describe("counting", () => {
    const count = { from: 0, to: 359 };
    const layer = { ...value, text: "Now {count} up", align: "left", count };
    const at = (extra: object, countPermille?: number) =>
      record({ ...layer, ...extra }, 1000, 1000, { countPermille });
    const digits = (log: string[]) => drawn(log).filter((d) => /^[-.\d]$/.test(d.text));
    const others = (log: string[]) => drawn(log).filter((d) => !/^[-.\d]$/.test(d.text));
    const shown = (log: string[]) =>
      digits(log)
        .map((d) => d.text)
        .join("");

    test("the value fills the placeholder, and no value means the final one", () => {
      expect([0, 500, 1000, undefined].map((p) => shown(at({}, p)))).toEqual([
        "0",
        "180",
        "359",
        "359",
      ]);
    });

    test.each([
      ["left", {}],
      ["centred", { align: "centre" }],
      ["wrapped", { text: "Total so far for this month {count} done", align: "centre" }],
      ["shrunk", { text: "Totals: {count}", fontSizePermille: 400 }],
      ["broken by character", { text: "Incomprehensibilities{count}", fontSizePermille: 900 }],
      ["decimals", { count: { from: -12.5, to: 7.25, decimals: 2 } }],
    ])("nothing around the number moves or resizes: %s", (_name, extra) => {
      const end = at(extra, 1000);
      const column = (log: string[]) =>
        new Map(digits(log).map((d, i, all) => [all.length - i, d]));
      const last = column(end);
      for (const p of [0, 13, 250, 500, 777, 999]) {
        const now = at(extra, p);
        expect(others(now)).toEqual(others(end));
        for (const [place, d] of column(now)) {
          const there = last.get(place);
          if (!there || d.text === "-" || there.text === "-") continue;
          expect(d.x).toBeCloseTo(there.x);
          expect([d.y, d.size]).toEqual([there.y, there.size]);
        }
      }
    });

    test("a line holding the number is centred as a whole", () => {
      const [before, , , , after] = drawn(at({ align: "centre", suffix: undefined }, 1000));
      // "Now " + 3 digits + " up" at 50 a character, centred on 350.
      expect(before).toMatchObject({ text: "Now ", x: 100, align: "left" });
      expect(after).toMatchObject({ text: " up", x: 100 + 200 + 150 });
    });

    test("strokes for every digit come before any fill", () => {
      const log = at({ outline: { color: "#ff0000", widthPermille: 50 } }, 1000);
      expect(log.map((l) => l.startsWith("strokeText(")).lastIndexOf(true)).toBeLessThan(
        log.findIndex((l) => l.startsWith("fillText(")),
      );
    });

    test("{count} without a count is drawn as written", () => {
      expect(drawn(at({ text: "{count}", count: undefined }))[0]!.text).toBe("{count}");
    });

    test("on a real canvas digits keep their place in a proportional font, run after run", () => {
      const draw = (countPermille: number) => {
        const canvas = createCanvas(600, 200);
        const counting = textItem({
          text: "{count}",
          count: { from: 111, to: 888 },
          suffix: { text: "|", sizePermille: 1000 },
          fontSizePermille: 600,
          align: "centre",
        });
        const transform = { ...counting.transform, countPermille };
        drawGraphicsFrame(canvas.getContext("2d"), [{ ...counting, transform }], 600, 200);
        return canvas.data();
      };
      const suffixInk = (data: Uint8Array) => {
        for (let x = 599; x >= 0; x--)
          for (let y = 0; y < 200; y++) if (data[(y * 600 + x) * 4 + 3]! > 127) return x;
        return -1;
      };
      expect(suffixInk(draw(0))).toBeGreaterThan(300);
      expect(suffixInk(draw(0))).toBe(suffixInk(draw(1000)));
      expect(Buffer.compare(draw(400), draw(400))).toBe(0);
      expect(Buffer.compare(draw(400), draw(410))).not.toBe(0);
    });
  });

  test("on a real canvas the suffix stands on the value's baseline", () => {
    const canvas = createCanvas(1000, 1000);
    const layer = { ...value, text: "H", fontSizePermille: 200, align: "left", color: "#ffffff" };
    drawGraphicsFrame(
      canvas.getContext("2d"),
      [textItem({ ...layer, suffix: { text: " H", sizePermille: 300 } })],
      1000,
      1000,
    );
    const data = canvas.data();
    const lowest = Array.from({ length: 1000 }, (_, x) => {
      for (let y = 999; y >= 0; y--) if (data[(y * 1000 + x) * 4 + 3]! > 127) return y;
      return -1;
    }).filter((y) => y >= 0);
    // Stems and crossbars: the first and last inked columns are the value's and the unit's stems.
    expect(Math.abs(lowest[2]! - lowest.at(-3)!)).toBeLessThanOrEqual(1);
  });
});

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
    drawGraphicsFrame(ctx, [named], 64, 36, "Inter", undefined, type, layout, captionLook, palette);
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

describe("shape masks", () => {
  const S = 200;
  const white: GraphicsItem = {
    ...item,
    layers: [
      {
        kind: "rect",
        box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
        color: "#ffffff",
      },
    ],
  };
  // Radius 500 permille of height = 100 px about the frame centre.
  const masked = (maskScalePermille: number, extra: Partial<GraphicsItem> = {}): GraphicsItem => ({
    ...white,
    mask: { type: "ellipse", centre: [500, 500], rx: 500, ry: 500 },
    transform: { ...white.transform, maskScalePermille },
    ...extra,
  });
  const alphas = (it: GraphicsItem) => {
    const canvas = createCanvas(S, S);
    drawGraphicsFrame(canvas.getContext("2d"), [it], S, S);
    const data = canvas.data();
    return (x: number, y: number) => data[(y * S + x) * 4 + 3]!;
  };
  const distance = (x: number, y: number) => Math.hypot(x + 0.5 - 100, y + 0.5 - 100);

  test("a half-way circle wipe has a sharp edge and nothing outside it", () => {
    const a = alphas(masked(500));
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const d = distance(x, y);
        if (d < 48) expect(a(x, y)).toBe(255);
        else if (d > 52) expect(a(x, y)).toBe(0);
      }
  });

  test("an inverted mask shows only the outside", () => {
    const a = alphas(masked(500, { maskInvert: true }));
    for (let y = 0; y < S; y += 3)
      for (let x = 0; x < S; x += 3) {
        const d = distance(x, y);
        if (d < 48) expect(a(x, y)).toBe(0);
        else if (d > 52) expect(a(x, y)).toBe(255);
      }
  });

  test("scale 0 draws nothing; inverted at scale 0 draws everything", () => {
    const hidden = alphas(masked(0));
    const shown = alphas(masked(0, { maskInvert: true }));
    for (let y = 0; y < S; y += 5)
      for (let x = 0; x < S; x += 5) {
        expect(hidden(x, y)).toBe(0);
        expect(shown(x, y)).toBe(255);
      }
  });

  test("a chevron mask clips to its outline, scaled about its centre", () => {
    // Chevron spanning x 40..160, y 50..150; notch at (80, 100), tip at (160, 100).
    const chevron: GraphicsItem = {
      ...white,
      mask: {
        type: "polygon",
        points: [
          [200, 250],
          [600, 250],
          [800, 500],
          [600, 750],
          [200, 750],
          [400, 500],
        ],
      },
    };
    const full = alphas(chevron);
    for (const [x, y] of [
      [100, 100],
      [150, 100],
      [50, 55],
    ] as const)
      expect(full(x, y)).toBe(255);
    for (const [x, y] of [
      [70, 100],
      [170, 100],
      [100, 40],
    ] as const)
      expect(full(x, y)).toBe(0);
    // Half size about the box centre (100, 100): tip at 130, notch at 90.
    const half = alphas({
      ...chevron,
      transform: { ...chevron.transform, maskScalePermille: 500 },
    });
    expect(half(120, 100)).toBe(255);
    expect(half(135, 100)).toBe(0);
    expect(half(85, 100)).toBe(0);
  });

  test("a masked frame draws byte-identically across two runs", () => {
    const once = () => {
      const canvas = createCanvas(S, S);
      drawGraphicsFrame(canvas.getContext("2d"), [masked(437, { maskInvert: true })], S, S);
      return Buffer.from(canvas.data());
    };
    expect(once().equals(once())).toBe(true);
  });

  test("a mask parses on graphics items; open shapes are rejected", () => {
    expect(timelineItemSchema.safeParse(masked(500)).success).toBe(true);
    const line = {
      type: "line",
      points: [
        [0, 0],
        [1_000, 1_000],
      ],
    };
    expect(timelineItemSchema.safeParse({ ...white, mask: line }).success).toBe(false);
    const arc = { type: "arc", centre: [500, 500], radius: 100, startDeg: 0, endDeg: 90 };
    expect(timelineItemSchema.safeParse({ ...white, mask: arc }).success).toBe(false);
  });
});

describe("a mask held still", () => {
  const S = 200;
  const key = (property: string, value: number, frame = 0) => ({ property, frame, value });
  const keys = (...list: [string, number][]) =>
    list.flatMap(([property, value]) => [
      key(property, 0),
      key(property, value, 20),
    ]) as unknown as NonNullable<GraphicsItem["keyframes"]>;
  const square = (from: number, to: number): [number, number][] => [
    [from, from],
    [to, from],
    [to, to],
    [from, to],
  ];
  // A wide bar, so every move below leaves part of it outside the window.
  const bar: GraphicsItem = {
    ...item,
    layers: [
      {
        kind: "shape",
        geometry: {
          type: "polygon",
          points: [
            [100, 400],
            [900, 400],
            [900, 600],
            [100, 600],
          ],
        },
        fill: "#ff8800",
        stroke: "#ff8800",
        strokeWidthPermille: 10,
      },
    ],
  };
  // The window: pixels 50 to 150 both ways.
  const mask = { type: "polygon" as const, points: square(250, 750) };
  const held = (it: GraphicsItem): GraphicsItem => ({ ...it, mask, maskStill: true });
  const draw = (it: OverlayItem, frame = 10) => {
    const canvas = createCanvas(S, S);
    drawGraphicsFrame(canvas.getContext("2d"), [it], S, S, "Inter", frame);
    return canvas.data();
  };
  // The unmasked picture with everything outside (or inside) pixels lo..hi removed.
  const cropped = (data: Uint8Array, lo = 50, hi = 150, invert = false) => {
    const out = Buffer.from(data);
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const inside = x >= lo && x < hi && y >= lo && y < hi;
        if (inside === invert) out.fill(0, (y * S + x) * 4, (y * S + x) * 4 + 4);
      }
    return out;
  };
  const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

  const leader: GraphicsItem = {
    ...bar,
    id: "00000000-0000-4000-8000-000000000002",
    layers: [],
    transform: { ...bar.transform, scaleXPermille: 800, rotationMilliDegrees: 20_000 },
    keyframes: keys(["positionXPermille", 300], ["positionYPermille", 200]),
  };
  const following = (upright: boolean, lead: GraphicsItem, it: GraphicsItem) =>
    leaderAttacher([lead, it])({
      ...it,
      follow: { itemId: lead.id, ...(upright ? { upright } : {}) },
    }) as GraphicsItem;
  const route = { type: "line" as const, points: [square(200, 700)[0]!, square(200, 700)[2]!] };
  const cases: [string, (it: GraphicsItem) => GraphicsItem][] = [
    ["moving", (it) => ({ ...it, keyframes: keys(["positionXPermille", 300]) })],
    [
      "scaling",
      (it) => ({
        ...it,
        transform: { ...it.transform, scaleYPermille: 3_000 },
        keyframes: keys(["scaleXPermille", 1_600]),
      }),
    ],
    ["turning", (it) => ({ ...it, keyframes: keys(["rotationMilliDegrees", 90_000]) })],
    ["following", (it) => following(false, leader, it)],
    ["following upright", (it) => following(true, leader, it)],
    [
      "on a path",
      (it) => ({
        ...it,
        path: { along: route, face: true },
        keyframes: keys(["pathPermille", 900]),
      }),
    ],
    [
      "repeated",
      (it) => ({
        ...it,
        repeat: {
          count: 3,
          step: [90, 220],
          sizes: [
            [1_000, 1_000],
            [500, 700],
          ],
        },
      }),
    ],
    [
      "drifting",
      (it) => ({
        ...it,
        drift: {
          startFrame: 0,
          endFrame: 20,
          easing: "linear",
          scalePermille: 1_500,
          xPermille: 200,
          yPermille: 100,
          pivotXPermille: 0,
          pivotYPermille: 0,
        },
      }),
    ],
    [
      "turning in 3D",
      (it) => ({
        ...it,
        keyframes: keys(["rotationYMilliDegrees", 80_000], ["rotationXMilliDegrees", 60_000]),
      }),
    ],
  ];
  for (const [name, moved] of cases)
    test(`${name}: the item moves and the window stays`, () => {
      const plain = draw(moved(bar));
      const window = cropped(plain);
      expect(window.some((b) => b !== 0)).toBe(true);
      expect(same(window, plain)).toBe(false);
      const shown = draw(moved(held(bar)));
      expect(same(cropped(shown), shown)).toBe(true);
      // Skia smooths slanted edges a little differently under a clip (27 of 255 at most).
      expect(shown.every((b, i) => Math.abs(b - window[i]!) <= 32)).toBe(true);
    });

  test("its size keys and maskInvert work about its own centre in the frame", () => {
    const moved = { ...bar, keyframes: keys(["positionXPermille", 300]) };
    const sized = {
      ...held(moved),
      keyframes: [...moved.keyframes, ...keys(["maskScalePermille", 1_000])],
    };
    const plain = draw(moved);
    expect(same(draw(sized), cropped(plain, 75, 125))).toBe(true);
    expect(same(draw({ ...sized, maskInvert: true }), cropped(plain, 75, 125, true))).toBe(true);
    // Closed: nothing shows, or everything when inverted.
    expect(draw(sized, 0).every((b) => b === 0)).toBe(true);
    expect(same(draw({ ...sized, maskInvert: true }, 0), draw(moved, 0))).toBe(true);
  });

  test("delayed copies open the shared window on their own time", () => {
    const own = { ...held(bar), keyframes: keys(["maskScalePermille", 1_000]) };
    const two = {
      ...own,
      repeat: { count: 2, step: [0, 200] as [number, number], delayFrames: 10 },
    };
    // At frame 10 the first copy's window is half open and the second's still closed.
    expect(same(draw(two), draw(own))).toBe(true);
    expect(same(draw(two, 20), draw(own, 20))).toBe(false);
  });

  test("a leader's held mask does not cut its follower", () => {
    const follower = following(false, held(leader), bar);
    expect(same(draw(follower), draw(following(false, leader, bar)))).toBe(true);
  });

  test("without it a mask travels with its item, and it does nothing without a mask", () => {
    const moved = { ...bar, keyframes: keys(["positionXPermille", 300]) };
    const travelling = draw({ ...moved, mask });
    // Halfway: the window has moved 150 permille, 30 pixels.
    const alpha = (x: number) => travelling[(100 * S + x) * 4 + 3];
    expect([79, 80, 179, 180].map(alpha)).toEqual([0, 255, 255, 0]);
    expect(same(draw({ ...moved, mask, maskStill: false }), travelling)).toBe(true);
    expect(same(draw({ ...moved, maskStill: true }), draw(moved))).toBe(true);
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
    const s = DEFAULT_STYLE_PRESET;
    const args = [s.type, s.layout, s.captionLook, s.colour.palette, drawer] as const;
    drawGraphicsFrame(canvas.getContext("2d"), [fx], 200, 100, "Inter", 25, ...args);
    drawGraphicsFrame(canvas.getContext("2d"), [fx], 200, 100, "Inter", undefined, ...args);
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
    drawGraphicsFrame(canvas.getContext("2d"), items, 160, 90, "Inter", frame);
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
    drawGraphicsFrame(ctx, [sparks], 160, 90, "Inter", 60);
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

describe("texture fills", () => {
  const noise = {
    kind: "noise" as const,
    seed: 3,
    scalePermille: 4,
    colors: ["#00ff00", "#0000ff"],
  };
  const s = DEFAULT_STYLE_PRESET;
  const style = [s.type, s.layout, s.captionLook, s.colour.palette, undefined] as const;
  function paintWith(items: GraphicsItem[], paint?: TexturePaint) {
    const canvas = createCanvas(200, 100);
    drawGraphicsFrame(canvas.getContext("2d"), items, 200, 100, "Inter", 0, ...style, paint);
    const data = canvas.data();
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

  describe("linear gradients", () => {
    const paint: TexturePaint = (ctx, texture, bounds) => {
      if (texture.kind !== "linearGradient") throw new Error("gradients only");
      return linearGradient(ctx, texture, bounds, s.colour.palette);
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
    const none = undefined;
    drawGraphicsFrame(
      canvas.getContext("2d"),
      [shapes],
      S,
      S,
      "Inter",
      0,
      none,
      none,
      none,
      none,
      none,
      none,
      group,
    );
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
    drawGraphicsFrame(ctx, [turned], 200, 100, "Inter", 0);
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
    const none = undefined;
    drawGraphicsFrame(
      canvas.getContext("2d"),
      [drawn],
      S,
      S,
      "Inter",
      0,
      none,
      none,
      none,
      none,
      none,
      none,
      group,
    );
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
