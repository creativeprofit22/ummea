// Shape morphing: both outlines resampled by arc length to one point count, aligned, then lerped.
// Opt-in match "points" skips both steps and lerps point i to point i, unless that folds the shape.
// Least-residual alignment idea from morphicons plan.ts alignPair (MIT, 8c3e3c7c); no code copied.
import { roundCorners } from "./round-corners";
import { SMOOTH_STEPS, smoothCurve } from "./smooth-curve";
import type { GraphicsLayer } from "./timeline";
import { morphForms } from "./timeline-items";

export type Pt = [number, number];
type ShapeLayer = Extract<GraphicsLayer, { kind: "shape" }>;
type Geometry = ShapeLayer["geometry"];
export type MorphGeometry = Exclude<Geometry, { type: "arc" }>;
export type Outline = { points: Pt[]; closed: boolean };

const ELLIPSE_POINTS = 128;
const MIN_POINTS = 128;
const MAX_POINTS = 2048;

// Shape angles: 0 = 12 o'clock, clockwise; canvas angles start at 3 o'clock.
export const toCanvasAngle = (deg: number) => ((deg - 90) * Math.PI) / 180;

export function regularPolygonPoints(
  g: Extract<Geometry, { type: "regularPolygon" }>,
  width: number,
  height: number,
): Pt[] {
  const cx = (g.centre[0] * width) / 1000;
  const cy = (g.centre[1] * height) / 1000;
  const r = (g.radius * height) / 1000;
  return Array.from({ length: g.sides }, (_, i) => {
    const a = toCanvasAngle((g.rotationDeg ?? 0) + (i * 360) / g.sides);
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
}

// Any z (3D depth) is dropped: flat drawing ignores it.
export const pixelPoints = (
  points: readonly (readonly [number, number, ...number[]])[],
  w: number,
  h: number,
) => points.map(([x, y]) => [(x * w) / 1000, (y * h) / 1000] as Pt);

// The smooth curve through listed points, in few enough steps for a morph to resample. As in an
// outline, a closed one doesn't repeat its first point.
export function curved<P extends Parameters<typeof smoothCurve>[0][number]>(
  points: readonly P[],
  closed: boolean,
): P[] {
  const pieces = closed ? points.length : points.length - 1;
  const steps = Math.min(SMOOTH_STEPS, Math.floor((MAX_POINTS - 1) / pieces));
  const curve = smoothCurve(points, closed, steps);
  return closed ? curve.slice(0, -1) : curve;
}

// A polygon's corners rounded, in few enough steps for a morph to resample; an unrounded one as it is.
export function rounded<P extends Parameters<typeof roundCorners>[0][number]>(
  points: readonly P[],
  g: Extract<Geometry, { type: "line" | "polygon" }>,
  height: number,
): P[] {
  const radius = g.type === "polygon" ? ((g.radiusPermille ?? 0) * height) / 1000 : 0;
  if (radius === 0) return [...points];
  return roundCorners(points, radius, Math.floor((MAX_POINTS - 1) / points.length) - 1);
}

export function ellipsePoints(
  g: Extract<Geometry, { type: "ellipse" }>,
  width: number,
  height: number,
  count = ELLIPSE_POINTS,
): Pt[] {
  const cx = (g.centre[0] * width) / 1000;
  const cy = (g.centre[1] * height) / 1000;
  const rx = (g.rx * height) / 1000;
  const ry = (g.ry * height) / 1000;
  return Array.from({ length: count }, (_, i): Pt => {
    const a = toCanvasAngle((i * 360) / count);
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
}

// Pixel outline; an ellipse becomes a fixed polygon starting at 12 o'clock, clockwise, as drawn.
// `smooth` curves lines and polygons only.
export function outline(
  g: MorphGeometry,
  width: number,
  height: number,
  smooth?: boolean,
): Outline {
  if (g.type === "line" || g.type === "polygon") {
    const points = pixelPoints(g.points, width, height);
    const closed = g.type === "polygon";
    return { points: smooth ? curved(points, closed) : rounded(points, g, height), closed };
  }
  if (g.type === "regularPolygon")
    return { points: regularPolygonPoints(g, width, height), closed: true };
  return { points: ellipsePoints(g, width, height), closed: true };
}

const ARC_POINTS_PER_TURN = 128;

// An arc as an open polyline along its sweep (capped at one full turn), as canvas arc draws it.
export function arcPoints(
  g: Extract<Geometry, { type: "arc" }>,
  width: number,
  height: number,
  perTurn = ARC_POINTS_PER_TURN,
): Pt[] {
  const cx = (g.centre[0] * width) / 1000;
  const cy = (g.centre[1] * height) / 1000;
  const r = (g.radius * height) / 1000;
  const sweep = Math.max(-360, Math.min(360, g.endDeg - g.startDeg));
  const n = Math.max(1, Math.ceil((Math.abs(sweep) / 360) * perTurn));
  return Array.from({ length: n + 1 }, (_, i): Pt => {
    const a = toCanvasAngle(g.startDeg + (sweep * i) / n);
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
}

// Points a resample keeps as vertices: closed shapes repeat their first point at the end.
const vertexCount = (o: Outline) => o.points.length + (o.closed ? 1 : 0);

// n points along the outline by arc length (n >= vertexCount). Every vertex is kept; each edge gets
// extra points in proportion to its length (largest remainder, ties to the earlier edge).
export function resample(points: readonly Pt[], closed: boolean, n: number): Pt[] {
  const path = closed ? [...points, points[0]!] : [...points];
  const edges = path.length - 1;
  const extra = n - path.length;
  if (extra < 0) throw new Error(`resample needs at least ${path.length} points, got ${n}`);
  const lengths = Array.from({ length: edges }, (_, i) =>
    Math.hypot(path[i + 1]![0] - path[i]![0], path[i + 1]![1] - path[i]![1]),
  );
  const total = lengths.reduce((s, l) => s + l, 0);
  const share = lengths.map((l) => (total > 0 ? (l / total) * extra : extra / edges));
  const counts = share.map(Math.floor);
  let left = extra - counts.reduce((s, c) => s + c, 0);
  const order = share
    .map((s, i) => ({ r: s - Math.floor(s), i }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0; k++, left--) counts[order[k]!.i]!++;
  const out: Pt[] = [];
  for (let i = 0; i < edges; i++) {
    const [x0, y0] = path[i]!;
    const [x1, y1] = path[i + 1]!;
    out.push([x0, y0]);
    const c = counts[i]!;
    for (let j = 1; j <= c; j++) {
      const f = j / (c + 1);
      out.push([x0 + (x1 - x0) * f, y0 + (y1 - y0) * f]);
    }
  }
  out.push([...path[edges]!] as Pt);
  return out;
}

// Sum of squared distances between matching points.
export function residual(a: readonly Pt[], b: readonly Pt[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const dx = a[i]![0] - b[i]![0];
    const dy = a[i]![1] - b[i]![1];
    sum += dx * dx + dy * dy;
  }
  return sum;
}

// Index of point i once `points` (n long; closed: last equals first) starts at `shift` and walks
// forward or backward.
function walkIndex(n: number, closed: boolean, shift: number, reverse: boolean, i: number) {
  if (!closed) return reverse ? n - 1 - i : i;
  const m = n - 1;
  return (((shift + (reverse ? -i : i)) % m) + m) % m;
}

function walk(points: readonly Pt[], closed: boolean, shift: number, reverse: boolean): Pt[] {
  return points.map((_, i) => {
    const p = points[walkIndex(points.length, closed, shift, reverse, i)]!;
    return [p[0], p[1]] as Pt;
  });
}

export type Alignment = { a: Pt[]; b: Pt[]; shift: number; reverse: boolean };

// Matches two equal-length resampled outlines with the least residual. Shifts and flips the closed
// side (b when both are closed); two open lines only try both directions. Ties: lowest shift, forward.
export function alignPair(
  a: readonly Pt[],
  aClosed: boolean,
  b: readonly Pt[],
  bClosed: boolean,
): Alignment {
  const moveA = aClosed && !bClosed;
  const [source, target, closed] = moveA ? [a, b, aClosed] : [b, a, bClosed];
  const shifts = closed ? source.length - 1 : 1;
  let best = { shift: 0, reverse: false, cost: Infinity };
  for (let shift = 0; shift < shifts; shift++)
    for (const reverse of [false, true]) {
      let cost = 0;
      for (let i = 0; i < target.length && cost < best.cost; i++) {
        const p = source[walkIndex(source.length, closed, shift, reverse, i)]!;
        const dx = target[i]![0] - p[0];
        const dy = target[i]![1] - p[1];
        cost += dx * dx + dy * dy;
      }
      if (cost < best.cost) best = { shift, reverse, cost };
    }
  const walked = walk(source, closed, best.shift, best.reverse);
  const { shift, reverse } = best;
  return moveA
    ? { a: walked, b: [...b], shift, reverse }
    : { a: [...a], b: walked, shift, reverse };
}

// Which side of the line p-q the point r is on; 0 when on it, give or take rounding.
function side(p: Pt, q: Pt, r: Pt): number {
  const area = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return Math.abs(area) < 1e-6 ? 0 : Math.sign(area);
}

// Whether any two edges of a path cross; edges that only touch don't count.
function crossesItself(points: readonly Pt[]): boolean {
  const edges = points
    .slice(1)
    .map((q, i) => {
      const p = points[i]!;
      return { p, q, left: Math.min(p[0], q[0]), right: Math.max(p[0], q[0]) };
    })
    .sort((a, b) => a.left - b.left);
  for (const [i, { p, q, right }] of edges.entries())
    for (let j = i + 1; j < edges.length && edges[j]!.left <= right; j++) {
      const { p: r, q: s } = edges[j]!;
      if (side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0) return true;
    }
  return false;
}

type Pair = { a: Pt[]; b: Pt[]; closed: boolean };

const between = ({ a, b }: Pair, t: number): Pt[] =>
  a.map(([x0, y0], i): Pt => {
    const [x1, y1] = b[i]!;
    const f = t / 1000;
    return [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
  });

const FOLD_SAMPLE_PERMILLE = 10;
// Large outlines keep a coarser step: at 1,000 points the fine one can take over half a second.
const LARGE_OUTLINE_POINTS = 300;
const LARGE_FOLD_SAMPLE_PERMILLE = 50;

// Whether a closed outline crosses itself on the way, though neither end form does.
function folds(pair: Pair): boolean {
  if (!pair.closed || crossesItself(pair.a) || crossesItself(pair.b)) return false;
  const step =
    pair.a.length > LARGE_OUTLINE_POINTS ? LARGE_FOLD_SAMPLE_PERMILLE : FOLD_SAMPLE_PERMILLE;
  for (let t = step; t < 1000; t += step) if (crossesItself(between(pair, t))) return true;
  return false;
}

// `switched`: a "points" pair that folded and is drawn with nearest points instead.
type DrawnPair = Pair & { switched: boolean };

const cache = new Map<string, DrawnPair>();
const CACHE_LIMIT = 64;

export type MorphMatch = "points";

// Every point as listed; a closed shape repeats its first at the end.
const listedPoints = ({ points, closed }: Outline): Pt[] =>
  closed ? [...points, points[0]!] : points;

function matchedPair(
  from: MorphGeometry,
  to: MorphGeometry,
  width: number,
  height: number,
  match?: MorphMatch,
  smooth?: boolean,
): Pair {
  const a = outline(from, width, height, smooth);
  const b = outline(to, width, height, smooth);
  const n = Math.min(MAX_POINTS, Math.max(vertexCount(a), vertexCount(b), MIN_POINTS));
  const aligned =
    match === "points"
      ? { a: listedPoints(a), b: listedPoints(b) }
      : alignPair(
          resample(a.points, a.closed, n),
          a.closed,
          resample(b.points, b.closed, n),
          b.closed,
        );
  return { a: aligned.a, b: aligned.b, closed: a.closed && b.closed };
}

function alignedPair(
  from: MorphGeometry,
  to: MorphGeometry,
  width: number,
  height: number,
  match?: MorphMatch,
  smooth?: boolean,
): DrawnPair {
  const key = JSON.stringify([from, to, width, height, match, smooth]);
  const hit = cache.get(key);
  if (hit) return hit;
  let pair: DrawnPair = {
    ...matchedPair(from, to, width, height, match, smooth),
    switched: false,
  };
  // Corners listed in another order around the form drag the outline through itself.
  if (match === "points" && folds(pair)) {
    const nearest = matchedPair(from, to, width, height, undefined, smooth);
    if (!folds(nearest)) pair = { ...nearest, switched: true };
  }
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, pair);
  return pair;
}

// The outline `t` (0..1000) of the way from `from` to `to`. Closed only when both shapes are;
// closed results repeat their first point at the end.
export function morphPoints(
  from: MorphGeometry,
  to: MorphGeometry,
  t: number,
  width: number,
  height: number,
  match?: MorphMatch,
  smooth?: boolean,
): Outline {
  const pair = alignedPair(from, to, width, height, match, smooth);
  return { points: between(pair, Math.min(1000, Math.max(0, t))), closed: pair.closed };
}

// `drawn` "nearest": a "points" step switched to nearest points, which doesn't fold; "folded": the
// step folds as drawn. Step 1 is geometry to the first form.
export type MorphFold = { step: number; drawn: "nearest" | "folded" };

export function foldingMorphSteps(
  layer: Pick<ShapeLayer, "geometry" | "morphTo" | "morphMatch" | "smooth">,
  width: number,
  height: number,
): MorphFold[] {
  const forms = [layer.geometry, ...morphForms(layer)];
  return forms.slice(1).flatMap((to, i): MorphFold[] => {
    const from = forms[i]!;
    if (from.type === "arc" || to.type === "arc") return [];
    const pair = alignedPair(from, to, width, height, layer.morphMatch, layer.smooth);
    if (pair.switched) return [{ step: i + 1, drawn: "nearest" }];
    return folds(pair) ? [{ step: i + 1, drawn: "folded" }] : [];
  });
}
