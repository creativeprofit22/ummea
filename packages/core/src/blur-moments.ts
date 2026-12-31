// How many moments an item is drawn at while the shutter is open, from how far it moves on screen: the
// copies of a fast one would otherwise lie far enough apart to be seen.
import { captionBox, captionLookFor } from "./draw-caption";
import { followsPath, layerBounds, shapePoints3d } from "./draw-shape";
import type { OverlayItem } from "./draw-types";
import { panelMatrix } from "./follow";
import { transformAt } from "./keyframes";
import { boxCorners, throughPanel } from "./panel";
import type { Pt3 } from "./project-3d";
import type { Pt } from "./shape-morph";
import type { ReadonlyStylePreset } from "./style-preset";
import { wordPathPoints } from "./text-on-path";

// The furthest apart neighbouring copies may lie, in pixels of a frame 1080 lines high.
const BLUR_GAP = 2;
const GAP_LINES = 1080;
// A box is followed along this many lines each way, as its edges may be far outside the frame.
const SIDE = 5;
// Words along a path are followed at this many places on it.
const PLACES = 24;

type Style = Pick<ReadonlyStylePreset, "captionLook" | "type" | "layout">;
// Points of an item, and the lines between them by their places in the list.
type Lines = { points: Pt3[]; ends: [number, number][] };

function gridOver([a, b, , d]: readonly Pt[]): Lines {
  const points = Array.from({ length: SIDE * SIDE }, (_, n): Pt3 => {
    const [u, v] = [(n % SIDE) / (SIDE - 1), Math.floor(n / SIDE) / (SIDE - 1)];
    const at = (k: 0 | 1) => a![k] + (b![k] - a![k]) * u + (d![k] - a![k]) * v;
    return [at(0), at(1), 0];
  });
  const ends = points.flatMap((_, n): [number, number][] => [
    ...(n % SIDE < SIDE - 1 ? [[n, n + 1] as [number, number]] : []),
    ...(n + SIDE < points.length ? [[n, n + SIDE] as [number, number]] : []),
  ]);
  return { points, ends };
}

function linesOf(
  item: OverlayItem,
  morph: number,
  width: number,
  height: number,
  { captionLook, type, layout }: Style,
): Lines[] {
  if (item.kind === "caption") {
    const box = captionBox(width, height, captionLookFor(item, captionLook), type, layout);
    const [right, bottom] = [box.x + box.width, box.y + box.height];
    return [
      gridOver([
        [box.x, box.y],
        [right, box.y],
        [right, bottom],
        [box.x, bottom],
      ]),
    ];
  }
  return item.layers.flatMap((layer) => {
    const grid = gridOver(boxCorners(layer, layerBounds(layer, width, height, morph)));
    if (layer.kind !== "shape") return [grid];
    const { points } = shapePoints3d(layer, width, height, morph);
    return [grid, { points, ends: points.slice(1).map((_, n) => [n, n + 1]) }];
  });
}

// The part of a line inside the frame, as shares of the way along it.
function inFrame(a: Pt, b: Pt, size: Pt): Pt | undefined {
  let [from, to] = [0, 1];
  for (const k of [0, 1] as const) {
    const way = b[k] - a[k];
    if (way === 0) {
      if (a[k] < 0 || a[k] > size[k]) return undefined;
      continue;
    }
    const [one, other] = [-a[k] / way, (size[k] - a[k]) / way];
    from = Math.max(from, Math.min(one, other));
    to = Math.min(to, Math.max(one, other));
  }
  return from <= to ? [from, to] : undefined;
}

// The places of its text layers' words along their paths, each layer's as they are at each time.
function travelsOf(
  item: OverlayItem,
  travels: readonly number[],
  width: number,
  height: number,
  type: Style["type"],
): Lines[][] {
  if (item.kind !== "graphics" || travels.every((at) => at === travels[0])) return [];
  return item.layers.filter(followsPath).map((layer) =>
    travels.map((travel) => {
      const points = wordPathPoints(layer, travel, "letters", PLACES, width, height, type);
      return {
        points: points.map(([x, y]): Pt3 => [x, y, 0]),
        ends: points.slice(1).map((_, n) => [n, n + 1]),
      };
    }),
  );
}

// The furthest any of it goes from one time to the next: what is in the frame, or all when nothing is.
function furthestStep(
  item: OverlayItem,
  times: readonly number[],
  width: number,
  height: number,
  style: Style,
): number {
  const poses = times.map((at) => transformAt(item, at));
  if (poses.every((t) => t.opacityPermille <= 0)) return 0;
  const views = poses.map((t, n) => panelMatrix(item, t, times[n], width, height));
  let [seen, any] = [0, 0];
  const still = linesOf(item, poses[0]!.morphPermille ?? 0, width, height, style);
  const travels = poses.map((t) => t.textPathPermille ?? 0);
  // The same lines at every time, and those that travel along a path besides.
  const all = [
    ...still.map((lines) => views.map(() => lines)),
    ...travelsOf(item, travels, width, height, style.type),
  ];
  for (const lines of all) {
    const { ends } = lines[0]!;
    const places = views.map((matrix, n) =>
      lines[n]!.points.map((p): Pt | undefined => {
        const [x, y, w] = throughPanel(matrix, p);
        // Nothing is drawn behind the eye.
        return w < matrix.nearest ? undefined : [x / w, y / w];
      }),
    );
    for (let n = 1; n < places.length; n++) {
      const [before, now] = [places[n - 1]!, places[n]!];
      for (const [i, j] of ends) {
        const [a, b, c, d] = [before[i], before[j], now[i], now[j]];
        if (!a || !b || !c || !d) continue;
        const stepAt = (share: number) =>
          Math.hypot(
            ...([0, 1] as const).map((k) => (c[k] - a[k]) * (1 - share) + (d[k] - b[k]) * share),
          );
        any = Math.max(any, stepAt(0), stepAt(1));
        for (const part of [inFrame(a, b, [width, height]), inFrame(c, d, [width, height])])
          if (part) seen = Math.max(seen, ...part.map(stepAt));
      }
    }
  }
  return seen || any;
}

// The moments the item needs in a frame: as many as `times`, or twice, four or more times that, up to
// `most`. What changes inside its drawing (a line drawn on, letters arriving, particles) doesn't count,
// but words travelling along a path do.
export function blurNeed(
  item: OverlayItem,
  times: readonly number[],
  most: number,
  { width, height }: { width: number; height: number },
  style: Style,
): number {
  const step = furthestStep(item, times, width, height, style);
  const gap = (BLUR_GAP * height) / GAP_LINES;
  let count = times.length;
  while (count * 2 <= most && (step * times.length) / count > gap) count *= 2;
  return count;
}
