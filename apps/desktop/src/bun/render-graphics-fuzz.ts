// Seeded fixtures for the fast-vs-reference graphics test, shared by its two files so the
// small and large sizes run on separate test workers.
import { resolve } from "node:path";
import {
  DEFAULT_STYLE_PRESET,
  NO_MOTION_BLUR,
  type Keyframe,
  type MotionBlur,
  type OverlayItem,
} from "@ummea/core";
import { graphicsFrames } from "./render-graphics";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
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
    // Drawn last, so adding it kept every other item's shape.
    const blurSwitch = r() < 0.35 ? { motionBlur: r() < 0.75 ? false : true } : {};
    items.push({
      ...base,
      kind: "graphics",
      transform,
      layers,
      ...mask,
      ...keyframes,
      ...blurSwitch,
    });
  }
  return items;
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
