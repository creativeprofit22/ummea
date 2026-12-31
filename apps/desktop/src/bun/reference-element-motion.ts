// Turns a finished track into an element: its keys, per-channel motion and easing.
import { round } from "./reference-colour";
import type {
  Box,
  Easing,
  Element,
  ElementColour,
  ElementKey,
  Faint,
  Motion,
} from "./reference-elements";
import { readMoves } from "./reference-moves";
import type { Sample, Track } from "./reference-tracks";

const ROTATE_SHARE = 0.8;

// Smallest change that counts as motion, per channel: permille, permille, degrees, opacity.
export const THRESHOLD = { position: 3, size: 4, rotation: 5, opacity: 0.08 } as const;
export const MAX_KEYS = 5;
// A close reading adds keys until straight lines between them stay this near (permille), up to a limit.
const CLOSE_KEYS = 12;
const CLOSE_PERMILLE = 3;
// A spring-back returns at least this far (permille); a box jumping for one or two frames is taken out first.
const SPRING_BACK = 15;
const SPRING_WINDOW = 5;
// A box that changes size by more than this on the way back has gained or lost parts instead.
const SPRING_SIZE = 1.25;
// Box change (permille) that counts as moving.
const MOVE_PERMILLE = 2;

type Box2 = [number, number];

// CSS/Penner back-out overshoot and bounce.
const BACK = 1.70158;
export function bounce(u: number): number {
  const [n, d] = [7.5625, 2.75];
  if (u < 1 / d) return n * u * u;
  if (u < 2 / d) return n * (u - 1.5 / d) ** 2 + 0.75;
  if (u < 2.5 / d) return n * (u - 2.25 / d) ** 2 + 0.9375;
  return n * (u - 2.625 / d) ** 2 + 0.984375;
}

const CURVES: [Easing, (u: number) => number][] = [
  ["linear", (u) => u],
  ["ease-in", (u) => u * u],
  ["ease-out", (u) => 1 - (1 - u) ** 2],
  ["ease-in-out", (u) => u * u * (3 - 2 * u)],
  ["back-out", (u) => 1 + (BACK + 1) * (u - 1) ** 3 + BACK * (u - 1) ** 2],
  ["bounce", bounce],
];

// How far (0 to 1) a curve has got at time u (0 to 1).
export const progressAt = (easing: Easing, u: number): number =>
  CURVES.find(([name]) => name === easing)![1](Math.min(1, Math.max(0, u)));

// The curve that best fits progress (0 to 1) at times (0 to 1), by least squares.
export function fitEasing(progress: number[], times: number[]): Easing {
  let best: Easing = "linear";
  let bestErr = Infinity;
  for (const [name, curve] of CURVES) {
    let err = 0;
    progress.forEach((p, i) => (err += (p - curve(times[i]!)) ** 2));
    // Rounded so float noise can't flip a tie; ties keep the earlier name.
    err = round(err, 9);
    if (err < bestErr) [best, bestErr] = [name, err];
  }
  return best;
}

// The largest frame, the earliest on a tie.
function largest(s: Sample[]): Sample {
  let peak = s[0]!;
  for (const x of s) if (x.area > peak.area) peak = x;
  return peak;
}

const boxMoved = (a: Box, b: Box) => a.some((v, i) => Math.abs(v - b[i]!) > MOVE_PERMILLE);

// Which samples become keys: the first and last, plus the start, middle and end of any box change.
function keySpots(s: Sample[], boxes: Box[]): number[] {
  const end = s.length - 1;
  const startAt = boxes.findIndex((b) => boxMoved(b, boxes[0]!));
  if (startAt < 0) return [...new Set([0, end])];
  let endAt = end;
  while (endAt > 0 && !boxMoved(boxes[endAt]!, boxes[end]!)) endAt--;
  const a = Math.max(0, startAt - 1);
  const b = Math.max(a, Math.min(end, endAt + 1));
  const midF = (s[a]!.f + s[b]!.f) / 2;
  let mid = a;
  for (let i = a; i <= b; i++) if (Math.abs(s[i]!.f - midF) < Math.abs(s[mid]!.f - midF)) mid = i;
  return [...new Set([0, end, a, mid, b])].sort((x, y) => x - y).slice(0, MAX_KEYS);
}

// Adds the point furthest from the straight lines between `spots`, one at a time, until all are within `off`.
export function refineKeys(
  points: ElementKey[],
  spots: number[],
  most: number,
  off: number,
): number[] {
  const out = [...spots];
  while (out.length < most) {
    let worst = off;
    let at = -1;
    for (let k = 1; k < out.length; k++) {
      const [a, b] = [points[out[k - 1]!]!, points[out[k]!]!];
      for (let i = out[k - 1]! + 1; i < out[k]!; i++) {
        const u = (points[i]!.t - a.t) / (b.t - a.t);
        const d = Math.max(
          ...points[i]!.box.map((v, j) => Math.abs(v - a.box[j]! - u * (b.box[j]! - a.box[j]!))),
        );
        if (d > worst) [worst, at] = [d, i];
      }
    }
    if (at < 0) break;
    out.push(at);
    out.sort((x, y) => x - y);
  }
  return out;
}

type Turn = { at: Sample; deg: number };

// The angle read at the frame nearest f, the earlier on a tie.
const angleNear = (turns: Turn[], f: number) =>
  turns.reduce((n, x) => (Math.abs(x.at.f - f) < Math.abs(n.at.f - f) ? x : n)).deg;

export function createElementBuilder(options: {
  width: number;
  height: number;
  rate: number;
  colours: ElementColour[];
  // More keys where the box bends, and the separate moves.
  close?: boolean;
}) {
  const { width: w, height: h, rate, colours, close } = options;
  const px = w * h;

  const permille = (v: number, of: number) => Math.round((v * 1000) / of);
  const boxPermille = (b: Box): Box => [
    permille(b[0], w),
    permille(b[1], h),
    permille(b[2], w),
    permille(b[3], h),
  ];
  const time = (f: number) => round(f / rate, 3);

  // Unwrapped angle per sample: an enclosed mark at a steady distance, else the long axis.
  function angles(s: Sample[]): Turn[] | undefined {
    const unwrap = (read: Turn[], turn: number) => {
      for (let i = 1; i < read.length; i++)
        read[i]!.deg -= turn * Math.round((read[i]!.deg - read[i - 1]!.deg) / turn);
      return read;
    };
    const marked = s.filter((x) => x.mark);
    if (marked.length >= ROTATE_SHARE * s.length) {
      const dist = marked.map((x) => x.mark![1]).sort((a, b) => a - b);
      const mid = dist[dist.length >> 1]!;
      const off = dist.filter((d) => Math.abs(d - mid) > Math.max(1.5, 0.2 * mid)).length;
      if (off <= (1 - ROTATE_SHARE) * dist.length)
        return unwrap(
          marked.map((at) => ({ at, deg: at.mark![0] })),
          360,
        );
    }
    const long = s.filter((x) => x.axis !== undefined);
    if (long.length >= ROTATE_SHARE * s.length)
      return unwrap(
        long.map((at) => ({ at, deg: at.axis! })),
        180,
      );
    return undefined;
  }

  // The span where a channel changes and the curve that fits its progress from start to end value.
  function motion(
    channel: Motion["channel"],
    series: { f: number; v: number[] }[],
    places: number,
    // Box sizes beside a position series.
    sizes?: number[][],
  ): Motion | undefined {
    const limit = THRESHOLD[channel];
    const differs = (a: number[], b: number[], by: number = limit) =>
      a.some((v, i) => Math.abs(v - b[i]!) > by);
    const startAt = series.findIndex((x) => differs(x.v, series[0]!.v));
    if (startAt < 0) return;
    let endAt = series.length - 1;
    while (endAt > 0 && !differs(series[endAt]!.v, series.at(-1)!.v)) endAt--;
    // The threshold finds the change; the span then widens to where it really starts and ends.
    let a = Math.max(0, startAt - 1);
    while (a > 0 && differs(series[a]!.v, series[0]!.v, limit / 3)) a--;
    let b = Math.max(a, Math.min(series.length - 1, endAt + 1));
    while (b < series.length - 1 && differs(series[b]!.v, series.at(-1)!.v, limit / 3)) b++;
    const span = series.slice(a, b + 1);
    const from = span[0]!;
    const to = span.at(-1)!;
    const step = to.v.map((v, i) => v - from.v[i]!);
    const length = step.reduce((n, v) => n + v * v, 0);
    const dur = to.f - from.f;
    const value = (v: number[]) =>
      v.length === 1 ? round(v[0]!, places) : ([v[0]!, v[1]!].map((n) => round(n, places)) as Box2);
    let easing: Easing =
      length <= limit * limit || dur === 0
        ? "linear"
        : fitEasing(
            span.map((x) => x.v.reduce((n, v, i) => n + (v - from.v[i]!) * step[i]!, 0) / length),
            span.map((x) => (x.f - from.f) / dur),
          );
    // A slow drift after the move hides its overshoot from the one-curve fit.
    if (
      sizes &&
      easing !== "bounce" &&
      springsBack(
        span.map((x) => x.v),
        sizes.slice(a, b + 1),
      )
    )
      easing = "back-out";
    return {
      channel,
      fromS: time(from.f),
      toS: time(to.f),
      from: value(from.v),
      to: value(to.v),
      // Out and back ends where it began: there is no progress to fit, so it reads linear.
      easing,
    };
  }

  // Whether the centre passes a point on its way, then comes back and stays short of it for a while.
  function springsBack(path: number[][], sizes: number[][]): boolean {
    const first = path[0]!;
    const way = path.at(-1)!.map((v, i) => v - first[i]!);
    const length = Math.hypot(...way);
    if (length <= THRESHOLD.position) return false;
    const along = path.map((v) => v.reduce((n, x, i) => n + (x - first[i]!) * way[i]!, 0) / length);
    const half = SPRING_WINDOW >> 1;
    const median = (values: number[]) =>
      values.map((_, i) => {
        const near = values.slice(Math.max(0, i - half), i + half + 1).sort((a, b) => a - b);
        return near[near.length >> 1]!;
      });
    const smooth = median(along);
    const [wide, high] = [0, 1].map((k) => median(sizes.map((v) => v[k]!)));
    const holds = (side: number[], i: number, j: number) =>
      Math.max(side[i]!, side[j]!) <= SPRING_SIZE * Math.min(side[i]!, side[j]!);
    let top = 0;
    for (let i = 1; i < smooth.length; i++) {
      const peak = smooth[top]!;
      const v = smooth[i]!;
      if (v > peak) top = i;
      // It must have gone somewhere first, and still be past its start after returning.
      else if (peak - v >= SPRING_BACK && v > THRESHOLD.position)
        if (holds(wide!, top, i) && holds(high!, top, i)) return true;
    }
    return false;
  }

  // Every channel that changes, in a fixed order.
  function motionsOf(s: Sample[], boxes: Box[], turns: Turn[] | undefined): Motion[] {
    const sizes = boxes.map((b) => [b[2] - b[0], b[3] - b[1]]);
    const centres = boxes.map((b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]);
    const strongest = Math.max(...s.map((x) => x.opacity)) || 1;
    const series = (values: number[][]) => s.map((x, i) => ({ f: x.f, v: values[i]! }));
    return [
      motion("position", series(centres), 0, sizes),
      motion("size", series(sizes), 0),
      turns &&
        motion(
          "rotation",
          turns.map((x) => ({ f: x.at.f, v: [x.deg] })),
          1,
        ),
      motion("opacity", series(s.map((x) => [x.opacity / strongest])), 2),
    ].filter((m): m is Motion => !!m);
  }

  // `faint` marks a shape seen by its shadow or line: its track holds no swatch, so the colour is the band's own.
  function element(tr: Track, faint?: Faint): Element {
    const s = tr.samples;
    const peak = largest(s);
    const boxes = s.map((x) => boxPermille(x.box));
    const points = s.map((x, i) => ({ t: time(x.f), box: boxes[i]! }));
    const spots = keySpots(s, boxes);
    const colour = faint ? { hex: peak.hex! } : colours[tr.colour]!;
    const out: Element = {
      colour: colour.hex,
      ...("role" in colour && colour.role && { role: colour.role }),
      ...(faint && { faint }),
      box: boxPermille(peak.box),
      centroid: [permille(peak.cx, w), permille(peak.cy, h)],
      area: permille(peak.area, px),
      atS: time(peak.f),
      fromS: time(s[0]!.f),
      toS: time(s.at(-1)!.f),
      keys: (close ? refineKeys(points, spots, CLOSE_KEYS, CLOSE_PERMILLE) : spots).map(
        (i) => points[i]!,
      ),
    };
    const count = Math.max(...s.map((x) => x.count ?? 0));
    if (count) out.count = count;
    const turns = angles(s);
    if (turns) out.rotation = round(angleNear(turns, peak.f), 1);
    const motions = motionsOf(s, boxes, turns);
    if (motions.length) out.motions = motions;
    const easing = easingFrom(motions);
    if (easing) out.easing = easing;
    if (close) {
      const moves = readMoves(
        s.map((x) => x.box),
        s.map((x) => x.f / rate),
        { width: w, height: h, turning: motions.some((m) => m.channel === "rotation") },
      );
      if (moves.length) out.moves = moves;
    }
    return out;
  }

  // The easing of whichever changes more, centre travel or box size (in pixels).
  function easingFrom(motions: Motion[]): Easing | undefined {
    const change = (m: Motion) => {
      const [from, to] = [m.from as Box2, m.to as Box2];
      const x = ((to[0] - from[0]) * w) / 1000;
      const y = ((to[1] - from[1]) * h) / 1000;
      return m.channel === "position" ? Math.hypot(x, y) : Math.abs(x + y);
    };
    const moved = motions.find((m) => m.channel === "position");
    const grew = motions.find((m) => m.channel === "size");
    if (moved && grew) return (change(moved) >= change(grew) ? moved : grew).easing;
    return (moved ?? grew)?.easing;
  }

  return element;
}
