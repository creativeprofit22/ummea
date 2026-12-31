// Shape tracing (docs/research/reference-motion.md (c)): subpixel marching squares over a signed
// field, closed Ramer-Douglas-Peucker, holes joined to their outline, permille points, and a
// pixel-mask overlap score.
import { cutOpen, nestedAreas } from "./icon";

export type Point = [number, number];
export type TraceLoop = { points: Point[]; area: number; hole: boolean };

const MAX_POINTS = 1_000;
// Coarser shows flat edges on a large curve; finer lengthens the reply and nobody sees it.
const CURVE_PX = 0.25;
const JITTER_PX = 0.35;
const STEADY_PASSES = 4;
const POINT_MIN = -500;
const POINT_MAX = 1_500;
// Crossings never sit exactly on a corner, so a segment never runs along a cell side.
const T_EDGE = 1e-3;

// Outlines where field < 0 (inside). Outer loops have positive area (clockwise on screen), holes
// negative; sorted by size. The field is padded with an outside border so edge shapes close.
export function traceField(
  field: Float32Array,
  w: number,
  h: number,
  { tolerancePx = 1, steady = false }: { tolerancePx?: number; steady?: boolean } = {},
): TraceLoop[] {
  const W = w + 2;
  const H = h + 2;
  const g: Contours = {
    W,
    v: padField(field, w, h),
    next: new Int32Array(W * H * 2).fill(-1),
    px: new Float64Array(W * H * 2),
    py: new Float64Array(W * H * 2),
  };
  for (let cy = 0; cy < H - 1; cy++) for (let cx = 0; cx < W - 1; cx++) linkCell(g, cy * W + cx);
  return collectLoops(g, tolerancePx, steady);
}

// Padded field v (width W), and per edge its crossing point and the edge the outline goes to next.
// Edge ids: 2*sample for the edge to its right, 2*sample+1 for the edge below it.
type Contours = {
  W: number;
  v: Float32Array;
  next: Int32Array;
  px: Float64Array;
  py: Float64Array;
};

// Saddle pairs, indexed by whether corner 1's side differs from the cell-centre mean's.
const SADDLE_PAIRS: readonly (readonly [number, number])[][] = [
  [
    [3, 0],
    [1, 2],
  ],
  [
    [0, 1],
    [2, 3],
  ],
];

function padField(field: Float32Array, w: number, h: number): Float32Array {
  const W = w + 2;
  const v = new Float32Array(W * (h + 2)).fill(1);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) v[(y + 1) * W + x + 1] = field[y * w + x]!;
  return v;
}

function setCrossing({ W, v, px, py }: Contours, a: number, b: number, id: number): void {
  const t = Math.min(1 - T_EDGE, Math.max(T_EDGE, v[a]! / (v[a]! - v[b]!)));
  const ax = (a % W) - 0.5;
  const ay = Math.floor(a / W) - 0.5;
  px[id] = ax + t * ((b % W) - 0.5 - ax);
  py[id] = ay + t * (Math.floor(b / W) - 0.5 - ay);
}

// One marching-squares cell with top-left sample i: links its outline segments into g.next.
function linkCell(g: Contours, i: number): void {
  const { W, v } = g;
  const c = [i, i + 1, i + W + 1, i + W];
  const ins = c.map((k) => v[k]! < 0);
  if (ins.every((b) => b === ins[0])) return;
  // Edge k joins corner k and corner k+1: top, right, bottom, left.
  const edges = [2 * c[0]!, 2 * c[1]! + 1, 2 * c[3]!, 2 * c[0]! + 1];
  const crossing: number[] = [];
  for (let k = 0; k < 4; k++) {
    if (ins[k] === ins[(k + 1) % 4]) continue;
    setCrossing(g, c[k]!, c[(k + 1) % 4]!, edges[k]!);
    crossing.push(k);
  }
  for (const [ka, kb] of cellPairs(v, c, ins, crossing)) {
    const corner = ins[ka] ? c[ka]! : c[(ka + 1) % 4]!;
    linkSegment(g, edges[ka]!, edges[kb]!, corner);
  }
}

function cellPairs(
  v: Float32Array,
  c: readonly number[],
  ins: readonly boolean[],
  crossing: readonly number[],
): readonly (readonly [number, number])[] {
  if (crossing.length === 2) return [[crossing[0]!, crossing[1]!]];
  // Saddle: the cell-centre mean decides whether the inside corners connect.
  const centreIn = (v[c[0]!]! + v[c[1]!]! + v[c[2]!]! + v[c[3]!]!) / 4 < 0;
  return SADDLE_PAIRS[Number(ins[1] !== centreIn)]!;
}

// Orient segment a-b so the inside corner lies to the right of a -> b (y down).
function linkSegment({ W, next, px, py }: Contours, a: number, b: number, corner: number): void {
  const qx = (corner % W) - 0.5 - px[a]!;
  const qy = Math.floor(corner / W) - 0.5 - py[a]!;
  const turn = (px[b]! - px[a]!) * qy - (py[b]! - py[a]!) * qx;
  if (turn > 0) next[a] = b;
  else next[b] = a;
}

// Evens out the pixel grid's jitter along an outline. A point that would move farther than that is a
// corner, and stays.
function steadied(raw: Point[]): Point[] {
  let points = raw;
  for (let pass = 0; pass < STEADY_PASSES; pass++) {
    const from = points;
    const n = from.length;
    points = from.map(([x, y], i): Point => {
      const [a, b] = [from[(i + n - 1) % n]!, from[(i + 1) % n]!];
      const next: Point = [(a[0] + 2 * x + b[0]) / 4, (a[1] + 2 * y + b[1]) / 4];
      return Math.hypot(next[0] - raw[i]![0], next[1] - raw[i]![1]) > JITTER_PX ? [x, y] : next;
    });
  }
  return points;
}

function collectLoops(g: Contours, tolerancePx: number, steady: boolean): TraceLoop[] {
  const loops: TraceLoop[] = [];
  for (let start = 0; start < g.next.length; start++) {
    if (g.next[start] === -1) continue;
    const raw = followLoop(g, start);
    const area = signedArea(raw);
    const points = simplifyClosed(steady ? steadied(raw) : raw, tolerancePx);
    if (points.length >= 3) loops.push({ points, area, hole: area < 0 });
  }
  return loops.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
}

// Walks one loop from start, clearing its links so it is collected once.
function followLoop({ next, px, py }: Contours, start: number): Point[] {
  const raw: Point[] = [];
  for (let e = start; next[e] !== -1;) {
    raw.push([px[e]!, py[e]!]);
    const n = next[e]!;
    next[e] = -1;
    e = n;
  }
  return raw;
}

export function traceMask(
  mask: Uint8Array,
  w: number,
  h: number,
  opts?: { tolerancePx?: number },
): TraceLoop[] {
  return traceField(
    Float32Array.from(mask, (m) => (m ? -1 : 1)),
    w,
    h,
    opts,
  );
}

function signedArea(points: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[(i + 1) % points.length]!;
    sum += x0 * y1 - x1 * y0;
  }
  return sum / 2;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

// Open RDP with an explicit stack; keeps both ends.
export function simplifyOpen(points: readonly Point[], tol: number): Point[] {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let far = -1;
    let best = tol;
    for (let i = s + 1; i < e; i++) {
      const d = segmentDistance(points[i]!, points[s]!, points[e]!);
      if (d > best) [best, far] = [d, i];
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([s, far], [far, e]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

// Closed RDP: split at two far-apart points so the result doesn't depend on where the loop starts.
export function simplifyClosed(points: readonly Point[], tol: number): Point[] {
  if (points.length <= 3) return [...points];
  const farFrom = (p: Point) => {
    let best = 0;
    let at = 0;
    points.forEach((q, i) => {
      const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
      if (d > best) [best, at] = [d, i];
    });
    return at;
  };
  const a = farFrom(points[0]!);
  const b = farFrom(points[a]!);
  const [i, j] = a < b ? [a, b] : [b, a];
  if (i === j) return [points[0]!];
  const first = simplifyOpen(points.slice(i, j + 1), tol);
  const second = simplifyOpen([...points.slice(j), ...points.slice(0, i + 1)], tol);
  return [...first.slice(0, -1), ...second.slice(0, -1)];
}

type Size = { width: number; height: number };
const clampPoint = (n: number) => Math.max(POINT_MIN, Math.min(POINT_MAX, n)) + 0;
// Hundredths of a permille: about 0.02 px on a 1920 px frame, and still short in a reply.
const permille = (px: number, whole: number) =>
  clampPoint(Math.round((px * 100_000) / whole) / 100);

/** A pixel loop (offset into a frame) as permille points. */
export function toPermillePoints(
  loop: readonly Point[],
  frame: Size,
  offset: Point = [0, 0],
): Point[] {
  const out: Point[] = [];
  for (const [x, y] of loop) {
    const p: Point = [permille(x + offset[0], frame.width), permille(y + offset[1], frame.height)];
    const last = out.at(-1);
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  while (out.length > 1 && out[0]![0] === out.at(-1)![0] && out[0]![1] === out.at(-1)![1])
    out.pop();
  return out;
}

export type TracedArea = { points: Point[]; holes: number };

/** Solid areas where field < 0, largest first, each one polygon with its holes cut open. */
export function traceAreas(
  field: Float32Array,
  w: number,
  h: number,
  { tolerancePx = CURVE_PX, minArea = 0, most = Infinity } = {},
): { areas: TracedArea[]; extra: number } {
  for (let tolerance = tolerancePx; ; tolerance *= 2) {
    const loops = traceField(field, w, h, { tolerancePx: tolerance, steady: true }).filter(
      (loop) => Math.abs(loop.area) >= minArea,
    );
    const solids = nestedAreas(loops.map(({ points }) => ({ points, closed: true })));
    const kept = solids.slice(0, most);
    // Cutting a hole open adds two points. Counted first, as cutting is slow.
    const fits = kept.every(
      ({ outline, holes }) =>
        holes.reduce((sum, hole) => sum + hole.length + 2, outline.length) <= MAX_POINTS,
    );
    // Coarser until every polygon holds its points; a pixel grid runs out of detail long before this ends.
    if (fits || tolerance > w + h)
      return {
        areas: kept.map((area) => ({ points: cutOpen(area), holes: area.holes.length })),
        extra: solids.length - kept.length,
      };
  }
}

// Even-odd fill of a pixel-space polygon, sampled at pixel centres.
export function rasterPolygon(points: readonly Point[], w: number, h: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  const xs: number[] = [];
  for (let y = 0; y < h; y++) {
    const yc = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < points.length; i++) {
      const [x0, y0] = points[i]!;
      const [x1, y1] = points[(i + 1) % points.length]!;
      if (y0 <= yc !== y1 <= yc) xs.push(x0 + ((yc - y0) * (x1 - x0)) / (y1 - y0));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil(xs[k]! - 0.5));
      const to = Math.min(w - 1, Math.ceil(xs[k + 1]! - 0.5) - 1);
      for (let x = from; x <= to; x++) mask[y * w + x] = 1;
    }
  }
  return mask;
}

export type MaskScore = { iou: number; recall: number; precision: number };

// Overlap of a test mask against the truth: IoU, share of truth covered, share of test that is truth.
export function maskScore(truth: Uint8Array, test: Uint8Array): MaskScore {
  let both = 0;
  let t = 0;
  let s = 0;
  for (let i = 0; i < truth.length; i++) {
    const a = truth[i] ? 1 : 0;
    const b = test[i] ? 1 : 0;
    both += a & b;
    t += a;
    s += b;
  }
  const union = t + s - both;
  return {
    iou: union ? both / union : 1,
    recall: t ? both / t : 0,
    precision: s ? both / s : 0,
  };
}
