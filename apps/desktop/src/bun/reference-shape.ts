// Per-shape readings of one frame: colour strength, enclosed mark and long axis (for rotation).
import type { ElementColour } from "./reference-elements";
import { root, type createRegionFinder, type Region } from "./reference-regions";

const AXIS_RATIO = 1.5;
const MARK_OFFSET = 0.12;

export function createShapeReader(options: {
  width: number;
  height: number;
  colours: ElementColour[];
  runs: ReturnType<typeof createRegionFinder>["runs"];
}) {
  const { width: w, height: h, colours, runs } = options;
  const px = w * h;

  const rgbOf = colours.map((c) =>
    [1, 3, 5].map((i) => Number.parseInt(c.hex.slice(i, i + 2), 16)),
  );
  // Per-frame scratch: which group each pixel belongs to (index + 1), and the hole flood fill.
  const label = new Int32Array(px);
  const seen = new Int32Array(px);
  const stack = new Int32Array(px);
  let stamp = 0;

  // How much of each group's colour (against the background) its pixels carry, 0 to 1.
  function opacities(rgb: Uint8Array, list: Region[], ground: number, count: number): number[] {
    const owner = new Map<number, number>();
    list.forEach((g, i) => g.roots.forEach((r) => owner.set(r, i)));
    const sum = new Float64Array(list.length);
    const bg = rgbOf[ground]!;
    label.fill(0);
    for (let k = 0; k < count; k++) {
      const i = owner.get(root(runs.parent, k));
      if (i === undefined) continue;
      const to = rgbOf[runs.colour[k]!]!;
      const d = [to[0]! - bg[0]!, to[1]! - bg[1]!, to[2]! - bg[2]!] as const;
      const len = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
      const row = runs.row[k]! * w;
      for (let at = row + runs.start[k]!; at < row + runs.end[k]!; at++) {
        label[at] = i + 1;
        const p = at * 3;
        const mix =
          ((rgb[p]! - bg[0]!) * d[0] +
            (rgb[p + 1]! - bg[1]!) * d[1] +
            (rgb[p + 2]! - bg[2]!) * d[2]) /
          len;
        sum[i]! += mix < 0 ? 0 : mix > 1 ? 1 : mix;
      }
    }
    return list.map((g, i) => sum[i]! / g.area);
  }

  // Centroid of the pixels a shape encloses (a hole or another colour), as angle and distance from its
  // box centre; undefined when there is none or it sits in the middle.
  function enclosedMark(g: Region, id: number): [number, number] | undefined {
    stamp++;
    let top = 0;
    const visit = (at: number) => {
      if (label[at] === id || seen[at] === stamp) return;
      seen[at] = stamp;
      stack[top++] = at;
    };
    for (let x = g.x0; x < g.x1; x++) {
      visit(g.y0 * w + x);
      visit((g.y1 - 1) * w + x);
    }
    for (let y = g.y0; y < g.y1; y++) {
      visit(y * w + g.x0);
      visit(y * w + g.x1 - 1);
    }
    while (top > 0) {
      const at = stack[--top]!;
      const x = at % w;
      const y = (at - x) / w;
      if (x > g.x0) visit(at - 1);
      if (x + 1 < g.x1) visit(at + 1);
      if (y > g.y0) visit(at - w);
      if (y + 1 < g.y1) visit(at + w);
    }
    let n = 0;
    let sx = 0;
    let sy = 0;
    for (let y = g.y0; y < g.y1; y++)
      for (let x = g.x0; x < g.x1; x++) {
        const at = y * w + x;
        if (label[at] === id || seen[at] === stamp) continue;
        n++;
        sx += x;
        sy += y;
      }
    if (n < Math.max(4, 0.02 * g.area)) return;
    const dx = sx / n + 0.5 - (g.x0 + g.x1) / 2;
    const dy = sy / n + 0.5 - (g.y0 + g.y1) / 2;
    const d = Math.hypot(dx, dy);
    if (d < Math.max(2, (MARK_OFFSET * Math.min(g.x1 - g.x0, g.y1 - g.y0)) / 2)) return;
    return [(Math.atan2(dy, dx) * 180) / Math.PI, d];
  }

  // Long-axis angle from the pixel moments, only for a clearly elongated shape.
  function longAxis(g: Region): number | undefined {
    const mx = g.sx / g.area;
    const my = g.sy / g.area;
    const xx = g.sxx / g.area - mx * mx;
    const yy = g.syy / g.area - my * my;
    const xy = g.sxy / g.area - mx * my;
    const spread = Math.hypot(xx - yy, 2 * xy);
    const short = (xx + yy - spread) / 2;
    if (short <= 0 || (xx + yy + spread) / 2 < AXIS_RATIO * short) return;
    return (Math.atan2(2 * xy, xx - yy) * 90) / Math.PI;
  }

  return { opacities, enclosedMark, longAxis };
}
