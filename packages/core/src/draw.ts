// Draws graphics and caption items onto any Canvas 2D context, at whatever size the canvas is.
import type { CaptionLook } from "./caption-style";
import { drawCaption } from "./draw-caption";
import { drawLayer, type LayerScene } from "./draw-layer";
import { clipToMask, layerBounds, strokeDraw } from "./draw-shape";
import type {
  Canvas2D,
  FadeDrawer,
  FocusBlur,
  FormDrawer,
  LottieDrawer,
  LottieLayer,
  OverlayItem,
  Palette,
  PanelDrawer,
  ShadowGroup,
  TexturePaint,
} from "./draw-types";
import {
  focusOf,
  liesOnPlane,
  panelMatrix,
  placements,
  underCamera,
  type Leader,
  type Placement,
} from "./follow";
import { isForm } from "./form-ends";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import {
  everTurns,
  isFlat,
  matrixOf,
  panelPoints,
  panelView,
  projectPanel,
  stretchOf,
  throughPanel,
  viewOf,
  type PanelMatrix,
} from "./panel";
import { formFlies } from "./particle-form";
import type { Pt3, View } from "./project-3d";
import { copiesOf } from "./repeat";
import { DEFAULT_STYLE_PRESET, type ReadonlyStylePreset } from "./style-preset";
import type { CaptionItem, GraphicsItem, GraphicsLayer, Transform } from "./timeline";
import { hasDepth, MORPH_FORMS_MAX } from "./timeline-items";

export { captionBox, captionLookFor } from "./draw-caption";
export { layerBounds, shapeLength, trimDash } from "./draw-shape";
export type {
  Canvas2D,
  FadeDrawer,
  FocusBlur,
  FormDrawer,
  RestingDots,
  LottieDrawer,
  LottieLayer,
  OverlayItem,
  Panel,
  PanelDrawer,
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

// Whether its layers tilt together as one panel: flat layers that ever turn, or anything lying on a
// turned leader or under the camera. Shapes turning on their own need no picture, and particles never
// tilt, though the camera moves them.
export function isPanel(item: OverlayItem): item is Extract<OverlayItem, { kind: "graphics" }> {
  if (item.kind !== "graphics") return false;
  const solid = item.layers.filter((l) => l.kind !== "particles");
  if (solid.length === 0) return underCamera(item);
  return liesOnPlane(item) || (everTurns(item) && solid.some(isFlat));
}

// The 3D view of an item that isn't a panel, or undefined when it is flat (no turn, no depth). All
// shape layers share one pivot, the centre of their 3D bounds, so a cube turns as one. Beside flat layers,
// which are drawn at full size, depth 0 keeps its size too.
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
  const shapes = item.layers.filter((l) => l.kind === "shape");
  if (
    shapes.length === 0 ||
    (x === 0 && y === 0 && z === 0 && !shapes.some((l) => hasDepth(l.geometry)))
  )
    return undefined;
  const points = panelPoints(shapes, width, height, morph);
  const view = viewOf(t, points, item.perspectivePermille, width, height);
  return item.layers.some(isFlat) ? { ...view, pivot: [view.pivot[0], view.pivot[1], 0] } : view;
}

// Clears the canvas, then draws items in order (bottom first). Sizes are permille of the canvas.
// frame (sequence frames) samples keyframes; without it items draw at their base transform.
export function drawGraphicsFrame(
  ctx: Canvas2D,
  items: readonly OverlayItem[],
  width: number,
  height: number,
  options: DrawOptions = {},
): void {
  ctx.clearRect(0, 0, width, height);
  drawGraphicsItems(ctx, items, width, height, options);
}

// Anything left out takes the default style; lottie, paint, group, panel, focus,
// fade and form are the desktop's drawing helpers. focusFrame is when the camera's focus is read, frame without it.
export interface DrawOptions {
  font?: string;
  frame?: number;
  focusFrame?: number;
  type?: ReadonlyStylePreset["type"];
  layout?: ReadonlyStylePreset["layout"];
  captionLook?: Readonly<CaptionLook>;
  palette?: Palette;
  lottie?: LottieDrawer;
  paint?: TexturePaint;
  group?: ShadowGroup;
  panel?: PanelDrawer;
  focus?: FocusBlur;
  fade?: FadeDrawer;
  form?: FormDrawer;
}

// drawGraphicsFrame without the clear: draws over what the canvas already holds.
export function drawGraphicsItems(
  ctx: Canvas2D,
  items: readonly OverlayItem[],
  width: number,
  height: number,
  {
    font = "Inter",
    frame,
    focusFrame = frame,
    type = DEFAULT_STYLE_PRESET.type,
    layout = DEFAULT_STYLE_PRESET.layout,
    captionLook = DEFAULT_STYLE_PRESET.captionLook,
    palette = DEFAULT_STYLE_PRESET.colour.palette,
    lottie,
    paint,
    group,
    panel,
    focus,
    fade,
    form,
  }: DrawOptions = {},
): void {
  const host: ItemHost = {
    width,
    height,
    font,
    frame,
    focusFrame,
    type,
    layout,
    captionLook,
    palette,
    lottie,
    paint,
    group,
    panel,
    focus,
    fade,
    form,
    shadowScale: 1,
  };
  for (const item of items.flatMap(copiesOf)) {
    ctx.save();
    if (item.kind === "caption") drawCaptionItem(ctx, item, host);
    else drawGraphicsItem(ctx, item, host);
    ctx.restore();
  }
}

// What every item in a frame is drawn with.
interface ItemHost extends Omit<
  LayerScene,
  "relFrame" | "seconds" | "morph" | "count" | "flow" | "letters" | "formed" | "drawStart" | "view"
> {
  frame: number | undefined;
  focusFrame: number | undefined;
  captionLook: Readonly<CaptionLook>;
  panel: PanelDrawer | undefined;
  focus: FocusBlur | undefined;
  fade: FadeDrawer | undefined;
}

function drawCaptionItem(ctx: Canvas2D, item: CaptionItem, host: ItemHost): void {
  const { frame } = host;
  const t = frame === undefined ? IDENTITY_TRANSFORM : transformAt(item, frame);
  placeItem(ctx, item, t, host);
  drawCaption(ctx, item, host);
}

function drawGraphicsItem(ctx: Canvas2D, item: GraphicsItem, host: ItemHost): void {
  const { width, height, frame, focusFrame, focus } = host;
  const t = frame === undefined ? item.transform : transformAt(item, frame);
  // A still mask clips before the item moves, any other moves with it.
  if (item.maskStill && !clipToMask(ctx, item, t, width, height)) return;
  const line = focus && focusOf(item, t, frame, focusFrame, width, height);
  if (line) focus(ctx, item, line, (c) => drawFaded(c, item, t, host));
  else drawFaded(ctx, item, t, host);
}

// Alpha applies per draw call, so a see-through item of several layers is drawn solid, then faded as one.
function drawFaded(ctx: Canvas2D, item: GraphicsItem, t: Transform, host: ItemHost): void {
  const { opacityPermille } = t;
  const partly = opacityPermille > 0 && opacityPermille < 1000;
  // Dots overlap each other too.
  const dots = formFlies(t.formPermille ?? 1000) && item.layers.some(isForm);
  const several = item.layers.length > 1 || dots;
  if (!host.fade || !partly || !several) return drawInFocus(ctx, item, t, host);
  const solid = { ...t, opacityPermille: 1000 };
  host.fade(ctx, opacityPermille / 1000, (c) => drawInFocus(c, item, solid, host));
}

function drawInFocus(ctx: Canvas2D, item: GraphicsItem, t: Transform, host: ItemHost): void {
  if (isPanel(item)) return drawPanel(ctx, item, t, host);
  placeItem(ctx, item, t, host);
  if (item.maskStill || clipToMask(ctx, item, t, host.width, host.height))
    drawLayers(ctx, item, t, host);
}

// An item whose layers tilt together. Runs of flat layers go to the host as one picture each; shapes
// between them are projected point by point, and particles stay flat.
function drawPanel(ctx: Canvas2D, item: PanelItem, t: Transform, host: ItemHost): void {
  const { width, height, frame } = host;
  const matrix = panelMatrix(item, t, frame, width, height);
  if (!item.maskStill && !clipToMask(ctx, item, t, width, height, matrix)) return;
  ctx.globalAlpha = t.opacityPermille / 1000;
  const flat = layerScene(item, t, host);
  const own = liesOnPlane(item) ? undefined : panelView(item, t, width, height);
  const scene = { ...flat, view: own ?? matrix };
  const points = panelPoints(item.layers, width, height, flat.morph);
  const visible = matrix.stretch > 0 && projectPanel(points, matrix) !== undefined;
  const drawPlaced = (paint: () => void) => {
    ctx.save();
    for (const p of placements(item, t, frame, width, height))
      applyPlacement(ctx, p, width, height);
    paint();
    ctx.restore();
  };
  const drawRun = (layers: GraphicsLayer[]) => {
    if (!host.panel) throw new Error("Turning text, rects or Lottie in 3D needs a panel drawer");
    const { relFrame, count, flow, letters } = flat;
    const paint = (c: Canvas2D, scale: number, fill?: TexturePaint) => {
      const enlarged = { ...flat, paint: fill, shadowScale: scale };
      for (const layer of layers) drawLayer(c, layer, enlarged, 1000);
    };
    host.panel(ctx, { item, layers, matrix, relFrame, count, flow, letters, paint });
  };
  let run: GraphicsLayer[] = [];
  const endRun = () => {
    if (run.length && visible) drawRun(run);
    run = [];
  };
  forEachLayer(
    item,
    t,
    () => matrix.stretch,
    (layer, draw) => {
      if (isFlat(layer)) {
        run.push(layer);
        return;
      }
      endRun();
      if (layer.kind === "particles") {
        if (!underCamera(item)) drawPlaced(() => drawLayer(ctx, layer, scene, draw));
        else if (faceEye(ctx, layer, placements(item, t, frame, width, height), matrix, host)) {
          drawPlaced(() => drawLayer(ctx, layer, scene, draw));
          ctx.restore();
        }
      } else if (!visible) return;
      else if (own) drawPlaced(() => drawLayer(ctx, layer, scene, draw));
      else drawLayer(ctx, layer, scene, draw);
    },
  );
  endRun();
}

type PanelItem = GraphicsItem & { leader?: Leader };

// Saves ctx and moves what is drawn flat to where matrix has the layer's middle, at the size that far
// away; false, with nothing saved, when that is behind the eye.
function faceEye(
  ctx: Canvas2D,
  layer: GraphicsLayer,
  flat: readonly Placement[],
  matrix: PanelMatrix,
  { width, height }: ItemHost,
): boolean {
  const b = layerBounds(layer, width, height);
  const middle: Pt3 = [b.x + b.width / 2, b.y + b.height / 2, 0];
  const [x, y, w] = throughPanel(matrix, middle);
  if (w < matrix.nearest) return false;
  const steps = flat.map((placement) => ({ placement, view: undefined }));
  const [flatX, flatY] = throughPanel(matrixOf(steps, width, height), middle);
  ctx.save();
  ctx.translate(x / w, y / w);
  ctx.scale(1 / w, 1 / w);
  ctx.translate(-flatX, -flatY);
  return true;
}

function placeItem(ctx: Canvas2D, item: OverlayItem, t: Transform, host: ItemHost): void {
  const { width, height, frame } = host;
  for (const p of placements(item, t, frame, width, height)) applyPlacement(ctx, p, width, height);
  ctx.globalAlpha = t.opacityPermille / 1000;
}

function drawLayers(ctx: Canvas2D, item: GraphicsItem, t: Transform, host: ItemHost): void {
  const scene = layerScene(item, t, host);
  const view = itemView(item, t, host.width, host.height, scene.morph);
  const stretch = () =>
    placements(item, t, host.frame, host.width, host.height).reduce(
      (by, p) => by * stretchOf(p),
      1,
    );
  forEachLayer(item, t, stretch, (layer, draw) => drawLayer(ctx, layer, { ...scene, view }, draw));
}

// A line of fixed width as thick before its item is enlarged `stretch` times as it is thin after.
function withFixedStroke(layer: GraphicsLayer, stretch: () => number): GraphicsLayer {
  if (layer.kind !== "shape" || !layer.strokeFixed) return layer;
  const by = stretch();
  return by > 0 ? { ...layer, strokeWidthPermille: layer.strokeWidthPermille / by } : layer;
}

// Each layer of its part with its own stroke progress, 0..1000, as in the whole item, which is drawn
// `stretch` times its size.
function forEachLayer(
  item: Extract<OverlayItem, { kind: "graphics" }>,
  t: Transform,
  stretch: () => number,
  visit: (layer: GraphicsLayer, draw: number) => void,
): void {
  const draw = Math.min(1000, Math.max(0, t.drawPermille ?? 1000));
  const shapeCount = item.layers.filter((l) => l.kind === "shape").length;
  let shapeIndex = 0;
  const [from, to] = item.part ?? [0, item.layers.length];
  for (const [n, layer] of item.layers.entries()) {
    const own =
      layer.kind === "shape"
        ? strokeDraw(draw, shapeIndex++, shapeCount, item.drawStaggerPermille)
        : draw;
    if (n >= from && n < to) visit(withFixedStroke(layer, stretch), own);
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
    flow: t.flowPermille,
    letters: t.lettersPermille ?? 1000,
    formed: t.formPermille ?? 1000,
    drawStart: t.drawStartPermille,
    view: undefined,
  };
}
