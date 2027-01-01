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

// When the shutter opens and closes round a frame.
export const shutterAt = (
  { samples, shutter, start }: MotionBlur,
  frame: number,
): readonly [open: number, close: number] => {
  if (samples <= 1) return [frame, frame];
  const open = start === "frame" ? frame : frame - shutter / 2;
  return [open, open + shutter];
};

// A form's dots cross tens of pixels while the shutter is open: with fewer moments each leaves a row of
// beads, not a streak.
const FORM_SAMPLES = 24;
export const formBlur = (blur: MotionBlur): MotionBlur => ({
  ...blur,
  samples: Math.max(blur.samples, FORM_SAMPLES),
});

// The moments of a frame. `times` are as many as its fastest item needs. An item that needs fewer keeps its
// own, each held across several of those, so what moves beside it doesn't change it.
export type FrameMoments = {
  times: readonly number[];
  // A glowing layer drawn alone has its item's.
  ownOf: (id: string) => readonly number[];
};

// counts: the moments each item needs, by id.
export function frameMoments(
  blur: MotionBlur,
  frame: number,
  counts: ReadonlyMap<string, number>,
): FrameMoments {
  const most = Math.max(blur.samples, ...counts.values());
  const made = new Map<number, readonly number[]>();
  const timesFor = (samples: number) => {
    let times = made.get(samples);
    if (!times)
      made.set(samples, (times = blurOffsets({ ...blur, samples }).map((o) => frame + o)));
    return times;
  };
  const times = timesFor(most);
  // A set number is every item's.
  if (blur.most === undefined) return { times, ownOf: () => times };
  const own = new Map<string, readonly number[]>();
  for (const [id, count] of counts) {
    let fits = count;
    while (most % fits) fits++;
    own.set(id, timesFor(fits));
  }
  return {
    times,
    ownOf: (id) => own.get(id) ?? own.get(id.slice(0, id.lastIndexOf("/"))) ?? times,
  };
}

// When an item with these moments of its own is drawn for one of the frame's; any other time is kept.
export function heldTime(times: readonly number[], own: readonly number[], at: number): number {
  const s = own === times ? -1 : times.indexOf(at);
  return s < 0 ? at : own[Math.floor((s * own.length) / times.length)]!;
}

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

// Adds up samples of r one at a time, so no more than one need be held however many there are, then writes
// their premultiplied average into out (a 4-byte aligned frame `width` pixels wide), so transparent
// samples add no dark fringe. Pixels equal in every sample, most of them, are copied without the
// arithmetic, which would return them exactly. Its memory is used again by the next sum.
export function blurSummer() {
  let first = new Uint32Array(0);
  let differs = new Uint8Array(0);
  // Colour times alpha, and alpha, times weight: 32 bits hold thousands of samples exactly.
  let sums = new Uint32Array(0);
  return (r: Rect) => {
    const size = r.w * r.h;
    if (first.length < size) {
      first = new Uint32Array(size);
      differs = new Uint8Array(size);
      sums = new Uint32Array(size * 4);
    } else differs.fill(0, 0, size);
    return sumOver(r, first, differs, sums);
  };
}

function sumOver(r: Rect, first: Uint32Array, differs: Uint8Array, sums: Uint32Array) {
  let n = 0;
  const add = ({ px, at, stride, weight }: BlurSample) => {
    const from = words(px);
    for (let y = 0, i = 0; y < r.h; y++) {
      const row = (at + y * stride) >>> 2;
      if (n === 0) {
        first.set(from.subarray(row, row + r.w), y * r.w);
        continue;
      }
      for (let x = 0; x < r.w; x++, i++) {
        const w = from[row + x]!;
        if (differs[i] === 0) {
          if (w === first[i]) continue;
          differs[i] = 1;
          sums[i * 4] = sums[i * 4 + 1] = sums[i * 4 + 2] = sums[i * 4 + 3] = 0;
          put(sums, i * 4, first[i]!, n);
        }
        put(sums, i * 4, w, weight);
      }
    }
    n += weight;
  };
  const finish = (out: Uint8Array, width: number) => {
    const to = new Uint32Array(out.buffer, out.byteOffset, out.byteLength >>> 2);
    for (let y = 0, i = 0; y < r.h; y++) {
      const row = (r.y + y) * width + r.x;
      for (let x = 0; x < r.w; x++, i++) {
        if (differs[i] === 0) {
          const word = first[i]!;
          to[row + x] = word >>> 24 === 0 ? 0 : word;
          continue;
        }
        const k = i * 4;
        const a = sums[k + 3]!;
        to[row + x] =
          a === 0
            ? 0
            : (Math.round(sums[k]! / a) |
                (Math.round(sums[k + 1]! / a) << 8) |
                (Math.round(sums[k + 2]! / a) << 16) |
                (Math.round(a / n) << 24)) >>>
              0;
      }
    }
  };
  return { add, finish };
}

function put(sums: Uint32Array, k: number, word: number, weight: number) {
  const a = (word >>> 24) * weight;
  sums[k]! += (word & 255) * a;
  sums[k + 1]! += ((word >>> 8) & 255) * a;
  sums[k + 2]! += ((word >>> 16) & 255) * a;
  sums[k + 3]! += a;
}
