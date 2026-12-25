// Where an item travelling along a path is: a point and heading at even speed along its length.
import { arcPoints, outline, type Pt } from "./shape-morph";
import type { PathTravel } from "./timeline-items";

// at[i] is the length before point i. angles[i] is edge i's direction, unwrapped so neighbours never
// differ by over half a turn. turns[i], for curves only, is the direction at point i.
type Track = { points: Pt[]; at: number[]; closed: boolean; angles: number[]; turns?: number[] };

const SMOOTH_STEPS = 32;

const wrapAngle = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

const withoutRepeats = (points: readonly Pt[]): Pt[] =>
  points.filter((p, i) => i === 0 || p[0] !== points[i - 1]![0] || p[1] !== points[i - 1]![1]);

// A Catmull-Rom curve through every point. A closed one repeats its first point at the end.
function smoothed(points: readonly Pt[], closed: boolean): Pt[] {
  const n = points.length;
  const at = (i: number) =>
    closed ? points[(i + n) % n]! : points[Math.max(0, Math.min(n - 1, i))]!;
  const out: Pt[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const along = (axis: 0 | 1, u: number) =>
      b[axis] +
      0.5 *
        u *
        (c[axis] -
          a[axis] +
          u * (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) +
          u * u * (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]));
    for (let k = 0; k < SMOOTH_STEPS; k++) {
      const u = k / SMOOTH_STEPS;
      out.push([along(0, u), along(1, u)]);
    }
  }
  out.push(closed ? points[0]! : points[n - 1]!);
  return out;
}

// The direction at each point, halfway between its edges', so a curve turns evenly between samples.
function pointAngles(angles: readonly number[], closed: boolean): number[] {
  const last = angles.length - 1;
  const seam = wrapAngle(angles[0]! - angles[last]!) / 2;
  const turns = angles.map((a, i) => (i === 0 ? a - seam : (angles[i - 1]! + a) / 2));
  turns.push(angles[last]! + seam);
  if (!closed) {
    // An end has one edge: carry its turn on.
    turns[0] = last > 0 ? 2 * angles[0]! - turns[1]! : angles[0]!;
    turns[last + 1] = last > 0 ? 2 * angles[last]! - turns[last]! : angles[last]!;
  }
  return turns;
}

export const isClosedPath = (along: PathTravel["along"]): boolean =>
  along.type !== "line" && along.type !== "arc";

function buildTrack({ along, smooth }: PathTravel, width: number, height: number): Track {
  const arc = along.type === "arc";
  const closed = isClosedPath(along);
  const drawn = arc ? arcPoints(along, width, height) : outline(along, width, height).points;
  const round = arc || along.type === "ellipse";
  let points = withoutRepeats(closed ? [...drawn, drawn[0]!] : drawn);
  if (smooth && !round)
    points = withoutRepeats(smoothed(closed ? points.slice(0, -1) : points, closed));
  const at = [0];
  const angles: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const [dx, dy] = [points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]];
    at.push(at[i - 1]! + Math.hypot(dx, dy));
    const angle = Math.atan2(dy, dx);
    const before = angles.at(-1) ?? angle;
    angles.push(before + wrapAngle(angle - before));
  }
  if (angles.length === 0) throw new Error("The path has no length");
  return {
    points,
    at,
    closed,
    angles,
    ...((smooth || round) && { turns: pointAngles(angles, closed) }),
  };
}

const tracks = new WeakMap<PathTravel, { width: number; height: number; track: Track }>();

function trackOf(path: PathTravel, width: number, height: number): Track {
  const hit = tracks.get(path);
  if (hit?.width === width && hit.height === height) return hit.track;
  const track = buildTrack(path, width, height);
  tracks.set(path, { width, height, track });
  return track;
}

// Pixels and radians (0 = towards the right, clockwise) at `permille` of the path's length. Open
// paths stop at their ends; closed ones go round again.
export function pathPose(
  path: PathTravel,
  permille: number,
  width: number,
  height: number,
): { x: number; y: number; radians: number } {
  const { points, at, closed, angles, turns } = trackOf(path, width, height);
  const share = permille / 1000;
  const on = closed ? share - Math.floor(share) : Math.min(1, Math.max(0, share));
  const distance = on * at.at(-1)!;
  // The last edge starting at or before it, so a corner already faces the way it leaves.
  let edge = 0;
  let end = angles.length;
  while (end - edge > 1) {
    const mid = (edge + end) >> 1;
    if (at[mid]! <= distance) edge = mid;
    else end = mid;
  }
  const f = (distance - at[edge]!) / (at[edge + 1]! - at[edge]!);
  const mix = (from: number, to: number) => from + (to - from) * f;
  const [p, q] = [points[edge]!, points[edge + 1]!];
  return {
    x: mix(p[0], q[0]),
    y: mix(p[1], q[1]),
    radians: turns ? mix(turns[edge]!, turns[edge + 1]!) : angles[edge]!,
  };
}
