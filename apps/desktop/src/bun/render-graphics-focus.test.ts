// Focus blur: the mixing itself on small canvases, then whole graphics frames under a camera.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import {
  DEFAULT_STYLE_PRESET,
  leaderAttacher,
  NO_MOTION_BLUR,
  type FocusBlur,
  type FocusLine,
  type OverlayItem,
} from "@ummea/core";
import { type Card, openCard, resetCard } from "./gpu";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { focusPainter } from "./render-graphics-focus";
import { BLURS, framesOf, id, IDENTITY, t } from "./render-graphics-fuzz";

beforeAll(() => registerFonts(() => {}));

type Item = Extract<OverlayItem, { kind: "graphics" }>;
type Layer = Item["layers"][number];
type Camera = NonNullable<Parameters<typeof leaderAttacher>[1]>;
const [W, H] = [320, 180];
const box = (x: number, y: number, w: number, h: number) => ({
  xPermille: x,
  yPermille: y,
  widthPermille: w,
  heightPermille: h,
});
const card = (at = box(250, 200, 500, 600), color = "#ff0000"): Layer => ({
  kind: "rect",
  box: at,
  color,
});
const item = (n: number, depthPermille: number, extra: Partial<Item> = {}, turn = 0): Item => ({
  id: id(n),
  kind: "graphics",
  range: { in: t(0), out: t(12) },
  transform: { ...IDENTITY, rotationYMilliDegrees: turn },
  layers: [card()],
  depthPermille,
  ...extra,
});
const filmed = (camera: Camera, items: Item[]) =>
  items.map((i) => leaderAttacher(items, camera)(i) as OverlayItem);
const alphaAt = (px: Uint8Array | Uint8ClampedArray, x: number, y: number, width = W) =>
  px[(y * width + x) * 4 + 3]!;

describe("mixing the blurred copies", () => {
  const draw = (line: FocusLine, paint: Parameters<FocusBlur>[3], key = () => "a") => {
    const canvas = createCanvas(W, H);
    focusPainter(W, H)(key)(canvas.getContext("2d"), item(1, 0), line, paint);
    return canvas.getContext("2d").getImageData(0, 0, W, H).data;
  };
  const square: Parameters<FocusBlur>[3] = (c) => {
    c.fillStyle = "#ff0000";
    c.fillRect(60, 40, 200, 100);
  };
  // Even blurs between and on the copies, then two that vary across the square.
  const LINES: FocusLine[] = [
    [0, 0, 0.1],
    [0, 0, -0.5],
    [0, 0, 1],
    [0, 0, 2.4],
    [0, 0, 40],
    [0.012, 0, -1.2],
    [0.02, 0.015, -3],
  ];

  test("the inside of a solid card stays solid, and its soft edge keeps its colour", () => {
    for (const line of LINES) {
      const px = draw(line, square);
      for (let y = 56; y < 124; y++)
        for (let x = 76; x < 244; x++)
          if (alphaAt(px, x, y) < 252)
            throw new Error(`${line}: ${alphaAt(px, x, y)} at ${x},${y}`);
      for (let i = 0; i < px.length; i += 4)
        if (px[i + 3]! >= 32 && (px[i]! < 247 || px[i + 1]! > 0 || px[i + 2]! > 0))
          throw new Error(`${line}: ${px.slice(i, i + 4)}`);
    }
  });

  test("nothing blurred is drawn straight, and equal keys paint once", () => {
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");
    const painter = focusPainter(W, H);
    const targets: unknown[] = [];
    const paint: Parameters<FocusBlur>[3] = (c) => {
      targets.push(c);
      square(c);
    };
    const go = (key: string, line: FocusLine, n = 1) =>
      painter(() => key)(ctx, item(n, 0), line, paint);
    go("a", [0, 0, 0.001]);
    expect(targets).toEqual([ctx]);
    const seen = () => Buffer.from(canvas.data());
    ctx.clearRect(0, 0, W, H);
    go("b", [0, 0, 2]);
    const first = seen();
    ctx.clearRect(0, 0, W, H);
    go("b", [0, 0, 2]);
    go("other", [0, 0, 2], 2);
    go("b", [0, 0, 2]);
    expect(targets).toHaveLength(3);
    ctx.clearRect(0, 0, W, H);
    go("b", [0, 0, 2]);
    expect(seen().equals(first)).toBe(true);
    go("c", [0, 0, 3]);
    expect(targets).toHaveLength(4);
  });
});

// The card is Windows' software one; elsewhere there is none to test.
const PATHS = process.platform === "win32" ? ["canvas", "card"] : ["canvas"];
describe.each(PATHS)("under a camera, on the %s", (path) => {
  let on: Card | null = null;
  beforeAll(async () => {
    resetCard();
    if (path === "card") on = await openCard({ log: () => {}, adapter: "Microsoft" });
  }, 30_000);
  afterAll(async () => {
    await on?.release();
    resetCard();
  });
  const drawn = (
    shown: OverlayItem[],
    frames: number,
    width: number,
    height: number,
    blur = NO_MOTION_BLUR,
  ) => framesOf(shown, frames, width, height, blur, false, false, undefined, on);
  const still = async (camera: Camera, items: Item[], width = W, height = H) =>
    (await drawn(filmed(camera, items), 1, width, height)).frames[0]!;
  // Pixels a row takes, going right from `from`, to rise from a tenth to nine tenths solid.
  const rise = (px: Uint8Array, y: number, from: number, step = 1, width = W) => {
    const crossing = (level: number) => {
      let x = from;
      while (alphaAt(px, x, y, width) < level) x += step;
      const [before, after] = [alphaAt(px, x - step, y, width), alphaAt(px, x, y, width)];
      return Math.abs(x - from) - (after - level) / (after - before);
    };
    return crossing(229.5) - crossing(25.5);
  };
  const soft = { blurPermille: 40 };

  test("a near card in focus is sharp and a far one soft, and the other way round", async () => {
    const near = item(1, 0, { layers: [card(box(50, 200, 350, 600))] });
    const far = item(2, 1_000, { layers: [card(box(700, 200, 500, 600), "#0000ff")] });
    const rises = async (camera: Camera) => {
      const px = await still(camera, [near, far]);
      return [rise(px, 90, 0), rise(px, 90, 150)] as const;
    };
    const [nearPlain, farPlain] = await rises({});
    const [nearSharp, farSoft] = await rises({ ...soft, focusPermille: 0 });
    expect(nearSharp).toBeCloseTo(nearPlain, 1);
    expect(farSoft).toBeGreaterThan(farPlain + 4);
    const [nearSoft, farSharp] = await rises({ ...soft, focusPermille: 1_000 });
    expect(nearSoft).toBeGreaterThan(nearPlain + 4);
    expect(farSharp).toBeCloseTo(farPlain, 1);
  });

  test("a tilted card is softer towards its far edge", async () => {
    // Its left edge is nearest; the focus sits on it.
    const tilted = [item(1, 0, {}, 60_000)];
    const plain = await still({}, tilted);
    const px = await still({ blurPermille: 60, focusPermille: -380 }, tilted);
    const row = Array.from({ length: W }, (_, x) => x).filter((x) => alphaAt(px, x, 90) >= 128);
    const [left, right] = [row[0]!, row.at(-1)!];
    const softened = (from: number, step: number) =>
      rise(px, 90, from, step) - rise(plain, 90, from, step);
    expect(softened(left - 20, 1)).toBeLessThan(0.5);
    expect(softened(right + 20, -1)).toBeGreaterThan(3);
  });

  test("a frame twice the size is just as soft", async () => {
    for (const depthPermille of [400, 1_500]) {
      const items = [item(1, depthPermille)];
      const small = rise(await still(soft, items), 90, 20);
      const large = rise(await still(soft, items, 2 * W, 2 * H), 180, 40, 1, 2 * W);
      expect(Math.abs(large / 2 / small - 1)).toBeLessThan(0.1);
    }
  });

  test.if(path === "card")("a full-size export is just as soft as a 540-line draft", async () => {
    // Between two copies, and at the most there is.
    for (const depthPermille of [250, 1_500]) {
      const items = [item(1, depthPermille)];
      const draft = rise(await still(soft, items, 960, 540), 270, 60, 1, 960);
      const full = rise(await still(soft, items, 1_920, 1_080), 540, 120, 1, 1_920);
      expect(draft).toBeGreaterThan(4);
      expect(Math.abs(full / 2 / draft - 1)).toBeLessThan(0.1);
    }
  });

  test("a soft card running off the frame stays solid at its border", async () => {
    const wide = item(1, 1_000, { layers: [card(box(-1_000, -1_000, 3_000, 3_000))] });
    for (const turn of [0, 15_000]) {
      const px = await still({ blurPermille: 200 }, [
        { ...wide, transform: { ...wide.transform, rotationYMilliDegrees: turn } },
      ]);
      for (let x = 0; x < W; x++)
        expect(Math.min(alphaAt(px, x, 0), alphaAt(px, x, H - 1))).toBeGreaterThanOrEqual(252);
      for (let y = 0; y < H; y++)
        expect(Math.min(alphaAt(px, 0, y), alphaAt(px, W - 1, y))).toBeGreaterThanOrEqual(252);
    }
  });

  test("a camera that never blurs draws what one without the fields does", async () => {
    const items = [item(1, 500, {}, 30_000)];
    const plain = await still({ xPermille: 40 }, items, 64, 36);
    const unused: Camera = {
      xPermille: 40,
      focusPermille: 700,
      keyframes: [
        { property: "focusPermille", frame: 0, value: 0 },
        { property: "blurPermille", frame: 0, value: 0 },
      ],
    };
    expect(Buffer.compare(await still(unused, items, 64, 36), plain)).toBe(0);
  });

  test("a still blurred scene is drawn once", async () => {
    const items = [item(1, 0, {}, 40_000), item(2, 900)];
    for (const [, blur] of BLURS.slice(0, 2)) {
      const { frames, stats } = await drawn(filmed(soft, items), 12, 64, 36, blur);
      expect(stats.draws).toBe(1);
      expect(frames.every((f) => Buffer.compare(f, frames[0]!) === 0)).toBe(true);
    }
  });

  // The reference path is the canvas's own.
  describe.if(path === "canvas")("moving the focus with motion blur on", () => {
    const blur = { ...BLURS[1]![1], samples: 4 };
    const pull = [
      { property: "focusPermille" as const, frame: 1, value: 0, easing: "linear" },
      { property: "focusPermille" as const, frame: 7, value: 1_200 },
    ];
    const upright: Item = {
      ...item(3, 0, { layers: [card(box(450, 450, 100, 100), "#ffff00")] }),
      follow: { itemId: id(2), upright: true },
    };
    delete upright.depthPermille;
    const items = [item(1, 0, {}, 40_000), item(2, 1_200), upright];
    const both: Camera = {
      ...soft,
      keyframes: [
        ...pull,
        { property: "xPermille", frame: 1, value: -100, easing: "linear" },
        { property: "xPermille", frame: 7, value: 100 },
      ],
    };
    for (const [name, camera] of [
      ["the focus alone", { ...soft, keyframes: pull }],
      ["the focus and the camera", both],
    ] as const)
      test(`${name}: fast frames equal reference ones, also when started part-way`, async () => {
        const shown = filmed(camera, items);
        const whole = (await framesOf(shown, 9, 64, 36, blur, true)).frames;
        const fast = await framesOf(shown, 9, 64, 36, blur, false, true);
        fast.frames.forEach((f, n) => expect(Buffer.compare(f, whole[n]!)).toBe(0));
        const seen = whole.slice(1, 8).map((f) => Buffer.from(f).toString("base64"));
        expect(new Set(seen).size).toBe(seen.length);
        // Focus is held through the shutter, so a change of it alone needs no samples.
        if (camera !== both) expect(fast.stats.draws).toBe(seen.length);
        const source = graphicsFrames({
          items: shown,
          startFrame: 4,
          endFrame: 6,
          width: 64,
          height: 36,
          blur,
          style: DEFAULT_STYLE_PRESET,
        });
        let n = 4;
        for await (const px of source.frames) expect(Buffer.compare(px, whole[n++]!)).toBe(0);
        expect(n).toBe(6);
      });
  });
});
