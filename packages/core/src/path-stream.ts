// Grains that flow along a drawn curve, each placed from its own seeded numbers and the time alone, so any
// frame can be drawn first (docs/research/vfx.md, SWARM-R1). One nearness per grain, 0 far to 1 near, sets its
// size, softness and streak. Forms on a path (path-form.ts) share the curve, the tube round it and the copies.
import type { StreamPath } from "./graphics-layer";
import type { FlownGrain } from "./grain-streak";
import type { PathStream } from "./particles";
import { SMOOTH_STEPS, smoothCurve } from "./smooth-curve";

export type Pt = readonly [number, number];

// The nearest part is crossed this many times faster than the farthest.
const NEAR_SPEED = 14;
// A grain is up to this much nearer or farther than the path itself.
const DEPTH = 0.22;
// Of the half width.
const WAVES = 0.3;
const WAVE_SECONDS = 7;
// Frame heights of path to one wave.
const WAVE_LENGTH = 0.9;
// The farthest grains show this share of their travel, those at FULL_STREAK and nearer all of it: a choice
// for looks, which keeps far grains round.
const FAR_STREAK = 0.35;
const FULL_STREAK = 0.6;
// Softness of the farthest grains, as a share of the nearest ones'.
const FAR_SOFTNESS = 0.5;
// Grains nearer than this belong to the "near" copy of a layer, all others to the "far" one.
const NEAR = 0.45;
export const PATH_SPREAD = 60;
// Places across the stream: most lie within half the half width, and none past STRAY of it.
const MIDST = 0.5;
const STRAY = 1.5;

const SALT = { joins: 20, turn: 21, out: 22, depth: 23, wave: 24 } as const;
const TAU = 2 * Math.PI;

const clamp = (n: number) => Math.min(1, Math.max(0, n));

// Lengths are in frame heights. at[i] is the share of a life gone at point i, along[i] the share of the
// curve's length.
export type Course = {
  points: [number, number, number][];
  at: number[];
  along: number[];
  length: number;
};
const courses = new WeakMap<StreamPath, Map<number, Course>>();

export function courseOf(path: StreamPath, aspect: number): Course {
  let kept = courses.get(path);
  if (!kept) courses.set(path, (kept = new Map()));
  const known = kept.get(aspect);
  if (known) return known;
  const listed = path.points.map(([x, y, near]): [number, number, number] => [
    (x * aspect) / 1000,
    y / 1000,
    near / 1000,
  ]);
  const points = smoothCurve(listed, path.closed ?? false, SMOOTH_STEPS).map(
    ([x, y, near]): [number, number, number] => [x, y, clamp(near)],
  );
  const [at, along] = [[0], [0]];
  for (let i = 1; i < points.length; i++) {
    const [[ax, ay, a], [bx, by, b]] = [points[i - 1]!, points[i]!];
    const step = Math.hypot(bx - ax, by - ay);
    along.push(along[i - 1]! + step);
    at.push(at[i - 1]! + step / NEAR_SPEED ** ((a + b) / 2));
  }
  const [length, time] = [along.at(-1)!, at.at(-1)!];
  const course = {
    points,
    at: at.map((t) => t / time),
    along: along.map((l) => l / length),
    length,
  };
  kept.set(aspect, course);
  return course;
}

// The step of a rising list a value falls in, and how far through it.
function stepOf(list: readonly number[], value: number): [low: number, high: number, u: number] {
  let [low, high] = [0, list.length - 1];
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (list[mid]! <= value) low = mid;
    else high = mid;
  }
  const span = list[high]! - list[low]!;
  return [low, high, span > 0 ? clamp((value - list[low]!) / span) : 0];
}

// The share of a life gone at this share of the curve's length.
export function timeAt({ at, along }: Course, share: number): number {
  const [low, high, u] = stepOf(along, share);
  return at[low]! + (at[high]! - at[low]!) * u;
}

// Where the curve is once this share of a life has gone: x, y, nearness and the share of its length.
function courseAt({ points, at, along }: Course, share: number): [number, number, number, number] {
  const [low, high, u] = stepOf(at, share);
  const mix = (a: number, b: number) => a + (b - a) * u;
  const [p, q] = [points[low]!, points[high]!];
  return [mix(p[0], q[0]), mix(p[1], q[1]), mix(p[2], q[2]), mix(along[low]!, along[high]!)];
}

export type PathGrain = Pick<FlownGrain, "from" | "to" | "r"> & { soft: number; near: number };
// A grain's own random numbers, 0 to 1, by salt; its life, and the ages and times the shutter sees it
// between, in seconds.
type Flight = {
  own: (salt: number) => number;
  life: number;
  ages: Pt;
  times: Pt;
};

// The stream's width round its curve. Lengths are in frame heights.
export type Tube = {
  course: Course;
  half: number;
  // A grain's lasting place across the stream, in half widths.
  placeOf: (own: Flight["own"]) => Pt;
  // Where that place is once this share of a life has gone, the waves having moved on for so long.
  at: (share: number, seconds: number, place: Pt) => Pt;
  nearAt: (share: number, own: Flight["own"]) => number;
};

export function tubeOf(
  path: StreamPath,
  spreadPermille: number | undefined,
  aspect: number,
  shared: (salt: number) => number,
): Tube {
  const course = courseOf(path, aspect);
  const half = (spreadPermille ?? PATH_SPREAD) / 1000;
  // Whole waves, so a closed path has no seam.
  const waves = Math.max(1, Math.round(course.length / WAVE_LENGTH));
  const starts = [0, 1, 2, 3].map((n) => shared(SALT.wave + n) * TAU);
  // A fixed shift, not a distance sideways: a tight bend can't fold it over.
  const sway = (along: number, seconds: number, [x, y]: Pt): Pt => {
    const wave = (n: number, count: number, period: number, across: number) =>
      Math.sin(TAU * (count * along - seconds / period) + starts[n]! + across);
    const reach = (WAVES * half) / 2;
    return [
      reach * (wave(0, waves, WAVE_SECONDS, y) + wave(1, 2 * waves, WAVE_SECONDS / 2, y)),
      reach * (wave(2, waves, WAVE_SECONDS, x) + wave(3, 2 * waves, WAVE_SECONDS / 2, x)),
    ];
  };
  return {
    course,
    half,
    placeOf: (own) => {
      const turn = own(SALT.turn) * TAU;
      const most = 1 - Math.exp(-((STRAY / MIDST) ** 2) / 2);
      const out = MIDST * Math.sqrt(-2 * Math.log(1 - own(SALT.out) * most));
      return [Math.cos(turn) * out, Math.sin(turn) * out];
    },
    at: (share, seconds, place) => {
      const [x, y, , along] = courseAt(course, share);
      const [dx, dy] = sway(along, seconds, place);
      return [x + place[0] * half + dx, y + place[1] * half + dy];
    },
    nearAt: (share, own) => clamp(courseAt(course, share)[2] + DEPTH * (2 * own(SALT.depth) - 1)),
  };
}

// In pixels.
export const radiusAt = (sizes: readonly [number, number], near: number, height: number): number =>
  (sizes[0] * (sizes[1] / sizes[0]) ** near * height) / 2000;
// Of the layer's own.
export const softAt = (near: number): number => FAR_SOFTNESS + (1 - FAR_SOFTNESS) * near;

// The part of its travel a grain shows, about the middle of it.
export function shownTravel(from: Pt, to: Pt, near: number): { from: Pt; to: Pt } {
  const cut = (1 - (FAR_STREAK + (1 - FAR_STREAK) * clamp(near / FULL_STREAK))) / 2;
  const [dx, dy] = [(to[0] - from[0]) * cut, (to[1] - from[1]) * cut];
  return { from: [from[0] + dx, from[1] + dy], to: [to[0] - dx, to[1] - dy] };
}

export function pathPlacer(
  layer: PathStream,
  width: number,
  height: number,
  shared: (salt: number) => number,
): (flight: Flight) => PathGrain {
  const { path, spreadPermille, sizePermille: sizes } = layer;
  const tube = tubeOf(path, spreadPermille, width / height, shared);
  return ({ own, life, ages, times }) => {
    const joins = path.closed ? own(SALT.joins) : 0;
    const shareAt = (age: number) => {
      const gone = joins + clamp(age / life);
      return path.closed ? gone % 1 : gone;
    };
    const place = tube.placeOf(own);
    const at = (age: number, seconds: number): Pt => {
      const [x, y] = tube.at(shareAt(age), seconds, place);
      return [x * height, y * height];
    };
    const near = tube.nearAt(shareAt((ages[0] + ages[1]) / 2), own);
    return {
      ...shownTravel(at(ages[0], times[0]), at(ages[1], times[1]), near),
      r: radiusAt(sizes, near, height),
      soft: ((layer.softnessPermille ?? 0) / 1000) * softAt(near),
      near,
    };
  };
}

// Far ones first. Every grain is placed before any is left out, so the two copies of a layer share them out.
export function inDepth<Colour>(
  placed: readonly { grain: FlownGrain<Colour>; near: number }[],
  show: PathStream["show"],
): FlownGrain<Colour>[] {
  return [...placed]
    .sort((a, b) => a.near - b.near)
    .filter(({ near }) => show === undefined || near >= NEAR === (show === "near"))
    .map(({ grain }) => grain);
}

// Everywhere a stream's grains can be, in pixels, whichever of them it shows.
export function pathStreamBounds(layer: PathStream, width: number, height: number) {
  const { points } = courseOf(layer.path, width / height);
  const half = ((layer.spreadPermille ?? PATH_SPREAD) * height) / 1000;
  const pad = half * (STRAY + WAVES) + (Math.max(...layer.sizePermille) * height) / 2000;
  const [xs, ys] = [points.map((p) => p[0] * height), points.map((p) => p[1] * height)];
  const [x, y] = [Math.min(...xs) - pad, Math.min(...ys) - pad];
  return { x, y, width: Math.max(...xs) + pad - x, height: Math.max(...ys) + pad - y };
}
