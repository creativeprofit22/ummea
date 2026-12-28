// Colours that follow an outline, and the part of it drawn from anywhere along it. The host strokes the
// outline once with a picture made here, so joins, caps, dashes and fades stay those of a plain stroke.
import type { Pt3 } from "./project-3d";
import type { Pt } from "./shape-morph";
import type { ReadonlyStylePreset } from "./style-preset";
import { parseColour, ramp } from "./texture";

type Palette = ReadonlyStylePreset["colour"]["palette"];
type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };

// An outline as drawn. at[i] is how far along it point i is, 0 to 1. A loop's last point is its first.
export type EdgePath = { points: Pt[]; at: number[]; loop: boolean };
export type EdgeStroke = {
  colors: readonly string[];
  width: number;
  miter: boolean;
  square: boolean;
};

// Ends this close, as a share of the length, meet: a full-turn arc's differ by rounding.
const MEETS = 1e-6;
// Pieces a tilted outline is cut into, so perspective spaces the colours along an edge too.
const TILT_PIECES = 256;

// Lengths are taken before `project`, so colours stay put on a shape that turns.
export function edgePath(
  outline: readonly (Pt | Pt3)[],
  closed: boolean,
  project?: (points: Pt3[]) => Pt[],
): EdgePath {
  const listed = closed ? [...outline, outline[0]!] : outline;
  const length = (a: Pt | Pt3, b: Pt | Pt3) =>
    Math.hypot(b[0] - a[0], b[1] - a[1], (b[2] ?? 0) - (a[2] ?? 0));
  const kept = listed.filter((p, i) => i === 0 || length(listed[i - 1]!, p) > 0);
  const lengths = kept.map((p, i) => (i === 0 ? 0 : length(kept[i - 1]!, p)));
  const total = lengths.reduce((sum, l) => sum + l, 0);
  const points: Pt3[] = [];
  const at: number[] = [];
  let before = 0;
  kept.forEach((p, i) => {
    const from = kept[i - 1] ?? p;
    const pieces = project && total > 0 ? Math.ceil((lengths[i]! / total) * TILT_PIECES) || 1 : 1;
    for (let k = 1; k <= pieces; k++) {
      const s = k / pieces;
      const mix = (a = 0, b = 0) => (s === 1 ? b : a + (b - a) * s);
      points.push([mix(from[0], p[0]), mix(from[1], p[1]), mix(from[2], p[2])]);
      at.push(total > 0 ? (before + lengths[i]! * s) / total : 0);
    }
    before += lengths[i]!;
  });
  at[at.length - 1] = total > 0 ? 1 : 0;
  const loop = total > 0 && length(kept[0]!, kept.at(-1)!) <= MEETS * total;
  return { points: project ? project(points) : points.map(([x, y]): Pt => [x, y]), at, loop };
}

// The part `draw` long that begins at `start`, both 0..1 of the outline, as one line even where a loop
// starts over. A line's part is cut at its ends; undefined when none of it is left.
export function drawnPart(
  { points, at, loop }: EdgePath,
  start: number,
  draw: number,
): Pt[] | undefined {
  const from = loop ? start - Math.floor(start) : Math.max(0, start);
  const to = loop ? from + Math.min(1, draw) : Math.min(1, start + draw);
  if (to <= from) return undefined;
  const out: Pt[] = [];
  const add = (p: Pt) => {
    const last = out.at(-1);
    // A cut that lands on a corner, give or take rounding, would join it at a random angle.
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-3) out.push(p);
  };
  for (const lap of loop ? [0, 1] : [0])
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [at[i - 1]! + lap, at[i]! + lap];
      if (b <= from || a >= to) continue;
      const [p, q] = [points[i - 1]!, points[i]!];
      const cut = (v: number): Pt => {
        const s = (v - a) / (b - a);
        return [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s];
      };
      add(a < from ? cut(from) : p);
      add(b > to ? cut(to) : q);
    }
  return out;
}

// The pixels a stroke can touch, inside box, and how far along the outline each one is.
export type EdgeField = {
  x: number;
  y: number;
  width: number;
  height: number;
  pixels: Uint32Array;
  at: Float32Array;
  loop: boolean;
};

// Canvas's own miterLimit: a sharper corner is cut flat.
const MITER_LIMIT = 10;
// Half a pixel's diagonal and the anti-aliased rim.
const RIM = 1.5;

// How many half widths a corner's point reaches past it.
function miterReach(p: Pt, q: Pt, r: Pt): number {
  const [ax, ay, bx, by] = [q[0] - p[0], q[1] - p[1], r[0] - q[0], r[1] - q[1]];
  const cos = (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by));
  const reach = 1 / Math.sqrt(Math.max(1e-9, (1 + cos) / 2));
  return reach <= MITER_LIMIT ? reach : 1;
}

// Each pixel takes the nearest point of the outline. m takes the outline's pixels to the canvas's;
// undefined when none of it is on the canvas.
export function edgeField(
  path: EdgePath,
  { width, miter, square }: Omit<EdgeStroke, "colors">,
  m: Matrix,
  canvasWidth: number,
  canvasHeight: number,
): EdgeField | undefined {
  const { points, at, loop } = path;
  const shown = points.map(([x, y]): Pt => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
  const half = (width / 2) * Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
  const reach = half * (square ? Math.SQRT2 : 1) + RIM;
  const last = points.length - 1;
  const corners = points.map((q, i) => {
    if (!miter || last < 1 || (!loop && (i === 0 || i === last))) return reach;
    const [p, r] = [points[i === 0 ? last - 1 : i - 1]!, points[i === last ? 1 : i + 1]!];
    return Math.max(reach, half * miterReach(p, q, r) + RIM);
  });
  const most = corners.reduce((a, b) => Math.max(a, b), reach);
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  shown.forEach(([x, y], i) => {
    left = Math.min(left, x - corners[i]!);
    top = Math.min(top, y - corners[i]!);
    right = Math.max(right, x + corners[i]!);
    bottom = Math.max(bottom, y + corners[i]!);
  });
  const x0 = Math.max(0, Math.floor(left));
  const y0 = Math.max(0, Math.floor(top));
  const w = Math.min(canvasWidth, Math.ceil(right)) - x0;
  const h = Math.min(canvasHeight, Math.ceil(bottom)) - y0;
  if (!(w > 0 && h > 0)) return undefined;
  // How much nearer than `most` each pixel's nearest point is, so 0 means untouched.
  const near = new Float32Array(w * h);
  const along = new Float32Array(w * h);
  const touched: number[] = [];
  const stamp = (a: Pt, b: Pt, atA: number, atB: number, r: number) => {
    const [ax, ay] = [a[0] - x0 - 0.5, a[1] - y0 - 0.5];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const square2 = dx * dx + dy * dy;
    const fromX = Math.max(0, Math.ceil(Math.min(ax, ax + dx) - r));
    const toX = Math.min(w - 1, Math.floor(Math.max(ax, ax + dx) + r));
    const fromY = Math.max(0, Math.ceil(Math.min(ay, ay + dy) - r));
    const toY = Math.min(h - 1, Math.floor(Math.max(ay, ay + dy) + r));
    for (let y = fromY; y <= toY; y++)
      for (let x = fromX; x <= toX; x++) {
        const [px, py] = [x - ax, y - ay];
        const s = square2 > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy) / square2)) : 0;
        const [ox, oy] = [px - dx * s, py - dy * s];
        const distance = Math.sqrt(ox * ox + oy * oy);
        if (distance > r) continue;
        const nearer = most + 1 - distance;
        const i = y * w + x;
        if (nearer <= near[i]!) continue;
        if (near[i] === 0) touched.push(i);
        near[i] = nearer;
        along[i] = atA + (atB - atA) * s;
      }
  };
  // Long edges go in short pieces, as each one scans the box around it.
  const piece = Math.max(16, 2 * reach);
  for (let i = 1; i <= last; i++) {
    const [a, b] = [shown[i - 1]!, shown[i]!];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / piece));
    const on = (k: number): Pt => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
    const atOn = (k: number) => at[i - 1]! + ((at[i]! - at[i - 1]!) * k) / n;
    for (let k = 0; k < n; k++) stamp(on(k), on(k + 1), atOn(k), atOn(k + 1), reach);
  }
  corners.forEach((r, i) => {
    if (r > reach + 0.5 || last < 1) stamp(shown[i]!, shown[i]!, at[i]!, at[i]!, r);
  });
  const pixels = Uint32Array.from(touched);
  const kept = Float32Array.from(touched, (i) => along[i]!);
  return { x: x0, y: y0, width: w, height: h, pixels, at: kept, loop };
}

const SHADES = 4096;

// One loop through the colours and back to the first.
function shades(colors: readonly string[], palette: Palette): Uint8ClampedArray {
  const rgba = colors.map((c) => parseColour(c, palette));
  const out = new Uint8ClampedArray(SHADES * 4);
  for (let i = 0; i < SHADES; i++) ramp(out, i * 4, rgba, (i + 0.5) / SHADES);
  return out;
}

// The field's picture as straight RGBA. As in a fill, flow 1000 is one loop of the colours: a loop's
// lap, or on a line its length and the blend back to the first colour past its end.
export function edgePixels(
  { width, height, pixels, at, loop }: EdgeField,
  colors: readonly string[],
  palette: Palette,
  flowPermille = 0,
): Uint8ClampedArray {
  const same =
    String(parseColour(colors[0]!, palette)) === String(parseColour(colors.at(-1)!, palette));
  const ring = same ? colors : [...colors, colors[0]!];
  const span = loop ? 1 : (colors.length - 1) / (ring.length - 1);
  const flow = flowPermille / 1000;
  const table = new Uint32Array(shades(ring, palette).buffer);
  const out = new Uint32Array(width * height);
  for (let i = 0; i < pixels.length; i++) {
    const on = at[i]! * span - flow;
    out[pixels[i]!] = table[Math.min(SHADES - 1, Math.floor((on - Math.floor(on)) * SHADES))]!;
  }
  return new Uint8ClampedArray(out.buffer);
}
