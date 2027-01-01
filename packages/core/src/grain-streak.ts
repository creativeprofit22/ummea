// Soft particles drawn once per frame, each as one streak over its travel while the shutter is open
// (docs/research/vfx.md, SWARM-R1). The canvas and the graphics card both paint from `Grain` with the
// maths here; the card's shader repeats it (render-graphics-card-grains.ts), so change both.
import { isForm } from "./form-ends";
import type { GraphicsLayer } from "./timeline";

type Pt = readonly [number, number];
// x' = a x + c y + e, y' = b x + d y + f, as a canvas transform.
export type Affine = { a: number; b: number; c: number; d: number; e: number; f: number };

// Whether a layer's particles are drawn as grains, not averaged over blur moments.
export const isStreaked = (layer: GraphicsLayer): boolean =>
  layer.kind === "particles" &&
  (layer.softnessPermille !== undefined ||
    (!isForm(layer) && (layer.shape === "leaf" || layer.path !== undefined)));

// A grain in its item's own pixels, from where the shutter first sees it to where it last does. began and
// ended are those times as shares of the shutter; all of it for one that holds still, as its item may move.
export type FlownGrain<Colour = string> = {
  from: Pt;
  to: Pt;
  began: number;
  ended: number;
  r: number;
  colour: Colour;
  opacity: number;
  // Leaves: radians, and the share of its width it shows.
  turn?: Pt;
  flat?: Pt;
  // Instead of the layer's softness, 0 to 1.
  soft?: number;
};
export const partOfShutter = (open: number, close: number, from: number, to: number) =>
  close > open
    ? { began: (from - open) / (close - open), ended: (to - open) / (close - open) }
    : { began: 0, ended: 1 };

// A grain as painted: its middle and travel in the picture's pixels, all else in its own space, where
// `back` takes a step in pixels. Leaves turn by turn[1] and flatten by flat[1] on the way.
export type Grain = {
  x: number;
  y: number;
  dx: number;
  dy: number;
  r: number;
  // Of the radius, or of half a leaf's width.
  soft: number;
  // Red, green and blue, 0 to 255, and how strong it is where it covers a pixel all the time, 0 to 1.
  colour: readonly [number, number, number];
  strength: number;
  turn?: Pt;
  flat?: Pt;
};
// a and b take a step right to x and y in the grain's space, c and d a step down.
export type Back = { a: number; b: number; c: number; d: number };
export type GrainField = { grains: readonly Grain[]; back: Back };

// A leaf's half width when seen flat on, of its half length.
const LEAF_WIDTH = 0.42;
// Half a pixel: a thinner grain is painted this thin, and fainter to match.
const LEAST = 0.5;

const through = ({ a, b, c, d, e, f }: Affine, [x, y]: Pt): Pt => [
  a * x + c * y + e,
  b * x + d * y + f,
];
export const multiply = (m: Affine, n: Affine): Affine => ({
  a: m.a * n.a + m.c * n.b,
  b: m.b * n.a + m.d * n.b,
  c: m.a * n.c + m.c * n.d,
  d: m.b * n.c + m.d * n.d,
  e: m.a * n.e + m.c * n.f + m.e,
  f: m.b * n.e + m.d * n.f + m.f,
});

// How far the item itself turned within the shutter, seen from halfway.
const turnSeen = (back: Back, m: Affine): number =>
  Math.atan2(
    back.b * m.a + back.d * m.b - back.a * m.c - back.c * m.d,
    back.a * m.a + back.c * m.b + back.b * m.c + back.d * m.d,
  );

// Grains as the picture sees them, given what takes the item's pixels to it as the shutter opens and closes.
export function placeGrains(
  flown: readonly FlownGrain<readonly [number, number, number, number]>[],
  open: Affine,
  close: Affine,
  softness: number,
): GrainField | undefined {
  const mix = (k: "a" | "b" | "c" | "d") => (open[k] + close[k]) / 2;
  const [a, b, c, d] = [mix("a"), mix("b"), mix("c"), mix("d")];
  const det = a * d - b * c;
  if (!(Math.abs(det) > 1e-9)) return undefined;
  const back = { a: d / det, b: -b / det, c: -c / det, d: a / det };
  const [turnedAtOpen, turnedAtClose] = [turnSeen(back, open), turnSeen(back, close)];
  const pixel = 1 / Math.sqrt(Math.abs(det));
  const at = (p: Pt, share: number): Pt => {
    const [p0, p1] = [through(open, p), through(close, p)];
    return [p0[0] + (p1[0] - p0[0]) * share, p0[1] + (p1[1] - p0[1]) * share];
  };
  const grains: Grain[] = [];
  for (const { from, to, began, ended, r, colour, opacity, turn, flat, soft } of flown) {
    const seen = ended > began ? ended - began : 1;
    const thin = turn ? r * LEAF_WIDTH * ((flat![0] + flat![1]) / 2) : r;
    const least = LEAST * pixel;
    // A dot loses both ways, a leaf only across.
    const faint = thin < least ? (thin / least) ** (turn ? 1 : 2) : 1;
    const strength = (colour[3] / 255) * opacity * seen * faint;
    if (!(strength > 1e-4) || !(r > 0)) continue;
    const [p, q] = [at(from, began), at(to, ended)];
    const grain: Grain = {
      x: p[0],
      y: p[1],
      dx: q[0] - p[0],
      dy: q[1] - p[1],
      r: turn ? r : Math.max(r, least),
      soft: soft ?? softness,
      colour: [colour[0], colour[1], colour[2]],
      strength,
    };
    if (turn && flat) {
      const by = turnedAtClose - turnedAtOpen;
      const start = turn[0] + turnedAtOpen + by * began;
      grain.turn = [start, turn[1] - turn[0] + by * (ended - began)];
      grain.flat = [flat[0], flat[1] - flat[0]];
    }
    grains.push(grain);
  }
  return { grains, back };
}

const PART = 0.05;
const STILL = 0.01;
const [FEWEST_PARTS, MOST_PARTS] = [6, 24];
// A leaf that turns has the shutter split into parts, each with its own turn.
export function partsOf({ turn, flat }: Pick<Grain, "turn" | "flat">): number {
  if (!turn || !flat) return 1;
  const change = Math.abs(turn[1]) + Math.abs(flat[1]);
  return change <= STILL
    ? 1
    : Math.min(MOST_PARTS, Math.max(FEWEST_PARTS, Math.ceil(change / PART)));
}

// The most a step in pixels grows in the grain's space.
export const widestPixel = ({ a, b, c, d }: Back): number => {
  const [sum, det] = [a * a + b * b + c * c + d * d, a * d - b * c];
  return Math.sqrt((sum + Math.sqrt(Math.max(0, sum * sum - 4 * det * det))) / 2);
};

// How far from the line its middle travels a grain can be seen, in pixels.
export function grainReach({ r, soft, turn }: Grain, back: Back): number {
  const widest = widestPixel(back);
  const det = Math.abs(back.a * back.d - back.b * back.c);
  const band = Math.max(soft * r, widest);
  // A leaf's tips are drawn out a little by their soft edge.
  const far = turn ? Math.SQRT2 * r + band : r + band / 2;
  return (far * widest) / det + 1;
}

// Four fixed points on each side of where the grain is solid (Gauss-Legendre).
const NODES = [0.0694318442, 0.3300094782, 0.6699905218, 0.9305681558] as const;
const WEIGHTS = [0.1739274226, 0.3260725774, 0.3260725774, 0.1739274226] as const;
// In pixels a frame: slower is as good as still.
const SLOW = 0.02;

export const GRAIN_MATHS = { LEAF_WIDTH, LEAST, NODES, WEIGHTS, SLOW };

// One part of a grain: two overlapping circles of radius R, `off` either side of its middle (a disc is one
// circle twice), in a space of its own that `back` takes pixels to.
type Lens = { back: Back; R: number; off: number; band: number; widest: number };
const lensOf = (r: number, half: number, soft: number, back: Back, turn: number): Lens => {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const own = turn
    ? {
        a: cos * back.a + sin * back.b,
        b: cos * back.b - sin * back.a,
        c: cos * back.c + sin * back.d,
        d: cos * back.d - sin * back.c,
      }
    : back;
  const R = (r * r + half * half) / (2 * half);
  return { back: own, R, off: R - half, band: soft * half, widest: widestPixel(back) };
};

// How solid it is at a point of its space: the soft edge is centred on its outline and never narrower than
// a pixel.
function solidAt({ back, R, off, band }: Lens, x: number, y: number): number {
  const py = y < 0 ? y - off : y + off;
  const far = Math.sqrt(x * x + py * py);
  const [nx, ny] = far > 0 ? [x / far, py / far] : [1, 0];
  const pixel = Math.hypot(back.a * nx + back.b * ny, back.c * nx + back.d * ny);
  const s = Math.min(1, Math.max(0, 0.5 - (far - R) / Math.max(band, pixel)));
  return s * s * (3 - 2 * s);
}

// The time from t0 to t1 it spends on a pixel (px, py) from where its middle starts, going (dx, dy).
function spent(
  lens: Lens,
  px: number,
  py: number,
  dx: number,
  dy: number,
  t0: number,
  t1: number,
): number {
  const { back, R, off, band, widest } = lens;
  const x = back.a * px + back.c * py;
  const y = back.b * px + back.d * py;
  const vx = back.a * dx + back.c * dy;
  const vy = back.b * dx + back.d * dy;
  if (dx * dx + dy * dy < SLOW * SLOW) {
    const mid = (t0 + t1) / 2;
    return solidAt(lens, x - vx * mid, y - vy * mid) * (t1 - t0);
  }
  const half = Math.max(band, widest) / 2;
  const speed = vx * vx + vy * vy;
  // When the middle is nearest each circle's, and how far off the line passes them.
  const near = [(x * vx + (y - off) * vy) / speed, (x * vx + (y + off) * vy) / speed] as const;
  const miss = [
    (x * vy - (y - off) * vx) ** 2 / speed,
    (x * vy - (y + off) * vx) ** 2 / speed,
  ] as const;
  const outer = (R + half) ** 2;
  if (miss[0] >= outer || miss[1] >= outer) return 0;
  const reach = [Math.sqrt((outer - miss[0]) / speed), Math.sqrt((outer - miss[1]) / speed)];
  const start = Math.max(near[0] - reach[0]!, near[1] - reach[1]!);
  const end = Math.min(near[0] + reach[0]!, near[1] + reach[1]!);
  const [from, to] = [Math.max(t0, start), Math.min(t1, end)];
  if (to <= from) return 0;
  // Where it is solid all through, if anywhere.
  let [solid, faded] = [(start + end) / 2, (start + end) / 2];
  const inner = Math.max(0, R - half) ** 2;
  if (miss[0] < inner && miss[1] < inner) {
    const deep = [Math.sqrt((inner - miss[0]) / speed), Math.sqrt((inner - miss[1]) / speed)];
    const opens = Math.max(near[0] - deep[0]!, near[1] - deep[1]!);
    const shuts = Math.min(near[0] + deep[0]!, near[1] + deep[1]!);
    if (shuts > opens) [solid, faded] = [opens, shuts];
  }
  solid = Math.min(to, Math.max(from, solid));
  faded = Math.min(to, Math.max(from, faded));
  let sum = faded - solid;
  for (let n = 0; n < 4; n++) {
    const before = from + (solid - from) * NODES[n]!;
    const after = faded + (to - faded) * NODES[n]!;
    if (solid > from)
      sum += WEIGHTS[n]! * (solid - from) * solidAt(lens, x - vx * before, y - vy * before);
    if (to > faded)
      sum += WEIGHTS[n]! * (to - faded) * solidAt(lens, x - vx * after, y - vy * after);
  }
  return sum;
}

// How much of the shutter's time a grain covers a pixel, 0 to 1, by the pixel's middle.
export function grainCover(grain: Grain, back: Back): (x: number, y: number) => number {
  const { x, y, dx, dy, r, soft, turn, flat } = grain;
  const count = partsOf(grain);
  const least = LEAST * widestPixel(back);
  const lenses = Array.from({ length: count }, (_, n) => {
    if (!turn || !flat) return lensOf(r, r, soft, back, 0);
    const mid = (n + 0.5) / count;
    const half = Math.max(least, r * LEAF_WIDTH * (flat[0] + flat[1] * mid));
    return lensOf(Math.max(r, half), half, soft, back, turn[0] + turn[1] * mid);
  });
  return (px, py) => {
    let sum = 0;
    for (let n = 0; n < count; n++)
      sum += spent(lenses[n]!, px - x, py - y, dx, dy, n / count, (n + 1) / count);
    return Math.min(1, sum);
  };
}
