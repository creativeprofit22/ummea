// Shape tracing (docs/research/reference-motion.md (c)): subpixel marching squares over a signed
// field, closed Ramer-Douglas-Peucker at 1 px, permille points, and a pixel-mask overlap score.
export type Point = [number, number];
export type TraceLoop = { points: Point[]; area: number; hole: boolean };

const MAX_POINTS = 1_000;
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
  { tolerancePx = 1 }: { tolerancePx?: number } = {},
): TraceLoop[] {
  const W = w + 2;
  const H = h + 2;
  const v = new Float32Array(W * H).fill(1);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) v[(y + 1) * W + x + 1] = field[y * w + x]!;
  const next = new Int32Array(W * H * 2).fill(-1);
  const px = new Float64Array(W * H * 2);
  const py = new Float64Array(W * H * 2);
  const inside = (i: number) => v[i]! < 0;
  // Edge ids: 2*sample for the edge to its right, 2*sample+1 for the edge below it.
  const cross = (a: number, b: number, id: number) => {
    const t = Math.min(1 - T_EDGE, Math.max(T_EDGE, v[a]! / (v[a]! - v[b]!)));
    const ax = (a % W) - 0.5;
    const ay = Math.floor(a / W) - 0.5;
    px[id] = ax + t * ((b % W) - 0.5 - ax);
    py[id] = ay + t * (Math.floor(b / W) - 0.5 - ay);
  };
  for (let cy = 0; cy < H - 1; cy++) {
    for (let cx = 0; cx < W - 1; cx++) {
      const c = [cy * W + cx, cy * W + cx + 1, (cy + 1) * W + cx + 1, (cy + 1) * W + cx];
      const ins = c.map(inside);
      if (ins.every((b) => b === ins[0])) continue;
      // Edge k joins corner k and corner k+1: top, right, bottom, left.
      const edges = [2 * c[0]!, 2 * c[1]! + 1, 2 * c[3]!, 2 * c[0]! + 1];
      const crossing: number[] = [];
      for (let k = 0; k < 4; k++) {
        if (ins[k] === ins[(k + 1) % 4]) continue;
        cross(c[k]!, c[(k + 1) % 4]!, edges[k]!);
        crossing.push(k);
      }
      let pairs: [number, number][];
      if (crossing.length === 2) pairs = [[crossing[0]!, crossing[1]!]];
      else {
        // Saddle: the cell-centre mean decides whether the inside corners connect.
        const centreIn = (v[c[0]!]! + v[c[1]!]! + v[c[2]!]! + v[c[3]!]!) / 4 < 0;
        pairs =
          ins[1] !== centreIn
            ? [
                [0, 1],
                [2, 3],
              ]
            : [
                [3, 0],
                [1, 2],
              ];
      }
      for (const [ka, kb] of pairs) {
        const a = edges[ka]!;
        const b = edges[kb]!;
        // Orient so the inside lies to the right of a -> b (y down).
        const corner = ins[ka] ? c[ka]! : c[(ka + 1) % 4]!;
        const qx = (corner % W) - 0.5 - px[a]!;
        const qy = Math.floor(corner / W) - 0.5 - py[a]!;
        const turn = (px[b]! - px[a]!) * qy - (py[b]! - py[a]!) * qx;
        if (turn > 0) next[a] = b;
        else next[b] = a;
      }
    }
  }
  const loops: TraceLoop[] = [];
  for (let start = 0; start < next.length; start++) {
    if (next[start] === -1) continue;
    const raw: Point[] = [];
    for (let e = start; next[e] !== -1;) {
      raw.push([px[e]!, py[e]!]);
      const n = next[e]!;
      next[e] = -1;
      e = n;
    }
    const area = signedArea(raw);
    const points = simplifyClosed(raw, tolerancePx);
    if (points.length >= 3) loops.push({ points, area, hole: area < 0 });
  }
  return loops.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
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
function simplifyOpen(points: readonly Point[], tol: number): Point[] {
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

function toPermille(points: readonly Point[], frame: Size, offset: Point): Point[] {
  const out: Point[] = [];
  for (const [x, y] of points) {
    const p: Point = [
      clampPoint(Math.round(((x + offset[0]) * 1000) / frame.width)),
      clampPoint(Math.round(((y + offset[1]) * 1000) / frame.height)),
    ];
    const last = out.at(-1);
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  while (out.length > 1 && out[0]![0] === out.at(-1)![0] && out[0]![1] === out.at(-1)![1])
    out.pop();
  return out;
}

type Size = { width: number; height: number };
const clampPoint = (n: number) => Math.max(POINT_MIN, Math.min(POINT_MAX, n)) + 0;

// A pixel loop (offset into a frame) as permille integer points, at most 1000 of them; the
// tolerance doubles until it fits. Fewer than 3 points means the shape is too small to keep.
export function toPermillePoints(
  loop: readonly Point[],
  frame: Size,
  offset: Point = [0, 0],
  tolerancePx = 1,
): Point[] {
  let points = toPermille(loop, frame, offset);
  for (let tol = tolerancePx * 2; points.length > MAX_POINTS; tol *= 2)
    points = toPermille(simplifyClosed(loop, tol), frame, offset);
  return points;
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
