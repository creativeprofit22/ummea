// Softens items by their distance from the camera's focus (docs/research/scene.md): a few blurred copies
// of the drawn item, each kept where its blur is about right, and added up: along straight gradients for a
// flat item, pixel by pixel for one on a drum. The graphics card does the same with the same numbers
// (render-graphics-card-focus.ts).
import { type Canvas, createCanvas, ImageData, type SKRSContext2D } from "@napi-rs/canvas";
import {
  type FocusBlur,
  type FocusLine,
  type OverlayItem,
  type Softness,
  softnessAt,
} from "@ummea/core";
import { drawnBox, type Rect } from "./render-graphics-blur";
import { cleared } from "./render-graphics-paint";

// The most anything blurs, in pixels at 1080p, and the least that can be seen.
const MOST = 24;
const LEAST = 0.05;
const KEPT_BYTES = 64 * 1024 * 1024;

// Skia blurs in steps: it averages three times over a whole number of pixels, and does nothing below
// 0.8. So the copies use three settings whose spread is known, on a picture shrunk by a power of two.
const SPREAD = { 1: 14 / 12, 2: 54 / 12, 3: 118 / 12 };
export type Copy = {
  shrink: number;
  setting: keyof typeof SPREAD | 0;
  radius: number;
  reach: number;
};
const copyOf = (shrink: number, setting: keyof typeof SPREAD): Copy => ({
  shrink,
  setting,
  // Shrinking and enlarging again spread it a little more.
  radius: Math.sqrt(SPREAD[setting] * shrink ** 2 + (shrink ** 2 - 1) / 4),
  // How far it carries colour.
  reach: (3 * setting + 1) * shrink,
});

// Each blurs twice as much as the one before, so a frame half the size uses the same ones, one along.
function copiesFor(most: number): Copy[] {
  const copies = [{ shrink: 1, setting: 0, radius: 0, reach: 0 } as Copy, copyOf(1, 1)];
  for (let shrink = 1; copies.at(-1)!.radius < most; shrink *= 2) {
    const before = shrink > 1 ? copyOf(shrink / 2, 3) : undefined;
    copies.push(before && before.radius >= most ? before : copyOf(shrink, 2));
  }
  return copies;
}

const copiesAt = (height: number) => copiesFor((MOST * height) / 1080);
const roundUp = (n: number, step: number) => step * Math.ceil(n / step);
const roundDown = (n: number, step: number) => step * Math.floor(n / step);

// How far past the frame a blurred item is drawn, so it stays solid where it runs off the edge.
export const focusMargin = (height: number): number => copiesAt(height).at(-1)!.reach;

const isLine = (soft: Softness): soft is FocusLine => !("way" in soft);
const at = (soft: Softness, x: number, y: number): number =>
  isLine(soft) ? soft[0] * x + soft[1] * y + soft[2] : softnessAt(soft, x, y);

// The same softness, with places counted from (x, y).
function countedFrom(soft: Softness, x: number, y: number): Softness {
  if (isLine(soft)) return [soft[0], soft[1], soft[2] + soft[0] * x + soft[1] * y];
  const [a, b, c, d, e, f, g, h, i] = soft.way;
  return {
    ...soft,
    way: [a, b, a * x + b * y + c, d, e, d * x + e * y + f, g, h, g * x + h * y + i],
  };
}

const LOOKS_ACROSS = 48;
const LOOKS_DOWN = 16;
// The lowest and highest values over a box. A drum's are looked for on a grid, with the largest step there
// to spare for what lies between.
function rangeOver(soft: Softness, { x, y, w, h }: Rect): [number, number] {
  const [across, down] = isLine(soft) ? [1, 1] : [LOOKS_ACROSS, LOOKS_DOWN];
  let [lo, hi, step] = [Infinity, -Infinity, 0];
  let above: number[] = [];
  for (let row = 0; row <= down; row++) {
    const here: number[] = [];
    for (let column = 0; column <= across; column++) {
      const s = at(soft, x + (w * column) / across, y + (h * row) / down);
      lo = Math.min(lo, s);
      hi = Math.max(hi, s);
      if (column) step = Math.max(step, Math.abs(s - here[column - 1]!));
      if (row) step = Math.max(step, Math.abs(s - above[column]!));
      here.push(s);
    }
    above = here;
  }
  return isLine(soft) ? [lo, hi] : [lo - step, hi + step];
}
const mostOver = (soft: Softness, box: Rect) => Math.max(...rangeOver(soft, box).map(Math.abs));

// How much of copy i shows where the blur is s: all of it at its own blur, none at its neighbours'.
function shareOf(copies: readonly Copy[], i: number, s: number): number {
  const own = copies[i]!.radius;
  if (s === own) return 1;
  const next = copies[s < own ? i - 1 : i + 1]?.radius;
  return next === undefined ? 0 : Math.max(0, 1 - (s - own) / (next - own));
}

// Where an item is blurred and how much of each copy shows, for a frame size. The room is the frame with
// a margin around it, for what the blur carries in, on top of any room wanted outside anyway.
export function focusMaths(width: number, height: number, outside = 0) {
  const unit = height / 1080;
  const most = MOST * unit;
  const copies = copiesAt(height);
  const margin = outside + focusMargin(height);
  // Work boxes keep to whole pixels of the smallest copy, or it would shimmer as they move.
  const grid = copies.at(-1)!.shrink;
  const roomW = roundUp(width + 2 * margin, grid);
  const roomH = roundUp(height + 2 * margin, grid);
  const frame = { x: 0, y: 0, w: width, h: height };

  // On the grid and inside the room.
  const grown = ({ x, y, w, h }: Rect, by: number): Rect => {
    const left = Math.max(0, roundDown(x - by, grid));
    const top = Math.max(0, roundDown(y - by, grid));
    return {
      x: left,
      y: top,
      w: Math.min(roomW, roundUp(x + w + by, grid)) - left,
      h: Math.min(roomH, roundUp(y + h + by, grid)) - top,
    };
  };
  const share = (i: number, s: number) => shareOf(copies, i, Math.min(most, Math.abs(s)));
  return {
    most,
    copies,
    margin,
    roomW,
    roomH,
    share,
    unseen: (soft: Softness) => mostOver(soft, frame) < LEAST * unit,
    // All that something drawn in the room can reach, in the room's pixels like `drawn`.
    boxOf: (drawn: Rect, soft: Softness): Rect => {
      const inRoom = countedFrom(soft, -margin, -margin);
      const widest = Math.min(most, mostOver(inRoom, grown(drawn, margin)));
      return grown(drawn, copies.find((k) => k.radius >= widest)!.reach);
    },
    // Where the shares change course over a box; just one place when the blur is even.
    bendsOver: (soft: Softness, box: Rect): number[] => {
      const [lo, hi] = rangeOver(soft, box);
      if (hi - lo < 1e-3 * unit) return [at(soft, box.x, box.y)];
      return [lo, hi, ...[...copies.map((k) => k.radius), most].flatMap((n) => [n, -n])]
        .filter((s) => s >= lo && s <= hi)
        .sort((p, q) => p - q);
    },
  };
}

type Kept = { key: string; canvas: Canvas; x: number; y: number };

// keyOf: equal keys draw the same item the same way. Each item's last result is kept, so one holding
// still under something moving is blurred once.
export function focusPainter(
  width: number,
  height: number,
  outside = 0,
): (keyOf: (item: OverlayItem) => string) => FocusBlur {
  const { copies, margin, roomW, roomH, share, unseen, boxOf, bendsOver } = focusMaths(
    width,
    height,
    outside,
  );
  const kept = new Map<string, Kept>();
  const scratch = createCanvas(1, 1);
  const sharp = createCanvas(1, 1);
  const layer = createCanvas(1, 1);
  const mask = createCanvas(1, 1);
  const small = createCanvas(1, 1);
  const smallBlurred = createCanvas(1, 1);

  const slotFor = (id: string, bytesNeeded: number): Canvas => {
    let canvas = kept.get(id)?.canvas;
    kept.delete(id);
    let bytes = bytesNeeded;
    for (const k of kept.values()) bytes += k.canvas.width * k.canvas.height * 4;
    for (const [oldest, { canvas: freed }] of kept) {
      if (bytes <= KEPT_BYTES) break;
      bytes -= freed.width * freed.height * 4;
      kept.delete(oldest);
      canvas ??= freed;
    }
    return canvas ?? createCanvas(1, 1);
  };

  // `sharp` blurred, onto the cleared layer.
  const blurOnto = (ctx: SKRSContext2D, { shrink, setting }: Copy, w: number, h: number) => {
    const filter = setting ? `blur(${setting}px)` : "none";
    if (shrink === 1) {
      ctx.filter = filter;
      ctx.drawImage(sharp, 0, 0);
      ctx.filter = "none";
      return;
    }
    const [sw, sh] = [w / shrink, h / shrink];
    const from = cleared(small, sw, sh);
    from.imageSmoothingEnabled = true;
    from.imageSmoothingQuality = "medium";
    from.drawImage(sharp, 0, 0, sw, sh);
    const to = cleared(smallBlurred, sw, sh);
    to.filter = filter;
    to.drawImage(small, 0, 0);
    to.filter = "none";
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "low";
    ctx.drawImage(smallBlurred, 0, 0, w, h);
  };

  // Fills ctx as solid as a copy shows along a line.
  const fillAlong = (
    ctx: SKRSContext2D,
    [a, b, c]: FocusLine,
    bends: number[],
    shown: (s: number) => number,
  ) => {
    const [lo, hi] = [bends[0]!, bends.at(-1)!];
    const steep = a * a + b * b;
    const place = (s: number) => [(a * (s - c)) / steep, (b * (s - c)) / steep] as const;
    const fade = ctx.createLinearGradient(...place(lo), ...place(hi));
    for (const s of bends)
      fade.addColorStop((s - lo) / (hi - lo), `rgba(0,0,0,${shown(s).toFixed(4)})`);
    ctx.fillStyle = fade;
  };

  // Adds up the copies of `sharp`, with soft counted in its own pixels.
  const mixOnto = (out: SKRSContext2D, soft: Softness, w: number, h: number) => {
    const bends = bendsOver(soft, { x: 0, y: 0, w, h });
    const even = bends.length === 1;
    const each = !even && !isLine(soft) ? new Float32Array(w * h) : undefined;
    each?.forEach((_, n) => (each[n] = at(soft, (n % w) + 0.5, Math.floor(n / w) + 0.5)));
    const solid = each && new ImageData(w, h);
    out.globalCompositeOperation = "lighter";
    for (const [i, copy] of copies.entries()) {
      if (!bends.some((s) => share(i, s) > 0)) continue;
      const ctx = cleared(layer, w, h);
      blurOnto(ctx, copy, w, h);
      ctx.globalCompositeOperation = "destination-in";
      if (each && solid) {
        each.forEach((s, n) => (solid.data[4 * n + 3] = 255 * share(i, s)));
        cleared(mask, w, h).putImageData(solid, 0, 0);
        ctx.drawImage(mask, 0, 0);
      } else {
        ctx.fillStyle = "#000000";
        if (even) ctx.globalAlpha = share(i, bends[0]!);
        else if (isLine(soft)) fillAlong(ctx, soft, bends, (s) => share(i, s));
        ctx.fillRect(0, 0, w, h);
        ctx.globalAlpha = 1;
      }
      ctx.globalCompositeOperation = "source-over";
      out.drawImage(layer, 0, 0);
    }
    out.globalCompositeOperation = "source-over";
  };

  return (keyOf) => (ctx, item, soft, paint) => {
    if (unseen(soft)) return paint(ctx);
    const stamp = ({ canvas, x, y }: Kept) => (ctx as SKRSContext2D).drawImage(canvas, x, y);
    const key = keyOf(item);
    const known = kept.get(item.id);
    if (known?.key === key) return stamp(known);
    const room = cleared(scratch, roomW, roomH);
    room.save();
    room.translate(margin, margin);
    paint(room);
    room.restore();
    const drawn = drawnBox(scratch.data(), roomW, roomH);
    if (!drawn) return;
    const box = boxOf(drawn, soft);
    const result = slotFor(item.id, box.w * box.h * 4);
    cleared(sharp, box.w, box.h).drawImage(scratch, -box.x, -box.y);
    mixOnto(
      cleared(result, box.w, box.h),
      countedFrom(soft, box.x - margin, box.y - margin),
      box.w,
      box.h,
    );
    const made = { key, canvas: result, x: box.x - margin, y: box.y - margin };
    kept.set(item.id, made);
    stamp(made);
  };
}
