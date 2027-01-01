// Shape outlines, item masks and stroke maths for graphics layers.
import { captionColour } from "./caption-style";
import type { Canvas2D, TexturePaint } from "./draw-types";
import { edgeFade } from "./edge-fade";
import { drawnPart, edgePath, lineReach, type EdgePath } from "./edge-light";
import { outlineOnScreen, projectPanel, type PanelMatrix } from "./panel";
import { isForm, isTarget } from "./form-ends";
import { followsCurve, particleSourceBounds, sourced } from "./particles";
import { pathStreamBounds } from "./path-stream";
import { project, type Pt3, type View } from "./project-3d";
import {
  arcPoints,
  curved,
  ellipsePoints,
  morphPoints,
  outline,
  pixelPoints,
  regularPolygonPoints,
  rounded,
  toCanvasAngle,
  type Outline,
  type Pt,
} from "./shape-morph";
import { DEFAULT_STYLE_PRESET, type ReadonlyStylePreset } from "./style-preset";
import { isGradient, textureFallback } from "./texture";
import type { GraphicsItem, GraphicsLayer, MaskGeometry, Transform } from "./timeline";
import { morphForms, type FillTexture } from "./timeline-items";
import { typeSize, type TypeScale } from "./type-scale";

type Palette = ReadonlyStylePreset["colour"]["palette"];
export type Box = { x: number; y: number; w: number; h: number };
type Bounds = { x: number; y: number; width: number; height: number };
export type ShapeLayer = Extract<GraphicsLayer, { kind: "shape" }>;
type TextLayer = Extract<GraphicsLayer, { kind: "text" }>;
export type PathTextLayer = TextLayer & { onPath: NonNullable<TextLayer["onPath"]> };
export const followsPath = (layer: GraphicsLayer): layer is PathTextLayer =>
  layer.kind === "text" && layer.onPath !== undefined;
// Draw-on trims strokes, never fills, so a layer without a visible stroke can't draw on.
export const hasVisibleStroke = (layer: GraphicsLayer): boolean =>
  layer.kind === "shape" &&
  (layer.strokeColors !== undefined || !/^#[0-9a-f]{6}00$/i.test(layer.stroke));
export type BoxLayer = Extract<GraphicsLayer, { kind: "text" | "rect" | "lottie" }>;

// Left, top, right and bottom of a shape's outline; an arc counts its full circle.
function extentOf(
  g: ShapeLayer["geometry"],
  smooth: boolean | undefined,
  width: number,
  height: number,
): [number, number, number, number] {
  if (g.type === "ellipse" || g.type === "arc") {
    const cx = (g.centre[0] * width) / 1000;
    const cy = (g.centre[1] * height) / 1000;
    const rx = ((g.type === "ellipse" ? g.rx : g.radius) * height) / 1000;
    const ry = ((g.type === "ellipse" ? g.ry : g.radius) * height) / 1000;
    return [cx - rx, cy - ry, cx + rx, cy + ry];
  }
  return pointsExtent(outline(g, width, height, smooth).points);
}

function pointsExtent(points: readonly Pt[]): [number, number, number, number] {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// How far, in pixels, letters along a path reach from it, before any shrinking. A step is read on
// the default scale unless given the style's, which bounds don't know.
export function pathReach(
  layer: PathTextLayer,
  width: number,
  height: number,
  type: TypeScale = DEFAULT_STYLE_PRESET.type,
): number {
  const { step, fontSizePermille = 0, onPath } = layer;
  const size =
    step === undefined ? (fontSizePermille * height) / 1000 : typeSize(step, type, width, height);
  return size + ((onPath.gapPermille ?? 0) * height) / 1000;
}

// A layer's box in pixels. Text along a path has the path's extent, grown evenly, so it turns about the
// same middle as the path drawn as a shape.
export function layerBox(layer: BoxLayer, width: number, height: number): Box {
  if (followsPath(layer)) {
    const [l, t, r, b] = extentOf(layer.onPath.along, layer.onPath.smooth, width, height);
    const by = Math.max(0, pathReach(layer, width, height));
    return { x: l - by, y: t - by, w: r - l + 2 * by, h: b - t + 2 * by };
  }
  // Text without a path always has one.
  const box = layer.box!;
  return {
    x: (box.xPermille * width) / 1000,
    y: (box.yPermille * height) / 1000,
    w: (box.widthPermille * width) / 1000,
    h: (box.heightPermille * height) / 1000,
  };
}

// Where the item's morph (1000 per form) has this layer: at a form, or `t` (0..1000) of the way
// from one form to the next. Past its last form a layer holds it.
function morphStep(layer: ShapeLayer, morph: number) {
  const forms = [layer.geometry, ...morphForms(layer)];
  const at = Math.min((forms.length - 1) * 1000, Math.max(0, morph));
  const i = Math.floor(at / 1000);
  return { from: forms[i]!, to: forms[i + 1], t: at - i * 1000 };
}

// The in-between outline while the morph is strictly between two forms; on a form the true
// geometry draws, so every form matches exactly.
export function morphOutline(
  layer: ShapeLayer,
  morph: number,
  width: number,
  height: number,
): Outline | undefined {
  const { from, to, t } = morphStep(layer, morph);
  if (!to || to.type === "arc" || from.type === "arc" || t === 0) return undefined;
  return morphPoints(from, to, t, width, height, layer.morphMatch, layer.smooth);
}

export const shownGeometry = (layer: ShapeLayer, morph: number): ShapeLayer["geometry"] =>
  morphStep(layer, morph).from;

function shapePath(
  ctx: Canvas2D,
  g: ShapeLayer["geometry"] | Outline,
  width: number,
  height: number,
  smooth?: boolean,
) {
  ctx.beginPath();
  if (!("type" in g)) {
    // Closed outlines repeat their first point; closePath draws that last edge with a proper join.
    const end = g.closed ? g.points.length - 1 : g.points.length;
    for (let i = 0; i < end; i++) {
      const [x, y] = g.points[i]!;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    if (g.closed) ctx.closePath();
    return;
  }
  if (g.type === "ellipse" || g.type === "arc") {
    const cx = (g.centre[0] * width) / 1000;
    const cy = (g.centre[1] * height) / 1000;
    if (g.type === "ellipse")
      ctx.ellipse(
        cx,
        cy,
        (g.rx * height) / 1000,
        (g.ry * height) / 1000,
        0,
        -Math.PI / 2,
        (3 * Math.PI) / 2,
      );
    else
      ctx.arc(
        cx,
        cy,
        (g.radius * height) / 1000,
        toCanvasAngle(g.startDeg),
        toCanvasAngle(g.endDeg),
        g.endDeg < g.startDeg,
      );
    return;
  }
  const { points } = outline(g, width, height, smooth);
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (g.type !== "line") ctx.closePath();
}

type MaskPolygon = Exclude<MaskGeometry, { type: "ellipse" }>;

function maskCorners(g: MaskPolygon, scale: number, width: number, height: number): Pt[] {
  if (g.type === "regularPolygon")
    return regularPolygonPoints({ ...g, radius: g.radius * scale }, width, height);
  const points = pixelPoints(g.points, width, height);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  return points.map(([x, y]) => [cx + (x - cx) * scale, cy + (y - cy) * scale]);
}

const maskScale = (t: Transform) => Math.max(0, t.maskScalePermille ?? 1000) / 1000;

// The pixel box outside which the item's mask hides everything, before the item is placed; undefined
// when it has no such box.
export function maskBox(
  item: GraphicsItem,
  t: Transform,
  width: number,
  height: number,
): Bounds | undefined {
  const g = item.mask;
  if (!g || item.maskInvert) return undefined;
  const scale = maskScale(t);
  const [x, y, r, b] =
    g.type === "ellipse"
      ? extentOf({ ...g, rx: g.rx * scale, ry: g.ry * scale }, undefined, width, height)
      : pointsExtent(maskCorners(g, scale, width, height));
  return { x, y, width: r - x, height: b - y };
}

const trace = (ctx: Canvas2D, points: readonly Pt[]) =>
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));

// The mask outline at `scale` (> 0) about its centre (the polygon's bounding-box centre). Scaled
// here rather than with ctx.scale, which a 0 scale would break.
function maskPath(ctx: Canvas2D, g: MaskGeometry, scale: number, width: number, height: number) {
  if (g.type === "ellipse") {
    const cx = (g.centre[0] * width) / 1000;
    const cy = (g.centre[1] * height) / 1000;
    const rx = (g.rx * height * scale) / 1000;
    const ry = (g.ry * height * scale) / 1000;
    ctx.moveTo(cx + rx, cy);
    ctx.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI);
    return;
  }
  trace(ctx, maskCorners(g, scale, width, height));
  ctx.closePath();
}

// Enough that a frame-high circle strays under a tenth of a pixel.
const MASK_ELLIPSE_POINTS = 180;

function tiltedMaskPath(
  ctx: Canvas2D,
  g: MaskGeometry,
  scale: number,
  width: number,
  height: number,
  matrix: PanelMatrix,
) {
  const flat =
    g.type === "ellipse"
      ? Array.from({ length: MASK_ELLIPSE_POINTS }, (_, i): Pt => {
          const a = (2 * Math.PI * i) / MASK_ELLIPSE_POINTS;
          return [
            (g.centre[0] * width + g.rx * height * scale * Math.cos(a)) / 1000,
            (g.centre[1] * height + g.ry * height * scale * Math.sin(a)) / 1000,
          ];
        })
      : maskCorners(g, scale, width, height);
  const shown = outlineOnScreen(flat, matrix);
  if (!shown.length) return;
  trace(ctx, shown);
  ctx.closePath();
}

// Layers live within -1..5 frames of the item's origin, so this rect stands in for "everything".
const INVERT_REACH = 8;

// Clips to the item's mask, tilted by matrix if given; false when the mask hides everything.
export function clipToMask(
  ctx: Canvas2D,
  item: GraphicsItem,
  t: Transform,
  width: number,
  height: number,
  matrix?: PanelMatrix,
) {
  if (!item.mask) return true;
  const scale = maskScale(t);
  if (scale === 0) return !!item.maskInvert;
  ctx.beginPath();
  if (item.maskInvert)
    ctx.rect(
      -INVERT_REACH * width,
      -INVERT_REACH * height,
      (2 * INVERT_REACH + 1) * width,
      (2 * INVERT_REACH + 1) * height,
    );
  if (matrix) tiltedMaskPath(ctx, item.mask, scale, width, height, matrix);
  else maskPath(ctx, item.mask, scale, width, height);
  ctx.clip(item.maskInvert ? "evenodd" : "nonzero");
  return true;
}

const pathLength = (points: readonly [number, number][], closed: boolean) => {
  let sum = 0;
  const n = closed ? points.length : points.length - 1;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[(i + 1) % points.length]!;
    sum += Math.hypot(x1 - x0, y1 - y0);
  }
  return sum;
};

// Pixel length of a shape's stroke path; ellipses use Ramanujan's fixed formula.
export function shapeLength(
  g: ShapeLayer["geometry"],
  width: number,
  height: number,
  smooth?: boolean,
): number {
  if (g.type === "arc") {
    const sweep = Math.abs(g.endDeg - g.startDeg) * (Math.PI / 180);
    return ((g.radius * height) / 1000) * Math.min(sweep, 2 * Math.PI);
  }
  if (g.type === "ellipse") {
    const a = (g.rx * height) / 1000;
    const b = (g.ry * height) / 1000;
    return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
  }
  const { points, closed } = outline(g, width, height, smooth);
  return pathLength(points, closed);
}

// A dash list showing only the first `visible` pixels of a `total`-long path, keeping the
// shape's own dash pattern inside that span. Always even-length, so canvas never doubles it.
export function trimDash(visible: number, total: number, own?: readonly number[]): number[] {
  const pattern = own && own.some((d) => d > 0) ? (own.length % 2 ? [...own, ...own] : own) : [];
  if (pattern.length === 0) return [visible, total];
  const out: number[] = [];
  let pos = 0;
  for (let i = 0; ; i += 2) {
    const dash = pattern[i % pattern.length]!;
    const gap = pattern[(i + 1) % pattern.length]!;
    if (pos + dash >= visible) return [...out, visible - pos, total];
    out.push(dash);
    pos += dash;
    if (pos + gap >= visible) return [...out, gap + total];
    out.push(gap);
    pos += gap;
  }
}

// Stroke width and dashes scale with frame height only, so shapes stay crisp at any output size.
// Stroke `index` of `count`'s own progress (0..1000) when the item is `draw` drawn: each window is
// L = 1000 / (1 + (count - 1) * s) long and starts at index * s * L, with s = stagger / 1000.
export function strokeDraw(
  draw: number,
  index: number,
  count: number,
  staggerPermille: number | undefined,
): number {
  if (!staggerPermille || count <= 1) return draw;
  const s = staggerPermille / 1000;
  // (draw - start) / L * 1000, multiplied out to avoid rounding at the window edges.
  const progress = draw * (1 + (count - 1) * s) - index * staggerPermille;
  return progress <= 0 ? 0 : progress >= 1000 ? 1000 : progress;
}

// A layer's pixel outline in 3D (closed shapes don't repeat their first point), with its own
// in-plane rotation already applied about its bounds centre, ready to project.
export function shapePoints3d(
  layer: ShapeLayer,
  width: number,
  height: number,
  morph: number,
): { points: Pt3[]; closed: boolean } {
  const between = morphOutline(layer, morph, width, height);
  const g = shownGeometry(layer, morph);
  let points: Pt3[];
  let closed: boolean;
  if (between) {
    closed = between.closed;
    const flat = closed ? between.points.slice(0, -1) : between.points;
    points = flat.map(([x, y]) => [x, y, 0]);
  } else if (g.type === "line" || g.type === "polygon") {
    closed = g.type === "polygon";
    points = g.points.map((p) => [
      (p[0] * width) / 1000,
      (p[1] * height) / 1000,
      ((p[2] ?? 0) * height) / 1000,
    ]);
    points = layer.smooth ? curved(points, closed) : rounded(points, g, height);
  } else {
    const flat =
      g.type === "arc"
        ? { points: arcPoints(g, width, height), closed: false }
        : outline(g, width, height);
    closed = flat.closed;
    points = flat.points.map(([x, y]) => [x, y, 0]);
  }
  if (layer.rotationMilliDegrees) {
    const b = layerBounds(layer, width, height, morph);
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    const a = (layer.rotationMilliDegrees / 1000 / 180) * Math.PI;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    points = points.map(([x, y, z]) => [
      cx + (x - cx) * c - (y - cy) * s,
      cy + (x - cx) * s + (y - cy) * c,
      z,
    ]);
  }
  return { points, closed };
}

// How a shape turns: about its item's own middle, in item pixels, or all the way to the screen when
// it lies on a leader's plane.
export type ShapeView = View | PanelMatrix;
const onScreen = (view: ShapeView): view is PanelMatrix => "rows" in view;

const toScreen = (points: readonly Pt3[], view: ShapeView): Pt[] | undefined => {
  if (!onScreen(view)) return project(points, view);
  const screen = view.stretch > 0 ? projectPanel(points, view) : undefined;
  return screen?.map(([x, y]) => [x / view.stretch, y / view.stretch]);
};

type ScreenPath = { points: [number, number][]; closed: boolean };

// The layer's outline as seen, or undefined when the camera can't show it. A screen one is in pixels
// as large as the item's are, so its stroke and texture keep their size on the panel.
function projectShape(
  layer: ShapeLayer,
  width: number,
  height: number,
  morph: number,
  view: ShapeView,
): ScreenPath | undefined {
  const { points, closed } = shapePoints3d(layer, width, height, morph);
  const screen = toScreen(points, view);
  return screen && { points: screen, closed };
}

// Steps per turn for a flat curve's colours and drawn part, so they keep to the true curve at 4K.
const FINE_STEPS = 720;

// The outline with how far along it each point is, where it is stroked: before the layer's own rotation
// when flat, on screen when turned.
function strokePath(
  layer: ShapeLayer,
  width: number,
  height: number,
  morph: number,
  view?: ShapeView,
): EdgePath {
  if (view) {
    const { points, closed } = shapePoints3d(layer, width, height, morph);
    // Seen: the shape drawn from the same points was, and the pieces lie between them.
    return edgePath(points, closed, (pieces) => toScreen(pieces, view)!);
  }
  const between = morphOutline(layer, morph, width, height);
  if (between) return edgePath(between.points, between.closed);
  const g = shownGeometry(layer, morph);
  if (g.type === "arc") return edgePath(arcPoints(g, width, height, FINE_STEPS), false);
  if (g.type === "ellipse") return edgePath(ellipsePoints(g, width, height, FINE_STEPS), true);
  const { points, closed } = outline(g, width, height, layer.smooth);
  return edgePath(points, closed);
}

// Whether any stroke is left once a line's drawn part has slid along it, maybe off its ends.
export function strokeShows(
  layer: ShapeLayer,
  width: number,
  height: number,
  morph: number,
  draw: number,
  start: number | undefined,
): boolean {
  if (!(draw > 0) || start === undefined) return draw > 0;
  return (start < 1000 && start + draw > 0) || strokePath(layer, width, height, morph).loop;
}

// Traces an already-projected outline; returns its stroke length.
function traceScreenPath(ctx: Canvas2D, path: ScreenPath): () => number {
  ctx.beginPath();
  trace(ctx, path.points);
  if (path.closed) ctx.closePath();
  return () => pathLength(path.points, path.closed);
}

function rotateAboutCentre(
  ctx: Canvas2D,
  layer: ShapeLayer,
  width: number,
  height: number,
  morph: number,
) {
  if (!layer.rotationMilliDegrees) return;
  const b = layerBounds(layer, width, height, morph);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  ctx.translate(cx, cy);
  ctx.rotate((layer.rotationMilliDegrees / 1000 / 180) * Math.PI);
  ctx.translate(-cx, -cy);
}

// Rotates and traces the flat (2D) shape, mid-morph or not; returns its stroke length.
function traceFlatShape(
  ctx: Canvas2D,
  layer: ShapeLayer,
  width: number,
  height: number,
  morph: number,
): () => number {
  const between = morphOutline(layer, morph, width, height);
  const geometry = shownGeometry(layer, morph);
  rotateAboutCentre(ctx, layer, width, height, morph);
  shapePath(ctx, between ?? geometry, width, height, layer.smooth);
  if (between) return () => pathLength(between.points, false);
  return () => shapeLength(geometry, width, height, layer.smooth);
}

function fillShape(
  ctx: Canvas2D,
  layer: ShapeLayer,
  palette: Palette,
  boundsFor: (texture: FillTexture) => Bounds,
  paint: TexturePaint | undefined,
  flow: number | undefined,
) {
  const texture = layer.texture;
  if (!layer.fill && !texture) return;
  if (texture && paint) ctx.fillStyle = paint(ctx, texture, boundsFor(texture), flow);
  else {
    const colour = texture ? textureFallback(texture, layer.fill, palette) : layer.fill!;
    ctx.fillStyle = captionColour(colour, palette);
  }
  ctx.fill();
}

// How ctx stretches one way more than another: `even` undoes that, keeping its size and turn off the
// line, and `most` is how much further than its mean stretch it goes. Undefined when it is even.
function unevenScale(ctx: Canvas2D) {
  const m = ctx.getTransform?.();
  if (!m || !ctx.setTransform) return undefined;
  const size = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  const off = Math.min(
    Math.hypot(m.a - m.d, m.b + m.c),
    Math.hypot(m.a + m.d, m.b - m.c), // mirrored
  );
  if (size === 0 || off <= 1e-4 * size) return undefined;
  const sum = m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d;
  const largest = Math.sqrt((sum + Math.sqrt(Math.max(0, sum * sum - 4 * size ** 4))) / 2);
  return {
    most: largest / size,
    // Moves outline points to where they show once ctx only enlarges by `size`. A path already traced stays.
    even: () => {
      ctx.setTransform!(size, 0, 0, size, m.e, m.f);
      return ([x, y]: Pt): Pt => [(m.a * x + m.c * y) / size, (m.b * x + m.d * y) / size];
    },
  };
}

// A line of fixed width as thick before its item is enlarged `stretch` times as it is thin after.
export function withFixedStroke<L extends { kind: string }>(layer: L, stretch: () => number): L;
export function withFixedStroke(layer: GraphicsLayer, stretch: () => number): GraphicsLayer {
  if (layer.kind !== "shape" || !layer.strokeFixed) return layer;
  const by = stretch();
  return by > 0 ? { ...layer, strokeWidthPermille: layer.strokeWidthPermille / by } : layer;
}

// How far, in item pixels, a layer's line of fixed width reaches past the line as it was set.
export function strokeSpill(
  ctx: Canvas2D,
  set: ShapeLayer,
  drawn: ShapeLayer,
  width: number,
  height: number,
): number {
  const wider = widestStroke(ctx, drawn).strokeWidthPermille - set.strokeWidthPermille;
  if (!set.strokeFixed || wider <= 0) return 0;
  const path = strokePath(set, width, height, 0);
  return ((wider * height) / 2000) * lineReach(path, set.join ?? "miter", set.cap ?? "butt");
}

// The layer with its line as thick as it can get in item pixels, for bounds that must hold all of it.
export function widestStroke(ctx: Canvas2D, layer: ShapeLayer): ShapeLayer {
  const most = layer.strokeFixed ? unevenScale(ctx)?.most : undefined;
  return most ? { ...layer, strokeWidthPermille: layer.strokeWidthPermille * most } : layer;
}

function strokeShape(
  ctx: Canvas2D,
  layer: ShapeLayer,
  height: number,
  draw: number,
  palette: Palette,
  length: () => number,
  path: () => EdgePath,
  start: number | undefined,
  paint: TexturePaint | undefined,
  flow: number | undefined,
) {
  // Nothing drawn means no stroke at all: round caps would otherwise leave a dot.
  if (!(draw > 0)) return;
  const fade = edgeFade(layer.strokeFade);
  const edge = (layer.strokeColors || fade) && paint?.edge;
  const cuts = start !== undefined || fade !== undefined;
  const even = layer.strokeFixed ? unevenScale(ctx)?.even() : undefined;
  const traced = () => {
    const own = path();
    return even ? { ...own, points: own.points.map(even) } : own;
  };
  const along = edge || cuts ? traced() : undefined;
  // A whole loop has no start to move, unless dashes or a fade show it.
  const whole = !fade && draw >= 1000 && (along?.loop ? !layer.dashPermille : start === 0);
  const part = cuts && !whole ? drawnPart(along!, (start ?? 0) / 1000, draw / 1000) : undefined;
  if (cuts && !whole && !part) return;
  const px = (permille: number) => (permille * height) / 1000;
  ctx.strokeStyle = captionColour(layer.stroke, palette);
  ctx.lineWidth = px(layer.strokeWidthPermille);
  ctx.lineCap = layer.cap ?? "butt";
  ctx.lineJoin = layer.join ?? "miter";
  const dash = layer.dashPermille?.map(px);
  if (edge)
    ctx.strokeStyle = edge(
      ctx,
      fade ? { ...part!, loop: along!.loop } : along!,
      {
        colors: layer.strokeColors ?? [layer.stroke, layer.stroke],
        width: ctx.lineWidth,
        join: layer.join ?? "miter",
        cap: layer.cap ?? "butt",
        fade,
      },
      layer.strokeColors && flow,
    );
  if (part) {
    ctx.beginPath();
    trace(ctx, part.points);
  }
  const total = part || draw >= 1000 ? 0 : even ? pathLength(traced().points, false) : length();
  if (total > 0) ctx.setLineDash(trimDash((total * draw) / 1000, total, dash));
  else if (dash) ctx.setLineDash(dash);
  ctx.stroke();
}

// draw (0..1000) is the share of the stroke drawn from the path start; fill is never trimmed.
// morph (1000 per form) is how far the layer has gone through its morphTo; view turns it in 3D; flow
// moves a gradient's colours; start (1000 per outline) moves where the drawn share begins.
export function drawShape(
  ctx: Canvas2D,
  layer: ShapeLayer,
  width: number,
  height: number,
  draw: number,
  palette: Palette,
  morph = 0,
  view?: ShapeView,
  paint?: TexturePaint,
  flow?: number,
  start?: number,
): void {
  const projected = view && projectShape(layer, width, height, morph, view);
  if (view && !projected) return;
  ctx.save();
  const screen = view !== undefined && onScreen(view);
  if (screen) ctx.scale(view.stretch, view.stretch);
  const length = projected
    ? traceScreenPath(ctx, projected)
    : traceFlatShape(ctx, layer, width, height, morph);
  // A shape turned in 3D can be almost flat before its turn, so a fill drawn once spans what shows.
  const boundsFor = (texture: FillTexture) =>
    projected && (screen || isGradient(texture) || (texture.kind === "image" && texture.fit))
      ? pointBounds(projected.points, (layer.strokeWidthPermille * height) / 2000)
      : layerBounds(layer, width, height, morph);
  fillShape(ctx, layer, palette, boundsFor, paint, flow);
  const path = () => strokePath(layer, width, height, morph, view);
  strokeShape(ctx, layer, height, draw, palette, length, path, start, paint, flow);
  ctx.restore();
}

// Padded by half the stroke, as layerBounds is, so a fill keeps its size as a turn starts or ends.
function pointBounds(points: readonly [number, number][], half: number): Bounds {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return {
    x: x - half,
    y: y - half,
    width: Math.max(...xs) - x + 2 * half,
    height: Math.max(...ys) - y + 2 * half,
  };
}

// A layer's pixel bounds: its box, the extent of the path its text follows, or a shape's extent plus half its stroke (arcs count their full circle).
// For particles, where they start, or all along their path.
export function layerBounds(
  layer: GraphicsLayer,
  width: number,
  height: number,
  morph = 0,
): { x: number; y: number; width: number; height: number } {
  if (isForm(layer)) {
    // Both ends, though in between the swarm may fly wider.
    const ends = [layer.from, layer.to].map((end) => {
      if (isTarget(end)) return layerBounds(end, width, height);
      return particleSourceBounds(
        end.kind === "area" ? { type: "area", box: end.box } : { ...end, type: "line" },
        width,
        height,
      );
    });
    const x = Math.min(...ends.map((b) => b.x));
    const y = Math.min(...ends.map((b) => b.y));
    return {
      x,
      y,
      width: Math.max(...ends.map((b) => b.x + b.width)) - x,
      height: Math.max(...ends.map((b) => b.y + b.height)) - y,
    };
  }
  if (layer.kind === "particles")
    return followsCurve(layer)
      ? pathStreamBounds(layer, width, height)
      : particleSourceBounds(sourced(layer).source, width, height);
  if (layer.kind !== "shape") {
    const b = layerBox(layer, width, height);
    return { x: b.x, y: b.y, width: b.w, height: b.h };
  }
  const g = shownGeometry(layer, morph);
  const between = morphOutline(layer, morph, width, height);
  const half = (layer.strokeWidthPermille * height) / 2000;
  const [l, t, r, b] = between
    ? pointsExtent(between.points)
    : extentOf(g, layer.smooth, width, height);
  return { x: l - half, y: t - half, width: r - l + 2 * half, height: b - t + 2 * half };
}
