// Soft particles as streaks, painted by the processor pixel by pixel. The graphics card does the same with
// the same numbers (render-graphics-card-grains.ts).
import { type Canvas, createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import { grainCover, type GrainDrawer, grainReach, type ParticleLayer } from "@ummea/core";
import { cleared } from "./render-graphics-paint";

export function grainPainter(): GrainDrawer {
  // A layer's last picture: beside something that blurs, its grains are asked for at every moment, unchanged.
  const painted = new WeakMap<
    ParticleLayer,
    { key: string; picture: Canvas; at: [number, number] }
  >();
  // Red, green, blue and alpha, 0 to 1 and premultiplied.
  let sums = new Float32Array(0);
  return (c, layer, { grains, back }) => {
    const ctx = c as SKRSContext2D;
    const { width, height } = ctx.canvas;
    const stamp = (picture: Canvas, [x, y]: [number, number]) => {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(picture, x, y);
      ctx.restore();
    };
    const key = JSON.stringify([width, height, back, grains]);
    const last = painted.get(layer);
    if (last?.key === key) return stamp(last.picture, last.at);
    const placed = grains.flatMap((grain) => {
      const { x, y, dx, dy } = grain;
      const reach = grainReach(grain, back);
      const x0 = Math.max(0, Math.floor(Math.min(x, x + dx) - reach));
      const y0 = Math.max(0, Math.floor(Math.min(y, y + dy) - reach));
      const x1 = Math.min(width, Math.ceil(Math.max(x, x + dx) + reach));
      const y1 = Math.min(height, Math.ceil(Math.max(y, y + dy) + reach));
      return x1 > x0 && y1 > y0 ? [{ grain, reach, x0, y0, x1, y1 }] : [];
    });
    if (!placed.length) return;
    const left = placed.reduce((n, p) => Math.min(n, p.x0), width);
    const top = placed.reduce((n, p) => Math.min(n, p.y0), height);
    const w = placed.reduce((n, p) => Math.max(n, p.x1), 0) - left;
    const h = placed.reduce((n, p) => Math.max(n, p.y1), 0) - top;
    if (sums.length < w * h * 4) sums = new Float32Array(w * h * 4);
    else sums.fill(0, 0, w * h * 4);
    for (const { grain, reach, x0, y0, x1, y1 } of placed) {
      const { x, y, dx, dy, strength } = grain;
      const [r, g, b] = grain.colour.map((v) => v / 255) as [number, number, number];
      const cover = grainCover(grain, back);
      const long = Math.hypot(dx, dy);
      for (let row = y0; row < y1; row++) {
        // Only near the line it travels along, as the box round a long slanted one is mostly empty.
        let [from, to] = [x0, x1];
        if (Math.abs(dy) > 1e-6) {
          const middle = x + ((row + 0.5 - y) * dx) / dy;
          const half = (reach * long) / Math.abs(dy);
          from = Math.max(from, Math.floor(middle - half));
          to = Math.min(to, Math.ceil(middle + half));
        }
        for (let col = from; col < to; col++) {
          const own = cover(col + 0.5, row + 0.5) * strength;
          if (own <= 0) continue;
          const at = ((row - top) * w + col - left) * 4;
          const rest = 1 - own;
          sums[at] = sums[at]! * rest + r * own;
          sums[at + 1] = sums[at + 1]! * rest + g * own;
          sums[at + 2] = sums[at + 2]! * rest + b * own;
          sums[at + 3] = sums[at + 3]! * rest + own;
        }
      }
    }
    const picture = last?.picture ?? createCanvas(1, 1);
    const pctx = cleared(picture, w, h);
    const image = pctx.createImageData(w, h);
    for (let at = 0; at < w * h * 4; at += 4) {
      const alpha = sums[at + 3]!;
      if (alpha <= 0) continue;
      for (let k = 0; k < 3; k++) image.data[at + k] = Math.round((255 * sums[at + k]!) / alpha);
      image.data[at + 3] = Math.round(255 * alpha);
    }
    pctx.putImageData(image, 0, 0);
    painted.set(layer, { key, picture, at: [left, top] });
    stamp(picture, [left, top]);
  };
}
