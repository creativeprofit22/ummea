// Draws graphics and caption items onto any Canvas 2D context, at whatever size the canvas is.
import { captionColour, type CaptionLook } from "./caption-style";
import { drawCaption } from "./draw-caption";
import {
  clipToMask,
  drawShape,
  layerBounds,
  layerBox,
  shapePoints3d,
  strokeDraw,
  type Box,
  type BoxLayer,
  type ShapeLayer,
} from "./draw-shape";
import { drawText, needsSave } from "./draw-text";
import { particlesAt, type Particle, type ParticlesLayer } from "./particles";
import { placements, type Leader, type Placement } from "./follow";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import { rotation3d, type View } from "./project-3d";
import { copiesOf, type Copy } from "./repeat";
import { DEFAULT_STYLE_PRESET, type ReadonlyStylePreset } from "./style-preset";
import type { CaptionItem, GraphicsItem, GraphicsLayer, Transform } from "./timeline";
import { hasDepth, MORPH_FORMS_MAX, type FillTexture } from "./timeline-items";

export { captionBox, captionLookFor } from "./draw-caption";
export { layerBounds, shapeLength, trimDash } from "./draw-shape";

// The few Canvas 2D members used here; @napi-rs/canvas and the browser both satisfy it.
export interface Canvas2D {
  globalAlpha: number;
  fillStyle: unknown;
  font: string;
  textAlign: string;
  textBaseline: string;
  letterSpacing?: string;
  fontStretch?: string;
  strokeStyle: unknown;
  lineWidth: number;
  lineJoin: string;
  lineCap: string;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(radians: number): void;
  scale(x: number, y: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
  beginPath(): void;
  roundRect(x: number, y: number, width: number, height: number, radius: number): void;
  fill(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  arc(x: number, y: number, radius: number, start: number, end: number, ccw?: boolean): void;
  ellipse(
    x: number,
    y: number,
    rx: number,
    ry: number,
    rotation: number,
    start: number,
    end: number,
  ): void;
  stroke(): void;
  rect(x: number, y: number, width: number, height: number): void;
  clip(fillRule?: "nonzero" | "evenodd"): void;
  setLineDash(segments: number[]): void;
  measureText(text: string): { width: number; actualBoundingBoxAscent: number };
  getTransform?(): { a: number; b: number; c: number; d: number; e: number; f: number };
  setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { addColorStop(offset: number, colour: string): void };
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): { addColorStop(offset: number, colour: string): void };
}

// leader is attached when a render collects its items, copy when a repeat is drawn; neither is saved.
export type OverlayItem = (GraphicsItem & { leader?: Leader; copy?: Copy }) | CaptionItem;

type Palette = ReadonlyStylePreset["colour"]["palette"];
type TypeStyle = ReadonlyStylePreset["type"];
type LayoutStyle = ReadonlyStylePreset["layout"];

function applyPlacement(ctx: Canvas2D, p: Placement, width: number, height: number): void {
  ctx.translate(p.x, p.y);
  if (p.radians !== 0) ctx.rotate(p.radians);
  ctx.scale(p.scaleX, p.scaleY);
  ctx.translate(-width / 2, -height / 2);
}

export type LottieLayer = Extract<GraphicsLayer, { kind: "lottie" }>;
type StyledLayer = Exclude<BoxLayer, LottieLayer>;

// Draws a lottie layer into box (pixels) at relFrame sequence frames after its item's start.
// Injected by the host so core stays free of any canvas package.
export type LottieDrawer = (
  ctx: Canvas2D,
  layer: LottieLayer,
  box: { x: number; y: number; width: number; height: number },
  relFrame: number,
) => void;

// A fill style for texture over bounds (pixels, in the layer's own space), so it moves with its
// layer: a tile is anchored at their top-left, a gradient or cover image spans them. Injected by the
// host, like LottieDrawer.
// opaque says every texel is, so a card's shadow can be cast by a flat rect instead.
export type TexturePaint = ((
  ctx: Canvas2D,
  texture: FillTexture,
  bounds: { x: number; y: number; width: number; height: number },
) => unknown) & { opaque?: (texture: FillTexture) => boolean };

// Draws what paint draws as one picture onto ctx, so ctx's shadow is cast once by the whole of it
// (canvas shadows are per draw call). bounds (user space) holds the picture and reach (pixels) its
// shadow. Injected by the host, like LottieDrawer.
export type ShadowGroup = (
  ctx: Canvas2D,
  bounds: { x: number; y: number; width: number; height: number },
  reach: number,
  paint: (c: Canvas2D) => void,
) => void;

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

// What every layer of one item is drawn with.
interface LayerScene {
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
  view: View | undefined;
  paint: TexturePaint | undefined;
  group: ShadowGroup | undefined;
}

type TextLayer = Extract<GraphicsLayer, { kind: "text" }>;
type RectLayer = Extract<GraphicsLayer, { kind: "rect" }>;

// draw is the layer's own stroke progress, 0..1000.
function drawLayer(ctx: Canvas2D, layer: GraphicsLayer, scene: LayerScene, draw: number): void {
  const { width, height, palette } = scene;
  if (layer.kind === "shape") {
    const { morph, view, paint } = scene;
    const paintShape = (c: Canvas2D) =>
      drawShape(c, layer, width, height, draw, palette, morph, view, paint);
    // No shadow if the item turns in 3D or any of its shapes has z points.
    if (!layer.shadow || view) paintShape(ctx);
    else drawShadowedShape(ctx, layer, layer.shadow, scene, paintShape);
    return;
  }
  if (layer.kind === "particles") {
    drawParticles(ctx, layer, scene.seconds, width, height, palette);
    return;
  }
  const box = layerBox(layer, width, height);
  if (layer.kind === "lottie") drawLottie(ctx, layer, box, scene);
  else drawFilledLayer(ctx, layer, box, scene);
}

// A shape's pixel bounds with its mitre corners (at most 5 stroke widths out) and own rotation.
function shadowedBounds(layer: ShapeLayer, width: number, height: number, morph: number) {
  const b = layerBounds(layer, width, height, morph);
  const grow = (5 * layer.strokeWidthPermille * height) / 1000;
  const a = ((layer.rotationMilliDegrees ?? 0) / 1000 / 180) * Math.PI;
  const [c, s] = [Math.abs(Math.cos(a)), Math.abs(Math.sin(a))];
  const [w, h] = [b.width + 2 * grow, b.height + 2 * grow];
  const [turnedW, turnedH] = [w * c + h * s, w * s + h * c];
  return {
    x: b.x + (b.width - turnedW) / 2,
    y: b.y + (b.height - turnedH) / 2,
    width: turnedW,
    height: turnedH,
  };
}

function drawShadowedShape(
  ctx: Canvas2D,
  layer: ShapeLayer,
  shadow: LayerShadow,
  { width, height, palette, morph, group }: LayerScene,
  paint: (c: Canvas2D) => void,
): void {
  if (!group) throw new Error("Shape shadows need a shadow group");
  ctx.save();
  applyShadow(ctx, shadow, height, palette);
  group(ctx, shadowedBounds(layer, width, height, morph), shadowReach(ctx), paint);
  ctx.restore();
}

const shadowReach = (ctx: Canvas2D) =>
  2 * ctx.shadowBlur + Math.abs(ctx.shadowOffsetX) + Math.abs(ctx.shadowOffsetY) + 4;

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
    pivotAndShadow(ctx, layer, box, scene.height, scene.palette);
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
    return scene.paint(ctx, layer.texture, { x: box.x, y: box.y, width: box.w, height: box.h });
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
  { width, height, font, type, layout, palette, count }: LayerScene,
  isolate: boolean,
): void {
  if (isolate) ctx.save();
  drawText(ctx, layer, box, width, height, font, type, layout, palette, count);
  if (isolate) ctx.restore();
}

const OPACITY_STEPS = 32;

function particlePath(ctx: Canvas2D, p: Particle, shape: "dot" | "streak" | "shard") {
  const c = Math.cos(p.angle);
  const s = Math.sin(p.angle);
  if (shape === "dot") {
    const r = p.size / 2;
    ctx.moveTo(p.x + r, p.y);
    ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
    return;
  }
  if (shape === "streak") {
    // Blunt head, tapering to a point behind it.
    const w = p.size / 2;
    ctx.moveTo(p.x + c * w, p.y + s * w);
    ctx.lineTo(p.x - s * w, p.y + c * w);
    ctx.lineTo(p.x - c * p.length, p.y - s * p.length);
    ctx.lineTo(p.x + s * w, p.y - c * w);
    ctx.closePath();
    return;
  }
  // Uneven triangle, so spinning shards glint rather than look like stamps.
  for (const [k, [turn, r]] of [
    [0, 0.7],
    [2.3, 0.4],
    [4.1, 0.55],
  ].entries()) {
    const x = p.x + Math.cos(p.angle + turn!) * r! * p.size;
    const y = p.y + Math.sin(p.angle + turn!) * r! * p.size;
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// `#rrggbb` or `#rrggbbaa` at `share` of its own alpha.
function withAlpha(hex: string, share: number): string {
  const own = hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1;
  const a = Math.round(Math.min(1, Math.max(0, own * share)) * 255);
  return hex.slice(0, 7) + a.toString(16).padStart(2, "0");
}

function polylines(ctx: Canvas2D, lines: readonly number[][], close: boolean) {
  for (const pts of lines) {
    ctx.moveTo(pts[0]!, pts[1]!);
    for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k]!, pts[k + 1]!);
    if (close) ctx.closePath();
  }
}

// Glow without shadowBlur: wide faint halo, mid glow, coloured body, then a white-hot core.
const BOLT_PASSES = [
  { width: 9, alpha: 0.2, core: false },
  { width: 4, alpha: 0.45, core: false },
  { width: 1.8, alpha: 0.9, core: false },
  { width: 0.8, alpha: 1, core: true },
] as const;

function drawBolts(ctx: Canvas2D, list: readonly Particle[], colour: string, alpha: number) {
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const pass of BOLT_PASSES) {
    ctx.globalAlpha = alpha * pass.alpha;
    ctx.strokeStyle = pass.core ? "#ffffff" : colour;
    for (const branch of [false, true]) {
      ctx.lineWidth = list[0]!.size * pass.width * (branch ? 0.6 : 1);
      ctx.beginPath();
      for (const p of list)
        polylines(ctx, branch ? p.points!.slice(1) : p.points!.slice(0, 1), false);
      ctx.stroke();
    }
  }
}

// Soft lit puff: a radial gradient whose centre sits up and left, as if lit from above.
function drawPuff(ctx: Canvas2D, p: Particle, hex: string) {
  const r = p.size / 2;
  const g = ctx.createRadialGradient(p.x - r * 0.3, p.y - r * 0.3, 0, p.x, p.y, r);
  g.addColorStop(0, hex);
  g.addColorStop(0.35, withAlpha(hex, 0.55));
  g.addColorStop(0.7, withAlpha(hex, 0.15));
  g.addColorStop(1, withAlpha(hex, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
  ctx.fill();
}

// One path and one fill per colour and opacity step, so thousands of particles cost a few fills.
function drawParticles(
  ctx: Canvas2D,
  layer: ParticlesLayer,
  seconds: number,
  width: number,
  height: number,
  palette: Palette,
) {
  const groups = new Map<string, { colour: string; step: number; list: Particle[] }>();
  for (const p of particlesAt(layer, seconds, width, height)) {
    const step = Math.round(p.opacity * OPACITY_STEPS);
    if (step <= 0 || p.size <= 0) continue;
    const key = `${p.colour}|${step}`;
    const group = groups.get(key);
    if (group) group.list.push(p);
    else groups.set(key, { colour: p.colour, step, list: [p] });
  }
  const alpha = ctx.globalAlpha;
  const shape = layer.shape;
  for (const { colour, step, list } of groups.values()) {
    const a = (alpha * step) / OPACITY_STEPS;
    const css = captionColour(colour, palette);
    ctx.globalAlpha = a;
    if (shape === "lightning") {
      // Bolt widths follow size, so group them by it too.
      const bySize = new Map<number, Particle[]>();
      for (const p of list) bySize.set(p.size, [...(bySize.get(p.size) ?? []), p]);
      for (const bolts of bySize.values()) drawBolts(ctx, bolts, css, a);
    } else if (shape === "smoke") {
      for (const p of list) drawPuff(ctx, p, css);
    } else if (shape === "glass") {
      ctx.fillStyle = css;
      ctx.beginPath();
      for (const p of list) polylines(ctx, p.points!, true);
      ctx.fill();
      // A thin bright edge is what makes a flat triangle read as glass.
      ctx.globalAlpha = a * 0.7;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = height / 1080;
      ctx.lineJoin = "round";
      ctx.stroke();
    } else {
      ctx.fillStyle = css;
      ctx.beginPath();
      for (const p of list) particlePath(ctx, p, shape);
      ctx.fill();
    }
  }
  ctx.globalAlpha = alpha;
}

// Canvas shadow offsets ignore the transform: a tilted card's shadow still falls straight down.
function pivotAndShadow(
  ctx: Canvas2D,
  layer: StyledLayer,
  box: Box,
  height: number,
  palette: Palette,
) {
  if (layer.rotationMilliDegrees) {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    ctx.translate(cx, cy);
    ctx.rotate((layer.rotationMilliDegrees / 1000 / 180) * Math.PI);
    ctx.translate(-cx, -cy);
  }
  if (layer.shadow) applyShadow(ctx, layer.shadow, height, palette);
}

type LayerShadow = NonNullable<ShapeLayer["shadow"]>;

function applyShadow(ctx: Canvas2D, shadow: LayerShadow, height: number, palette: Palette) {
  ctx.shadowColor = captionColour(shadow.color, palette);
  ctx.shadowBlur = (shadow.blurPermille * height) / 1000;
  ctx.shadowOffsetX = (shadow.offsetXPermille * height) / 1000;
  ctx.shadowOffsetY = (shadow.offsetYPermille * height) / 1000;
}

function fillBox(ctx: Canvas2D, box: Box, radius: number) {
  if (radius <= 0) {
    ctx.fillRect(box.x, box.y, box.w, box.h);
    return;
  }
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.w, box.h, radius);
  ctx.fill();
}

// Skia draws a shadowed pattern fill through image-filter layers, about 3x the cost of a flat
// one. An opaque texture casts a flat rect's shadow, so that rect is drawn off canvas with its
// shadow offset back, and the caller's fill then draws unshadowed. False when ctx can't move.
function castShadowApart(
  ctx: Canvas2D,
  box: Box,
  radius: number,
  width: number,
  height: number,
): boolean {
  const m = ctx.getTransform?.();
  if (!m || !ctx.setTransform) return false;
  const right =
    m.e +
    Math.max(0, m.a * box.x, m.a * (box.x + box.w)) +
    Math.max(0, m.c * box.y, m.c * (box.y + box.h));
  // Far enough that the moved rect ends left of the canvas, however large the card.
  const away = Math.max(2 * (width + height), Math.ceil(right) + 1);
  ctx.save();
  ctx.setTransform(m.a, m.b, m.c, m.d, m.e - away, m.f);
  ctx.shadowOffsetX += away;
  ctx.fillStyle = "#808080";
  fillBox(ctx, box, radius);
  ctx.restore();
  ctx.shadowColor = "#00000000";
  return true;
}

// Skia draws a shadowed pattern fill through full-canvas layers (Blink's CompositedDraw); a clip
// around the fill and its shadow bounds them. The clip keeps the canvas's top-left corner, as
// moving the layers' origin changed pixels; given in user space, as setTransform rounds.
function clipShadowedFill(ctx: Canvas2D, box: Box) {
  const m = ctx.getTransform?.();
  const det = m ? m.a * m.d - m.b * m.c : 0;
  if (!m || det === 0) return;
  const corners = [
    [box.x, box.y],
    [box.x + box.w, box.y],
    [box.x, box.y + box.h],
    [box.x + box.w, box.y + box.h],
  ] as const;
  const pad = shadowReach(ctx);
  const right = Math.ceil(Math.max(...corners.map(([x, y]) => m.a * x + m.c * y + m.e)) + pad);
  const bottom = Math.ceil(Math.max(...corners.map(([x, y]) => m.b * x + m.d * y + m.f)) + pad);
  const user = (x: number, y: number): [number, number] => [
    (m.d * (x - m.e) - m.c * (y - m.f)) / det,
    (m.a * (y - m.f) - m.b * (x - m.e)) / det,
  ];
  ctx.beginPath();
  ctx.moveTo(...user(-1, -1));
  ctx.lineTo(...user(Math.max(0, right), -1));
  ctx.lineTo(...user(Math.max(0, right), Math.max(0, bottom)));
  ctx.lineTo(...user(-1, Math.max(0, bottom)));
  ctx.closePath();
  ctx.clip();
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
  for (const item of items.flatMap(copiesOf)) {
    ctx.save();
    const base = item.kind === "caption" ? IDENTITY_TRANSFORM : item.transform;
    const t = frame === undefined ? base : transformAt(item, frame);
    const held = item.kind === "graphics" && item.maskStill;
    const heldShows = !held || clipToMask(ctx, item, t, width, height);
    for (const p of placements(item, t, frame, width, height))
      applyPlacement(ctx, p, width, height);
    ctx.globalAlpha = t.opacityPermille / 1000;
    if (item.kind === "caption")
      drawCaption(ctx, item, width, height, frame, captionLook, type, layout, palette);
    else if (held ? heldShows : clipToMask(ctx, item, t, width, height)) {
      const draw = Math.min(1000, Math.max(0, t.drawPermille ?? 1000));
      const morph = Math.min(MORPH_FORMS_MAX * 1000, Math.max(0, t.morphPermille ?? 0));
      const count = t.countPermille ?? 1000;
      const relFrame = frame === undefined ? 0 : frame - item.range.in.value;
      const seconds = (relFrame * item.range.in.rateDenominator) / item.range.in.rateNumerator;
      const shapeCount = item.layers.filter((l) => l.kind === "shape").length;
      const view = itemView(item, t, width, height, morph);
      const scene: LayerScene = {
        width,
        height,
        font,
        type,
        layout,
        palette,
        relFrame,
        seconds,
        lottie,
        morph,
        count,
        view,
        paint: texture,
        group,
      };
      let shapeIndex = 0;
      for (const layer of item.layers) {
        const own =
          layer.kind === "shape"
            ? strokeDraw(draw, shapeIndex++, shapeCount, item.drawStaggerPermille)
            : draw;
        drawLayer(ctx, layer, scene, own);
      }
    }
    ctx.restore();
  }
}
