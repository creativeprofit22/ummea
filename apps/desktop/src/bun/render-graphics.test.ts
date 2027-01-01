// The fast graphics path (blur region, bottom snapshot) against the plain reference path: frames
// must be byte-equal on seeded fixtures of keyframed items, captions, Lottie, shadows and masks.
// The 480x270 size lives in render-graphics-large.test.ts.
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Canvas, createCanvas, DOMMatrix, type SKRSContext2D } from "@napi-rs/canvas";
import {
  DEFAULT_STYLE_PRESET,
  deviceLayers,
  drawGraphicsFrame,
  applyCommands,
  isGradient,
  leaderAttacher,
  lookPreset,
  motionPatternCommands,
  NO_MOTION_BLUR,
  projectSchema,
  projectStyle,
  textureTile,
  type OverlayItem,
  type TexturePaint,
} from "@ummea/core";

type GraphicsLayer = Extract<OverlayItem, { kind: "graphics" }>["layers"][number];
type TextTexture = Extract<GraphicsLayer, { kind: "text" }>["texture"];
import before from "../../../../packages/core/src/style-preset.fixtures.json";
import { registerFonts } from "./render-fonts";
import { blurSummer, type BlurSample, graphicsFrames } from "./render-graphics";
import { itemKey, withHeldAt } from "./render-graphics-items";
import {
  AUTO_BLUR,
  BLURS,
  IDENTITY,
  SIZES,
  emberSweep,
  fastEqualsReference,
  fixture,
  framesOf,
  GROWN_CASES,
  id,
  t,
} from "./render-graphics-fuzz";

beforeAll(() => registerFonts(() => {}));

const size = SIZES[0]!;
for (const [name, blur] of BLURS)
  test(`fast frames equal reference frames at ${size.width}x${size.height}, ${name}`, () =>
    fastEqualsReference(size, blur));
test(`fast frames equal reference frames at ${size.width}x${size.height}, blur off by default`, () =>
  fastEqualsReference(size, BLURS[1]![1], false));

test(
  `fast frames equal reference frames at ${size.width}x${size.height}, automatic blur`,
  () => fastEqualsReference({ ...size, seeds: [1] }, AUTO_BLUR),
  30_000,
);

describe("automatic blur", () => {
  type Item = Extract<OverlayItem, { kind: "graphics" }>;
  const EIGHT = BLURS[1]![1];
  // Thousandths of the width a frame, evenly.
  const sliding = (n: number, by: number, layer: object, from = 0): Item => ({
    id: id(n),
    kind: "graphics",
    range: { in: t(0), out: t(8) },
    transform: IDENTITY,
    layers: [layer as GraphicsLayer],
    keyframes: [
      { property: "positionXPermille", frame: 0, value: from, easing: "linear" },
      { property: "positionXPermille", frame: 8, value: from + 8 * by },
    ],
  });
  const letter = (yPermille: number, fontSizePermille: number) => ({
    kind: "text",
    box: { xPermille: 100, yPermille, widthPermille: 200, heightPermille: 100 },
    text: "l",
    color: "#ffffff",
    fontSizePermille,
  });
  const frameOf = async (
    items: OverlayItem[],
    blur: typeof EIGHT,
    [width, height]: readonly [number, number],
    reference = false,
  ) => {
    const source = graphicsFrames({
      items,
      startFrame: 3,
      endFrame: 4,
      width,
      height,
      blur,
      style: DEFAULT_STYLE_PRESET,
      lottie: { [id(9)]: join(import.meta.dir, "fixtures/lottie-square.json") },
      fps: 30,
      reference,
    });
    const [px] = await Array.fromAsync(source.frames, (one) => one.slice());
    return { px: px!, draws: source.draws() };
  };

  // Pixels between the middles of neighbouring copies along the row that is most drawn on. Two are apart where
  // it falls by half between them; letters sit on quarter pixels, so an even streak ripples by less.
  const copyGaps = (px: Uint8Array, width: number, height: number) => {
    const rowAt = (y: number) =>
      Array.from({ length: width }, (_, x) => px[(y * width + x) * 4 + 3]!);
    const total = (row: number[]) => row.reduce((a, b) => a + b, 0);
    let row = rowAt(0);
    for (let y = 1; y < height; y++) if (total(rowAt(y)) > total(row)) row = rowAt(y);
    const dip = Math.max(...row) / 2;
    const middles: number[] = [];
    let [low, high, top] = [0, 0, -1];
    row.forEach((v, x) => {
      if (top < 0) {
        low = Math.min(low, v);
        if (v > low + dip) [high, top] = [v, x];
      } else if (v > high) [high, top] = [v, x];
      else if (v < high - dip) {
        middles.push(top);
        [low, top] = [v, -1];
      }
    });
    return middles.slice(1).map((x, n) => x - middles[n]!);
  };

  test("a thin fast letter shows no separate copies, where 8 leave them pixels apart", async () => {
    // 100 pixels while the shutter is open, at full height.
    const size = [1_000, 1_080] as const;
    const fast = [sliding(1, 200, letter(450, 20), -200)];
    const gaps = async (blur: typeof EIGHT) =>
      copyGaps((await frameOf(fast, blur, size)).px, ...size);
    const apart = await gaps(EIGHT);
    expect(apart.length).toBeGreaterThanOrEqual(6);
    for (const gap of apart) expect(gap).toBeGreaterThan(10);
    expect(Math.max(0, ...(await gaps(AUTO_BLUR)))).toBeLessThanOrEqual(2);
  });

  test("a slow move is as with 8, drawn no more often", async () => {
    const size = [320, 180] as const;
    const slow = [sliding(1, 4, letter(400, 200))];
    const [mine, eight] = [await frameOf(slow, AUTO_BLUR, size), await frameOf(slow, EIGHT, size)];
    expect(Buffer.compare(mine.px, eight.px)).toBe(0);
    expect(mine.draws).toBe(eight.draws);
    expect(mine.draws).toBeLessThanOrEqual(8);
  });

  test("a slow item beside a fast one keeps its own moments", async () => {
    const size = [320, 180] as const;
    const slow = sliding(1, 4, letter(100, 200));
    const fast = sliding(2, 200, letter(700, 200), -200);
    const upper = (px: Uint8Array) => px.subarray(0, 320 * 90 * 4);
    const alone = await frameOf([slow], EIGHT, size);
    for (const reference of [false, true]) {
      const both = await frameOf([slow, fast], AUTO_BLUR, size, reference);
      expect(both.draws).toBeGreaterThan(8);
      expect(Buffer.compare(upper(both.px), upper(alone.px))).toBe(0);
    }
  });

  test("a set number is every item's, however fast", async () => {
    const size = [320, 180] as const;
    const fast = [sliding(1, 200, letter(400, 200), -200)];
    expect((await frameOf(fast, EIGHT, size)).draws).toBe(8);
    expect((await frameOf(fast, AUTO_BLUR, size)).draws).toBeGreaterThan(8);
  });

  test("a tilted Lottie beside a fast item: as alone, and fast frames equal reference frames", async () => {
    const size = [160, 90] as const;
    const box = { xPermille: 300, yPermille: 50, widthPermille: 300, heightPermille: 350 };
    const lottie = { kind: "lottie", assetId: id(9), box, loop: true };
    const tilted = {
      ...sliding(1, 0, lottie),
      transform: { ...IDENTITY, rotationYMilliDegrees: 30_000 },
    };
    const fast = sliding(2, 200, letter(750, 150), -200);
    const [both, reference, alone] = [
      await frameOf([tilted, fast], AUTO_BLUR, size),
      await frameOf([tilted, fast], AUTO_BLUR, size, true),
      await frameOf([tilted], EIGHT, size),
    ];
    expect(Buffer.compare(both.px, reference.px)).toBe(0);
    const upper = (px: Uint8Array) => px.subarray(0, 160 * 45 * 4);
    expect(upper(alone.px).some((v) => v !== 0)).toBe(true);
    expect(Buffer.compare(upper(both.px), upper(alone.px))).toBe(0);
  });
});

test("frames with nothing shown are transparent, and an aborted render stops", async () => {
  const items = fixture(3, 8, 1).map((i) => ({ ...i, range: { in: t(4), out: t(6) } }));
  const { frames } = await framesOf(items, 8, 16, 9, NO_MOTION_BLUR, false);
  expect(frames).toHaveLength(8);
  for (const f of [0, 3, 6, 7]) expect(frames[f]!.every((b) => b === 0)).toBe(true);
  const abort = new AbortController();
  abort.abort();
  const source = graphicsFrames({
    items,
    endFrame: 8,
    width: 16,
    height: 9,
    signal: abort.signal,
    blur: NO_MOTION_BLUR,
    style: DEFAULT_STYLE_PRESET,
  });
  let count = 0;
  for await (const _ of source.frames) count++;
  expect(count).toBe(0);
});

test("a graphics item with motionBlur false draws as if blur were off", async () => {
  const slide = (motionBlur?: boolean): OverlayItem => ({
    id: "00000000-0000-4000-8000-000000000001",
    kind: "graphics",
    range: { in: t(0), out: t(6) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1000,
      scaleYPermille: 1000,
      rotationMilliDegrees: 0,
      opacityPermille: 1000,
    },
    layers: [
      {
        kind: "rect",
        box: { xPermille: 0, yPermille: 0, widthPermille: 500, heightPermille: 1000 },
        color: "#ff5a36",
      },
    ],
    keyframes: [
      { property: "positionXPermille", frame: 0, value: -500, easing: "linear" },
      { property: "positionXPermille", frame: 6, value: 500 },
    ],
    ...(motionBlur === undefined ? {} : { motionBlur }),
  });
  const blur = BLURS[1]![1];
  const plain = await framesOf([slide()], 6, 64, 36, NO_MOTION_BLUR, false);
  const sharp = await framesOf([slide(false)], 6, 64, 36, blur, false);
  const blurred = await framesOf([slide()], 6, 64, 36, blur, false);
  for (let f = 0; f < 6; f++) expect(Buffer.compare(sharp.frames[f]!, plain.frames[f]!)).toBe(0);
  expect(blurred.frames.some((px, f) => Buffer.compare(px, plain.frames[f]!) !== 0)).toBe(true);
});

describe("counting numbers", () => {
  const counting = (
    keyframes: Extract<OverlayItem, { kind: "graphics" }>["keyframes"],
    extra: object = {},
  ): OverlayItem => ({
    id: "00000000-0000-4000-8000-000000000003",
    kind: "graphics",
    range: { in: t(0), out: t(16) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1000,
      scaleYPermille: 1000,
      rotationMilliDegrees: 0,
      opacityPermille: 1000,
    },
    layers: [
      {
        kind: "text",
        box: { xPermille: 100, yPermille: 200, widthPermille: 800, heightPermille: 600 },
        text: "{count}",
        color: "#ffffff",
        fontSizePermille: 500,
        count: { from: 0, to: 5 },
        ...extra,
      },
    ],
    keyframes,
  });
  const roll = [
    { property: "countPermille" as const, frame: 0, value: 0, easing: "linear" },
    { property: "countPermille" as const, frame: 10, value: 1_000 },
  ];
  const blur = BLURS[1]![1];

  test("each new number is a new frame and a held one is reused", async () => {
    const source = graphicsFrames({
      items: [counting(roll)],
      endFrame: 16,
      width: 64,
      height: 36,
      blur: NO_MOTION_BLUR,
      style: DEFAULT_STYLE_PRESET,
    });
    const frames: Uint8Array[] = [];
    for await (const px of source.frames) frames.push(px.slice());
    expect(source.draws()).toBe(6); // 0 to 5
    expect(new Set(frames.map((f) => Buffer.from(f).toString("base64"))).size).toBe(6);
    expect(Buffer.compare(frames[10]!, frames[15]!)).toBe(0);
  });

  test("export blur never mixes two numbers", async () => {
    const plain = await framesOf([counting(roll)], 16, 64, 36, NO_MOTION_BLUR, false);
    const blurred = await framesOf([counting(roll)], 16, 64, 36, blur, false);
    plain.frames.forEach((f, n) => expect(Buffer.compare(blurred.frames[n]!, f)).toBe(0));
  });

  test("moving, shadowed and counting on blur: fast frames equal reference frames", async () => {
    const slide = [
      { property: "positionXPermille" as const, frame: 2, value: -200, easing: "linear" },
      { property: "positionXPermille" as const, frame: 12, value: 100 },
      ...roll,
    ];
    const shadow = {
      color: "#00000080",
      blurPermille: 20,
      offsetXPermille: 0,
      offsetYPermille: 30,
    };
    for (const extra of [{}, { shadow }]) {
      const items = [counting(slide, extra)];
      const fast = await framesOf(items, 16, 64, 36, blur, false);
      const reference = await framesOf(items, 16, 64, 36, blur, true);
      fast.frames.forEach((f, n) => expect(Buffer.compare(f, reference.frames[n]!)).toBe(0));
    }
  });
});

test("captions follow blurByDefault false: blur on draws them as if blur were off", async () => {
  const caption: OverlayItem = {
    id: "00000000-0000-4000-8000-000000000002",
    kind: "caption",
    range: { in: t(0), out: t(6) },
    text: "one two three",
    words: ["one", "two", "three"].map((text, w) => ({
      text,
      startFrame: w * 2,
      endFrame: w * 2 + 2,
      ...(w === 1 ? { lift: true as const } : {}),
    })),
    keyframes: [
      { property: "positionXPermille", frame: 0, value: -300, easing: "linear" },
      { property: "positionXPermille", frame: 6, value: 300 },
    ],
  };
  const blur = BLURS[1]![1];
  const plain = await framesOf([caption], 6, 64, 36, NO_MOTION_BLUR, false);
  const sharp = await framesOf([caption], 6, 64, 36, blur, false, false, false);
  const blurred = await framesOf([caption], 6, 64, 36, blur, false);
  for (let f = 0; f < 6; f++) expect(Buffer.compare(sharp.frames[f]!, plain.frames[f]!)).toBe(0);
  expect(blurred.frames.some((px, f) => Buffer.compare(px, plain.frames[f]!) !== 0)).toBe(true);
});

test("particles: seeking to frame 90 equals playing there, repeats match, a new seed differs", async () => {
  const run = async (items: OverlayItem[], startFrame: number, endFrame: number) => {
    const source = graphicsFrames({
      items,
      startFrame,
      endFrame,
      width: 96,
      height: 54,
      blur: NO_MOTION_BLUR,
      style: DEFAULT_STYLE_PRESET,
    });
    const out: Uint8Array[] = [];
    for await (const px of source.frames) out.push(px.slice());
    return out;
  };
  const sweep = emberSweep(120);
  const played = await run(sweep, 0, 91);
  const [seeked] = await run(sweep, 90, 91);
  expect(Buffer.compare(seeked!, played[90]!)).toBe(0);
  expect(Buffer.compare(played[89]!, played[90]!)).not.toBe(0);
  const [again] = await run(sweep, 90, 91);
  expect(Buffer.compare(again!, seeked!)).toBe(0);
  const [reseeded] = await run(emberSweep(120, 5), 90, 91);
  expect(Buffer.compare(reseeded!, seeked!)).not.toBe(0);
});

describe("texture fills", () => {
  const W = 200;
  const H = 100;
  const card = (layers: GraphicsLayer[]): OverlayItem => ({
    id: "00000000-0000-4000-8000-000000000002",
    kind: "graphics",
    range: { in: t(0), out: t(1) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1000,
      scaleYPermille: 1000,
      rotationMilliDegrees: 0,
      opacityPermille: 1000,
    },
    layers,
  });
  const full = { xPermille: 0, yPermille: 0, widthPermille: 1000, heightPermille: 1000 };
  const still = async (layers: GraphicsLayer[]) => {
    const source = graphicsFrames({
      items: [card(layers)],
      endFrame: 1,
      width: W,
      height: H,
      blur: NO_MOTION_BLUR,
      style: DEFAULT_STYLE_PRESET,
    });
    for await (const px of source.frames) return px.slice();
    throw new Error("no frame");
  };
  const alpha = (px: Uint8Array, x: number, y: number) => px[(y * W + x) * 4 + 3]!;

  // A picture that never repeats: two ramps plus blocks of different sizes.
  const picture = (width: number, height: number) => {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    const across = ctx.createLinearGradient(0, 0, width, 0);
    across.addColorStop(0, "#000000");
    across.addColorStop(1, "#ff0000");
    ctx.fillStyle = across;
    ctx.fillRect(0, 0, width, height);
    const down = ctx.createLinearGradient(0, 0, 0, height);
    down.addColorStop(0, "#000000");
    down.addColorStop(1, "#00ff00");
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = down;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#0000ff";
    for (const [x, y, side] of [
      [0.02, 0.1, 0.2],
      [0.1, 0.55, 0.35],
      [0.45, 0.2, 0.15],
      [0.7, 0.6, 0.25],
    ])
      ctx.fillRect(x! * width, y! * height, side! * height, side! * height);
    return canvas.encodeSync("png");
  };

  // The 640x360 draft against the 1920x1080 export averaged down to the draft's size.
  const draftAgainstExport = async (texture: TextTexture, png?: Uint8Array) => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-texture-"));
    try {
      const path = join(dir, "picture.png");
      if (png) writeFileSync(path, png);
      const item = card([
        {
          kind: "rect",
          box: full,
          color: "#000000",
          texture,
        },
      ]);
      const render = async (width: number, height: number) => {
        const source = graphicsFrames({
          items: [item],
          endFrame: 1,
          width,
          height,
          blur: NO_MOTION_BLUR,
          style: DEFAULT_STYLE_PRESET,
          textures: png ? { picture: path } : {},
        });
        for await (const px of source.frames) return px.slice();
        throw new Error("no frame");
      };
      const small = await render(640, 360);
      const large = await render(1920, 1080);
      let sum = 0;
      let far = 0;
      for (let y = 0; y < 360; y++)
        for (let x = 0; x < 640; x++)
          for (let c = 0; c < 4; c++) {
            let block = 0;
            for (let dy = 0; dy < 3; dy++)
              for (let dx = 0; dx < 3; dx++)
                block += large[((y * 3 + dy) * 1920 + x * 3 + dx) * 4 + c]!;
            const diff = Math.abs(small[(y * 640 + x) * 4 + c]! - block / 9);
            sum += diff;
            if (diff > 24) far++;
          }
      const values = 640 * 360 * 4;
      return { mean: sum / values, far: far / values };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  for (const [name, width, height] of [
    ["a full-frame image", 1920, 1080],
    ["an image wider than the tile cap at 1080p", 4800, 600],
  ] as const)
    test(`${name} sits the same in a 640 draft and a 1080p export`, async () => {
      const { mean, far } = await draftAgainstExport(
        { kind: "image", assetId: "picture", scalePermille: 1000 },
        picture(width, height),
      );
      expect(mean).toBeLessThan(2);
      expect(far).toBeLessThan(0.01);
    });

  for (const [name, width, height] of [
    ["wide", 1920, 1080],
    ["tall", 700, 1600],
    ["small", 200, 200],
  ] as const)
    test(`a ${name} cover image sits the same in a 640 draft and a 1080p export`, async () => {
      const { mean, far } = await draftAgainstExport(
        { kind: "image", assetId: "picture", fit: "cover" },
        picture(width, height),
      );
      expect(mean).toBeLessThan(2);
      expect(far).toBeLessThan(0.01);
    });

  // Renders frames with a picture on disk as asset "picture".
  const withPicture = async (
    png: Uint8Array,
    items: OverlayItem[],
    { frames = 1, blur = NO_MOTION_BLUR, reference = false } = {},
  ) => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-cover-"));
    try {
      const path = join(dir, "picture.png");
      writeFileSync(path, png);
      const source = graphicsFrames({
        items,
        endFrame: frames,
        width: W,
        height: H,
        blur,
        style: DEFAULT_STYLE_PRESET,
        textures: { picture: path },
        reference,
      });
      const out: Uint8Array[] = [];
      for await (const px of source.frames) out.push(px.slice());
      return out;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  // Vertical bands of equal width.
  const bands = (width: number, height: number, colours: string[]) => {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    colours.forEach((colour, i) => {
      ctx.fillStyle = colour;
      ctx.fillRect((i * width) / colours.length, 0, width / colours.length, height);
    });
    return canvas.encodeSync("png");
  };
  const cover: TextTexture = { kind: "image", assetId: "picture", fit: "cover" };
  const circle = (texture: TextTexture): GraphicsLayer => ({
    kind: "shape",
    geometry: { type: "ellipse", centre: [500, 500], rx: 400, ry: 400 },
    stroke: "#ffffff00",
    strokeWidthPermille: 1,
    texture,
  });
  const rgb = (px: Uint8Array, x: number, y: number) => [
    ...px.subarray((y * W + x) * 4, (y * W + x) * 4 + 3),
  ];

  test("a circle with a cover image shows the picture's middle once, clear outside", async () => {
    // Four square bands: only the middle two reach an 80 px circle, half of each.
    const png = bands(400, 200, ["#ff0000", "#00ff00", "#0000ff", "#ffff00"]);
    const [px] = await withPicture(png, [card([circle(cover)])]);
    for (const x of [63, 80, 97]) expect(rgb(px!, x, 50)).toEqual([0, 255, 0]);
    for (const x of [103, 120, 137]) expect(rgb(px!, x, 50)).toEqual([0, 0, 255]);
    for (const [x, y] of [
      [58, 50],
      [142, 50],
      [65, 15],
      [100, 8],
    ] as const)
      expect(alpha(px!, x, y)).toBe(0);
  });

  test("a cover image's far edge doesn't bleed into the near one, enlarged or halved", async () => {
    for (const side of [10, 100, 1000]) {
      const png = bands(side * 2, side, ["#000000", "#ffffff"]);
      const [px] = await withPicture(png, [
        card([{ kind: "rect", box: full, color: "#ff0000", texture: cover }]),
      ]);
      for (const y of [0, 50, 99]) {
        expect(rgb(px!, 0, y)).toEqual([0, 0, 0]);
        expect(rgb(px!, W - 1, y)).toEqual([255, 255, 255]);
      }
    }
  });

  test("a tiled image fill still repeats at its set scale", async () => {
    const png = bands(40, 40, ["#ff0000", "#0000ff"]);
    const [px] = await withPicture(png, [
      card([circle({ kind: "image", assetId: "picture", scalePermille: 200 })]),
    ]);
    // 20 px tiles from the circle's left edge at 60.
    for (const x of [85, 105, 125]) expect(rgb(px!, x, 50)).toEqual([255, 0, 0]);
    for (const x of [75, 95, 115]) expect(rgb(px!, x, 50)).toEqual([0, 0, 255]);
  });

  test("cover images on a blurred, scaling move: fast frames equal reference frames", async () => {
    const shadow = {
      color: "#00000080",
      blurPermille: 40,
      offsetXPermille: 20,
      offsetYPermille: 30,
    };
    const box = { xPermille: 50, yPermille: 100, widthPermille: 300, heightPermille: 500 };
    const png = picture(640, 480);
    for (const cast of [{ shadow }, {}]) {
      const layers = [
        { kind: "rect", box, color: "#ffffff", texture: { ...cover, angleDeg: 15 }, ...cast },
        { ...circle(cover), ...cast },
      ] as GraphicsLayer[];
      const items: OverlayItem[] = [
        {
          ...card(layers),
          range: { in: t(0), out: t(6) },
          keyframes: [
            { property: "scaleXPermille", frame: 0, value: 400, easing: "linear" },
            { property: "scaleXPermille", frame: 3, value: 1_400 },
            { property: "scaleYPermille", frame: 0, value: 400, easing: "linear" },
            { property: "scaleYPermille", frame: 3, value: 1_400 },
          ],
        },
      ];
      const run = (reference: boolean) =>
        withPicture(png, items, { frames: 3, blur: BLURS[1]![1], reference });
      const [fast, plain] = [await run(false), await run(true)];
      fast.forEach((px, f) => expect(Buffer.compare(px, plain[f]!)).toBe(0));
    }
  });

  // Each is past the 1024 px tile cap at 1080p. Noise keeps a looser mean: its grain is per pixel.
  for (const [texture, meanMax, farMax] of [
    [{ kind: "noise", seed: 3, scalePermille: 20, colors: ["#000000", "#ffffff"] }, 12, 0.15],
    [{ kind: "halftone", scalePermille: 1000, colors: ["#ff0000", "#0000ff"] }, 2, 0.01],
    [{ kind: "stripes", scalePermille: 1000, colors: ["#ff0000", "#0000ff"] }, 2, 0.01],
    [{ kind: "linearGradient", angleDeg: 30, colors: ["#ff0000", "#0000ff40"] }, 2, 0.01],
  ] as const)
    test(`a large ${texture.kind} fill sits the same in a 640 draft and a 1080p export`, async () => {
      const { mean, far } = await draftAgainstExport(texture as unknown as TextTexture);
      expect(mean).toBeLessThan(meanMax);
      expect(far).toBeLessThan(farMax);
    });

  test("halftone dots sit one spacing apart from the layer box origin", async () => {
    const px = await still([
      {
        kind: "rect",
        box: full,
        color: "#000000",
        texture: { kind: "halftone", scalePermille: 200, dotPermille: 500, colors: ["#ff0000"] },
      },
    ]);
    for (const [x, y] of [
      [10, 10],
      [30, 10],
      [50, 30],
      [190, 90],
    ])
      expect(alpha(px, x!, y!)).toBe(255);
    for (const [x, y] of [
      [0, 0],
      [20, 20],
      [40, 0],
      [10, 20],
    ])
      expect(alpha(px, x!, y!)).toBe(0);
  });

  test("a noise fill renders the same bytes every run", async () => {
    const layers: GraphicsLayer[] = [
      {
        kind: "rect",
        box: full,
        color: "#000000",
        texture: { kind: "noise", seed: 11, scalePermille: 20, colors: ["#101010", "#f0e0d0"] },
      },
    ];
    const a = await still(layers);
    expect(Buffer.compare(a, await still(layers))).toBe(0);
    expect(new Set(a.filter((_, i) => i % 4 === 0)).size).toBeGreaterThan(20);
  });

  test("textured text covers exactly the pixels solid text does", async () => {
    const text = (texture?: TextTexture) =>
      still([
        {
          kind: "text",
          box: { xPermille: 50, yPermille: 100, widthPermille: 900, heightPermille: 800 },
          text: "GRAIN",
          // Skia tunes glyph edges to a solid colour's brightness; mid grey is its neutral, as a pattern gets.
          color: "#808080",
          fontSizePermille: 500,
          weight: 900,
          ...(texture ? { texture } : {}),
        },
      ]);
    const solid = await text();
    const grainy = await text({
      kind: "noise",
      seed: 4,
      scalePermille: 10,
      colors: ["#202020", "#f0f0f0"],
    });
    const alphas = (px: Uint8Array) => px.filter((_, i) => i % 4 === 3);
    expect(alphas(solid).some((a) => a > 0)).toBe(true);
    expect(Buffer.compare(alphas(grainy), alphas(solid))).toBe(0);
    expect(Buffer.compare(grainy, solid)).not.toBe(0);
  });

  // RENDER-8: shadowed pattern fills are clipped to bound Skia's layers, and the blur's coverage
  // pass draws textures flat; neither may change a byte.
  test("tilted, shadowed, textured cards on a camera move: clip and coverage change no bytes", async () => {
    const cards: OverlayItem[] = [0, 1, 2].map((n) => ({
      ...card([
        {
          kind: "rect",
          box: { xPermille: 50 + n * 320, yPermille: 150, widthPermille: 250, heightPermille: 600 },
          color: "#ccc5b2",
          rotationMilliDegrees: (n - 1) * 7_000,
          texture: [
            { kind: "halftone", scalePermille: 60, dotPermille: 450, colors: ["#1e4e4b"] },
            { kind: "stripes", scalePermille: 80, angleDeg: 30, colors: ["#7e528c", "#3c2470"] },
            { kind: "noise", seed: 3, scalePermille: 20, colors: ["#ffffff30", "#101418cc"] },
          ][n] as TextTexture,
          shadow: {
            color: "#00000080",
            blurPermille: 40,
            offsetXPermille: 20,
            offsetYPermille: 30,
          },
        },
        {
          kind: "text",
          box: { xPermille: 50 + n * 320, yPermille: 300, widthPermille: 250, heightPermille: 300 },
          text: "POW",
          color: "#ffffff",
          fontSizePermille: 250,
          weight: 900,
          texture: {
            kind: "stripes",
            scalePermille: 30,
            angleDeg: n * 40,
            colors: ["#202020", "#f0f0f0"],
          },
          shadow: { color: "#000000c0", blurPermille: 0, offsetXPermille: 20, offsetYPermille: 20 },
        },
      ]),
      id: `00000000-0000-4000-8000-00000000001${n}`,
      range: { in: t(0), out: t(6) },
      keyframes: [
        { property: "scaleXPermille", frame: 0, value: 1_100, easing: "easeOut" },
        { property: "scaleXPermille", frame: 5, value: 1_000 },
        { property: "positionXPermille", frame: 0, value: -80, easing: "linear" },
        { property: "positionXPermille", frame: 5, value: 60 },
      ],
    }));
    const tiles = new Map<string, { canvas: Canvas; scaleX: number; scaleY: number }>();
    const tileFor = (texture: Parameters<TexturePaint>[1]) => {
      if (texture.kind === "image" || isGradient(texture)) throw new Error("only tiles here");
      const key = JSON.stringify(texture);
      const cached = tiles.get(key);
      if (cached) return cached;
      const tile = textureTile(texture, H, DEFAULT_STYLE_PRESET.colour.palette);
      const canvas = createCanvas(tile.width, tile.height);
      const data = canvas.getContext("2d").createImageData(tile.width, tile.height);
      data.data.set(tile.data);
      canvas.getContext("2d").putImageData(data, 0, 0);
      const made = { canvas, scaleX: tile.scaleX, scaleY: tile.scaleY };
      tiles.set(key, made);
      return made;
    };
    const paint: TexturePaint = (c, texture, origin) => {
      const { canvas, scaleX, scaleY } = tileFor(texture);
      const pattern = (c as SKRSContext2D).createPattern(canvas, "repeat");
      if (!pattern) throw new Error("pattern failed");
      const matrix = new DOMMatrix().translate(origin.x, origin.y).rotate(texture.angleDeg ?? 0);
      pattern.setTransform(matrix.scale(scaleX, scaleY));
      return pattern;
    };
    // Without getTransform draw.ts skips the clip: the unclipped draw is the old output.
    const drawn = (clipped: boolean, items: readonly OverlayItem[] = cards) => {
      const ctx = createCanvas(W, H).getContext("2d");
      if (!clipped) Object.defineProperty(ctx, "getTransform", { value: undefined });
      return [0, 3].map((frame) => {
        drawGraphicsFrame(ctx, items, W, H, { frame, paint });
        return Buffer.from(ctx.getImageData(0, 0, W, H).data);
      });
    };
    const unclipped = drawn(false);
    drawn(true).forEach((px, f) => expect(Buffer.compare(px, unclipped[f]!)).toBe(0));
    const blur = BLURS[1]![1];
    const fast = await framesOf(cards, 2, W, H, blur, false);
    const reference = await framesOf(cards, 2, W, H, blur, true);
    fast.frames.forEach((px, f) => expect(Buffer.compare(px, reference.frames[f]!)).toBe(0));
    // The renderer reuses one pattern per texture; `paint` above makes a fresh one per fill.
    const [first] = cards as [Extract<OverlayItem, { kind: "graphics" }>];
    const shared = (cards as (typeof first)[]).map((c) => ({
      ...c,
      layers: [{ ...c.layers[0]!, texture: (first.layers[0] as { texture: TextTexture }).texture }],
    })) as OverlayItem[];
    const reused = await framesOf(shared, 4, W, H, NO_MOTION_BLUR, false);
    drawn(true, shared).forEach((px, f) =>
      expect(Buffer.compare(reused.frames[f * 3]!, px)).toBe(0),
    );
  });

  test("gradient fills on a blurred move: fast frames equal reference frames", async () => {
    const shadow = {
      color: "#00000080",
      blurPermille: 40,
      offsetXPermille: 20,
      offsetYPermille: 30,
    };
    const fade: TextTexture = {
      kind: "linearGradient",
      angleDeg: 20,
      colors: ["#00000000", "#ff5a36"],
    };
    // Shadowed movers average the whole frame; unshadowed ones use the coverage pass.
    for (const cast of [{ shadow }, {}]) {
      const items: OverlayItem[] = [
        {
          ...card([
            {
              kind: "rect",
              box: { xPermille: 100, yPermille: 150, widthPermille: 400, heightPermille: 500 },
              color: "#ffffff",
              rotationMilliDegrees: 7_000,
              texture: fade,
              ...cast,
            },
            {
              kind: "text",
              box: { xPermille: 500, yPermille: 300, widthPermille: 400, heightPermille: 400 },
              text: "POW",
              color: "#ffffff",
              fontSizePermille: 300,
              weight: 900,
              texture: { kind: "linearGradient", colors: ["#202020", "#f0f0f0", "#36c5ff"] },
              ...cast,
            },
            {
              kind: "shape",
              geometry: { type: "ellipse", centre: [700, 750], rx: 150, ry: 150 },
              stroke: "#ffffff00",
              strokeWidthPermille: 1,
              texture: fade,
              ...cast,
            },
          ]),
          range: { in: t(0), out: t(6) },
          keyframes: [
            { property: "positionXPermille", frame: 0, value: -80, easing: "linear" },
            { property: "positionXPermille", frame: 5, value: 60 },
          ],
        },
      ];
      const blur = BLURS[1]![1];
      const fast = await framesOf(items, 3, W, H, blur, false);
      const reference = await framesOf(items, 3, W, H, blur, true);
      fast.frames.forEach((px, f) => expect(Buffer.compare(px, reference.frames[f]!)).toBe(0));
    }
  });

  describe("gradient flow", () => {
    const flow = [
      { property: "flowPermille" as const, frame: 0, value: 0, easing: "linear" },
      { property: "flowPermille" as const, frame: 8, value: 1_000 },
    ];
    const cloud: TextTexture = { kind: "radialGradient", colors: ["#ff5a36", "#36c5ff80"] };
    const sky = (extra: object = {}, texture = cloud): OverlayItem => ({
      ...card([
        {
          kind: "rect",
          box: { xPermille: 100, yPermille: 150, widthPermille: 500, heightPermille: 600 },
          color: "#ffffff",
          texture,
        },
        {
          kind: "text",
          box: { xPermille: 400, yPermille: 300, widthPermille: 500, heightPermille: 400 },
          text: "POW",
          color: "#ffffff",
          fontSizePermille: 300,
          weight: 900,
          texture: { kind: "linearGradient", colors: ["#202020", "#f0f0f0", "#36c5ff"] },
        },
      ]),
      range: { in: t(0), out: t(12) },
      keyframes: flow,
      ...extra,
    });
    const blur = BLURS[1]![1];

    test("each step is a new frame, drawn once even with blur on, and the loop closes", async () => {
      const plain = await framesOf([sky()], 12, W, H, NO_MOTION_BLUR, false);
      const blurred = await framesOf([sky()], 12, W, H, blur, false);
      plain.frames.forEach((px, f) => expect(Buffer.compare(px, blurred.frames[f]!)).toBe(0));
      const unique = new Set(plain.frames.map((px) => Buffer.from(px).toString("base64")));
      expect(unique.size).toBe(8);
      expect(blurred.stats.draws).toBe(9);
      expect(Buffer.compare(plain.frames[0]!, plain.frames[8]!)).toBe(0);
    });

    for (const [name, extra] of [
      ["flat", {}],
      ["sliding", { positionXPermille: 0 }],
      ["tilted", { rotationYMilliDegrees: 35_000 }],
    ] as const)
      test(`${name}, over a still item: fast frames equal reference frames`, async () => {
        const slide = [
          { property: "positionXPermille" as const, frame: 0, value: -80, easing: "linear" },
          { property: "positionXPermille" as const, frame: 8, value: 60 },
        ];
        const moving = sky({
          transform: { ...IDENTITY, ...extra },
          keyframes: name === "sliding" ? [...flow, ...slide] : flow,
        });
        const under = { ...sky({ keyframes: [] }), id: id(7) };
        // Each flowing picture on a panel loads anew, about 50 ms.
        const [w, h, end] = [64, 36, 3];
        const fast = await framesOf([under, moving], end, w, h, blur, false);
        const reference = await framesOf([under, moving], end, w, h, blur, true);
        fast.frames.forEach((px, f) =>
          expect(Buffer.compare(px, reference.frames[f]!), `frame ${f}`).toBe(0),
        );
        for (let f = 1; f < end; f++)
          expect(Buffer.compare(fast.frames[f]!, fast.frames[f - 1]!)).not.toBe(0);
      });

    test("the item key follows the flow, and only where a gradient shows it", () => {
      const keyAt = (item: OverlayItem, frame: number) =>
        itemKey(withHeldAt(item, frame), frame, frame, DEFAULT_STYLE_PRESET.captionLook, () => 0, [
          frame,
          frame,
        ]);
      expect(keyAt(sky(), 1)).not.toBe(keyAt(sky(), 2));
      expect(keyAt(sky(), 9)).toBe(keyAt(sky(), 10));
      const plain = sky({ layers: [{ kind: "rect", box: full, color: "#ffffff" }] });
      expect(keyAt(plain, 1)).toBe(keyAt(plain, 2));
    });

    test("the item key follows the glow's strength, and only where a layer glows", () => {
      const keyAt = (item: OverlayItem, frame: number) =>
        itemKey(withHeldAt(item, frame), frame, frame, DEFAULT_STYLE_PRESET.captionLook, () => 0, [
          frame,
          frame,
        ]);
      const swell = [
        { property: "glowPermille" as const, frame: 0, value: 0, easing: "linear" },
        { property: "glowPermille" as const, frame: 8, value: 2_000 },
      ];
      const plain = { kind: "rect", box: full, color: "#ffffff" };
      const glow = { strengthPermille: 1_000, reachPermille: 100 };
      const lit = sky({ layers: [{ ...plain, glow }], keyframes: swell });
      expect(keyAt(lit, 1)).not.toBe(keyAt(lit, 2));
      expect(keyAt(lit, 9)).toBe(keyAt(lit, 10));
      const dark = sky({ layers: [plain], keyframes: swell });
      expect(keyAt(dark, 1)).toBe(keyAt(dark, 2));
    });

    describe("along an outline", () => {
      const slide = [
        { property: "drawStartPermille" as const, frame: 0, value: -100, easing: "linear" },
        { property: "drawStartPermille" as const, frame: 8, value: 900 },
      ];
      const glow = { color: "#36c5ff", blurPermille: 40, offsetXPermille: 0, offsetYPermille: 0 };
      // Its plain stroke is clear, so only the painter's colours show where it draws.
      const light = (extra: object = {}, layer: object = {}): OverlayItem => ({
        ...card([
          {
            kind: "shape",
            geometry: {
              type: "polygon",
              points: [
                [150, 200],
                [800, 200],
                [800, 800],
                [150, 800],
              ],
              radiusPermille: 100,
            },
            stroke: "#00000000",
            strokeColors: ["#ff5a36", "#36c5ff"],
            strokeWidthPermille: 30,
            ...layer,
          },
        ]),
        range: { in: t(0), out: t(12) },
        keyframes: flow,
        ...extra,
      });
      const keyAt = (item: OverlayItem, frame: number) =>
        itemKey(withHeldAt(item, frame), frame, frame, DEFAULT_STYLE_PRESET.captionLook, () => 0, [
          frame,
          frame,
        ]);
      const strokeFade = { startPermille: 600, endPermille: 200 };

      for (const [name, transform, layer] of [
        ["flat", {}, {}],
        ["tilted", { rotationYMilliDegrees: 35_000 }, {}],
        ["glowing", {}, { shadow: glow }],
        ["fading", {}, { strokeFade }],
        ["tilted and fading", { rotationYMilliDegrees: 35_000 }, { strokeFade }],
        ["glowing and fading", {}, { shadow: glow, strokeFade }],
      ] as const)
        test(`${name}, a travelling part: fast frames equal reference frames`, async () => {
          const moving = light(
            {
              transform: { ...IDENTITY, drawPermille: 250, ...transform },
              keyframes: [...flow, ...slide],
            },
            layer,
          );
          const under = { ...light({ keyframes: [] }), id: id(7) };
          const [w, h, end] = [64, 36, 3];
          const fast = await framesOf([under, moving], end, w, h, blur, false);
          const reference = await framesOf([under, moving], end, w, h, blur, true);
          fast.frames.forEach((px, f) =>
            expect(Buffer.compare(px, reference.frames[f]!), `frame ${f}`).toBe(0),
          );
          for (let f = 1; f < end; f++)
            expect(Buffer.compare(fast.frames[f]!, fast.frames[f - 1]!)).not.toBe(0);
        });

      test("two outlines keep their own colours, and a loop of them closes", async () => {
        const ringAt = (n: number, x: number, strokeColors: string[]) => ({
          ...light(
            {},
            {
              geometry: { type: "ellipse", centre: [x, 500], rx: 300, ry: 300 },
              strokeColors,
            },
          ),
          id: id(n),
        });
        const left = ringAt(7, 250, ["#ff5a36", "#36c5ff"]);
        const right = ringAt(8, 750, ["#ffd400", "#101418", "#ffffff"]);
        const draw = async (items: OverlayItem[]) =>
          (await framesOf(items, 9, W, H, NO_MOTION_BLUR, false)).frames;
        const [both, one, two] = [
          await draw([left, right]),
          await draw([left]),
          await draw([right]),
        ];
        both.forEach((px, f) => {
          const apart = one[f]!.map((v, i) => v | two[f]![i]!);
          expect(Buffer.compare(px, apart), `frame ${f}`).toBe(0);
        });
        expect(Buffer.compare(both[0]!, both[8]!)).toBe(0);
      });

      test("lines alike but for their fade each keep their own", async () => {
        const fades = [
          strokeFade,
          { ...strokeFade, only: "width" },
          { ...strokeFade, endPermille: 0 },
        ];
        // One after another in the same place, so they share the painter's memory.
        const items = fades.map((fade, n) => ({
          ...light({ keyframes: [] }, { strokeFade: fade }),
          id: id(20 + n),
          range: { in: t(n), out: t(n + 1) },
        }));
        const draw = async (shown: OverlayItem[]) =>
          (await framesOf(shown, 3, W, H, NO_MOTION_BLUR, false)).frames;
        const together = await draw(items);
        for (const [n, one] of items.entries()) {
          expect(Buffer.compare(together[n]!, (await draw([one]))[n]!)).toBe(0);
          expect(Buffer.compare(together[n]!, together[(n + 1) % 3]!)).not.toBe(0);
        }
      });

      test("the item key follows the flow and the start", () => {
        for (const keyframes of [flow, slide]) {
          expect(keyAt(light({ keyframes }), 1)).not.toBe(keyAt(light({ keyframes }), 2));
          expect(keyAt(light({ keyframes }), 9)).toBe(keyAt(light({ keyframes }), 10));
        }
      });
    });

    test("a see-through round fill's shadow fades with it", async () => {
      const shadow = {
        color: "#000000",
        blurPermille: 0,
        offsetXPermille: 0,
        offsetYPermille: 500,
      };
      const px = await still([
        {
          kind: "rect",
          box: { xPermille: 300, yPermille: 50, widthPermille: 200, heightPermille: 400 },
          color: "#ffffff",
          texture: { kind: "radialGradient", colors: ["#ff0000", "#00000000"] },
          shadow,
        },
      ]);
      // Centre 80, 25 and 20 px round, its shadow 50 px lower.
      for (const [x, want] of [
        [80, 249],
        [90, 121],
        [99, 6],
      ] as const)
        expect(Math.abs(alpha(px, x, 75) - want)).toBeLessThanOrEqual(8);
    });
  });

  test("a see-through gradient's shadow fades with it", async () => {
    const px = await still([
      {
        kind: "rect",
        box: { xPermille: 0, yPermille: 100, widthPermille: 1000, heightPermille: 200 },
        color: "#ffffff",
        texture: { kind: "linearGradient", colors: ["#ff0000", "#00000000"] },
        shadow: { color: "#000000", blurPermille: 0, offsetXPermille: 0, offsetYPermille: 500 },
      },
    ]);
    for (const [x, want] of [
      [2, 252],
      [100, 127],
      [197, 3],
    ] as const)
      expect(Math.abs(alpha(px, x, 70) - want)).toBeLessThanOrEqual(6);
  });

  // RENDER-15: an opaque texture's shadow comes from a flat rect drawn off canvas. It may move
  // shadow edges by a few levels, but that rect itself must never show, however large the card.
  test("an opaque textured card casts its shadow apart without showing the stand-in", async () => {
    const [W, H] = [160, 90];
    const stripes: TextTexture = {
      kind: "stripes",
      scalePermille: 80,
      angleDeg: 30,
      colors: ["#7e528c", "#3c2470"],
    };
    const tile = textureTile(stripes!, H, DEFAULT_STYLE_PRESET.colour.palette);
    const canvas = createCanvas(tile.width, tile.height);
    const data = canvas.getContext("2d").createImageData(tile.width, tile.height);
    data.data.set(tile.data);
    canvas.getContext("2d").putImageData(data, 0, 0);
    // No `opaque`, so this draws the old way: shadow and pattern together.
    const paint: TexturePaint = (c, texture, origin) => {
      const pattern = (c as SKRSContext2D).createPattern(canvas, "repeat")!;
      const matrix = new DOMMatrix().translate(origin.x, origin.y).rotate(texture.angleDeg ?? 0);
      pattern.setTransform(matrix.scale(tile.scaleX, tile.scaleY));
      return pattern;
    };
    // The second card starts on canvas and runs far past its right edge.
    for (const widthPermille of [400, 8_000]) {
      const item = card([
        {
          kind: "rect",
          box: { xPermille: 300, yPermille: 200, widthPermille, heightPermille: 500 },
          color: "#7e528c",
          rotationMilliDegrees: -4_000,
          texture: stripes,
          shadow: { color: "#00000060", blurPermille: 12, offsetXPermille: 4, offsetYPermille: 6 },
        },
      ]);
      const ctx = createCanvas(W, H).getContext("2d");
      drawGraphicsFrame(ctx, [item], W, H, { frame: 0, paint });
      const old = ctx.getImageData(0, 0, W, H).data;
      const [now] = (await framesOf([item], 1, W, H, NO_MOTION_BLUR, false)).frames;
      // Premultiplied, as faint shadow pixels carry meaningless straight colour.
      const seen = (px: ArrayLike<number>, i: number) =>
        i % 4 === 3 ? px[i]! : (px[i]! * px[i | 3]!) / 255;
      let far = 0;
      for (let i = 0; i < old.length; i++)
        far = Math.max(far, Math.abs(seen(old, i) - seen(now!, i)));
      expect(far).toBeLessThanOrEqual(24);
    }
  });
});

// Both render paths average with blurSummer, so fast-equals-reference cannot catch a bug in it.
test("blurSummer equals the plain premultiplied average on seeded samples", () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const width = 23;
  const height = 17;
  const region = { x: 3, y: 2, w: 17, h: 13 };
  const blurSum = blurSummer();
  for (let run = 0; run < 40; run++) {
    const weights = Array.from({ length: 2 + random(4) }, () => 1 + random(3));
    const n = weights.reduce((sum, w) => sum + w, 0);
    // Sample 0 is a whole frame that is also the output, as in a blurred draw; the rest are
    // region-sized, the last one off 4-byte alignment.
    const frame = Uint8Array.from({ length: width * height * 4 }, () => random(256));
    const at0 = (region.y * width + region.x) * 4;
    const samples: BlurSample[] = weights.map((weight, k) => {
      if (k === 0) return { px: frame, at: at0, stride: width * 4, weight };
      const shift = k === weights.length - 1 ? 1 : 0;
      const bytes = new Uint8Array(region.w * region.h * 4 + shift);
      return { px: bytes.subarray(shift), at: 0, stride: region.w * 4, weight };
    });
    for (let y = 0; y < region.h; y++)
      for (let x = 0; x < region.w; x++) {
        const first = frame.subarray(at0 + (y * width + x) * 4).subarray(0, 4);
        // Some pixels equal in every sample, some of those transparent but coloured.
        const same = random(2) === 0;
        if (random(4) === 0) first[3] = 0;
        for (const s of samples.slice(1))
          for (let c = 0; c < 4; c++)
            s.px[(y * region.w + x) * 4 + c] = same ? first[c]! : random(256);
      }
    const expected = frame.slice();
    for (let y = 0; y < region.h; y++)
      for (let x = 0; x < region.w; x++) {
        const sum = [0, 0, 0, 0];
        for (const { px, at, stride, weight } of samples) {
          const p = at + y * stride + x * 4;
          const a = px[p + 3]! * weight;
          for (let c = 0; c < 3; c++) sum[c]! += px[p + c]! * a;
          sum[3]! += a;
        }
        const a = sum[3]!;
        const pixel = a === 0 ? [0, 0, 0, 0] : [0, 1, 2].map((c) => Math.round(sum[c]! / a));
        if (a !== 0) pixel.push(Math.round(a / n));
        expected.set(pixel, at0 + (y * width + x) * 4);
      }
    const sum = blurSum(region);
    for (const s of samples) sum.add(s);
    sum.finish(frame, width);
    expect(frame).toEqual(expected);
  }
});

test("a shadowed shape off frame still casts into it", async () => {
  const item: OverlayItem = {
    id: "00000000-0000-4000-8000-000000000009",
    kind: "graphics",
    range: { in: t(0), out: t(1) },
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
        kind: "shape",
        // Wholly left of the frame; only its shadow, 300 permille to the right, reaches in.
        geometry: { type: "ellipse", centre: [-100, 500], rx: 80, ry: 200 },
        stroke: "#ff0000",
        strokeWidthPermille: 10,
        fill: "#ff0000",
        shadow: { color: "#000000", blurPermille: 0, offsetXPermille: 500, offsetYPermille: 0 },
      },
    ],
  };
  const { frames } = await framesOf([item], 1, 160, 90, NO_MOTION_BLUR, false);
  const at = (x: number) => [...frames[0]!.subarray((45 * 160 + x) * 4, (45 * 160 + x) * 4 + 4)];
  expect(at(29)).toEqual([0, 0, 0, 255]);
  expect(at(80)).toEqual([0, 0, 0, 0]);
});

describe("followers", () => {
  type Graphics = Extract<OverlayItem, { kind: "graphics" }>;
  const range = { in: t(0), out: t(12) };
  const still = {
    positionXPermille: 0,
    positionYPermille: 0,
    scaleXPermille: 1000,
    scaleYPermille: 1000,
    rotationMilliDegrees: 0,
    opacityPermille: 1000,
  };
  const card = (n: number, extra: Partial<Graphics> = {}, layer: object = {}): Graphics => ({
    id: `00000000-0000-4000-8000-00000000000${n}`,
    kind: "graphics",
    range,
    transform: still,
    layers: [
      {
        kind: "rect",
        box: { xPermille: 400, yPermille: 400, widthPermille: 200, heightPermille: 200 },
        color: "#ff5a36",
        ...layer,
      },
    ],
    ...extra,
  });
  const leader = card(1, {
    keyframes: [
      { property: "positionXPermille", frame: 0, value: -400, easing: "linear" },
      { property: "positionXPermille", frame: 8, value: 400 },
      { property: "rotationMilliDegrees", frame: 0, value: 0, easing: "linear" },
      { property: "rotationMilliDegrees", frame: 8, value: 90_000 },
    ],
  });
  const behind = (extra: Partial<Graphics> = {}): Partial<Graphics> => ({
    follow: { itemId: leader.id },
    leader,
    ...extra,
  });

  test("a follower without keyframes moves with its keyed leader in every frame", async () => {
    // The leader itself isn't drawn, so only the follower can change the picture.
    const source = graphicsFrames({
      items: [card(2, behind())],
      endFrame: 12,
      width: 64,
      height: 36,
      blur: NO_MOTION_BLUR,
      style: DEFAULT_STYLE_PRESET,
    });
    const frames: Buffer[] = [];
    for await (const px of source.frames) frames.push(Buffer.from(px));
    expect(new Set(frames.map((f) => f.toString("base64"))).size).toBe(9);
    expect(source.draws()).toBe(9); // moving until frame 8, then one still picture
    const alone = await framesOf([leader], 12, 64, 36, NO_MOTION_BLUR, false);
    frames.forEach((f, n) => expect(Buffer.compare(f, alone.frames[n]!)).toBe(0));
  });

  // Along the bottom of the frame and up its right side by frame 8, facing the way it goes.
  const traveller = card(7, {
    path: {
      along: {
        type: "line",
        points: [
          [200, 700],
          [700, 700],
          [700, 200],
        ],
      },
      smooth: true,
      face: true,
    },
    keyframes: [
      { property: "pathPermille", frame: 0, value: 0, easing: "linear" },
      { property: "pathPermille", frame: 8, value: 1_000 },
    ],
  });
  const rider = card(8, { follow: { itemId: traveller.id }, leader: traveller });

  test("a travelling item and its keyless follower redraw while moving, then hold", async () => {
    for (const items of [[traveller], [rider]]) {
      const source = graphicsFrames({
        items,
        endFrame: 12,
        width: 64,
        height: 36,
        blur: NO_MOTION_BLUR,
        style: DEFAULT_STYLE_PRESET,
      });
      const frames = new Set<string>();
      for await (const px of source.frames) frames.add(Buffer.from(px).toString("base64"));
      expect(frames.size).toBe(9);
      expect(source.draws()).toBe(9);
    }
  });

  test("a travelling item with followers: fast frames equal reference frames", async () => {
    const items = [
      card(4, {}, { color: "#36c5ff" }),
      traveller,
      { ...rider, transform: { ...still, positionYPermille: 300 } },
      card(9, { follow: { itemId: traveller.id, upright: true }, leader: traveller }),
    ];
    for (const [, blur] of BLURS) {
      const reference = await framesOf(items, 12, 64, 36, blur, true);
      for (const always of [true, false]) {
        const fast = await framesOf(items, 12, 64, 36, blur, false, always);
        fast.frames.forEach((f, n) => expect(Buffer.compare(f, reference.frames[n]!)).toBe(0));
      }
    }
  });

  test("a chain with blur, a sharp link and a shadow: fast frames equal reference frames", async () => {
    const middle = card(3, behind({ transform: { ...still, positionYPermille: 150 } }));
    const shadow = {
      color: "#000000aa",
      blurPermille: 20,
      offsetXPermille: 0,
      offsetYPermille: 20,
    };
    const items = [
      card(4, {}, { color: "#36c5ff" }),
      card(2, behind({ motionBlur: false })),
      middle,
      card(5, { follow: { itemId: middle.id }, leader: middle }, { shadow }),
      card(6, { follow: { itemId: middle.id, upright: true }, leader: middle }),
    ];
    for (const [, blur] of BLURS) {
      const reference = await framesOf(items, 12, 64, 36, blur, true);
      for (const always of [true, false]) {
        const fast = await framesOf(items, 12, 64, 36, blur, false, always);
        fast.frames.forEach((f, n) => expect(Buffer.compare(f, reference.frames[n]!)).toBe(0));
      }
    }
  });

  const fade: Graphics["keyframes"] = [
    { property: "opacityPermille", frame: 0, value: 0, easing: "linear" },
    { property: "opacityPermille", frame: 4, value: 1_000 },
  ];
  const dots = card(
    2,
    behind({
      keyframes: fade,
      repeat: { count: 3, step: [150, 0], delayFrames: 3, colors: ["#ff5a36", "#36c5ff"] },
    }),
    { color: "each" },
  );

  test("a staggered repeat following a moving leader equals separate followers", async () => {
    const separate = [0, 1, 2].map((i) =>
      card(
        2 + i,
        behind({
          transform: { ...still, positionXPermille: 150 * i },
          keyframes: fade.map((k) => ({ ...k, frame: k.frame + 3 * i })),
        }),
        { color: ["#ff5a36", "#36c5ff"][i % 2] },
      ),
    );
    for (const [, blur] of BLURS) {
      const byHand = await framesOf(separate, 12, 64, 36, blur, false);
      const repeated = await framesOf([dots], 12, 64, 36, blur, false);
      repeated.frames.forEach((f, n) => expect(Buffer.compare(f, byHand.frames[n]!)).toBe(0));
      expect(
        new Set(repeated.frames.map((f) => Buffer.from(f).toString("base64"))).size,
      ).toBeGreaterThan(10);
    }
  });

  test("repeats, one played on by a split: fast frames equal reference frames", async () => {
    const items = [
      card(4, { repeat: { count: 4, step: [120, 90] } }, { color: "#3ddc84" }),
      dots,
      card(
        5,
        {
          path: { along: { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 }, face: true },
          keyframes: [
            { property: "pathPermille", frame: 0, value: 0, easing: "linear" },
            { property: "pathPermille", frame: 9, value: 400 },
          ],
          repeat: { count: 5, delayFrames: 2, startFrame: 4, sizes: [[1_000, 500]] },
        },
        {
          shadow: { color: "#000000aa", blurPermille: 20, offsetXPermille: 0, offsetYPermille: 20 },
        },
      ),
    ];
    for (const [, blur] of BLURS) {
      const reference = await framesOf(items, 12, 64, 36, blur, true);
      for (const always of [true, false]) {
        const fast = await framesOf(items, 12, 64, 36, blur, false, always);
        fast.frames.forEach((f, n) => expect(Buffer.compare(f, reference.frames[n]!)).toBe(0));
      }
    }
  });

  test("copies counting in turn never show two numbers mixed by blur", async () => {
    const counting = card(6, {
      layers: [
        {
          kind: "text",
          box: { xPermille: 50, yPermille: 200, widthPermille: 300, heightPermille: 600 },
          text: "{count}",
          color: "#ffffff",
          fontSizePermille: 500,
          count: { from: 0, to: 5 },
        },
      ],
      keyframes: [
        { property: "countPermille", frame: 0, value: 0, easing: "linear" },
        { property: "countPermille", frame: 5, value: 1_000 },
      ],
      repeat: { count: 3, step: [300, 0], delayFrames: 2 },
    });
    const plain = await framesOf([counting], 12, 64, 36, NO_MOTION_BLUR, false);
    const blurred = await framesOf([counting], 12, 64, 36, BLURS[1]![1], false);
    plain.frames.forEach((f, n) => expect(Buffer.compare(blurred.frames[n]!, f)).toBe(0));
    expect(new Set(plain.frames.map((f) => Buffer.from(f).toString("base64"))).size).toBe(10);
  });
});

describe("flat layers turned in 3D", () => {
  type Item = Extract<OverlayItem, { kind: "graphics" }>;
  const [W, H] = [320, 180];
  const box = (x: number, y: number, w: number, h: number) => ({
    xPermille: x,
    yPermille: y,
    widthPermille: w,
    heightPermille: h,
  });
  const CARD = box(200, 200, 600, 600);
  const card = (extra: object = {}): GraphicsLayer => ({
    kind: "rect",
    box: CARD,
    color: "#ff0000",
    ...extra,
  });
  const outline = (fill: string): GraphicsLayer => ({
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
    stroke: fill,
    strokeWidthPermille: 0.001,
    fill,
  });
  const panel = (layers: GraphicsLayer[], extra: Partial<Item> = {}, transform = {}): Item => ({
    id: id(1),
    kind: "graphics",
    range: { in: t(0), out: t(12) },
    transform: { ...IDENTITY, rotationYMilliDegrees: 60_000, ...transform },
    layers,
    ...extra,
  });
  const frames = async (
    items: OverlayItem[],
    { width = W, height = H, start = 0, count = 1, textures = {} } = {},
  ) => {
    const source = graphicsFrames({
      items,
      startFrame: start,
      endFrame: start + count,
      width,
      height,
      blur: NO_MOTION_BLUR,
      style: DEFAULT_STYLE_PRESET,
      textures,
    });
    const out: Uint8Array[] = [];
    for await (const px of source.frames) out.push(px.slice());
    return out;
  };
  const still = async (items: OverlayItem[], options = {}) => (await frames(items, options))[0]!;
  const at = (px: Uint8Array, x: number, y: number, width = W) => [
    ...px.subarray((y * width + x) * 4, (y * width + x) * 4 + 4),
  ];
  // Leftmost and rightmost pixels at least half covered on a row.
  const span = (px: Uint8Array, y: number, width = W) => {
    const on = Array.from({ length: width }, (_, x) => x).filter(
      (x) => at(px, x, y, width)[3]! >= 128,
    );
    return [on[0]!, on.at(-1)!] as [number, number];
  };
  const TILTS = [
    { rotationXMilliDegrees: 6_000, rotationYMilliDegrees: 20_000 },
    { rotationXMilliDegrees: 8_000, rotationYMilliDegrees: 60_000 },
  ];

  test("a card's edges are a shape's on the same panel, at two tilts", async () => {
    for (const tilt of TILTS) {
      const px = await still([panel([card()], {}, tilt)]);
      const shape = await still([panel([outline("#ff0000")], {}, tilt)]);
      let worst = 0;
      for (let i = 3; i < px.length; i += 4) worst = Math.max(worst, Math.abs(px[i]! - shape[i]!));
      // Edge pixels are smoothed in two ways, so a slanted edge may differ by a fifth of a pixel.
      expect(worst).toBeLessThan(52);
      expect(at(px, 160, 90)).toEqual([255, 0, 0, 255]);
    }
  });

  // SCENE-4: the front is a tilted picture and the side is projected shapes.
  test("a phone's picture and drawn layers tilt with it, and fast frames equal reference frames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-device-"));
    try {
      const picture = join(dir, "picture.png");
      const canvas = createCanvas(20, 40);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(0, 0, 20, 40);
      writeFileSync(picture, canvas.toBuffer("image/png"));
      const frame = { width: W, height: H };
      const phone = (screen: Pick<Parameters<typeof deviceLayers>[0], "assetId" | "layers">) =>
        deviceLayers({ kind: "phone", ...screen }, frame, DEFAULT_STYLE_PRESET.type);
      const drawn: GraphicsLayer = {
        kind: "rect",
        box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
        color: "#00ff00",
      };
      const greens = (px: Uint8Array) => {
        const row = Array.from({ length: W }, (_, x) => x).filter((x) => {
          const [r, g, b] = at(px, x, H / 2);
          return g! > 200 && r! < 60 && b! < 60;
        });
        return [row[0]!, row.at(-1)!] as const;
      };
      const textures = { picture };
      for (const tilt of [{ rotationYMilliDegrees: 50_000 }, { rotationYMilliDegrees: -50_000 }]) {
        const shown = await still([panel(phone({ assetId: "picture" }), {}, tilt)], { textures });
        const own = await still([panel(phone({ layers: [drawn] }), {}, tilt)]);
        expect(greens(own)).toEqual(greens(shown));
        const [left, right] = greens(shown);
        const [from, to] = span(shown, H / 2);
        const [near, far] = [left - from, to - right];
        // The side facing the eye shows its thickness beside the screen.
        const [thick, thin] = tilt.rotationYMilliDegrees > 0 ? [near, far] : [far, near];
        expect(thick).toBeGreaterThan(thin + 3);
      }
      const keyframes = [
        { property: "rotationYMilliDegrees" as const, frame: 0, value: -40_000 },
        { property: "rotationYMilliDegrees" as const, frame: 6, value: 40_000 },
      ];
      const turning = panel(phone({ layers: [drawn] }), { keyframes });
      const [fast, plain] = [false, true].map((r) =>
        framesOf([turning], 3, W, H, NO_MOTION_BLUR, r),
      );
      const [a, b] = [(await fast!).frames, (await plain!).frames];
      a.forEach((px, i) => expect(Buffer.compare(px, b[i]!)).toBe(0));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("order, rounded corners and gradients tilt with it", async () => {
    const sky = { kind: "linearGradient" as const, colors: ["#ff0000", "#0000ff"] };
    const px = await still([
      panel([
        card({ radiusPermille: 200, texture: sky }),
        outline("#00ff00"),
        card({ box: box(300, 300, 400, 400), color: "#ffffff" }),
      ]),
    ]);
    const [left, right] = span(px, 90);
    // The green shape covers the first card, and the last card covers the shape.
    expect(at(px, left + 2, 90)).toEqual([0, 255, 0, 255]);
    expect(at(px, 160, 90)).toEqual([255, 255, 255, 255]);
    const round = await still([panel([card({ radiusPermille: 200, texture: sky })])]);
    const square = await still([panel([card()])]);
    // The square corner shows where the rounded one is cut away.
    const top = Array.from({ length: H }, (_, y) => y).find(
      (y) => at(square, left + 1, y)[3] === 255,
    )!;
    expect(at(round, left + 1, top + 2)[3]).toBe(0);
    const [near, far] = [at(round, left + 3, 90), at(round, right - 3, 90)];
    expect(near[0]).toBeGreaterThan(230);
    expect(far[2]).toBeGreaterThan(230);
    // It turns about its middle, so the middle colour stays there.
    expect(Math.abs(at(round, 160, 90)[0]! - 128)).toBeLessThan(6);
  });

  test("an image fill is mirrored on the back, and the front shows it the right way", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-panel-"));
    try {
      const canvas = createCanvas(320, 180);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ff0000";
      ctx.fillRect(0, 0, 160, 180);
      ctx.fillStyle = "#0000ff";
      ctx.fillRect(160, 0, 160, 180);
      const path = join(dir, "halves.png");
      writeFileSync(path, canvas.toBuffer("image/png"));
      const photo = card({ texture: { kind: "image", assetId: id(5), fit: "cover" } });
      const seen = async (rotationYMilliDegrees: number) => {
        const px = await still([panel([photo], {}, { rotationYMilliDegrees })], {
          textures: { [id(5)]: path },
        });
        return [at(px, 130, 90), at(px, 190, 90)];
      };
      const [red, blue] = [
        [255, 0, 0, 255],
        [0, 0, 255, 255],
      ];
      expect(await seen(40_000)).toEqual([red, blue]);
      expect(await seen(140_000)).toEqual([blue, red]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("half opacity is even right across, layers and all", async () => {
    const two = [card(), card({ box: box(300, 300, 400, 400) })];
    const px = await still([panel(two, {}, { opacityPermille: 500 })]);
    const [left, right] = span(px, 90);
    for (let x = left + 2; x < right - 1; x++)
      expect(Math.abs(at(px, x, 90)[3]! - 128)).toBeLessThanOrEqual(1);
  });

  describe("a see-through item fades as one picture", () => {
    const frame = { width: W, height: H };
    const white = card({ box: box(0, 0, 1_000, 1_000), color: "#ffffff" });
    const phone = deviceLayers(
      { kind: "phone", layers: [white] },
      frame,
      DEFAULT_STYLE_PRESET.type,
    );
    const front = { rotationYMilliDegrees: 0 };
    const turned = { rotationYMilliDegrees: 30_000 };
    const half = { opacityPermille: 500 };
    const shadow = {
      color: "#000000",
      blurPermille: 0,
      offsetXPermille: 100,
      offsetYPermille: 0,
    };
    // Core without a fade drawer still fades layer by layer, as every item once did.
    const layerByLayer = (item: OverlayItem) => {
      const ctx = createCanvas(W, H).getContext("2d");
      drawGraphicsFrame(ctx, [item], W, H, { frame: 0 });
      return new Uint8Array(ctx.getImageData(0, 0, W, H).data);
    };

    test("a phone's screen keeps its colour, front-on and turned", async () => {
      for (const tilt of [front, turned]) {
        const solid = at(await still([panel(phone, {}, tilt)]), W / 2, H / 2);
        const faded = at(await still([panel(phone, {}, { ...tilt, ...half })]), W / 2, H / 2);
        expect(solid).toEqual([255, 255, 255, 255]);
        expect(faded.slice(0, 3)).toEqual([255, 255, 255]);
        expect(Math.abs(faded[3]! - 128)).toBeLessThanOrEqual(1);
      }
    });

    test("solid items and one-layer faded ones keep their old pixels", async () => {
      const solid = panel([card(), outline("#00ff00")], {}, front);
      for (const item of [solid, panel([card()], {}, { ...front, ...half })])
        expect(Buffer.compare(await still([item]), layerByLayer(item))).toBe(0);
      const two = panel([card(), card()], {}, { ...front, ...half });
      expect(Buffer.compare(await still([two]), layerByLayer(two))).not.toBe(0);
    });

    test("masks still cut it, and a shadow fades with it", async () => {
      const mask = {
        type: "ellipse" as const,
        centre: [500, 500] as [number, number],
        rx: 100,
        ry: 100,
      };
      for (const maskStill of [true, false]) {
        const px = await still([
          panel([card(), card({ color: "#ffffff" })], { mask, maskStill }, { ...front, ...half }),
        ]);
        expect(at(px, 160, 90).slice(0, 3)).toEqual([255, 255, 255]);
        expect(at(px, 80, 90)[3]).toBe(0);
      }
      const px = await still([
        panel([card({ shadow }), card({ color: "#ffffff" })], {}, { ...front, ...half }),
      ]);
      // Right of the card, where only its shadow falls.
      const cast = at(px, 264, 90);
      expect(cast.slice(0, 3)).toEqual([0, 0, 0]);
      expect(Math.abs(cast[3]! - 128)).toBeLessThanOrEqual(1);
    });

    test("overlapping particles don't show the layer under them", async () => {
      const dots: GraphicsLayer = {
        kind: "particles",
        shape: "dot",
        seed: 1,
        source: { type: "line", from: [500, 500], to: [500, 500] },
        ratePerSecond: 300,
        lifetimeMs: 1_000,
        speedPermille: 0,
        directionDeg: 0,
        spreadDeg: 0,
        sizePermille: [200, 200],
        opacityPermille: [1_000, 1_000],
        colors: ["#0000ff"],
      };
      const px = await still([panel([card(), dots], {}, { ...front, ...half })], { start: 5 });
      const [r, , b, a] = at(px, 160, 90);
      expect([r, b]).toEqual([0, 255]);
      expect(Math.abs(a! - 128)).toBeLessThanOrEqual(1);
    });

    test("fast frames equal reference frames during a fade", async () => {
      const keyframes = [
        { property: "opacityPermille" as const, frame: 0, value: 0 },
        { property: "opacityPermille" as const, frame: 4, value: 1_000 },
      ];
      for (const tilt of [front, turned])
        for (const [, blur] of BLURS.slice(0, 2)) {
          const items = [panel(phone, { keyframes }, tilt)];
          const fast = await framesOf(items, 5, 64, 36, blur, false, true);
          const plain = await framesOf(items, 5, 64, 36, blur, true);
          fast.frames.forEach((px, i) => expect(Buffer.compare(px, plain.frames[i]!)).toBe(0));
        }
    });
  });

  test("text running past its box, and a card's shadow, are not cut off", async () => {
    const long: GraphicsLayer = {
      kind: "text",
      box: box(300, 200, 120, 60),
      text: "Unbreakableandverylongword",
      color: "#ffffff",
      fontSizePermille: 90,
    };
    // Turned so little that it must cover what the flat drawing does.
    const turn = { rotationYMilliDegrees: 1 };
    const shadow = { color: "#000000", blurPermille: 60, offsetXPermille: 80, offsetYPermille: 80 };
    for (const layer of [long, card({ shadow })]) {
      const extent = async (transform: object) => {
        const px = await still([panel([layer], {}, transform)]);
        const xs: number[] = [];
        const ys: number[] = [];
        for (let i = 0; i < W * H; i++)
          if (px[i * 4 + 3]! > 8) {
            xs.push(i % W);
            ys.push(Math.floor(i / W));
          }
        return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      };
      const flat = await extent({ rotationYMilliDegrees: 0 });
      // Never cut short; the larger picture's shadow fades out a little further.
      (await extent(turn)).forEach((edge, i) => {
        const further = i % 2 ? edge - flat[i]! : flat[i]! - edge;
        expect(further).toBeGreaterThanOrEqual(0);
        expect(further).toBeLessThanOrEqual(2);
      });
    }
  });

  test("a draft shows the same tilt as an export, and a range the same pixels as the whole", async () => {
    const items = [
      panel([card()], {
        keyframes: [
          { property: "rotationYMilliDegrees", frame: 0, value: 0, easing: "linear" },
          { property: "rotationYMilliDegrees", frame: 11, value: 70_000 },
          { property: "scaleXPermille", frame: 0, value: 400, easing: "linear" },
          { property: "scaleXPermille", frame: 11, value: 1_200 },
        ],
      }),
    ];
    const whole = await frames(items, { count: 12 });
    const part = await frames(items, { start: 7, count: 2 });
    part.forEach((f, n) => expect(Buffer.compare(f, whole[7 + n]!)).toBe(0));
    const large = await still(items, { width: 2 * W, height: 2 * H, start: 7 });
    for (const y of [60, 90, 120]) {
      const [left, right] = span(whole[7]!, y);
      const [wideLeft, wideRight] = span(large, 2 * y, 2 * W);
      expect(Math.abs(wideLeft / 2 - left)).toBeLessThanOrEqual(1);
      expect(Math.abs(wideRight / 2 - right)).toBeLessThanOrEqual(1);
    }
  });

  describe("with motion blur, fast frames equal reference frames", () => {
    const turning = (extra: Partial<Item> = {}, layers = [card()]) =>
      panel(layers, {
        keyframes: [
          { property: "rotationYMilliDegrees", frame: 1, value: 0, easing: "linear" },
          { property: "rotationYMilliDegrees", frame: 7, value: 100_000 },
        ],
        ...extra,
      });
    const shadow = {
      color: "#000000cc",
      blurPermille: 60,
      offsetXPermille: 0,
      offsetYPermille: 60,
    };
    const under: Item = {
      ...panel([card({ color: "#224466", box: box(0, 0, 1_000, 500) })]),
      id: id(2),
    };
    under.transform = IDENTITY;
    const rider = (layers: GraphicsLayer[], extra: Partial<Item> = {}): Item => ({
      ...panel(layers, {}, { rotationYMilliDegrees: 0, positionXPermille: 100 }),
      id: id(3),
      follow: { itemId: id(1) },
      ...extra,
    });
    const led = (...items: Item[]) => items.map((i) => leaderAttacher(items)(i) as OverlayItem);
    const number: GraphicsLayer = {
      kind: "text",
      box: CARD,
      text: "{count}",
      color: "#ffffff",
      fontSizePermille: 300,
      count: { from: 0, to: 8 },
    };
    const CASES: [string, OverlayItem[]][] = [
      ["a shadowed card turning past edge-on", [under, turning({}, [card({ shadow })])]],
      [
        "followers of a turning leader, one upright",
        led(
          turning(),
          rider([card({ color: "#ffff00", box: box(400, 400, 200, 200) }), outline("#00ff0080")]),
          rider([card({ color: "#ffffff", box: box(450, 100, 100, 100) })], {
            id: id(4),
            follow: { itemId: id(1), upright: true },
          }),
        ),
      ],
      [
        "text counting on it",
        [
          turning(
            {
              keyframes: [
                ...turning().keyframes!,
                { property: "countPermille", frame: 0, value: 0, easing: "linear" },
                { property: "countPermille", frame: 8, value: 1_000 },
              ],
            },
            [card(), number],
          ),
        ],
      ],
      [
        "a Lottie playing on it",
        [turning({}, [card(), { kind: "lottie", assetId: id(9), box: CARD, loop: true }])],
      ],
      [
        "a moving mask, and a panel kept sharp sharing its picture",
        [
          turning({ mask: { type: "ellipse", centre: [500, 500], rx: 250, ry: 250 } }),
          { ...turning({ motionBlur: false }), id: id(6) },
        ],
      ],
    ];
    for (const [name, items] of CASES)
      test(name, async () => {
        // A playing Lottie loads a picture per sample, 50 ms each, so it gets fewer.
        const lottie = name.includes("Lottie");
        const blur = lottie ? { ...BLURS[1]![1], samples: 2 } : BLURS[1]![1];
        const end = lottie ? 4 : 9;
        const reference = await framesOf(items, end, 64, 36, blur, true);
        const fast = await framesOf(items, end, 64, 36, blur, false, true);
        fast.frames.forEach((f, n) => expect(Buffer.compare(f, reference.frames[n]!)).toBe(0));
        // Nothing froze: each frame of the turn is its own picture.
        const seen = reference.frames.slice(1, 7).map((f) => Buffer.from(f).toString("base64"));
        expect(new Set(seen).size).toBe(seen.length);
      });

    describe("under a moving camera", () => {
      const depth = { rotationYMilliDegrees: 0 };
      const sweep = (
        property: "xPermille" | "rotationYMilliDegrees",
        from: number,
        to: number,
      ) => ({
        keyframes: [
          { property, frame: 1, value: from, easing: "linear" },
          { property, frame: 7, value: to },
        ],
      });
      const blue = [card({ color: "#0000ff", box: box(350, 300, 500, 500) }), outline("#00ff0080")];
      const items: Item[] = [
        under,
        { ...panel([card({ shadow }), number], {}, depth), depthPermille: 300 },
        { ...panel(blue, {}, depth), id: id(5), depthPermille: -100 },
        rider([card({ color: "#ffff00", box: box(400, 400, 100, 100) })]),
      ];
      const filmed = (camera: ReturnType<typeof sweep>, of = items) =>
        of.map((i) => leaderAttacher(of, camera)(i) as OverlayItem);
      const slide = sweep("xPermille", -200, 200);
      // Side by side at one depth, so the turn swaps which is nearer half-way.
      const pair: Item[] = [
        { ...panel([card({ box: box(100, 200, 500, 600) })], {}, depth), depthPermille: 0 },
        { ...panel(blue, {}, depth), id: id(5), depthPermille: 0 },
      ];
      const turn = sweep("rotationYMilliDegrees", -40_000, 40_000);
      const blur = BLURS[1]![1];
      let slideReference: ReturnType<typeof framesOf> | undefined;
      const slideFrames = () => (slideReference ??= framesOf(filmed(slide), 9, 64, 36, blur, true));

      for (const [name, shown, slow] of [
        ["a slide past items with no keys of their own", filmed(slide), slideFrames],
        [
          "a turn that swaps two items",
          filmed(turn, pair),
          () => framesOf(filmed(turn, pair), 9, 64, 36, blur, true),
        ],
      ] as const)
        test(name, async () => {
          const reference = await slow();
          const fast = await framesOf(shown, 9, 64, 36, blur, false, true);
          fast.frames.forEach((f, n) => expect(Buffer.compare(f, reference.frames[n]!)).toBe(0));
          const seen = reference.frames.slice(1, 7).map((f) => Buffer.from(f).toString("base64"));
          expect(new Set(seen).size).toBe(seen.length);
        });

      test("the nearer of two covers the other, before and after the swap", async () => {
        const { frames } = await framesOf(filmed(turn, pair), 9, 64, 36, NO_MOTION_BLUR, false);
        // Right of the middle, inside both cards. The left one is nearer once its side turns in.
        const middle = (18 * 64 + 34) * 4;
        expect([...frames[0]!.subarray(middle, middle + 3)]).not.toEqual([255, 0, 0]);
        expect([...frames[8]!.subarray(middle, middle + 3)]).toEqual([255, 0, 0]);
      });

      test("a render starting mid-move", async () => {
        const shown = filmed(slide);
        const whole = await slideFrames();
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
        for await (const px of source.frames)
          expect(Buffer.compare(px, whole.frames[n++]!)).toBe(0);
        expect(n).toBe(6);
      });
    });

    test("a render starting mid-turn", async () => {
      const blur = BLURS[1]![1];
      // The first thing drawn is what blur covers, with fills in flat grey, which must not be kept.
      const texture = { kind: "linearGradient" as const, colors: ["#ff8a5b", "#7b5cff"] };
      const items = [under, turning({}, [card({ shadow, texture })])];
      const whole = await framesOf(items, 9, 64, 36, blur, true);
      const source = graphicsFrames({
        items,
        startFrame: 4,
        endFrame: 6,
        width: 64,
        height: 36,
        blur,
        style: DEFAULT_STYLE_PRESET,
      });
      let n = 4;
      for await (const px of source.frames) expect(Buffer.compare(px, whole.frames[n++]!)).toBe(0);
      expect(n).toBe(6);
    });
  });
});

describe("enlarged layers are as sharp as those drawn at that size", () => {
  for (const { name, widths } of GROWN_CASES)
    test(name, async () => {
      const { grown, atSize } = await widths(null);
      expect(Math.abs(grown - atSize)).toBeLessThan(0.25);
    });
});

test("a project made before each look had its own pacing opens and draws the same", async () => {
  const { pacing } = DEFAULT_STYLE_PRESET;
  const patterns = ["build", "snap", "drift", "morph"] as const;
  const square = (r: number): [number, number][] => [
    [500 - r, 500 - r],
    [500 + r, 500 - r],
    [500 + r, 500 + r],
    [500 - r, 500 + r],
  ];
  for (const [look, motionFeel] of Object.entries(before.motionFeelBeforePace2)) {
    const items = patterns.map((name, i) => ({
      id: id(30 + i),
      kind: "graphics",
      range: { in: t(0), out: t(90) },
      transform: { ...IDENTITY, positionXPermille: -300 + i * 200 },
      layers: [
        {
          kind: "rect",
          box: { xPermille: 420, yPermille: 300, widthPermille: 160, heightPermille: 400 },
          color: "surface",
        },
        {
          kind: "text",
          box: { xPermille: 430, yPermille: 310, widthPermille: 140, heightPermille: 90 },
          text: name,
          color: "ink",
          role: "display",
          step: 0,
        },
        {
          kind: "shape",
          geometry: { type: "polygon", points: square(40) },
          morphTo: { type: "polygon", points: square(70) },
          stroke: "accent",
          strokeWidthPermille: 10,
        },
      ],
    }));
    const open = (project: object) => projectSchema.parse(JSON.parse(JSON.stringify(project)));
    const plain = open({
      id: id(1),
      name: "old",
      assets: [],
      look,
      // What the look itself held back then, on top of what it holds now.
      style: { pacing, motionFeel },
      sequences: [
        {
          id: id(2),
          name: "s",
          rate: { numerator: 30, denominator: 1 },
          width: 320,
          height: 180,
          audioSampleRate: 48_000,
          tracks: items.map((item, i) => ({ id: id(20 + i), kind: "graphics", items: [item] })),
        },
      ],
      activeSequenceId: id(2),
    });
    // An old look had no job easings, so only its own easing may shape these moves.
    const now = lookPreset(look);
    const old = { ...now, pacing, motionFeel } as typeof now;
    const saved = open(
      patterns.reduce(
        (p, name, i) =>
          applyCommands(p, motionPatternCommands(p.sequences[0]!, [id(30 + i)], name, {}, old))
            .project,
        plain,
      ),
    );
    expect(projectStyle(saved).pacing).toEqual(pacing);
    const frames = async (style: typeof old) => {
      const drawn: string[] = [];
      for (const startFrame of [2, 8, 30, 89]) {
        const { value } = await graphicsFrames({
          items: saved.sequences[0]!.tracks.flatMap((track) => track.items) as OverlayItem[],
          startFrame,
          endFrame: startFrame + 1,
          width: 320,
          height: 180,
          style,
          blur: NO_MOTION_BLUR,
          fps: 30,
        }).frames.next();
        drawn.push(Bun.hash(value!).toString());
      }
      return drawn;
    };
    const wanted = await frames(old);
    expect(new Set(wanted).size).toBeGreaterThan(2);
    expect({ look, frames: await frames(now) }).toEqual({ look, frames: wanted });
    const { style: _style, ...lookOnly } = saved;
    expect({ look, frames: await frames(projectStyle(lookOnly) as typeof old) }).toEqual({
      look,
      frames: wanted,
    });
    expect({ look, frames: await frames(projectStyle(saved) as typeof old) }).toEqual({
      look,
      frames: wanted,
    });
    // One saved shot length: 5 clashes with the fast looks, 2 with the slow ones.
    for (const shotDefaultS of [5, 2]) {
      const partial = open({ ...saved, style: { pacing: { shotDefaultS }, motionFeel } });
      const style = projectStyle(partial) as typeof old;
      expect(style.pacing.shotDefaultS).toBe(shotDefaultS);
      expect({ look, frames: await frames(style) }).toEqual({ look, frames: wanted });
    }
  }
});
