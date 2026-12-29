// Motion blur for graphics frames: sample times, the drawn region and the pixel average.
import type { MotionBlur } from "@ummea/core";

// Blur region margin past the moving items' drawn pixels, against faint edges rounding to 0.
const REGION_MARGIN = 2;

export type Rect = { x: number; y: number; w: number; h: number };

// The part of a box inside a w x h picture.
export const inside = ({ x, y, w, h }: Rect, width: number, height: number): Rect | null => {
  const [left, top] = [Math.max(0, x), Math.max(0, y)];
  const [right, bottom] = [Math.min(width, x + w), Math.min(height, y + h)];
  return right > left && bottom > top
    ? { x: left, y: top, w: right - left, h: bottom - top }
    : null;
};

// Sub-frame offsets in frames, fixed per sample (diffusion-studio-2 @9186df4 encoder.mjs:41-57,
// blobbies runtime.mjs:72-78): centred straddles the frame; "frame" opens at it, so hits land clean.
export function blurOffsets(blur: MotionBlur): number[] {
  const n = blur.samples;
  return Array.from({ length: n }, (_, s) =>
    blur.start === "frame" ? (blur.shutter * (s + 0.5)) / n : blur.shutter * ((s + 0.5) / n - 0.5),
  );
}

// A form's dots cross tens of pixels while the shutter is open: with fewer moments each leaves a row of
// beads, not a streak.
const FORM_SAMPLES = 24;
export const formBlur = (blur: MotionBlur): MotionBlur => ({
  ...blur,
  samples: Math.max(blur.samples, FORM_SAMPLES),
});

// Sample groups: runs of equal keys draw once, weighted by the run length.
export const sampleGroups = (subKeys: readonly string[]) => {
  const out: { s: number; weight: number }[] = [];
  for (let s = 0; s < subKeys.length;) {
    let weight = 1;
    while (subKeys[s + weight] === subKeys[s]) weight++;
    out.push({ s, weight });
    s += weight;
  }
  return out;
};

// Bounding box of the non-transparent pixels of premultiplied RGBA (any non-zero byte means
// non-zero alpha), grown by the margin; null when nothing is drawn.
export function drawnBox(data: Uint8Array, width: number, height: number): Rect | null {
  const px =
    data.byteOffset % 4 === 0
      ? new Uint32Array(data.buffer, data.byteOffset, width * height)
      : new Uint32Array(data.slice().buffer);
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const nothing = Buffer.alloc(width * 4);
  let x0 = width;
  let x1 = -1;
  let y0 = height;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    // Most rows are often empty, and comparing bytes is much faster than walking the pixels.
    if (bytes.compare(nothing, 0, width * 4, row * 4, (row + width) * 4) === 0) continue;
    let a = 0;
    while (a < x0 && px[row + a] === 0) a++;
    x0 = a;
    let b = width - 1;
    while (b > x1 && px[row + b] === 0) b--;
    x1 = b;
    if (y < y0) y0 = y;
    y1 = y;
  }
  if (x1 < 0) return null;
  const x = Math.max(0, x0 - REGION_MARGIN);
  const y = Math.max(0, y0 - REGION_MARGIN);
  return {
    x,
    y,
    w: Math.min(width, x1 + 1 + REGION_MARGIN) - x,
    h: Math.min(height, y1 + 1 + REGION_MARGIN) - y,
  };
}

// One blur sample of a region: its pixel (x, y) starts at px[at + y * stride + x * 4].
export type BlurSample = { px: Uint8Array; at: number; stride: number; weight: number };

const words = (px: Uint8Array) =>
  px.byteOffset % 4 === 0
    ? new Uint32Array(px.buffer, px.byteOffset, px.byteLength >>> 2)
    : new Uint32Array(px.slice().buffer);

// Premultiplied integer average over r, written into out (a 4-byte aligned frame `width` pixels
// wide), so transparent samples add no dark fringe. n is the sum of the weights. Pixels equal in
// every sample, most of them, are copied without the arithmetic, which would return them exactly.
export function blurAverage(
  out: Uint8Array,
  width: number,
  r: Rect,
  samples: readonly BlurSample[],
  n: number,
): void {
  const to = new Uint32Array(out.buffer, out.byteOffset, out.byteLength >>> 2);
  const count = samples.length;
  const px = samples.map((s) => words(s.px));
  const rows = new Int32Array(count);
  const first = px[0]!;
  for (let y = 0; y < r.h; y++) {
    for (let k = 0; k < count; k++) rows[k] = (samples[k]!.at + y * samples[k]!.stride) >>> 2;
    const row = (r.y + y) * width + r.x;
    for (let x = 0; x < r.w; x++) {
      const word = first[rows[0]! + x]!;
      let k = 1;
      while (k < count && px[k]![rows[k]! + x] === word) k++;
      if (k === count) {
        to[row + x] = word >>> 24 === 0 ? 0 : word;
        continue;
      }
      let a = 0;
      let red = 0;
      let green = 0;
      let blue = 0;
      for (k = 0; k < count; k++) {
        const w = px[k]![rows[k]! + x]!;
        const wa = (w >>> 24) * samples[k]!.weight;
        a += wa;
        red += (w & 255) * wa;
        green += ((w >>> 8) & 255) * wa;
        blue += ((w >>> 16) & 255) * wa;
      }
      to[row + x] =
        a === 0
          ? 0
          : (Math.round(red / a) |
              (Math.round(green / a) << 8) |
              (Math.round(blue / a) << 16) |
              (Math.round(a / n) << 24)) >>>
            0;
    }
  }
}
