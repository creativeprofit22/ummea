// Colours that follow an outline, ends that fade out, and the part of it drawn from anywhere along it.
// The host strokes the outline once with a picture made here, so joins, caps, dashes and fades stay
// those of a plain stroke.
import {
  brightnessMean,
  type EdgeFade,
  footprint,
  halfCover,
  lineCover,
  widthMean,
} from "./edge-fade";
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
  join: "miter" | "round" | "bevel";
  cap: "butt" | "round" | "square";
  // With one, path is the drawn part alone, and its loop says only that the colours close.
  fade?: EdgeFade | undefined;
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
// starts over, where at counts on past 1. A line's part is cut at its ends; undefined when none of it
// is left.
export function drawnPart(
  { points, at, loop }: EdgePath,
  start: number,
  draw: number,
): { points: Pt[]; at: number[] } | undefined {
  const from = loop ? start - Math.floor(start) : Math.max(0, start);
  const to = loop ? from + Math.min(1, draw) : Math.min(1, start + draw);
  if (to <= from) return undefined;
  const out: Pt[] = [];
  const places: number[] = [];
  const add = (p: Pt, place: number) => {
    const last = out.at(-1);
    // A cut that lands on a corner, give or take rounding, would join it at a random angle.
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) <= 1e-3) return;
    out.push(p);
    places.push(place);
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
      add(a < from ? cut(from) : p, Math.max(a, from));
      add(b > to ? cut(to) : q, Math.min(b, to));
    }
  return { points: out, at: places };
}

// The pixels a stroke can touch, inside box, and how far along the outline each one is. fade is how much
// of the full stroke each keeps.
export type EdgeField = {
  x: number;
  y: number;
  width: number;
  height: number;
  pixels: Uint32Array;
  at: Float32Array;
  loop: boolean;
  fade?: Float32Array;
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

// How many half widths a mitred outline's corner at i reaches past it; 1 at a loose end.
function cornerReach(points: readonly Pt[], loop: boolean, i: number): number {
  const last = points.length - 1;
  if (last < 1 || (!loop && (i === 0 || i === last))) return 1;
  return miterReach(
    points[i === 0 ? last - 1 : i - 1]!,
    points[i]!,
    points[i === last ? 1 : i + 1]!,
  );
}

// How many half widths the outline's line reaches past it at most.
export const lineReach = (
  { points, loop }: Pick<EdgePath, "points" | "loop">,
  join: EdgeStroke["join"],
  cap: EdgeStroke["cap"],
): number =>
  points.reduce(
    (most, _, i) => (join === "miter" ? Math.max(most, cornerReach(points, loop, i)) : most),
    cap === "square" ? Math.SQRT2 : 1,
  );

// The box of canvas pixels a stroke can touch, with how far it reaches past its points and corners;
// undefined when none of it is on the canvas.
function strokeBox(
  points: readonly Pt[],
  loop: boolean,
  { width, join, cap }: Omit<EdgeStroke, "colors">,
  m: Matrix,
  canvasWidth: number,
  canvasHeight: number,
) {
  const shown = points.map(([x, y]): Pt => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
  const half = (width / 2) * Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
  const reach = half * (cap === "square" ? Math.SQRT2 : 1) + RIM;
  const corners = points.map((_, i) =>
    join === "miter" ? Math.max(reach, half * cornerReach(points, loop, i) + RIM) : reach,
  );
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
  return w > 0 && h > 0 ? { shown, reach, corners, most, x0, y0, w, h } : undefined;
}

// Each pixel takes the nearest point of the outline, or the strongest where the ends fade. m takes the
// outline's pixels to the canvas's; undefined when none of it is on the canvas.
export function edgeField(
  path: EdgePath,
  stroke: Omit<EdgeStroke, "colors">,
  m: Matrix,
  canvasWidth: number,
  canvasHeight: number,
): EdgeField | undefined {
  if (stroke.fade) return fadedField(path, stroke, stroke.fade, m, canvasWidth, canvasHeight);
  const { points, at, loop } = path;
  const box = strokeBox(points, loop, stroke, m, canvasWidth, canvasHeight);
  if (!box) return undefined;
  const { shown, reach, corners, most, x0, y0, w, h } = box;
  const last = points.length - 1;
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

// Keeps a share where a pixel is only just touched, and is itself far too little to see.
const TRACE = 1e-3;

// The line is made of its edges, each a band across it, and the wedges its joins fill between them.
// Every pixel keeps the strongest that holds it, so a faint end leaves no hole in what it crosses.
// Distances are the outline's own, as a stroke is widened before m stretches it.
function fadedField(
  { points, at, loop }: EdgePath,
  stroke: Omit<EdgeStroke, "colors">,
  fade: EdgeFade,
  m: Matrix,
  canvasWidth: number,
  canvasHeight: number,
): EdgeField | undefined {
  const box = strokeBox(points, false, stroke, m, canvasWidth, canvasHeight);
  const det = m.a * m.d - m.b * m.c;
  const last = points.length - 1;
  const from = at[0]!;
  const span = at[last]! - from;
  if (!box || !det || !(span > 0)) return undefined;
  const { shown, reach, corners, x0, y0, w, h } = box;
  const half = stroke.width / 2;
  // scale takes a distance along the normal to the canvas.
  const across = (nx: number, ny: number) => {
    const [gx, gy] = [(m.d * nx - m.b * ny) / det, (m.a * ny - m.c * nx) / det];
    const scale = 1 / Math.hypot(gx, gy);
    return { scale, pixel: footprint(gx * scale, gy * scale) };
  };
  const edges = shown.slice(1).map((b, i) => {
    const [a, p, q] = [shown[i]!, points[i]!, points[i + 1]!];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const [tx, ty] = [(q[0] - p[0]) / length, (q[1] - p[1]) / length];
    const seen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const share = (at[i + 1]! - at[i]!) / span;
    const begins = (at[i]! - from) / span;
    // A pixel's length along the edge, as a share of the part, is what each strength is averaged over.
    return { p, length, tx, ty, seen, begins, share, window: share / seen, ...across(-ty, tx) };
  });

  // Where a whole lap ends it also begins, so the line's own start fills what its end leaves of a pixel.
  const meets = loop && span > 1 - MEETS;
  const { cap } = stroke;
  const ends = [
    { ...across(edges[0]!.tx, edges[0]!.ty), edge: 0, sign: -1 },
    { ...across(edges.at(-1)!.tx, edges.at(-1)!.ty), edge: last - 1, sign: 1 },
  ];
  // Lists hold only the pixels in the line's reach, few of a long line's box. slots has each one's
  // place in them, from 1.
  const slots = new Int32Array(w * h);
  let count = 0;
  let room = 4096;
  const list = () => new Float32Array(room);
  let pixels = new Uint32Array(room);
  let seenBy = new Int32Array(room);
  // While the line stays in a pixel's reach its nearest point counts, so a corner folds along its
  // middle. Once it has left and come back, what it crosses may be brighter: best is over those passes.
  // A distance of 0 means none yet, as each is kept 1 longer.
  let [full, kept, off, along] = [list(), list(), list(), list()];
  let [bestKept, bestOff, bestAlong] = [list(), list(), list()];
  const grow = <T extends Float32Array | Uint32Array | Int32Array>(old: T): T => {
    const bigger = new (old.constructor as new (n: number) => T)(room);
    bigger.set(old);
    return bigger;
  };
  const slotOf = (i: number) => {
    const known = slots[i]!;
    if (known > 0) return known - 1;
    if (count === room) {
      room *= 2;
      [pixels, seenBy] = [grow(pixels), grow(seenBy)];
      [full, kept, off, along] = [grow(full), grow(kept), grow(off), grow(along)];
      [bestKept, bestOff, bestAlong] = [grow(bestKept), grow(bestOff), grow(bestAlong)];
    }
    pixels[count] = i;
    seenBy[count] = -2;
    slots[i] = ++count;
    return count - 1;
  };
  const offer = (n: number, strength: number, distance: number, place: number) => {
    const more = strength - bestKept[n]!;
    if (bestOff[n] === 0 || more > 1e-6 || (more > -1e-6 && distance < bestOff[n]!)) {
      bestKept[n] = strength;
      bestOff[n] = distance;
      bestAlong[n] = place;
    }
  };
  const settle = (n: number) => {
    if (off[n] === 0) return;
    offer(n, kept[n]!, off[n]!, along[n]!);
    off[n] = 0;
  };
  let turn = 0;

  // What one pixel gets, narrowed by every line that bounds the piece it is in. limit is that line's
  // share of the half width.
  let [wide, wanted, whole, touches] = [1, 1, 1, true];
  const within = ({ scale, pixel }: ReturnType<typeof across>, d: number, limit = 1) => {
    const reaches = half * limit * scale;
    if (d * scale > reaches + RIM) touches = false;
    if (!touches) return;
    const covered = lineCover(pixel, d * scale, reaches);
    whole = Math.min(whole, covered);
    const thin = wide === 1 ? covered : lineCover(pixel, d * scale, reaches * wide);
    wanted = Math.min(wanted, thin);
  };

  const sweep = (n: number, lo: number, hi: number, a: Pt, b: Pt, r: number) => {
    const edge = edges[n]!;
    const next = edges[n + 1];
    const { tx, ty, length, begins, share } = edge;
    const cos = next ? tx * next.tx + ty * next.ty : 1;
    const flat = Math.sqrt(Math.max(0, (1 + cos) / 2));
    const cut = stroke.join === "bevel" || (stroke.join === "miter" && flat * MITER_LIMIT < 1);
    const out = next ? Math.hypot(tx - next.tx, ty - next.ty) : 0;
    const ox = out ? (tx - next!.tx) / out : 0;
    const oy = out ? (ty - next!.ty) / out : 0;
    const bevel = cut && out ? across(ox, oy) : undefined;
    turn++;
    const [bx, by] = [b[0] - a[0], b[1] - a[1]];
    const seen2 = bx * bx + by * by;
    // Most of a line is at full strength, where there is nothing to work out.
    const beside = (r + 1) / edge.seen;
    const firm =
      begins + (lo > 0 ? lo / length - beside : -beside) * share >= fade.start &&
      begins + (1 + beside) * share <= 1 - fade.end;
    const mine = ends.filter((end) => end.edge === n);
    const fromX = Math.max(0, Math.ceil(Math.min(a[0], b[0]) - x0 - 0.5 - r));
    const toX = Math.min(w - 1, Math.floor(Math.max(a[0], b[0]) - x0 - 0.5 + r));
    const fromY = Math.max(0, Math.ceil(Math.min(a[1], b[1]) - y0 - 0.5 - r));
    const toY = Math.min(h - 1, Math.floor(Math.max(a[1], b[1]) - y0 - 0.5 + r));
    // How far along a row the line's band reaches from its middle.
    const run = r === reach && by !== 0 ? (reach * Math.sqrt(seen2)) / Math.abs(by) : Infinity;
    for (let y = fromY; y <= toY; y++) {
      const middle = run < Infinity ? a[0] + ((y + y0 + 0.5 - a[1]) * bx) / by - x0 - 0.5 : 0;
      const first = run < Infinity ? Math.max(fromX, Math.ceil(middle - run)) : fromX;
      const final = run < Infinity ? Math.min(toX, Math.floor(middle + run)) : toX;
      for (let x = first; x <= final; x++) {
        const i = y * w + x;
        const sx = x + x0 + 0.5 - a[0];
        const sy = y + y0 + 0.5 - a[1];
        const s = Math.min(1, Math.max(0, (sx * bx + sy * by) / seen2));
        const near = (sx - bx * s) ** 2 + (sy - by * s) ** 2 <= reach * reach;
        // Past the reach there is only a mitre's point.
        if (!near && r === reach) continue;
        if (near) {
          const slot = slotOf(i);
          if (seenBy[slot]! < turn - 1) settle(slot);
          seenBy[slot] = turn;
        }
        const cx = x + x0 + 0.5 - m.e;
        const cy = y + y0 + 0.5 - m.f;
        const px = (m.d * cx - m.c * cy) / det - edge.p[0];
        const py = (m.a * cy - m.b * cx) / det - edge.p[1];
        const on = px * tx + py * ty;
        if (on < lo || on > hi) continue;
        const wedge = next !== undefined && on > length;
        const vx = px - tx * length;
        const vy = py - ty * length;
        if (wedge && vx * next.tx + vy * next.ty >= 0) continue;
        const side = Math.abs(py * tx - px * ty);
        const away = wedge ? Math.hypot(vx, vy) : side;
        const place = begins + (wedge ? share : (on / length) * share);
        const s0 = place - edge.window / 2;
        const s1 = place + edge.window / 2;
        wide = firm ? 1 : widthMean(fade, s0, s1);
        wanted = whole = 1;
        touches = true;
        const past = Math.max(n === 0 ? -on : 0, next ? 0 : on - length);
        let ending = cap === "round" && past > 0;
        if (wedge && stroke.join === "round")
          within(away > 0 ? across(vx / away, vy / away) : edge, away);
        else if (cap === "round" && past > 0) {
          const ex = on < 0 ? px : vx;
          const ey = on < 0 ? py : vy;
          const d = Math.hypot(ex, ey);
          within(across(ex / d, ey / d), d);
        } else {
          within(edge, side);
          if (wedge) within(next, Math.abs(vy * next.tx - vx * next.ty));
          if (wedge && bevel) within(bevel, vx * ox + vy * oy, flat);
        }
        if (touches && cap !== "round")
          for (const end of mine) {
            const beyond = end.sign < 0 ? -on : on - length;
            const left = ((cap === "square" ? half : 0) - beyond) * end.scale;
            if (left < -RIM) touches = false;
            const covered = halfCover(end.pixel, left);
            if (covered < 1) ending = true;
            wanted *= covered;
            if (!meets) whole *= covered;
          }
        if (!touches) continue;
        const slot = slotOf(i);
        if (whole + TRACE > full[slot]!) full[slot] = whole + TRACE;
        if (!ending && off[slot]! > 0 && away + 1 >= off[slot]!) continue;
        const strength = (firm ? 1 : brightnessMean(fade, s0, s1)) * (wanted + TRACE * wide);
        const spot = from + Math.min(1, Math.max(0, place)) * span;
        // A line's end only adds to a pixel: near a corner, the edge before may cover what it doesn't.
        if (ending) {
          offer(slot, strength, away + 1, spot);
          continue;
        }
        kept[slot] = strength;
        off[slot] = away + 1;
        along[slot] = spot;
      }
    }
  };
  const piece = Math.max(16, 2 * reach);
  edges.forEach(({ length, seen }, i) => {
    const [a, b] = [shown[i]!, shown[i + 1]!];
    const n = Math.max(1, Math.ceil(seen / piece));
    const on = (k: number): Pt => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
    for (let k = 0; k < n; k++) {
      const lo = k > 0 ? (length * k) / n : i > 0 ? 0 : -Infinity;
      const hi = k < n - 1 ? (length * (k + 1)) / n : Infinity;
      sweep(
        i,
        lo,
        hi,
        on(k),
        on(k + 1),
        k < n - 1 || corners[i + 1]! <= reach + 0.5 ? reach : corners[i + 1]!,
      );
    }
  });
  for (let n = 0; n < count; n++) settle(n);
  return {
    x: x0,
    y: y0,
    width: w,
    height: h,
    pixels: pixels.slice(0, count),
    at: bestAlong.slice(0, count),
    loop,
    fade: bestKept.slice(0, count).map((v, n) => (full[n]! > 0 ? Math.min(1, v / full[n]!) : 0)),
  };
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
  { width, height, pixels, at, loop, fade }: EdgeField,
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
  const bytes = new Uint8ClampedArray(out.buffer);
  if (fade) pixels.forEach((p, i) => (bytes[p * 4 + 3] = bytes[p * 4 + 3]! * fade[i]!));
  return bytes;
}
