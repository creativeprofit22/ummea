// The light glowing layers give off, as a picture that brightens what lies behind it: each layer is drawn
// alone, blurred at several sizes and added up, then hidden where something is in front. The graphics card
// does the same with the same numbers (render-graphics-card-light.ts).
import { type Canvas, createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import {
  fromLinear,
  glowGrain,
  glowNoise,
  GRAIN,
  type GlowRoom,
  glowSizes,
  type GlowStep,
  hotAt,
  NOISE_SIDE,
  type OverlayItem,
  softLimit,
  toLinear,
} from "@ummea/core";
import { drawnBox, type Rect, sampleGroups } from "./render-graphics-blur";
import type { CardSample } from "./render-graphics-card";
import { cleared } from "./render-graphics-paint";

const LINEAR = Float32Array.from({ length: 256 }, (_, n) => toLinear(n / 255));
// By square root, as dark levels lie closest.
const STEPS = 8192;
const ENCODED = Float32Array.from(
  { length: STEPS + 1 },
  (_, n) => 255 * fromLinear((n / STEPS) ** 2),
);
const tile = (value: (x: number, y: number, colour: number) => number) =>
  Float32Array.from({ length: NOISE_SIDE ** 2 * 3 }, (_, n) => {
    const at = Math.floor(n / 3);
    return value(at % NOISE_SIDE, Math.floor(at / NOISE_SIDE), n % 3);
  });
// Made when first needed, as it takes a moment.
let noises: { fine: Float32Array; grain: Float32Array } | null = null;

// Red, green and blue as light, three numbers a pixel.
type Level = { w: number; h: number; px: Float32Array };
// What a step gives off over a box of the room; hot is how far each pixel burns towards white.
type Lit = { box: Rect; light: Level; hot: Float32Array | null };
// Equal keys draw the same.
export type KeyOf = (item: OverlayItem, at: number, frame: number) => string;
// The times to draw a step's source at.
export type SourceTimes = (step: GlowStep, times: readonly number[]) => readonly number[];
type DrawItems = (
  c: SKRSContext2D,
  items: readonly OverlayItem[],
  at: number,
  frame: number,
) => void;

// The times the items differ at, each with how many of the times it stands for.
export function momentsOf(
  items: readonly OverlayItem[],
  frame: number,
  times: readonly number[],
  keyOf: KeyOf,
): CardSample[] {
  const keys = times.map((at) => items.map((i) => keyOf(i, at, frame)));
  return sampleGroups(keys.map((k) => k.join())).map(({ s, weight }) => ({
    at: times[s]!,
    keys: keys[s]!,
    weight,
  }));
}
export const keyOfMoments = (moments: readonly CardSample[]): string =>
  moments.map(({ keys, weight }) => `${weight}*${keys.join()}`).join("|");

export const blackFrame = (width: number, height: number): Uint8Array => {
  const out = new Uint8Array(width * height * 4);
  new Uint32Array(out.buffer).fill(0xff000000);
  return out;
};

const levelOf = (w: number, h: number): Level => ({ w, h, px: new Float32Array(w * h * 3) });

function halved({ w, h, px }: Level): Level {
  const out = levelOf(w / 2, h / 2);
  const row = w * 3;
  for (let y = 0, to = 0; y < h; y += 2)
    for (let x = 0; x < row; x += 6)
      for (let k = 0; k < 3; k++) {
        const at = y * row + x + k;
        out.px[to++] = (px[at]! + px[at + 3]! + px[at + row]! + px[at + row + 3]!) / 4;
      }
  return out;
}

// Nothing lies outside the picture, so the weights that fall there add nothing.
function blurred({ w, h, px }: Level, weights: readonly number[]): Level {
  const across = levelOf(w, h);
  const out = levelOf(w, h);
  const row = w * 3;
  for (let y = 0; y < h; y++)
    for (let n = 1 - weights.length; n < weights.length; n++) {
      const weight = weights[Math.abs(n)]!;
      const from = y * row;
      const shift = n * 3;
      const end = Math.min(row, row - shift);
      for (let x = Math.max(0, -shift); x < end; x++)
        across.px[from + x]! += weight * px[from + x + shift]!;
    }
  for (let y = 0; y < h; y++)
    for (let n = 1 - weights.length; n < weights.length; n++) {
      if (y + n < 0 || y + n >= h) continue;
      const weight = weights[Math.abs(n)]!;
      const from = (y + n) * row;
      const to = y * row;
      for (let x = 0; x < row; x++) out.px[to + x]! += weight * across.px[from + x]!;
    }
  return out;
}

// `small` enlarged twice, smoothly, plus `own` times its share.
function enlargedOnto(small: Level | null, own: Level, share: number): Level {
  const { w, h, px } = own;
  if (!small) {
    for (let n = 0; n < px.length; n++) px[n]! *= share;
    return own;
  }
  const { w: sw, h: sh, px: from } = small;
  for (let y = 0; y < h; y++) {
    const near = (y >> 1) * sw * 3;
    const far = Math.min(sh - 1, Math.max(0, (y >> 1) + (y & 1 ? 1 : -1))) * sw * 3;
    for (let x = 0; x < w; x++) {
      const beside = (x >> 1) * 3;
      const next = Math.min(sw - 1, Math.max(0, (x >> 1) + (x & 1 ? 1 : -1))) * 3;
      const at = (y * w + x) * 3;
      for (let k = 0; k < 3; k++)
        px[at + k] =
          px[at + k]! * share +
          (9 * from[near + beside + k]! +
            3 * from[near + next + k]! +
            3 * from[far + beside + k]! +
            from[far + next + k]!) /
            16;
    }
  }
  return own;
}

// drawInRoom draws at the room's working size, drawItems on the frame.
export function lightPainter(
  width: number,
  height: number,
  room: GlowRoom,
  drawInRoom: DrawItems,
  drawItems: DrawItems,
  keyOf: KeyOf,
  sourceTimes: SourceTimes,
) {
  const shrink = height / room.height;
  const scratch = createCanvas(1, 1);
  const cover = createCanvas(1, 1);
  const sum = new Float32Array(width * height * 3);
  // Each step's last light, so one holding still under something moving is blurred once.
  const kept = new Map<string, { key: string; lit: Lit | null }>();

  // Draws the items at each moment they differ in: `use` gets the premultiplied pixels and their share.
  const drawEach = (
    canvas: Canvas,
    items: readonly OverlayItem[],
    frame: number,
    moments: readonly CardSample[],
    paint: () => SKRSContext2D,
    draw: DrawItems,
    use: (px: Uint8Array, share: number) => void,
  ) => {
    const whole = moments.reduce((n, m) => n + m.weight, 0);
    for (const { at, weight } of moments) {
      const ctx = paint();
      ctx.save();
      draw(ctx, items, at, frame);
      ctx.restore();
      use(canvas.data(), weight / whole);
    }
  };

  // How solid the items are over the frame, 0 to 1.
  const coverOf = (
    items: readonly OverlayItem[],
    frame: number,
    times: readonly number[],
  ): Float32Array | null => {
    if (!items.length) return null;
    const out = new Float32Array(width * height);
    const paint = () => cleared(cover, width, height);
    drawEach(
      cover,
      items,
      frame,
      momentsOf(items, frame, times, keyOf),
      paint,
      drawItems,
      (px, share) => {
        const each = share / 255;
        for (let n = 0, at = 3; n < out.length; n++, at += 4)
          if (px[at] !== 0) out[n]! += px[at]! * each;
      },
    );
    return out;
  };

  // The source averaged over the shutter, as light, over a box with room for its reach.
  const sourceOf = (
    { source, light }: GlowStep,
    grid: number,
    frame: number,
    moments: readonly CardSample[],
  ): { box: Rect; level: Level } | null => {
    const { w: rw, h: rh, margin } = room;
    let total: Float32Array | null = null;
    let single: Uint8Array | null = null;
    let area: Rect | null = null;
    const paint = () => {
      const ctx = cleared(scratch, rw, rh);
      ctx.translate(margin, margin);
      return ctx;
    };
    drawEach(scratch, source, frame, moments, paint, drawInRoom, (px, share) => {
      const box = drawnBox(px, rw, rh);
      if (!box) return;
      if (area) {
        const [x, y] = [Math.min(area.x, box.x), Math.min(area.y, box.y)];
        const [right, bottom] = [
          Math.max(area.x + area.w, box.x + box.w),
          Math.max(area.y + area.h, box.y + box.h),
        ];
        area = { x, y, w: right - x, h: bottom - y };
      } else area = box;
      if (share === 1) return void (single = px);
      total ??= new Float32Array(rw * rh * 4);
      for (let y = box.y; y < box.y + box.h; y++)
        for (let n = (y * rw + box.x) * 4, end = n + box.w * 4; n < end; n++)
          total[n]! += px[n]! * share;
    });
    const drawn = area as Rect | null;
    const px = (single ?? total) as Uint8Array | Float32Array | null;
    if (!drawn || !px) return null;
    const reach = (light.reachPermille * room.height) / 1000 + 1;
    const down = (n: number) => Math.max(0, grid * Math.floor((n - reach) / grid));
    const up = (n: number, most: number) => Math.min(most, grid * Math.ceil((n + reach) / grid));
    const [x, y] = [down(drawn.x), down(drawn.y)];
    const box = { x, y, w: up(drawn.x + drawn.w, rw) - x, h: up(drawn.y + drawn.h, rh) - y };
    const level = levelOf(box.w, box.h);
    for (let row = drawn.y; row < drawn.y + drawn.h; row++)
      for (let col = drawn.x; col < drawn.x + drawn.w; col++) {
        const from = (row * rw + col) * 4;
        const alpha = px[from + 3]!;
        if (alpha === 0) continue;
        const to = ((row - y) * box.w + col - x) * 3;
        for (let k = 0; k < 3; k++)
          level.px[to + k] =
            alpha === 255 && single
              ? LINEAR[px[from + k]!]!
              : (toLinear(Math.min(1, px[from + k]! / alpha)) * alpha) / 255;
      }
    return { box, level };
  };

  const lightOf = (step: GlowStep, frame: number, moments: readonly CardSample[]): Lit | null => {
    const { strength, reachPermille, hot } = step.light;
    const { weights, shares } = glowSizes((reachPermille * room.height) / 1000);
    const made = sourceOf(step, 2 ** (shares.length - 1), frame, moments);
    if (!made) return null;
    const levels = [made.level];
    for (let n = 1; n < shares.length; n++) levels.push(halved(levels[n - 1]!));
    let light: Level | null = null;
    let burn: Float32Array | null = null;
    for (let n = shares.length - 1; n >= 0; n--) {
      const own = blurred(levels[n]!, weights);
      if (n === 0 && hot > 0) {
        burn = new Float32Array(own.w * own.h);
        for (let i = 0, at = 0; i < burn.length; i++, at += 3) {
          const most = Math.max(own.px[at]!, own.px[at + 1]!, own.px[at + 2]!);
          if (most > 0) burn[i] = hotAt(most * strength, hot);
        }
      }
      light = enlargedOnto(light, own, shares[n]! * strength);
    }
    return { box: made.box, light: light!, hot: burn };
  };

  const keptLightOf = (step: GlowStep, frame: number, times: readonly number[]) => {
    const slot = step.source[0]!.id;
    const moments = momentsOf(step.source, frame, sourceTimes(step, times), keyOf);
    const key = `${step.light.strength}|${keyOfMoments(moments)}`;
    const known = kept.get(slot);
    if (known?.key === key) return known.lit;
    const lit = lightOf(step, frame, moments);
    kept.set(slot, { key, lit });
    return lit;
  };

  // Where a row or column of the frame falls in a box of the room: the texel before it, and how far on.
  const placesIn = (count: number, start: number, size: number) => {
    const before = new Int32Array(count);
    const on = new Float32Array(count);
    for (let n = 0; n < count; n++) {
      const at = (n + 0.5) / shrink + room.margin - 0.5 - start;
      before[n] = at < -1 || at >= size ? -2 : Math.floor(at);
      on[n] = at - Math.floor(at);
    }
    return { before, on };
  };

  const add = (lit: Lit, own: Float32Array | null) => {
    const { box, light, hot } = lit;
    const { w, h, px } = light;
    const across = placesIn(width, box.x, w);
    const down = placesIn(height, box.y, h);
    for (let y = 0; y < height; y++) {
      const top = down.before[y]!;
      if (top < -1) continue;
      const fy = down.on[y]!;
      const rowA = top >= 0 ? top * w : -1;
      const rowB = top + 1 < h ? (top + 1) * w : -1;
      for (let x = 0; x < width; x++) {
        const left = across.before[x]!;
        if (left < -1) continue;
        const fx = across.on[x]!;
        const inLeft = left >= 0;
        const inRight = left + 1 < w;
        const a = rowA >= 0 && inLeft ? (1 - fx) * (1 - fy) : 0;
        const b = rowA >= 0 && inRight ? fx * (1 - fy) : 0;
        const c = rowB >= 0 && inLeft ? (1 - fx) * fy : 0;
        const d = rowB >= 0 && inRight ? fx * fy : 0;
        const [i, j] = [
          Math.max(0, rowA) + Math.max(0, left),
          Math.max(0, rowB) + Math.max(0, left),
        ];
        const step = inLeft && inRight ? 1 : 0;
        const at = (y * width + x) * 3;
        const solid = own ? own[y * width + x]! : 0;
        const white =
          hot && solid > 0
            ? solid * (a * hot[i]! + b * hot[i + step]! + c * hot[j]! + d * hot[j + step]!)
            : 0;
        for (let k = 0; k < 3; k++) {
          const falls =
            a * px[i * 3 + k]! +
            b * px[(i + step) * 3 + k]! +
            c * px[j * 3 + k]! +
            d * px[(j + step) * 3 + k]!;
          sum[at + k] = (sum[at + k]! + falls) * (1 - solid) + white;
        }
      }
    }
  };
  const hide = (over: Float32Array) => {
    for (let n = 0, at = 0; n < over.length; n++, at += 3) {
      const clear = 1 - over[n]!;
      if (clear === 1) continue;
      sum[at]! *= clear;
      sum[at + 1]! *= clear;
      sum[at + 2]! *= clear;
    }
  };

  const finished = (): Uint8Array => {
    const out = blackFrame(width, height);
    const { fine, grain } = (noises ??= { fine: tile(glowNoise), grain: tile(glowGrain) });
    const levels = [0, 0, 0];
    for (let y = 0, at = 0; y < height; y++) {
      const noise = (y % NOISE_SIDE) * NOISE_SIDE * 3;
      for (let x = 0; x < width; x++, at += 3) {
        const most = Math.max(sum[at]!, sum[at + 1]!, sum[at + 2]!);
        if (most <= 0) continue;
        const limit = softLimit(most);
        const to = (y * width + x) * 4;
        for (let k = 0; k < 3; k++) {
          const place = STEPS * Math.sqrt(Math.max(0, sum[at + k]! * limit));
          const before = Math.floor(place);
          levels[k] =
            ENCODED[before]! +
            (place - before) * (ENCODED[Math.min(STEPS, before + 1)]! - ENCODED[before]!);
        }
        // Less of it where the light runs out.
        const share = Math.min(1, Math.max(levels[0]!, levels[1]!, levels[2]!) / GRAIN);
        for (let k = 0; k < 3; k++) {
          const n = noise + (x % NOISE_SIDE) * 3 + k;
          out[to + k] = Math.min(255, Math.max(0, levels[k]! + fine[n]! + share * grain[n]!));
        }
      }
    }
    return out;
  };

  // The light over the frame as opaque pixels, black where there is none.
  return (steps: readonly GlowStep[], frame: number, times: readonly number[]): Uint8Array => {
    const used = new Set(steps.map((s) => s.source[0]!.id));
    for (const slot of kept.keys()) if (!used.has(slot)) kept.delete(slot);
    let any = false;
    sum.fill(0);
    for (const step of steps) {
      const lit = keptLightOf(step, frame, times);
      if (lit) {
        add(lit, coverOf(step.source, frame, times));
        any = true;
      }
      if (!any) continue;
      const over = coverOf(step.over, frame, times);
      if (over) hide(over);
    }
    return any ? finished() : blackFrame(width, height);
  };
}
