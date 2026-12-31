// Splits one tracked shape into its separate moves and says how each speeds up and slows down (READ-3).
import { parseEasing } from "@ummea/core";
import { round } from "./reference-colour";
import { bounce } from "./reference-element-motion";
import type { Box, Easing } from "./reference-elements";

// Measured easing labels as keyframe descriptors. No curve or spring matches bounce, so it stays a label.
export const EDITOR_EASING: Record<Easing, string> = {
  linear: "linear",
  "ease-in": "easeIn",
  "ease-out": "easeOut",
  "ease-in-out": "easeInOut",
  "back-out": "cubicBezier(0.34,1.56,0.64,1)",
  bounce: "bounce",
};

const CURVES = Object.values(EDITOR_EASING).map(
  (name) => [name, name === "bounce" ? bounce : parseEasing(name)!] as const,
);
const OVERSHOOTS = CURVES.filter(
  ([name]) => name === EDITOR_EASING["back-out"] || name === "bounce",
);

// A rest is this long (seconds) with every frame inside this many pixels.
const REST_S = 0.2;
const REST_PX = 1;
// Whole-pixel boxes: closer than this is the same place.
const SAME_PX = 0.49;
// One side of a resting shape wobbling by a pixel moves its centre this far.
const WOBBLE_PX = 0.5;
// A turn is judged between points this far (pixels) before and after it, and counts past this cosine.
const TURN_PX = 3;
const TURN_COS = -0.25;
// Shorter moves (pixels) are left to the drift reading.
const MIN_PX = 4;
// A path that stays this near (pixels) its straight line is measured along that line.
const STRAIGHT_PX = 2;
// Pieces of a turning path are one overshoot when a known overshoot misses them by no more than this.
const JOIN_MISFIT = 0.035;
// A box that jumps this far (pixels) for one frame and springs back has gained or lost parts.
const JUMP_PX = 4;
// Still moving at its first or last visible frame: at least this share of its top speed, and a pixel a frame.
const CUT_SHARE = 0.2;
// Fewer frames than this between start and end can't show a curve.
const FEW_FRAMES = 4;

export type Move = {
  of: "position" | "size";
  fromS: number;
  toS: number;
  // Change of the centre or of [width, height], permille of the frame.
  by: [number, number];
  // Share of its time (%) used when it had covered 20, 50 and 80% of its distance.
  reach: [number, number, number];
  // The nearest easing, and its typical gap from the real curve as a share of the distance.
  easing: string;
  misfit: number;
  // The shape was still moving at its first or last visible frame, so the rest of the move is unseen.
  cut?: "start" | "end" | "both";
  // Only when too few frames fell inside the move to show a curve.
  frames?: number;
};

type Point = [number, number];
type Span = { a: number; b: number };

const gap = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const less = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;

// One side of the box over time, without one-frame jumps that spring straight back.
function withoutJumps(side: number[]): number[] {
  return side.map((v, i) => {
    const [before, after] = [side[i - 1], side[i + 1]];
    if (before === undefined || after === undefined) return v;
    const out = Math.min(Math.abs(v - before), Math.abs(v - after));
    const back = (v - before) * (v - after) > 0 && Math.abs(after - before) <= out / 3;
    // At a sharp turn the frames around it move about as fast.
    const around = Math.max(
      Math.abs(before - (side[i - 2] ?? before)),
      Math.abs(after - (side[i + 2] ?? after)),
    );
    return out >= JUMP_PX && back && around <= out / 3 ? (before + after) / 2 : v;
  });
}

// Centre and size along one axis. A side cut off by the picture's edge says nothing, so the other is followed.
function follow(low: number[], high: number[], end: number): { at: number[]; size: number[] } {
  const at = [(low[0]! + high[0]!) / 2];
  const size = [high[0]! - low[0]!];
  for (let i = 1; i < low.length; i++) {
    const lowCut = Math.min(low[i]!, low[i - 1]!) <= 0;
    const highCut = Math.max(high[i]!, high[i - 1]!) >= end;
    const [dLow, dHigh] = [low[i]! - low[i - 1]!, high[i]! - high[i - 1]!];
    const step = lowCut && highCut ? 0 : lowCut ? dHigh : highCut ? dLow : (dLow + dHigh) / 2;
    at.push(at[i - 1]! + step);
    size.push(size[i - 1]! + (lowCut || highCut ? 0 : dHigh - dLow));
  }
  return { at, size };
}

// Stretches that stay in place, as [first, last] frames settled there. Rests that follow on from each other
// (a soft landing creeping its last pixels) are one, unless they creep as far as a move.
function rests(path: Point[], times: number[]): Span[] {
  const found: (Span & { at: Point; from: number; to: number })[] = [];
  for (let i = 0; i < path.length;) {
    const [low, high] = [[...path[i]!], [...path[i]!]];
    let j = i;
    while (j + 1 < path.length) {
      const next = path[j + 1]!;
      if (next.some((v, k) => Math.max(high[k]!, v) - Math.min(low[k]!, v) > REST_PX)) break;
      next.forEach((v, k) => {
        low[k] = Math.min(low[k]!, v);
        high[k] = Math.max(high[k]!, v);
      });
      j++;
    }
    if (times[j]! - times[i]! < REST_S - 1e-6) {
      i++;
      continue;
    }
    const still = path.slice(i, j + 1);
    const at: Point = [median(still.map((p) => p[0])), median(still.map((p) => p[1]))];
    // It lands on the first frame that goes no further, and leaves from the last frame not yet on its way.
    let back = i - 1;
    while (back >= 0 && gap(path[back]!, at) < TURN_PX) back--;
    const on = path.findIndex((p, f) => f > j && gap(p, at) >= TURN_PX);
    const along = (to: Point, from: Point) =>
      still.map((p) => dot(less(p, from), less(to, from)) / gap(to, from));
    const came = back < 0 ? undefined : along(at, path[back]!);
    const goes = on < 0 ? undefined : along(path[on]!, at);
    const a = came ? came.findIndex((v) => Math.max(...came) - v <= WOBBLE_PX) : 0;
    let b = j - i;
    if (goes) while (goes[b]! - Math.min(...goes) > WOBBLE_PX) b--;
    found.push({ a: i + Math.min(a, b), b: i + Math.max(a, b), at, from: i, to: j });
    i = j + 1;
  }
  const chains: (typeof found)[] = [];
  for (const rest of found) {
    const chain = chains.at(-1);
    if (chain && rest.from - chain.at(-1)!.to <= 2 && gap(rest.at, chain.at(-1)!.at) < MIN_PX)
      chain.push(rest);
    else chains.push([rest]);
  }
  return chains.map((chain) => {
    const [first, last] = [chain[0]!, chain.at(-1)!];
    if (gap(first.at, last.at) >= MIN_PX) return { a: first.a, b: last.b };
    return chain.reduce((long, r) => (r.b - r.a > long.b - long.a ? r : long));
  });
}

// Where the path turns back between a and b: the furthest frames it reaches before returning.
function turns(path: Point[], a: number, b: number): Span[] {
  const out: Span[] = [];
  let group: { i: number; before: number }[] = [];
  const close = () => {
    if (!group.length) return;
    const from = path[group[0]!.before]!;
    const way = less(path[group[0]!.i]!, from);
    const far = group.map(({ i }) => dot(less(path[i]!, from), way) / Math.hypot(...way));
    const most = Math.max(...far);
    const top = group.filter((_, k) => most - far[k]! <= SAME_PX);
    out.push({ a: top[0]!.i, b: top.at(-1)!.i });
    group = [];
  };
  for (let i = a + 1; i < b; i++) {
    let [j, k] = [i - 1, i + 1];
    while (j > a && gap(path[j]!, path[i]!) < TURN_PX) j--;
    while (k < b && gap(path[k]!, path[i]!) < TURN_PX) k++;
    const [came, goes] = [less(path[i]!, path[j]!), less(path[k]!, path[i]!)];
    const length = Math.hypot(...came) * Math.hypot(...goes);
    const far = Math.min(Math.hypot(...came), Math.hypot(...goes)) >= TURN_PX;
    if (!far || dot(came, goes) >= TURN_COS * length) {
      close();
      continue;
    }
    // A dip straight after a peak is a turn of its own.
    const first = group[0];
    if (first && dot(came, less(path[first.i]!, path[first.before]!)) < 0) close();
    group.push({ i, before: j });
  }
  close();
  return out;
}

// Drops still frames at both ends.
function trimmed(path: Point[], { a, b }: Span): Span {
  const [from, to] = [path[a]!, path[b]!];
  while (a < b && gap(path[a + 1]!, from) <= SAME_PX) a++;
  while (b > a && gap(path[b - 1]!, to) <= SAME_PX) b--;
  return { a, b };
}

// Distance covered at each frame as a share of the whole: along the straight line, or along a bent path.
function progress(path: Point[], { a, b }: Span, straight = false): { at: number[]; px: number } {
  const part = path.slice(a, b + 1);
  const [from, to] = [part[0]!, part.at(-1)!];
  const way = less(to, from);
  const chord = Math.hypot(...way);
  const off = (p: Point) => Math.abs((p[0] - from[0]) * way[1] - (p[1] - from[1]) * way[0]) / chord;
  if (chord > 0 && (straight || part.every((p) => off(p) <= STRAIGHT_PX)))
    return { at: part.map((p) => dot(less(p, from), way) / chord ** 2), px: chord };
  // Whole-pixel steps would lengthen the path, so it is walked in steps of a few pixels.
  const at = [0];
  let [last, walked] = [0, 0];
  for (let i = 1; i < part.length; i++) {
    const step = gap(part[i]!, part[last]!);
    if (step < TURN_PX && i < part.length - 1) continue;
    const line = less(part[i]!, part[last]!);
    for (let k = last + 1; k <= i; k++) {
      const share = step ? dot(less(part[k]!, part[last]!), line) / step ** 2 : 1;
      at.push(walked + Math.min(1, Math.max(0, share)) * step);
    }
    walked += step;
    last = i;
  }
  return { at: at.map((v) => (walked ? v / walked : 0)), px: walked };
}

const shares = (times: number[], { a, b }: Span) =>
  times.slice(a, b + 1).map((t) => (t - times[a]!) / (times[b]! - times[a]!));

// The nearest of `curves` and its root mean square gap.
function nearest(at: number[], u: number[], curves = CURVES): { easing: string; misfit: number } {
  return curves
    .map(([easing, curve]) => ({
      easing,
      misfit: Math.sqrt(at.reduce((n, p, i) => n + (p - curve(u[i]!)) ** 2, 0) / at.length),
    }))
    .reduce((best, x) => (x.misfit < best.misfit - 1e-9 ? x : best));
}

// The moves between two rests: split at each turn, except where the turns belong to one overshoot or bounce.
function pieces(path: Point[], times: number[], span: Span): (Span & { joined?: true })[] {
  const parts: Span[] = [];
  let a = span.a;
  for (const turn of turns(path, span.a, span.b)) {
    parts.push({ a, b: turn.a });
    a = turn.b;
  }
  parts.push({ a, b: span.b });
  const out: (Span & { joined?: true })[] = [];
  for (let i = 0; i < parts.length;) {
    let end = parts.length - 1;
    for (; end > i; end--) {
      const whole = trimmed(path, { a: parts[i]!.a, b: parts[end]!.b });
      if (gap(path[whole.a]!, path[whole.b]!) < MIN_PX) continue;
      const { at } = progress(path, whole, true);
      if (nearest(at, shares(times, whole), OVERSHOOTS).misfit <= JOIN_MISFIT) break;
    }
    if (end > i) out.push({ ...trimmed(path, { a: parts[i]!.a, b: parts[end]!.b }), joined: true });
    else out.push(trimmed(path, parts[i]!));
    i = end + 1;
  }
  return out;
}

// Time at which the share `want` was first covered, between frames.
function reached(at: number[], u: number[], want: number): number {
  const i = Math.max(
    1,
    at.findIndex((p) => p >= want),
  );
  const [from, to] = [at[i - 1]!, at[i]!];
  return u[i - 1]! + ((want - from) / (to - from || 1)) * (u[i]! - u[i - 1]!);
}

function movesOf(
  of: Move["of"],
  path: Point[],
  times: number[],
  permille: (by: Point) => [number, number],
): Move[] {
  const last = path.length - 1;
  const still = rests(path, times);
  const spans = [...still, { a: last, b: last }].map((rest, i) => ({
    a: i ? still[i - 1]!.b : 0,
    b: rest.a,
  }));
  return spans.flatMap((span) => {
    if (span.b <= span.a) return [];
    return pieces(path, times, span).flatMap(({ a, b, joined }): Move[] => {
      if (b <= a) return [];
      const { at, px } = progress(path, { a, b }, joined);
      const frames = at.filter((p) => p > 0.02 && p < 0.98).length;
      // With no frame in between it is a jump, not a move with a curve.
      if (px < MIN_PX || !frames) return [];
      const u = shares(times, { a, b });
      const { easing, misfit } = nearest(at, u);
      const speed = at.slice(1).map((p, i) => ((p - at[i]!) * px) / (u[i + 1]! - u[i]!));
      const fast = Math.max(...speed.map(Math.abs));
      const moving = (v: number, i: number) =>
        Math.abs(v) >= CUT_SHARE * fast && Math.abs(at[i + 1]! - at[i]!) * px >= 1;
      const cutStart = a === 0 && moving(speed[0]!, 0);
      const cutEnd = b === last && moving(speed.at(-1)!, speed.length - 1);
      const cut = cutStart && cutEnd ? "both" : cutStart ? "start" : cutEnd ? "end" : undefined;
      const reach = [0.2, 0.5, 0.8].map((want) => Math.round(reached(at, u, want) * 100));
      return [
        {
          of,
          fromS: round(times[a]!, 3),
          toS: round(times[b]!, 3),
          by: permille(less(path[b]!, path[a]!)),
          reach: reach as Move["reach"],
          easing,
          misfit: round(misfit, 2),
          ...(cut && { cut }),
          ...(frames < FEW_FRAMES && { frames }),
        },
      ];
    });
  });
}

// The moves of one shape from its pixel boxes at `times` (seconds), in time order. `turning` leaves out size:
// a box also grows and shrinks when the shape inside it just turns.
export function readMoves(
  boxes: Box[],
  times: number[],
  options: { width: number; height: number; turning?: boolean },
): Move[] {
  const { width, height, turning } = options;
  if (boxes.length < 2) return [];
  const side = (k: number) => withoutJumps(boxes.map((b) => b[k]!));
  const x = follow(side(0), side(2), width);
  const y = follow(side(1), side(3), height);
  const permille = ([dx, dy]: Point): [number, number] => [
    Math.round((dx * 1000) / width),
    Math.round((dy * 1000) / height),
  ];
  const path = (a: number[], b: number[]) => a.map((v, i): Point => [v, b[i]!]);
  return [
    ...movesOf("position", path(x.at, y.at), times, permille),
    ...(turning ? [] : movesOf("size", path(x.size, y.size), times, permille)),
  ].sort((p, q) => p.fromS - q.fromS);
}
