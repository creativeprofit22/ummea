// Draws graphics and caption items onto any Canvas 2D context, at whatever size the canvas is.
import type { CaptionLook } from "./caption-style";
import { drawCaption } from "./draw-caption";
import { drawLayer, type LayerScene } from "./draw-layer";
import { clipToMask, shapePoints3d, strokeDraw, type ShapeLayer } from "./draw-shape";
import type {
  Canvas2D,
  LottieDrawer,
  LottieLayer,
  OverlayItem,
  Palette,
  ShadowGroup,
  TexturePaint,
} from "./draw-types";
import { placements, type Placement } from "./follow";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import { rotation3d, type View } from "./project-3d";
import { copiesOf } from "./repeat";
import { DEFAULT_STYLE_PRESET, type ReadonlyStylePreset } from "./style-preset";
import type { CaptionItem, GraphicsItem, Transform } from "./timeline";
import { hasDepth, MORPH_FORMS_MAX } from "./timeline-items";

export { captionBox, captionLookFor } from "./draw-caption";
export { layerBounds, shapeLength, trimDash } from "./draw-shape";
export type {
  Canvas2D,
  LottieDrawer,
  LottieLayer,
  OverlayItem,
  ShadowGroup,
  TexturePaint,
} from "./draw-types";

function applyPlacement(ctx: Canvas2D, p: Placement, width: number, height: number): void {
  ctx.translate(p.x, p.y);
  if (p.radians !== 0) ctx.rotate(p.radians);
  ctx.scale(p.scaleX, p.scaleY);
  ctx.translate(-width / 2, -height / 2);
}

// The Lottie frame shown relFrames sequence frames into the item; rounded to 1/1000 frame so
// cache keys and the drawn frame agree.
export function lottieFrame(
  layer: LottieLayer,
  relFrames: number,
  sequenceFps: number,
  lottieFps: number,
  lottieFrames: number,
): number {
  const speed = (layer.speedPermille ?? 1000) / 1000;
  // Before its start (a delayed copy) it waits on its first frame.
  const played = Math.max(0, relFrames) / sequenceFps;
  const raw = (layer.startFrame ?? 0) + played * lottieFps * speed;
  const total = Math.max(1, lottieFrames);
  const f = layer.loop ? raw % total : Math.min(raw, total - 1);
  return Math.round(Math.max(0, f) * 1000) / 1000;
}

const DEFAULT_PERSPECTIVE_PERMILLE = 2_000;

// The item's 3D view, or undefined when it is flat (no turn, no depth): flat items draw exactly as
// before. All shape layers share one pivot, the centre of their 3D bounds, so a cube turns as one.
function itemView(
  item: GraphicsItem,
  t: Transform,
  width: number,
  height: number,
  morph: number,
): View | undefined {
  const x = t.rotationXMilliDegrees ?? 0;
  const y = t.rotationYMilliDegrees ?? 0;
  const z = t.rotationZMilliDegrees ?? 0;
  const shapes = item.layers.filter((l): l is ShapeLayer => l.kind === "shape");
  if (
    shapes.length === 0 ||
    (x === 0 && y === 0 && z === 0 && !shapes.some((l) => hasDepth(l.geometry)))
  )
    return undefined;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const layer of shapes)
    for (const p of shapePoints3d(layer, width, height, morph).points)
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i]!, p[i]!);
        hi[i] = Math.max(hi[i]!, p[i]!);
      }
  return {
    matrix: rotation3d(x, y, z),
    pivot: [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2],
    distance: ((item.perspectivePermille ?? DEFAULT_PERSPECTIVE_PERMILLE) * height) / 1000,
  };
}

// Clears the canvas, then draws items in order (bottom first). Sizes are permille of the canvas.
// frame (sequence frames) samples keyframes; without it items draw at their base transform.
export function drawGraphicsFrame(
  ctx: Canvas2D,
  items: readonly OverlayItem[],
  width: number,
  height: number,
  ...rest: DrawArgs
): void {
  ctx.clearRect(0, 0, width, height);
  drawGraphicsItems(ctx, items, width, height, ...rest);
}

type DrawArgs = [
  font?: string,
  frame?: number,
  type?: ReadonlyStylePreset["type"],
  layout?: ReadonlyStylePreset["layout"],
  captionLook?: Readonly<CaptionLook>,
  palette?: Palette,
  lottie?: LottieDrawer,
  texture?: TexturePaint,
  group?: ShadowGroup,
];

// drawGraphicsFrame without the clear: draws over what the canvas already holds.
export function drawGraphicsItems(
  ctx: Canvas2D,
  items: readonly OverlayItem[],
  width: number,
  height: number,
  font = "Inter",
  frame?: number,
  type: ReadonlyStylePreset["type"] = DEFAULT_STYLE_PRESET.type,
  layout: ReadonlyStylePreset["layout"] = DEFAULT_STYLE_PRESET.layout,
  captionLook: Readonly<CaptionLook> = DEFAULT_STYLE_PRESET.captionLook,
  palette: Palette = DEFAULT_STYLE_PRESET.colour.palette,
  lottie?: LottieDrawer,
  texture?: TexturePaint,
  group?: ShadowGroup,
): void {
  const host: ItemHost = {
    width,
    height,
    font,
    frame,
    type,
    layout,
    captionLook,
    palette,
    lottie,
    paint: texture,
    group,
  };
  for (const item of items.flatMap(copiesOf)) {
    ctx.save();
    if (item.kind === "caption") drawCaptionItem(ctx, item, host);
    else drawGraphicsItem(ctx, item, host);
    ctx.restore();
  }
}

// What every item in a frame is drawn with.
interface ItemHost extends Omit<LayerScene, "relFrame" | "seconds" | "morph" | "count" | "view"> {
  frame: number | undefined;
  captionLook: Readonly<CaptionLook>;
}

function drawCaptionItem(ctx: Canvas2D, item: CaptionItem, host: ItemHost): void {
  const { width, height, frame, captionLook, type, layout, palette } = host;
  const t = frame === undefined ? IDENTITY_TRANSFORM : transformAt(item, frame);
  placeItem(ctx, item, t, host);
  drawCaption(ctx, item, width, height, frame, captionLook, type, layout, palette);
}

function drawGraphicsItem(ctx: Canvas2D, item: GraphicsItem, host: ItemHost): void {
  const { width, height, frame } = host;
  const t = frame === undefined ? item.transform : transformAt(item, frame);
  // A still mask clips before the item moves, any other moves with it.
  const heldShows = !item.maskStill || clipToMask(ctx, item, t, width, height);
  placeItem(ctx, item, t, host);
  const shows = item.maskStill ? heldShows : clipToMask(ctx, item, t, width, height);
  if (shows) drawLayers(ctx, item, t, host);
}

function placeItem(ctx: Canvas2D, item: OverlayItem, t: Transform, host: ItemHost): void {
  const { width, height, frame } = host;
  for (const p of placements(item, t, frame, width, height)) applyPlacement(ctx, p, width, height);
  ctx.globalAlpha = t.opacityPermille / 1000;
}

function drawLayers(ctx: Canvas2D, item: GraphicsItem, t: Transform, host: ItemHost): void {
  const draw = Math.min(1000, Math.max(0, t.drawPermille ?? 1000));
  const scene = layerScene(item, t, host);
  const shapeCount = item.layers.filter((l) => l.kind === "shape").length;
  let shapeIndex = 0;
  for (const layer of item.layers) {
    const own =
      layer.kind === "shape"
        ? strokeDraw(draw, shapeIndex++, shapeCount, item.drawStaggerPermille)
        : draw;
    drawLayer(ctx, layer, scene, own);
  }
}

function layerScene(item: GraphicsItem, t: Transform, host: ItemHost): LayerScene {
  const start = item.range.in;
  const relFrame = host.frame === undefined ? 0 : host.frame - start.value;
  const morph = Math.min(MORPH_FORMS_MAX * 1000, Math.max(0, t.morphPermille ?? 0));
  return {
    ...host,
    relFrame,
    seconds: (relFrame * start.rateDenominator) / start.rateNumerator,
    morph,
    count: t.countPermille ?? 1000,
    view: itemView(item, t, host.width, host.height, morph),
  };
}
