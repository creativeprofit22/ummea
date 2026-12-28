// How a line's ends fade to nothing: its strength along the drawn part, and how much of a pixel a
// line of some width covers.
import type { GraphicsLayer } from "./graphics-layer";

type StrokeFade = Extract<GraphicsLayer, { kind: "shape" }>["strokeFade"];
// Shares of the drawn part, 0 to 1, that never overlap.
export type EdgeFade = { start: number; end: number; only?: "width" | "brightness" | undefined };
// A rise from 0 at 0 to 1 at 1, held after that. area is its integral from 0.
type Curve = { at: (u: number) => number; area: (u: number) => number };

const QUARTER = Math.PI / 2;
const rounded: Curve = {
  at: (u) => (u >= 1 ? 1 : Math.sin(u * QUARTER)),
  area: (u) => (u >= 1 ? 1 / QUARTER + u - 1 : (1 - Math.cos(u * QUARTER)) / QUARTER),
};
const smooth: Curve = {
  at: (u) => (u >= 1 ? 1 : u * u * (3 - 2 * u)),
  area: (u) => (u >= 1 ? u - 0.5 : u * u * u * (1 - u / 2)),
};

// Undefined when no end fades. Fades that would meet shrink to fit.
export function edgeFade(set: StrokeFade): EdgeFade | undefined {
  const start = (set?.startPermille ?? 0) / 1000;
  const end = (set?.endPermille ?? 0) / 1000;
  if (!(start + end > 0)) return undefined;
  const fit = Math.max(1, start + end);
  return { start: start / fit, end: end / fit, only: set?.only };
}

// The mean strength from lo to hi, counting only what lies on the part: a stretch longer than the part
// keeps the part's own mean, so a tiny one dims with its size but never blinks out.
function mean({ at, area }: Curve, { start, end }: EdgeFade, lo: number, hi: number): number {
  const [from, to] = [Math.max(0, lo), Math.min(1, hi)];
  if (from >= start && to <= 1 - end) return 1;
  const run = to - from;
  if (run < 1e-9) {
    const on = Math.min(1, from);
    return Math.min(start > 0 ? at(on / start) : 1, end > 0 ? at((1 - on) / end) : 1);
  }
  const head = start > 0 ? (start * (area(to / start) - area(from / start))) / run : 1;
  const tail = end > 0 ? (end * (area((1 - from) / end) - area((1 - to) / end))) / run : 1;
  return Math.min(1, Math.max(0, head + tail - 1));
}

export const widthMean = (fade: EdgeFade, lo: number, hi: number) =>
  fade.only === "brightness" ? 1 : mean(rounded, fade, lo, hi);
export const brightnessMean = (fade: EdgeFade, lo: number, hi: number) =>
  fade.only === "width" ? 1 : mean(smooth, fade, lo, hi);

// A pixel seen along a line's normal is a trapezoid: outer and inner are half its base and top. The
// normal has length 1.
type Footprint = { outer: number; inner: number };
export function footprint(nx: number, ny: number): Footprint {
  const [x, y] = [Math.abs(nx), Math.abs(ny)];
  return { outer: (x + y) / 2, inner: Math.abs(x - y) / 2 };
}

// How much of a pixel is covered when its middle is `t` inside an edge.
export const halfCover = ({ outer, inner }: Footprint, t: number) => {
  const u = Math.abs(t);
  if (u >= outer) return t > 0 ? 1 : 0;
  const height = 1 / (outer + inner);
  if (u <= inner) return 0.5 + t * height;
  const rest = ((outer - u) ** 2 / (2 * (outer - inner))) * height;
  return t > 0 ? 1 - rest : rest;
};

// How much of a pixel `distance` from the middle of a line `half` wide each way is covered.
export const lineCover = (pixel: Footprint, distance: number, half: number) =>
  halfCover(pixel, half - distance) - halfCover(pixel, -half - distance);
