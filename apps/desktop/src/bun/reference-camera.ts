// Whole-frame camera moves per reference shot (LOOK-18, decision (b) in docs/research/reference-motion.md):
// vidstabdetect's local motion fields, each frame step fitted to a similarity (shift + zoom + rotation)
// by trimmed least squares, then composed per shot into a running transform sampled at 5 keys.
import { fitEasing, type Easing } from "./reference-elements";

// Least-squares rounds and share of fields kept after each; fewer fields than MIN_FIELDS read as no step.
const FIT_ROUNDS = 3;
const FIT_KEEP = 0.7;
const MIN_FIELDS = 6;
// Kept fields that still miss the fit by this many px on average (at 640 wide) are not one camera move:
// a missed cut or busy foreground. On the LoL footage clean steps sit under 1-3 px, scene changes at 5-20.
const MAX_RESIDUAL = 3;
// A shot whose camera never moves this far is still: scale and shift in permille, rotation in degrees.
const STILL_PERMILLE = 5;
const STILL_DEGREES = 0.3;
const KEY_AT = [0, 0.25, 0.5, 0.75, 1];

export type Field = { x: number; y: number; dx: number; dy: number };
// Content moves as z -> (1 + a + ib)(z - centre) + centre + (tx + i ty), z = x + iy.
export type Step = { a: number; b: number; tx: number; ty: number };
// Scale (1000 = none) and content shift x/y in permille of width/height; rotation in degrees, at time t.
export type CameraKey = { t: number; scale: number; x: number; y: number; rotation: number };
export type ShotCamera = {
  shot: number;
  startS: number;
  endS: number;
  keys: CameraKey[];
  easing?: Easing;
};

const round = (n: number, places: number) => {
  const f = 10 ** places;
  return Math.round(n * f) / f + 0;
};

// Per frame, the local motion fields of an ASCII vidstab result. Vectors are camera motion, so negated to content motion.
export function parseTrf(text: string): Field[][] {
  const out: Field[][] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!/^Frame \d+/.test(line)) continue;
    out.push(
      [...line.matchAll(/\(LM (-?\d+) (-?\d+) (-?\d+) (-?\d+)/g)].map((m) => ({
        dx: 0 - Number(m[1]),
        dy: 0 - Number(m[2]),
        x: Number(m[3]),
        y: Number(m[4]),
      })),
    );
  }
  return out;
}

// Trimmed least squares: fit, keep the best-fitting share, refit. Null when too few fields or they disagree.
export function fitSimilarity(fields: Field[], cx: number, cy: number): Step | null {
  if (fields.length < MIN_FIELDS) return null;
  let use = fields;
  let r: Step = { a: 0, b: 0, tx: 0, ty: 0 };
  let miss = 0;
  for (let k = 0; k < FIT_ROUNDS; k++) {
    const n = use.length;
    let mx = 0;
    let my = 0;
    let mdx = 0;
    let mdy = 0;
    for (const v of use) {
      mx += (v.x - cx) / n;
      my += (v.y - cy) / n;
      mdx += v.dx / n;
      mdy += v.dy / n;
    }
    // Centred sums of the 4-parameter similarity's normal equations.
    let d = 0;
    let sa = 0;
    let sb = 0;
    for (const v of use) {
      const x = v.x - cx - mx;
      const y = v.y - cy - my;
      const ux = v.dx - mdx;
      const uy = v.dy - mdy;
      d += x * x + y * y;
      sa += x * ux + y * uy;
      sb += x * uy - y * ux;
    }
    const a = d > 0 ? sa / d : 0;
    const b = d > 0 ? sb / d : 0;
    r = { a, b, tx: mdx - a * mx + b * my, ty: mdy - b * mx - a * my };
    const err = (v: Field) => {
      const x = v.x - cx;
      const y = v.y - cy;
      return (v.dx - (a * x - b * y + r.tx)) ** 2 + (v.dy - (b * x + a * y + r.ty)) ** 2;
    };
    // Ties keep field order, so the trim never depends on sort stability quirks.
    const kept = fields
      .map((v, i) => ({ v, i, e: err(v) }))
      .sort((p, q) => p.e - q.e || p.i - q.i)
      .slice(0, Math.max(MIN_FIELDS, Math.round(fields.length * FIT_KEEP)));
    use = kept.map((p) => p.v);
    miss = kept.reduce((sum, p) => sum + Math.sqrt(p.e), 0) / kept.length;
  }
  return miss <= MAX_RESIDUAL ? r : null;
}

// steps[f] moves frame f to frame f + 1 (null: not read); frames sit at f / rate. Flat shots get none.
export function cameraMoves(options: {
  steps: (Step | null)[];
  rate: number;
  width: number;
  height: number;
  cutsS: number[];
  durationS: number;
  flat: boolean[];
}): ShotCamera[] {
  const { steps, rate, width, height, cutsS, durationS, flat } = options;
  const frames = steps.length + 1;
  // Cuts are rounded to 3 dp, so a frame on a cut may sit a hair before it.
  const shotOf = (f: number) => cutsS.filter((c) => c <= f / rate + 0.0005).length;
  const edges = [0, ...cutsS, durationS];
  const out: ShotCamera[] = [];
  let f = 0;
  for (let k = 0; k + 1 < edges.length; k++) {
    const first = f;
    while (f < frames && shotOf(f) === k) f++;
    const n = f - first;
    if (n < 2 || flat[k]) continue;
    // Running transform z -> M z + S about the centre, as complex numbers; only steps inside the shot.
    let [mr, mi, sr, si] = [1, 0, 0, 0];
    const track: CameraKey[] = [];
    for (let i = first; i < f; i++) {
      if (i > first) {
        const s = steps[i - 1];
        if (s) {
          const [qr, qi] = [1 + s.a, s.b];
          [mr, mi] = [qr * mr - qi * mi, qr * mi + qi * mr];
          [sr, si] = [qr * sr - qi * si + s.tx, qr * si + qi * sr + s.ty];
        }
      }
      track.push({
        t: round(i / rate, 3),
        scale: Math.round(Math.hypot(mr, mi) * 1000),
        x: Math.round((sr * 1000) / width),
        y: Math.round((si * 1000) / height),
        rotation: round((Math.atan2(mi, mr) * 180) / Math.PI, 1),
      });
    }
    // Largest change of each quantity, in units of its still floor; the biggest decides still and easing.
    const measures: ((c: CameraKey) => number)[] = [
      (c) => (c.scale - 1000) / STILL_PERMILLE,
      (c) => c.x / STILL_PERMILLE,
      (c) => c.y / STILL_PERMILLE,
      (c) => c.rotation / STILL_DEGREES,
    ];
    let q = measures[0]!;
    let peak = 0;
    for (const m of measures)
      for (const c of track) if (Math.abs(m(c)) > peak) [q, peak] = [m, Math.abs(m(c))];
    if (peak < 1) continue;
    const picks = [...new Set(KEY_AT.map((u) => Math.round(u * (n - 1))))];
    const end = q(track.at(-1)!);
    const span = track.at(-1)!.t - track[0]!.t;
    out.push({
      shot: k,
      startS: round(edges[k]!, 3),
      endS: round(edges[k + 1]!, 3),
      keys: picks.map((i) => track[i]!),
      // A move that ends back where it started has no single direction to ease.
      ...(Math.abs(end) >= 1 &&
        span > 0 && {
          easing: fitEasing(
            track.map((c) => q(c) / end),
            track.map((c) => (c.t - track[0]!.t) / span),
          ),
        }),
    });
  }
  return out;
}
