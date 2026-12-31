// Where an item travelling along a path is: a point and heading at even speed along its length.
import { solidLayers } from "./form-ends";
import { arcPoints, outline, type Pt } from "./shape-morph";
import { hasDepth, roundsCorners } from "./shape-geometry";
import { smoothCurve } from "./smooth-curve";
import type { Sequence } from "./timeline";
import type { PathTravel } from "./timeline-items";

// at[i] is the length before point i. angles[i] is edge i's direction, unwrapped so neighbours never
// differ by over half a turn. turns[i], for curves only, is the direction at point i; bends is the same,
// for a polygon's rounded corners too. lengths keeps the lengths beside the path, by their band.
type Track = {
  points: Pt[];
  at: number[];
  closed: boolean;
  angles: number[];
  turns?: number[];
  bends?: number[] | undefined;
  lengths: Map<string, number[]>;
};
type Route = Pick<PathTravel, "along" | "smooth"> & { reverse?: boolean | undefined };

const wrapAngle = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

const withoutRepeats = (points: readonly Pt[]): Pt[] =>
  points.filter((p, i) => i === 0 || p[0] !== points[i - 1]![0] || p[1] !== points[i - 1]![1]);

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

// Text whose path has z, which it would ignore. Refused in new edits only: old saves may hold it.
// Keyed by the path, not the item, so an old one can still be split or copied.
export function textDepthMismatches(sequences: readonly Sequence[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const item of sequences.flatMap((s) => s.tracks.flatMap((t) => t.items))) {
    if (item.kind !== "graphics") continue;
    for (const { layer } of item.layers.flatMap(solidLayers)) {
      if (layer.kind !== "text" || !layer.onPath || !hasDepth(layer.onPath.along)) continue;
      found.set(
        JSON.stringify(layer.onPath.along),
        `Item ${item.id}: text can't follow points with z; drop z from onPath.along, and turn the item in 3D instead`,
      );
    }
  }
  return found;
}

export const isClosedPath = (along: PathTravel["along"]): boolean =>
  along.type !== "line" && along.type !== "arc";

function buildTrack({ along, smooth, reverse }: Route, width: number, height: number): Track {
  const arc = along.type === "arc";
  const closed = isClosedPath(along);
  const drawn = arc ? arcPoints(along, width, height) : outline(along, width, height).points;
  const round = arc || along.type === "ellipse";
  let points = withoutRepeats(closed ? [...drawn, drawn[0]!] : drawn);
  if (smooth && !round)
    points = withoutRepeats(smoothCurve(closed ? points.slice(0, -1) : points, closed));
  if (reverse) points = [...points].reverse();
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
  const turns = smooth || round ? pointAngles(angles, closed) : undefined;
  const bends = turns ?? (roundsCorners(along) ? pointAngles(angles, closed) : undefined);
  return { points, at, closed, angles, ...(turns && { turns }), bends, lengths: new Map() };
}

const tracks = new WeakMap<Route, { width: number; height: number; track: Track }>();

function trackOf(path: Route, width: number, height: number): Track {
  const hit = tracks.get(path);
  if (hit?.width === width && hit.height === height) return hit.track;
  const track = buildTrack(path, width, height);
  tracks.set(path, { width, height, track });
  return track;
}

// The last edge starting at or before distance, so a corner already faces the way it leaves, and how far
// along it that is, 0 to 1.
function edgeAt(at: readonly number[], distance: number): { edge: number; f: number } {
  let edge = 0;
  let end = at.length - 1;
  while (end - edge > 1) {
    const mid = (edge + end) >> 1;
    if (at[mid]! <= distance) edge = mid;
    else end = mid;
  }
  return { edge, f: (distance - at[edge]!) / (at[edge + 1]! - at[edge]!) };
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
  const { edge, f } = edgeAt(at, distance);
  const mix = (from: number, to: number) => from + (to - from) * f;
  const [p, q] = [points[edge]!, points[edge + 1]!];
  return {
    x: mix(p[0], q[0]),
    y: mix(p[1], q[1]),
    radians: turns ? mix(turns[edge]!, turns[edge + 1]!) : angles[edge]!,
  };
}

const BANDS_KEPT = 64;
// What runs beside a path: from one distance to its left to another, in pixels; negative is to its right.
export type Band = readonly [number, number];
// Inside a bend tighter than the band a parallel line would run backwards: it keeps this share of the
// path's own length instead.
const LEAST_SHARE = 0.1;

// The length before each point along the band's shorter edge there: left of the path (outside a circle that
// runs clockwise) a bend is longer by the distance times its turn. Sharp corners have no such length.
function lengthsAt({ at, bends, lengths }: Track, [a, b]: Band): number[] {
  if (!bends) return at;
  const key = `${a},${b}`;
  const known = lengths.get(key);
  if (known) return known;
  const out = [0];
  for (let i = 1; i < at.length; i++) {
    const own = at[i]! - at[i - 1]!;
    const turn = bends[i]! - bends[i - 1]!;
    const beside = own + Math.min(a * turn, b * turn);
    out.push(out[i - 1]! + Math.max(LEAST_SHARE * own, beside));
  }
  if (lengths.size >= BANDS_KEPT) lengths.clear();
  lengths.set(key, out);
  return out;
}

// A path measured along the shorter edge of a band beside it, in pixels, so what fills the band never
// overlaps. from: how far along that edge `permille` of the path's own length is. at: the place on the path that far along, and its heading. Open
// paths run straight on past their ends; closed ones go round again.
export type PathRun = {
  length: number;
  closed: boolean;
  from: (permille: number) => number;
  at: (distance: number) => { x: number; y: number; radians: number };
};

export function pathRun(path: Route, band: Band, width: number, height: number): PathRun {
  const track = trackOf(path, width, height);
  const { points, at, closed, angles } = track;
  const beside = lengthsAt(track, band);
  const heading = track.bends;
  const [own, length] = [at.at(-1)!, beside.at(-1)!];
  return {
    length,
    closed,
    from: (permille) => {
      const share = permille / 1000;
      const laps = closed ? Math.floor(share) : share < 0 ? share : Math.max(0, share - 1);
      const { edge, f } = edgeAt(at, (share - laps) * own);
      const past = laps * (closed ? length : own);
      return past + beside[edge]! + (beside[edge + 1]! - beside[edge]!) * f;
    },
    at: (distance) => {
      const on = closed
        ? distance - length * Math.floor(distance / length)
        : Math.min(length, Math.max(0, distance));
      const { edge, f } = edgeAt(beside, on);
      const [p, q] = [points[edge]!, points[edge + 1]!];
      const radians = heading
        ? heading[edge]! + (heading[edge + 1]! - heading[edge]!) * f
        : angles[edge]!;
      const past = closed ? 0 : distance - on;
      return {
        x: p[0] + (q[0] - p[0]) * f + past * Math.cos(radians),
        y: p[1] + (q[1] - p[1]) * f + past * Math.sin(radians),
        radians,
      };
    },
  };
}
