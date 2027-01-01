// Draws one layer of a graphics item, with its own rotation, shadow and fill.
import { captionColour } from "./caption-style";
import { drawForm } from "./draw-form";
import { drawHalo } from "./draw-halo";
import { drawParticles } from "./draw-particles";
import {
  applyShadow,
  castShadowApart,
  clipShadowedFill,
  fillBox,
  shadowedBounds,
  shadowReach,
  type LayerShadow,
} from "./draw-shadow";
import {
  drawShape,
  layerBox,
  widestStroke,
  withFixedStroke,
  type Box,
  type BoxLayer,
  type ShapeLayer,
  type ShapeView,
} from "./draw-shape";
import { drawText, needsSave } from "./draw-text";
import type {
  Canvas2D,
  FormDrawer,
  GrainDrawer,
  LottieDrawer,
  LottieLayer,
  Palette,
  ShadowGroup,
  TexturePaint,
} from "./draw-types";
import { isForm } from "./form-ends";
import type { ReadonlyStylePreset } from "./style-preset";
import { type Affine, type FlownGrain, isStreaked, placeGrains } from "./grain-streak";
import { formFlown } from "./particle-form";
import { streamGrains } from "./particles";
import { parseColour } from "./texture";
import type { GraphicsLayer } from "./timeline";

type TypeStyle = ReadonlyStylePreset["type"];
type LayoutStyle = ReadonlyStylePreset["layout"];
type StyledLayer = Exclude<BoxLayer, LottieLayer>;
type TextLayer = Extract<GraphicsLayer, { kind: "text" }>;
type RectLayer = Extract<GraphicsLayer, { kind: "rect" }>;

// What every layer of one item is drawn with.
export interface LayerScene {
  width: number;
  height: number;
  font: string;
  type: TypeStyle;
  layout: LayoutStyle;
  palette: Palette;
  relFrame: number;
  seconds: number;
  lottie: LottieDrawer | undefined;
  morph: number;
  count: number;
  flow: number | undefined;
  letters: number;
  travel: number;
  formed: number;
  form: FormDrawer | undefined;
  grains: GrainDrawer | undefined;
  // The item as the shutter opens and closes, for a layer whose particles streak; undefined when it is behind
  // the eye at either.
  shutter: ((layer: GraphicsLayer) => readonly [GrainMoment, GrainMoment] | undefined) | undefined;
  drawStart: number | undefined;
  view: ShapeView | undefined;
  paint: TexturePaint | undefined;
  group: ShadowGroup | undefined;
  // Canvas shadows ignore the transform, so a picture drawn larger than the frame enlarges them itself.
  shadowScale: number;
  // How many times its size the item is drawn.
  stretch: () => number;
}

// toPicture takes the item's own pixels to those of what is drawn on. formed is its formPermille.
export type GrainMoment = { seconds: number; formed: number; toPicture: Affine };

// draw is the layer's own stroke progress, 0..1000.
export function drawLayer(
  ctx: Canvas2D,
  layer: GraphicsLayer,
  scene: LayerScene,
  draw: number,
): void {
  const { width, height, palette } = scene;
  if ("shadow" in layer && layer.shadow?.colors) {
    const { shadow, ...bare } = layer;
    const halo = { ...shadow!, colors: shadow!.colors! };
    drawHalo(ctx, layer, halo, scene, (c) => drawLayer(c, bare as GraphicsLayer, scene, draw));
    return;
  }
  if (layer.kind === "shape") {
    const { morph, view, paint, flow, drawStart } = scene;
    const paintShape = (c: Canvas2D) =>
      drawShape(c, layer, width, height, draw, palette, morph, view, paint, flow, drawStart);
    // No one-colour shadow if the item or its leader turns in 3D or is under the camera, or any of its shapes has
    // z points.
    if (!layer.shadow || view) paintShape(ctx);
    else drawShadowedShape(ctx, layer, layer.shadow, scene, paintShape);
    return;
  }
  if (isForm(layer)) {
    // Its layers rest as they are, whatever the item's keys do to other layers.
    const resting = { ...scene, morph: 0, travel: 0, drawStart: undefined, view: undefined };
    const drawn = {
      from: withFixedStroke(layer.from, scene.stretch),
      to: withFixedStroke(layer.to, scene.stretch),
    };
    const grains: Parameters<typeof drawForm>[3]["grains"] = (flownAt) =>
      drawGrains(ctx, layer, scene, ([open, close]) =>
        flownAt([formFlown(layer, open.formed), formFlown(layer, close.formed)]),
      );
    const soft = isStreaked(layer) ? { ...scene, grains } : { ...scene, grains: undefined };
    drawForm(ctx, layer, drawn, soft, (c, end) => drawLayer(c, end, resting, 1000));
    return;
  }
  if (layer.kind === "particles") {
    if (isStreaked(layer)) {
      const colours = new Map(layer.colors.map((c) => [c, parseColour(c, palette)]));
      drawGrains(ctx, layer, scene, ([open, close]) =>
        streamGrains(layer, open.seconds, close.seconds, width, height).map((g) => ({
          ...g,
          colour: colours.get(g.colour)!,
        })),
      );
      return;
    }
    drawParticles(ctx, layer, scene.seconds, width, height, palette);
    return;
  }
  const box = layerBox(layer, width, height);
  if (layer.kind === "lottie") drawLottie(ctx, layer, box, scene);
  else drawFilledLayer(ctx, layer, box, scene);
}

function drawGrains(
  ctx: Canvas2D,
  layer: Extract<GraphicsLayer, { kind: "particles" }>,
  { grains, shutter }: LayerScene,
  flown: (
    moments: readonly [GrainMoment, GrainMoment],
  ) => FlownGrain<readonly [number, number, number, number]>[],
): void {
  if (!grains || !shutter) throw new Error("Soft particles and leaves need a grain drawer");
  const moments = shutter(layer);
  if (!moments || ctx.globalAlpha === 0) return;
  const [open, close] = moments;
  const softness = (layer.softnessPermille ?? 0) / 1000;
  const field = placeGrains(flown(moments), open.toPicture, close.toPicture, softness);
  if (field?.grains.length) grains(ctx, layer, field);
}

function drawShadowedShape(
  ctx: Canvas2D,
  layer: ShapeLayer,
  shadow: LayerShadow,
  { width, height, palette, morph, group, shadowScale }: LayerScene,
  paint: (c: Canvas2D) => void,
): void {
  if (!group) throw new Error("Shape shadows need a shadow group");
  ctx.save();
  applyShadow(ctx, shadow, height * shadowScale, palette);
  group(
    ctx,
    shadowedBounds(widestStroke(ctx, layer), width, height, morph),
    shadowReach(ctx),
    paint,
  );
  ctx.restore();
}

// A count is drawn digit by digit, so its shadow is cast once by the whole layer, or each digit's
// would darken its neighbour. ctx already carries the layer's tilt and shadow.
function drawShadowedCount(ctx: Canvas2D, layer: TextLayer, box: Box, scene: LayerScene): void {
  if (!scene.group) throw new Error("Counting text shadows need a shadow group");
  const { width, height } = scene;
  // Text can run past its box, but the group keeps only what can show or cast into the frame.
  const bounds = {
    x: box.x - width,
    y: box.y - height,
    width: box.w + 2 * width,
    height: box.h + 2 * height,
  };
  scene.group(ctx, bounds, shadowReach(ctx), (c) => {
    c.fillStyle = layerFill(c, layer, box, scene);
    drawTextLayer(c, layer, box, scene, needsSave(layer));
  });
}

function drawLottie(ctx: Canvas2D, layer: LottieLayer, box: Box, scene: LayerScene): void {
  scene.lottie?.(ctx, layer, { x: box.x, y: box.y, width: box.w, height: box.h }, scene.relFrame);
}

// A rect or text: its rotation and shadow, then its fill, then its own marks.
function drawFilledLayer(ctx: Canvas2D, layer: StyledLayer, box: Box, scene: LayerScene): void {
  const styled = !!layer.rotationMilliDegrees || layer.shadow !== undefined;
  if (styled) {
    ctx.save();
    pivotAndShadow(ctx, layer, box, scene.height * scene.shadowScale, scene.palette);
  }
  if (layer.kind === "text" && layer.count && layer.shadow) {
    drawShadowedCount(ctx, layer, box, scene);
    ctx.restore();
    return;
  }
  ctx.fillStyle = layerFill(ctx, layer, box, scene);
  if (layer.kind === "rect") drawRect(ctx, layer, box, scene);
  else drawTextLayer(ctx, layer, box, scene, !styled && needsSave(layer));
  if (styled) ctx.restore();
}

// Only fills take the texture: a text outline keeps its own strokeStyle.
function layerFill(ctx: Canvas2D, layer: StyledLayer, box: Box, scene: LayerScene): unknown {
  if (layer.texture && scene.paint)
    return scene.paint(
      ctx,
      layer.texture,
      { x: box.x, y: box.y, width: box.w, height: box.h },
      scene.flow,
    );
  return captionColour(layer.color, scene.palette);
}

function drawRect(ctx: Canvas2D, layer: RectLayer, box: Box, scene: LayerScene): void {
  const radius = ((layer.radiusPermille ?? 0) * scene.height) / 1000;
  boundTextureShadow(ctx, layer, box, radius, scene);
  fillBox(ctx, box, radius);
}

// A shadowed texture is costly to draw: cast the shadow from a flat rect, or else clip it.
function boundTextureShadow(
  ctx: Canvas2D,
  layer: RectLayer,
  box: Box,
  radius: number,
  { paint, width, height }: LayerScene,
): void {
  if (!layer.shadow || !layer.texture || !paint) return;
  if (paint.opaque?.(layer.texture) && castShadowApart(ctx, box, radius, width, height)) return;
  clipShadowedFill(ctx, box);
}

function drawTextLayer(
  ctx: Canvas2D,
  layer: TextLayer,
  box: Box,
  scene: LayerScene,
  isolate: boolean,
): void {
  if (isolate) ctx.save();
  drawText(ctx, layer, box, { ...scene, fill: (c) => layerFill(c, layer, box, scene) });
  if (isolate) ctx.restore();
}

// Canvas shadow offsets ignore the transform: a tilted card's shadow still falls straight down.
function pivotAndShadow(
  ctx: Canvas2D,
  layer: StyledLayer,
  box: Box,
  shadowHeight: number,
  palette: Palette,
) {
  if (layer.rotationMilliDegrees) {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    ctx.translate(cx, cy);
    ctx.rotate((layer.rotationMilliDegrees / 1000 / 180) * Math.PI);
    ctx.translate(-cx, -cy);
  }
  if (layer.shadow) applyShadow(ctx, layer.shadow, shadowHeight, palette);
}
