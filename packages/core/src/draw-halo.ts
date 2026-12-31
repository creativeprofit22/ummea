// A shadow of several colours: a soft halo laid over the ground, its colours running round the middle of
// what casts it.
import { applyShadow, shadowedBounds, shadowReach, type LayerShadow } from "./draw-shadow";
import {
  followsPath,
  layerBounds,
  layerBox,
  shapePoints3d,
  widestStroke,
  type Box,
  type ShapeView,
} from "./draw-shape";
import { textExtent, type TextScene } from "./draw-text";
import type { Canvas2D, ShadowGroup } from "./draw-types";
import { lettersAtRest } from "./letter-motion";
import { boxCorners, middleOf, projectPanel, throughPanel } from "./panel";
import { project, type Pt3 } from "./project-3d";
import type { Pt } from "./shape-morph";
import { closedColours, gradientStops } from "./texture";
import type { GraphicsLayer } from "./timeline";
import { hasDepth } from "./timeline-items";

export type HaloLayer = Extract<GraphicsLayer, { kind: "text" | "rect" | "shape" }>;
type Bounds = { x: number; y: number; width: number; height: number };
type HaloScene = TextScene & {
  morph: number;
  flow: number | undefined;
  view: ShapeView | undefined;
  shadowScale: number;
};
// What casts the halo: its middle, half its sides, how far it is turned and what holds all of it.
type Caster = { middle: Pt3; half: Pt; radians: number; bounds: Bounds };
// Takes the halo's round space, where the caster's edge is 1 from its middle, to canvas pixels.
type Axes = { a: number; b: number; c: number; d: number; x: number; y: number };

const radiansOf = (layer: HaloLayer) => ((layer.rotationMilliDegrees ?? 0) / 180_000) * Math.PI;

function around(points: readonly (readonly number[])[], grow = 0): Bounds {
  const xs = points.map((p) => p[0]!);
  const ys = points.map((p) => p[1]!);
  const [x, y] = [Math.min(...xs) - grow, Math.min(...ys) - grow];
  return { x, y, width: Math.max(...xs) + grow - x, height: Math.max(...ys) + grow - y };
}

const grown = ({ x, y, w, h }: Box, by: number): Bounds => ({
  x: x - by,
  y: y - by,
  width: w + 2 * by,
  height: h + 2 * by,
});

// A box turned about the middle of its layer's own box, as its layer is.
function boxCaster(layer: HaloLayer, own: Box, held: Box, room: number): Caster {
  const radians = radiansOf(layer);
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const [cx, cy] = [own.x + own.w / 2, own.y + own.h / 2];
  const turned = ([x, y]: Pt): Pt => [
    cx + (x - cx) * cos - (y - cy) * sin,
    cy + (x - cx) * sin + (y - cy) * cos,
  ];
  const [x, y] = turned([held.x + held.w / 2, held.y + held.h / 2]);
  const flat = { ...layer, rotationMilliDegrees: 0 };
  return {
    middle: [x, y, 0],
    half: [held.w / 2, held.h / 2],
    radians,
    bounds: around(boxCorners(flat, grown(held, room)).map(turned)),
  };
}

function casterOf(ctx: Canvas2D, layer: HaloLayer, scene: HaloScene): Caster {
  const { width, height, morph } = scene;
  if (layer.kind === "shape") {
    const b = layerBounds(layer, width, height, morph);
    return {
      middle: [b.x + b.width / 2, b.y + b.height / 2, 0],
      half: [b.width / 2, b.height / 2],
      radians: radiansOf(layer),
      bounds: shadowedBounds(widestStroke(ctx, layer), width, height, morph),
    };
  }
  const own = layerBox(layer, width, height);
  if (layer.kind === "rect") return boxCaster(layer, own, own, 0);
  // The lines at rest, so the colours don't swing as letters arrive.
  const everywhere = width + height;
  if (followsPath(layer)) return boxCaster(layer, own, own, everywhere);
  const { size, ...lines } = textExtent(ctx, layer, own, scene);
  const still = !layer.letters || lettersAtRest(layer.letters, scene.letters ?? 1000);
  return boxCaster(layer, own, lines, still ? size : everywhere);
}

const seenAt = (points: readonly Pt3[], view: ShapeView): Pt[] | undefined =>
  "rows" in view ? projectPanel(points, view) : project(points, view);

// How large something at p is shown, by how far away it is.
function sizeAt(p: Pt3, view: ShapeView): number {
  if ("rows" in view) return view.stretch / throughPanel(view, p)[2];
  const { matrix: m, pivot, distance } = view;
  const [x, y, z] = [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]];
  return distance / (distance + m[6] * x + m[7] * y + m[8] * z);
}

// The axes made longer by `by` pixels each way, so the colours are even round the halo rather than the
// caster, and a caster seen from its edge still has a width.
function lengthened({ a, b, c, d, x, y }: Axes, by: number): Axes {
  const mirrored = a * d - b * c < 0 ? -1 : 1;
  const [cos, sin] = [a + mirrored * d, b - mirrored * c];
  const size = Math.hypot(cos, sin);
  const [p, q] = size > 0 ? [(cos / size) * by, (sin / size) * by] : [by, 0];
  return { a: a + p, b: b + q, c: c - mirrored * q, d: d + mirrored * p, x, y };
}

type Halo = { bounds: Bounds; axes: Axes; size: number; shift: (x: number, y: number) => Pt };

// Where the halo of a flat caster goes, or of a shape as seen through view. Undefined when it is out of sight.
function haloFor(
  layer: HaloLayer,
  { middle, half, radians, bounds }: Caster,
  { width, height, morph, view }: HaloScene,
  strokeWidth: number,
): Halo | undefined {
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  if (!view || layer.kind !== "shape") {
    const [x, y] = middle;
    const axes = { a: half[0] * cos, b: half[0] * sin, c: -half[1] * sin, d: half[1] * cos, x, y };
    return { bounds, axes, size: 1, shift: (dx, dy) => [dx, dy] };
  }
  const { points } = shapePoints3d(layer, width, height, morph);
  const seen = seenAt(points, view);
  const deep = hasDepth(layer.geometry);
  const at = deep ? middleOf(points, width, height) : middle;
  const near = seenAt([at, [at[0] + 1, at[1], at[2]], [at[0], at[1] + 1, at[2]]], view);
  if (!seen || !near) return undefined;
  const [[x, y], right, down] = near as [Pt, Pt, Pt];
  // A small step on the item's plane, as it shows on screen.
  const shift = (dx: number, dy: number): Pt => [
    (right[0] - x) * dx + (down[0] - x) * dy,
    (right[1] - y) * dx + (down[1] - y) * dy,
  ];
  const stretch = "rows" in view ? view.stretch : 1;
  const shown = around(seen, 5 * strokeWidth * stretch);
  const size = sizeAt(at, view);
  if (deep) {
    // A solid's side may lie across the item's plane, so its colours go round what shows.
    const b = around(seen);
    const axes = { a: b.width / 2, b: 0, c: 0, d: b.height / 2 };
    const centre = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    return { bounds: shown, axes: { ...axes, ...centre }, size, shift };
  }
  const [a, b] = shift(half[0] * cos, half[0] * sin);
  const [c, d] = shift(-half[1] * sin, half[1] * cos);
  return { bounds: shown, axes: { a, b, c, d, x, y }, size, shift };
}

// paint draws the layer without its shadow.
export function drawHalo(
  ctx: Canvas2D,
  layer: HaloLayer,
  shadow: LayerShadow & { colors: readonly string[] },
  scene: HaloScene & { group: ShadowGroup | undefined },
  paint: (c: Canvas2D) => void,
): void {
  if (ctx.globalAlpha === 0) return;
  const { group, height, palette, flow, shadowScale } = scene;
  const m = ctx.getTransform?.();
  if (!group || !m) throw new Error("A shadow's colors need a shadow group");
  const strokeWidth =
    layer.kind === "shape" ? (widestStroke(ctx, layer).strokeWidthPermille * height) / 1000 : 0;
  const halo = haloFor(layer, casterOf(ctx, layer, scene), scene, strokeWidth);
  if (!halo) return;
  ctx.save();
  applyShadow(ctx, shadow, height * shadowScale, palette);
  ctx.shadowBlur *= halo.size;
  [ctx.shadowOffsetX, ctx.shadowOffsetY] = halo.shift(ctx.shadowOffsetX, ctx.shadowOffsetY);
  const { a, b, c, d, x, y } = halo.axes;
  const onCanvas = {
    a: m.a * a + m.c * b,
    b: m.b * a + m.d * b,
    c: m.a * c + m.c * d,
    d: m.b * c + m.d * d,
    x: m.a * x + m.c * y + m.e + ctx.shadowOffsetX,
    y: m.b * x + m.d * y + m.f + ctx.shadowOffsetY,
  };
  const axes = lengthened(onCanvas, Math.max(1, ctx.shadowBlur));
  group(ctx, halo.bounds, shadowReach(ctx), paint, (own, area) => {
    const from = own.getTransform!();
    own.beginPath();
    own.rect(area.x, area.y, area.width, area.height);
    own.setTransform!(axes.a, axes.b, axes.c, axes.d, axes.x + from.e, axes.y + from.f);
    // The first colour is at the top, and flow moves them clockwise.
    const turn = (((flow ?? 0) % 1000) / 1000 - 0.25) * 2 * Math.PI;
    const colours = own.createConicGradient(turn, 0, 0);
    for (const stop of gradientStops(closedColours(shadow.colors, palette), palette))
      colours.addColorStop(stop.offset, stop.colour);
    own.fillStyle = colours;
    own.fill();
  });
  ctx.restore();
}
