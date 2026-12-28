// Softens items by their distance from the camera's focus (docs/research/scene.md): a few blurred copies
// of the drawn item, each kept where its blur is about right by straight gradients, and added up. The
// graphics card does the same with the same numbers (render-graphics-card-focus.ts).
import { type Canvas, createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import type { FocusBlur, FocusLine, OverlayItem } from "@ummea/core";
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

// The line's lowest and highest values over a box.
function rangeOver([a, b, c]: FocusLine, { x, y, w, h }: Rect): [number, number] {
  const ends = [x, x + w].flatMap((px) => [y, y + h].map((py) => a * px + b * py + c));
  return [Math.min(...ends), Math.max(...ends)];
}
const mostOver = (line: FocusLine, box: Rect) => Math.max(...rangeOver(line, box).map(Math.abs));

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
    unseen: (line: FocusLine) => mostOver(line, frame) < LEAST * unit,
    // All that something drawn in the room can reach, in the room's pixels like `drawn`.
    boxOf: (drawn: Rect, [a, b, c]: FocusLine): Rect => {
      const inRoom: FocusLine = [a, b, c - (a + b) * margin];
      const widest = Math.min(most, mostOver(inRoom, grown(drawn, margin)));
      return grown(drawn, copies.find((k) => k.radius >= widest)!.reach);
    },
    // Where the shares change course over a box; just one place when the blur is even.
    bendsOver: (line: FocusLine, box: Rect): number[] => {
      const [lo, hi] = rangeOver(line, box);
      if (hi - lo < 1e-3 * unit) return [line[0] * box.x + line[1] * box.y + line[2]];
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

  // Adds up the copies of `sharp` along a line in its own pixels.
  const mixOnto = (out: SKRSContext2D, line: FocusLine, w: number, h: number) => {
    const [a, b, c] = line;
    const bends = bendsOver(line, { x: 0, y: 0, w, h });
    const [lo, hi] = [bends[0]!, bends.at(-1)!];
    out.globalCompositeOperation = "lighter";
    for (const [i, copy] of copies.entries()) {
      if (!bends.some((s) => share(i, s) > 0)) continue;
      const ctx = cleared(layer, w, h);
      blurOnto(ctx, copy, w, h);
      ctx.globalCompositeOperation = "destination-in";
      if (bends.length === 1) {
        ctx.globalAlpha = share(i, lo);
        ctx.fillStyle = "#000000";
      } else {
        const steep = a * a + b * b;
        const at = (s: number) => [(a * (s - c)) / steep, (b * (s - c)) / steep] as const;
        const fade = ctx.createLinearGradient(...at(lo), ...at(hi));
        for (const s of bends)
          fade.addColorStop((s - lo) / (hi - lo), `rgba(0,0,0,${share(i, s).toFixed(4)})`);
        ctx.fillStyle = fade;
      }
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      out.drawImage(layer, 0, 0);
    }
    out.globalCompositeOperation = "source-over";
  };

  return (keyOf) => (ctx, item, line, paint) => {
    if (unseen(line)) return paint(ctx);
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
    const [a, b, c] = line;
    const box = boxOf(drawn, line);
    const result = slotFor(item.id, box.w * box.h * 4);
    cleared(sharp, box.w, box.h).drawImage(scratch, -box.x, -box.y);
    mixOnto(
      cleared(result, box.w, box.h),
      [a, b, c - (a + b) * margin + a * box.x + b * box.y],
      box.w,
      box.h,
    );
    const made = { key, canvas: result, x: box.x - margin, y: box.y - margin };
    kept.set(item.id, made);
    stamp(made);
  };
}
