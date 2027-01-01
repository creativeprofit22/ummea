// The maths of an item bent round an upright drum that touches its plane (docs/research/scene.md, BEND-R1).
// Distances along the item are kept: a point u pixels from the line of touch lies at the angle u / radius.
import { z } from "zod";
import { int } from "./item-fields";
import type { PanelMatrix } from "./panel";
import type { Mat3, Pt3 } from "./project-3d";
import type { Pt } from "./shape-morph";

const LEAST = 50;
const MOST = 100_000;
const bendSchema = int.refine((v) => Math.abs(v) >= LEAST && Math.abs(v) <= MOST);
// No shape in the tool schemas, whose size is a budget, as for drift.
export const bendField = (
  z.unknown().refine((v) => bendSchema.safeParse(v).success, {
    message: `Invalid bendPermille; use a whole number from ${LEAST} to ${MOST} for the outside of a drum, or -${LEAST} to -${MOST} for the inside. Leave it out for flat`,
  }) as z.ZodType<number>
).optional();

// A flat move: x' = a x + c y + e, y' = b x + d y + f.
export type Flat = readonly [a: number, b: number, c: number, d: number, e: number, f: number];
export const STILL: Flat = [1, 0, 0, 1, 0, 0];
// First `inner`, then `outer`.
export const joined = (outer: Flat, inner: Flat): Flat => {
  const [a, b, c, d, e, f] = outer;
  const [p, q, r, s, t, u] = inner;
  return [
    a * p + c * q,
    b * p + d * q,
    a * r + c * s,
    b * r + d * s,
    a * t + c * u + e,
    b * t + d * u + f,
  ];
};

// k: 1 / radius in pixels. side: 1 puts the drum's middle behind the plane, so the outside shows, -1 before it.
// x0: where it touches the plane. flat: from an item's own pixels to the drum's unrolled plane.
export type Bend = { k: number; side: 1 | -1; x0: number; flat: Flat };

export const bendFrom = (permille: number, x0: number, height: number): Bend => ({
  k: 1000 / (Math.abs(permille) * height),
  side: permille > 0 ? 1 : -1,
  x0,
  flat: STILL,
});

const unrolled = ({ flat: [a, b, c, d, e, f] }: Bend, x: number, y: number): Pt => [
  a * x + c * y + e,
  b * x + d * y + f,
];
const angleAt = (bend: Bend, x: number, y: number) => bend.k * (unrolled(bend, x, y)[0] - bend.x0);

// A point of an item on the drum, z away from the viewer where it touches.
export function onDrum(bend: Bend, [x, y, z]: Pt3): Pt3 {
  const { k, side, x0 } = bend;
  const [, v] = unrolled(bend, x, y);
  const angle = angleAt(bend, x, y);
  const [sin, cos, half] = [Math.sin(angle), Math.cos(angle), Math.sin(angle / 2)];
  // 1 - cos, without losing its digits on a nearly flat drum.
  return [x0 + sin / k - side * z * sin, v, (side * 2 * half * half) / k + z * cos];
}

// How a small step on an item at (x, y) moves it on the drum, as columns for x and y.
export function stepsOnDrum(bend: Bend, x: number, y: number): readonly [Pt3, Pt3] {
  const [a, b, c, d] = bend.flat;
  const angle = angleAt(bend, x, y);
  const [along, deep] = [Math.cos(angle), bend.side * Math.sin(angle)];
  return [
    [a * along, b, a * deep],
    [c * along, d, c * deep],
  ];
}

// Goes to where a pixel's line of sight starts and how it runs: the point seen is eye + w * way * (px, py, 1).
type Sight = { eye: Pt3; way: Mat3 };
function sightOf({ rows: m }: PanelMatrix): Sight | undefined {
  const [a, b, c, p, d, e, f, q, g, h, i, r] = m as unknown as number[] as [
    ...Mat3,
    number,
    number,
    number,
  ];
  const back = [
    [e * i - f * h, c * h - b * i, b * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, b * g - a * h, a * e - b * d],
  ].flat();
  const det = a * back[0]! + b * back[3]! + c * back[6]!;
  if (!(Math.abs(det) > 0)) return undefined;
  const way = back.map((n) => n / det) as unknown as Mat3;
  if (!way.every(Number.isFinite)) return undefined;
  const from = (n: number) => -(way[n]! * p + way[n + 1]! * q + way[n + 2]! * r);
  return { eye: [from(0), from(3), from(6)], way };
}

// Whether the eye is on the outer side of the drum where it touches the plane: that face is the one shown.
const seesOutside = ({ side }: Bend, eye: Pt3) => eye[2] * side < 0;

// Whether a point of the item lies on the part of the drum that shows, not round its edge.
export function facesEye(matrix: PanelMatrix & { bend: Bend }): (p: Pt) => boolean {
  const { bend } = matrix;
  const sight = sightOf(matrix);
  if (!sight) return () => false;
  const { eye } = sight;
  const outside = seesOutside(bend, eye);
  return ([x, y]) => {
    const angle = angleAt(bend, x, y);
    const [px, , pz] = onDrum(bend, [x, y, 0]);
    const out = Math.sin(angle) * (eye[0] - px) - bend.side * Math.cos(angle) * (eye[2] - pz);
    return out > 0 === outside;
  };
}

// Arctangent from 0 to 1 over its input, within 2e-8 (Abramowitz and Stegun 4.4.49). Ours, as the built-in
// ones of graphics cards differ.
export const ARC = [
  0.0028662257, -0.0161657367, 0.0429096138, -0.07528964, 0.1065626393, -0.1420889944, 0.1999355085,
  -0.3333314528, 1,
] as const;
export function angleOf(y: number, x: number): number {
  const [up, along] = [Math.abs(y), Math.abs(x)];
  const most = Math.max(up, along);
  if (most === 0) return 0;
  const share = Math.min(up, along) / most;
  const square = share * share;
  let sum: number = ARC[0];
  for (let n = 1; n < ARC.length; n++) sum = sum * square + ARC[n]!;
  let angle = sum * share;
  if (up > along) angle = Math.PI / 2 - angle;
  if (x < 0) angle = Math.PI - angle;
  return y < 0 ? -angle : angle;
}

// From a pixel back to a picture of the item. lap: the angle of the picture's middle, which the one lap
// that shows is counted from. flat: from pixels along and up the drum, from there, to the picture's.
// first: whether the nearer of the two places a line crosses the drum at is the one shown.
export type BendSight = Sight & {
  k: number;
  side: 1 | -1;
  nearest: number;
  first: boolean;
  lap: number;
  flat: Flat;
};

// toPicture takes the item's own pixels to the picture's. Undefined when it has no width on screen.
export function bendSight(
  matrix: PanelMatrix & { bend: Bend },
  [x, y]: Pt,
  toPicture: Flat,
): BendSight | undefined {
  const { bend, nearest } = matrix;
  const sight = sightOf(matrix);
  const [a, b, c, d, e, f] = bend.flat;
  const det = a * d - b * c;
  if (!sight || det === 0 || !Number.isFinite(1 / det)) return undefined;
  const middle = unrolled(bend, x, y)[0];
  const back: Flat = [
    d / det,
    -b / det,
    -c / det,
    a / det,
    (c * f - d * e) / det,
    (b * e - a * f) / det,
  ];
  const turns = (bend.k * (middle - bend.x0)) / (2 * Math.PI);
  return {
    eye: [sight.eye[0] - bend.x0, sight.eye[1], sight.eye[2]],
    way: sight.way,
    k: bend.k,
    side: bend.side,
    nearest,
    first: seesOutside(bend, sight.eye),
    lap: 2 * Math.PI * (turns - Math.round(turns)),
    flat: joined(joined(toPicture, back), [1, 0, 0, 1, middle, 0]),
  };
}

// Where a pixel shows the picture, into out: its place, then how a step of one pixel across and one down
// moves it there, unless steps are left out. False when the line of sight misses the drum. The card's
// shader (render-graphics-bend.ts) does the same, line by line.
export function seenThrough(
  s: BendSight,
  px: number,
  py: number,
  out: Float64Array,
  steps = true,
): boolean {
  const { k, side, flat, way } = s;
  const [ex, ey, ez] = s.eye;
  const dx = way[0] * px + way[1] * py + way[2];
  const dy = way[3] * px + way[4] * py + way[5];
  const dz = way[6] * px + way[7] * py + way[8];
  // a t² + 2 b t + c = 0, solved without taking two nearly equal numbers from each other.
  const a = k * (dx * dx + dz * dz);
  const b = k * (ex * dx + ez * dz) - side * dz;
  const c = k * (ex * ex + ez * ez) - 2 * side * ez;
  const inside = b * b - a * c;
  if (!(inside >= 0)) return false;
  const q = b < 0 ? Math.sqrt(inside) - b : -Math.sqrt(inside) - b;
  const [one, other] = [c / q, q / a];
  const t = s.first ? Math.min(one, other) : Math.max(one, other);
  if (!(t >= s.nearest)) return false;
  const [sin, cos] = [k * (ex + t * dx), 1 - side * k * (ez + t * dz)];
  let angle = angleOf(sin, cos) - s.lap;
  if (angle > Math.PI) angle -= 2 * Math.PI;
  if (angle < -Math.PI) angle += 2 * Math.PI;
  const [u, v] = [angle / k, ey + t * dy];
  out[0] = flat[0] * u + flat[2] * v + flat[4];
  out[1] = flat[1] * u + flat[3] * v + flat[5];
  if (!steps) return true;
  // How squarely the line meets the drum: 0 at its edge, where a pixel holds no end of picture.
  const square = sin * dx - side * cos * dz;
  const facing = square < 0 ? Math.min(square, -1e-6) : Math.max(square, 1e-6);
  for (let n = 0; n < 2; n++) {
    const [wx, wy, wz] = [way[n]!, way[3 + n]!, way[6 + n]!];
    const dt = (-t * (sin * wx - side * cos * wz)) / facing;
    const du = cos * (dt * dx + t * wx) + side * sin * (dt * dz + t * wz);
    const dv = dt * dy + t * wy;
    out[2 + 2 * n] = flat[0] * du + flat[2] * dv;
    out[3 + 2 * n] = flat[1] * du + flat[3] * dv;
  }
  return true;
}

// Gaussian blur radius in pixels at a screen point of what lies on a drum: blur - strength / distance, where
// the pixel's line of sight meets it. eye is counted from the line of touch.
export type FocusCurve = Sight & {
  k: number;
  side: 1 | -1;
  nearest: number;
  first: boolean;
  blur: number;
  strength: number;
};

export function focusCurve(
  matrix: PanelMatrix & { bend: Bend },
  blur: number,
  strength: number,
): FocusCurve | undefined {
  const { bend, nearest } = matrix;
  const sight = sightOf(matrix);
  if (!sight) return undefined;
  const { eye, way } = sight;
  return {
    eye: [eye[0] - bend.x0, eye[1], eye[2]],
    way,
    k: bend.k,
    side: bend.side,
    nearest,
    first: seesOutside(bend, eye),
    blur,
    strength,
  };
}

// As seenThrough finds the distance. Past the drum's edge, where its blur still spreads, a line counts as
// far as where it passes closest, which at the edge is the edge itself. The card's shader
// (render-graphics-card-focus.ts) does the same.
export function softnessAt(s: FocusCurve, px: number, py: number): number {
  const { k, side, way } = s;
  const [ex, , ez] = s.eye;
  const dx = way[0] * px + way[1] * py + way[2];
  const dz = way[6] * px + way[7] * py + way[8];
  const a = k * (dx * dx + dz * dz);
  const b = k * (ex * dx + ez * dz) - side * dz;
  const c = k * (ex * ex + ez * ez) - 2 * side * ez;
  const inside = b * b - a * c;
  let t = -b / a;
  if (inside > 0) {
    const q = b < 0 ? Math.sqrt(inside) - b : -Math.sqrt(inside) - b;
    t = s.first ? Math.min(c / q, q / a) : Math.max(c / q, q / a);
  }
  return s.blur - s.strength / (t >= s.nearest ? t : s.nearest);
}
