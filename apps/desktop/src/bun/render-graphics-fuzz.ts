// Seeded fixtures for the fast-vs-reference graphics test, shared by its two files so the
// small and large sizes run on separate test workers.
import { resolve } from "node:path";
import {
  DEFAULT_STYLE_PRESET,
  motionBlurFrom,
  NO_MOTION_BLUR,
  type Keyframe,
  type MotionBlur,
  type OverlayItem,
} from "@ummea/core";
import type { Card } from "./gpu";
import { graphicsFrames } from "./render-graphics";

export const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
export const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const LOTTIE = id(9);
const lottie = { [LOTTIE]: resolve(import.meta.dir, "fixtures/lottie-square.json") };

// mulberry32: a small seeded generator, so a failing seed replays exactly.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function fixture(seed: number, frames: number, count: number): OverlayItem[] {
  const r = rng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]) => xs[int(0, xs.length - 1)]!;
  const colour = () => pick(["#ffffff", "#ff5a36cc", "#36c5ff", "#10141880", "#ffd40022"]);
  const box = () => ({
    xPermille: int(-100, 700),
    yPermille: int(-100, 700),
    widthPermille: int(50, 500),
    heightPermille: int(50, 500),
  });
  const span = (): [number, number] => {
    const a = int(0, frames - 4);
    return [a, int(a + 3, frames)];
  };
  const keys = (len: number): Keyframe[] => {
    const out: Keyframe[] = [];
    const props = [
      ["positionXPermille", -400, 400],
      ["positionYPermille", -300, 300],
      ["rotationMilliDegrees", -90_000, 90_000],
      ["scaleXPermille", 300, 1_600],
      ["opacityPermille", 0, 1_000],
      ["drawPermille", 0, 1_000],
      ["maskScalePermille", 0, 1_500],
    ] as const;
    for (const [property, lo, hi] of props) {
      if (r() < 0.6) continue;
      const a = int(0, len - 1);
      const b = int(a, len);
      const easing = pick(["linear", "easeOut", "easeInOut", undefined]);
      out.push({ property, frame: a, value: int(lo, hi), ...(easing ? { easing } : {}) });
      // Sometimes a hold: equal values, so the item stops moving mid-way.
      out.push({ property, frame: b, value: r() < 0.2 ? out.at(-1)!.value : int(lo, hi) });
    }
    return out;
  };
  const items: OverlayItem[] = [];
  for (let n = 0; n < count; n++) {
    const [a, b] = span();
    const roll = r();
    const base = {
      id: id(100 + n),
      range: { in: t(a), out: t(b) },
    };
    const keyed = r() < 0.65;
    const keyframes = keyed ? { keyframes: keys(b - a) } : {};
    if (roll < 0.12) {
      const words = ["one", "two", "three"].map((text, w) => ({
        text,
        startFrame: w * 3,
        endFrame: w * 3 + 2,
        ...(w === 1 ? { lift: true as const } : {}),
      }));
      items.push({ ...base, kind: "caption", text: "one two three", words, ...keyframes });
      continue;
    }
    const transform = {
      positionXPermille: int(-200, 200),
      positionYPermille: int(-200, 200),
      scaleXPermille: int(500, 1_500),
      scaleYPermille: int(500, 1_500),
      rotationMilliDegrees: int(-30_000, 30_000),
      opacityPermille: pick([1_000, 1_000, 400, 30]),
    };
    const shadow =
      r() < 0.3
        ? {
            shadow: {
              color: "#000000aa",
              blurPermille: int(0, 40),
              offsetXPermille: int(-20, 20),
              offsetYPermille: int(-20, 20),
            },
          }
        : {};
    const layers =
      roll < 0.2
        ? [{ kind: "lottie" as const, assetId: LOTTIE, box: box(), loop: true }]
        : roll < 0.45
          ? [{ kind: "rect" as const, box: box(), color: colour(), ...shadow }]
          : roll < 0.65
            ? [
                {
                  kind: "text" as const,
                  box: box(),
                  text: "Designed type",
                  color: colour(),
                  fontSizePermille: int(40, 200),
                  ...shadow,
                },
              ]
            : [
                {
                  kind: "shape" as const,
                  geometry: pick([
                    {
                      type: "line" as const,
                      points: [
                        [int(0, 500), int(0, 1_000)],
                        [int(500, 1_000), int(0, 1_000)],
                      ] as [number, number][],
                    },
                    {
                      type: "ellipse" as const,
                      centre: [int(200, 800), int(200, 800)] as [number, number],
                      rx: int(20, 300),
                      ry: int(20, 300),
                    },
                  ]),
                  stroke: colour(),
                  strokeWidthPermille: int(5, 60),
                  ...(r() < 0.5 ? { fill: colour() } : {}),
                  ...(r() < 0.5 ? { rotationMilliDegrees: int(-90_000, 90_000) } : {}),
                  ...shadow,
                },
              ];
    const mask =
      r() < 0.2
        ? {
            mask: {
              type: "ellipse" as const,
              centre: [500, 500] as [number, number],
              rx: 300,
              ry: 250,
            },
            ...(r() < 0.5 ? { maskInvert: true } : {}),
          }
        : {};
    // By item index, not r(), so adding textures kept every other item's shape.
    const texture = FUZZ_TEXTURES[n % FUZZ_TEXTURES.length];
    const textured = texture
      ? layers.map((l) => (l.kind === "lottie" ? l : { ...l, texture }))
      : layers;
    // Drawn last, so adding it kept every other item's shape.
    const blurSwitch = r() < 0.35 ? { motionBlur: r() < 0.75 ? false : true } : {};
    items.push({
      ...base,
      kind: "graphics",
      transform,
      layers: textured,
      ...mask,
      ...keyframes,
      ...blurSwitch,
    });
  }
  // A particle emitter mid-stack: it changes every frame with no keyframes.
  items.splice(Math.floor(count / 2), 0, {
    id: id(99),
    kind: "graphics",
    range: { in: t(0), out: t(frames) },
    transform: { ...IDENTITY, opacityPermille: 700 },
    layers: [
      {
        ...EMBERS,
        seed,
        ratePerSecond: 90,
        source: { type: "line", from: [100, 0], to: [100, 1_000] },
        sizePermille: [60, 20],
      },
    ],
  });
  // Moves across a mask held still in the frame; inverted on one seed of each size.
  items.push({
    id: id(98),
    kind: "graphics",
    range: { in: t(0), out: t(frames) },
    transform: IDENTITY,
    layers: [
      {
        kind: "rect",
        box: { xPermille: 300, yPermille: 350, widthPermille: 400, heightPermille: 300 },
        color: "#36c5ff",
      },
    ],
    keyframes: [
      { property: "positionXPermille", frame: 0, value: -400 },
      { property: "positionXPermille", frame: frames - 1, value: 400 },
      { property: "rotationMilliDegrees", frame: 0, value: 0 },
      { property: "rotationMilliDegrees", frame: frames - 1, value: 60_000 },
    ],
    mask: { type: "ellipse", centre: [450, 500], rx: 350, ry: 250 },
    maskStill: true,
    ...(seed % 4 >= 2 ? { maskInvert: true } : {}),
  });
  return items;
}

// Fill textures cycled over items; every fourth stays flat.
const FUZZ_TEXTURES = [
  {
    kind: "noise" as const,
    seed: 9,
    scalePermille: 6,
    colors: ["#101418", "#ff5a36cc", "#fff1c1"],
  },
  {
    kind: "halftone" as const,
    scalePermille: 18,
    dotPermille: 600,
    angleDeg: 30,
    colors: ["#36c5ff"],
  },
  undefined,
  { kind: "stripes" as const, scalePermille: 25, angleDeg: -45, colors: ["#ffffff", "#ffd40022"] },
];

export const IDENTITY = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};
type ParticlesLayer = Extract<
  Extract<OverlayItem, { kind: "graphics" }>["layers"][number],
  { kind: "particles"; ratePerSecond: number }
>;

// Embers blown in from the left edge, rising a little as they cool.
const EMBERS: ParticlesLayer = {
  kind: "particles",
  seed: 1,
  source: { type: "line", from: [-15, 400], to: [-15, 860] },
  ratePerSecond: 240,
  lifetimeMs: 1_800,
  lifetimeSpreadPermille: 450,
  speedPermille: 850,
  speedSpreadPermille: 550,
  directionDeg: -4,
  spreadDeg: 34,
  gravityPermille: -330,
  sizePermille: [6, 1.5],
  opacityPermille: [0, 1_000, 700, 0],
  // Repeats weight the mix towards orange, with few white-hot ones.
  colors: ["#ff7a1a", "#ff7a1a", "#e8401c", "#e8401c", "#ffb347", "#b8290f", "#fff1c1"],
  shape: "streak",
};

// A left-to-right ember-and-dust sweep behind a wordmark, on a warm near-black ground.
export function emberSweep(frames = 60, seed = 1): OverlayItem[] {
  const range = { in: t(0), out: t(frames) };
  return [
    {
      id: id(1),
      kind: "graphics",
      range,
      transform: IDENTITY,
      layers: [
        {
          kind: "rect",
          box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
          color: "#120c0b",
        },
      ],
    },
    {
      id: id(2),
      kind: "graphics",
      range,
      transform: IDENTITY,
      layers: [
        {
          kind: "particles",
          seed: seed + 1,
          source: {
            type: "area",
            box: { xPermille: -50, yPermille: 150, widthPermille: 1_100, heightPermille: 800 },
          },
          ratePerSecond: 70,
          lifetimeMs: 3_000,
          lifetimeSpreadPermille: 400,
          speedPermille: 70,
          speedSpreadPermille: 600,
          directionDeg: -15,
          spreadDeg: 120,
          driftPermille: 30,
          sizePermille: [3, 6],
          opacityPermille: [0, 450, 0],
          colors: ["#c9b9a6", "#8f8378"],
          shape: "dot",
        },
        { ...EMBERS, seed },
        // A few white-hot sparks, faster than the rest.
        {
          ...EMBERS,
          seed: seed + 3,
          ratePerSecond: 22,
          lifetimeMs: 1_100,
          speedPermille: 1_350,
          spreadDeg: 18,
          sizePermille: [8, 2],
          colors: ["#fff6d8", "#ffd27a"],
        },
      ],
    },
    {
      id: id(3),
      kind: "graphics",
      range,
      transform: IDENTITY,
      layers: [
        {
          kind: "text",
          box: { xPermille: 100, yPermille: 400, widthPermille: 800, heightPermille: 200 },
          text: "EMBERFALL",
          color: "#fff7ea",
          role: "display",
          step: 6,
          weight: 900,
          align: "centre",
        },
      ],
    },
  ];
}

export async function framesOf(
  items: OverlayItem[],
  end: number,
  width: number,
  height: number,
  blur: MotionBlur,
  reference: boolean,
  alwaysSnapshot = false,
  blurByDefault?: boolean,
  card: Card | null = null,
) {
  const source = graphicsFrames({
    items,
    endFrame: end,
    width,
    height,
    blur,
    style: DEFAULT_STYLE_PRESET,
    lottie,
    fps: 30,
    reference,
    alwaysSnapshot,
    card,
    ...(blurByDefault === undefined ? {} : { blurByDefault }),
  });
  const out: Uint8Array[] = [];
  for await (const px of source.frames) out.push(px.slice());
  return { frames: out, stats: source.stats() };
}

export const BLURS: [string, MotionBlur][] = [
  ["no blur", NO_MOTION_BLUR],
  ["centred blur", { samples: 8, shutter: 0.5, start: "centred" }],
  ["frame blur", { samples: 5, shutter: 0.9, start: "frame" }],
];
// The default: more samples for what moves far.
export const AUTO_BLUR = motionBlurFrom(DEFAULT_STYLE_PRESET.motion);
export const SIZES = [
  { width: 64, height: 36, frames: 16, count: 12, seeds: [1, 2] },
  { width: 480, height: 270, frames: 8, count: 10, seeds: [7, 8] },
];

export type FuzzSize = (typeof SIZES)[number];

// Byte-compares fast and reference frames for every seed of one size; throws on the first miss.
export async function fastEqualsReference(
  { width, height, frames, count, seeds }: FuzzSize,
  blur: MotionBlur,
  blurByDefault?: boolean,
) {
  for (const seed of seeds) {
    const items = fixture(seed, frames, count);
    const ref = await framesOf(items, frames, width, height, blur, true, false, blurByDefault);
    // Even seeds reuse the snapshot whenever valid; odd ones only when it measured cheaper.
    const always = seed % 2 === 0;
    const fast = await framesOf(items, frames, width, height, blur, false, always, blurByDefault);
    for (let f = 0; f < frames; f++) {
      const differ = Buffer.compare(fast.frames[f]!, ref.frames[f]!) !== 0;
      if (differ) throw new Error(`seed ${seed} frame ${f} (snapshot always: ${always}): differs`);
    }
  }
}

// How many pixels the upright edges of white layers take from a tenth to nine tenths solid, on average
// along rows. Edges nearer level are left out, as a row crosses those at a slant.
function edgeWidth(px: Uint8Array, width: number, height: number): number {
  const [low, high] = [25.5, 229.5];
  const widths: number[] = [];
  for (let y = 2; y < height - 2; y++) {
    const at = (x: number, row = y) => px[(row * width + x) * 4 + 3]!;
    const upright = (x: number) =>
      2 * Math.abs(at(x, y + 2) - at(x, y - 2)) < Math.abs(at(x + 1) - at(x - 1));
    let from: number | undefined;
    for (let x = 1; x < width; x++) {
      const [a, b] = [at(x - 1), at(x)];
      const reaches = (level: number) => x - 1 + (level - a) / (b - a);
      if (a < low && b >= low) from = reaches(low);
      else if (b < a) from = undefined;
      if (from !== undefined && b >= high) {
        const middle = Math.round((from + reaches(high)) / 2);
        if (upright(middle)) widths.push(reaches(high) - from);
        from = undefined;
      }
    }
  }
  if (!widths.length) throw new Error("no whole edge in the frame");
  return widths.reduce((sum, w) => sum + w, 0) / widths.length;
}

const ZOOM = 16;
type Layer = Extract<OverlayItem, { kind: "graphics" }>["layers"][number];
// White layers `k` times their size about the frame's middle.
const GROWN: [string, (k: number) => Layer][] = [
  [
    "a shape",
    (k) => ({
      kind: "shape",
      geometry: { type: "ellipse", centre: [500, 500], rx: 25 * k, ry: 25 * k },
      stroke: "#ffffff",
      strokeWidthPermille: k,
      fill: "#ffffff",
    }),
  ],
  [
    "a thin line",
    (k) => ({
      kind: "shape",
      geometry: { type: "ellipse", centre: [500, 500], rx: 25 * k, ry: 25 * k },
      stroke: "#ffffff",
      strokeWidthPermille: 4 * k,
    }),
  ],
  [
    "a wide title",
    (k) => ({
      kind: "text",
      box: {
        xPermille: 500 - 500 * k,
        yPermille: 500 - 60 * k,
        widthPermille: 1_000 * k,
        heightPermille: 200 * k,
      },
      text: "HILTI HILTI HILTI HILTI HILTI",
      color: "#ffffff",
      fontSizePermille: 100 * k,
      weight: 700,
      align: "centre",
    }),
  ],
];

// Each layer enlarged by its item, flat and in an item that turns in 3D later on, against the same layer
// drawn at that size.
export const GROWN_CASES = GROWN.flatMap(([name, layerAt]) =>
  [false, true].map((turns) => ({
    name: turns ? `${name} in an item that turns` : name,
    widths: async (card: Card | null) => {
      const [width, height] = [320, 180];
      const widthOf = async (k: number, scale: number, turning: boolean) => {
        const item: OverlayItem = {
          id: id(1),
          kind: "graphics",
          range: { in: t(0), out: t(8) },
          transform: {
            ...IDENTITY,
            scaleXPermille: 1_000 * scale,
            scaleYPermille: 1_000 * scale,
            // Off the pixel grid, so rows cross the edge at every part of a pixel.
            rotationMilliDegrees: 2_000,
          },
          layers: [layerAt(k)],
          ...(turning && {
            keyframes: [
              { property: "rotationYMilliDegrees", frame: 4, value: 0, easing: "linear" },
              { property: "rotationYMilliDegrees", frame: 7, value: 5_000 },
            ],
          }),
        };
        const { frames } = graphicsFrames({
          items: [item],
          endFrame: 1,
          width,
          height,
          blur: NO_MOTION_BLUR,
          style: DEFAULT_STYLE_PRESET,
          card,
        });
        const [px] = await Array.fromAsync(frames);
        return edgeWidth(px!, width, height);
      };
      return { grown: await widthOf(1, ZOOM, turns), atSize: await widthOf(ZOOM, 1, false) };
    },
  })),
);
