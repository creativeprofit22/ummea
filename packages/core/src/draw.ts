// Draws graphics and caption items onto any Canvas 2D context, at whatever size the canvas is.
import {
  captionDisplay,
  captionColour,
  captionWordStates,
  type CaptionLook,
  type CaptionWordState,
} from "./caption-style";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import { DEFAULT_STYLE_PRESET, type ReadonlyStylePreset } from "./style-preset";
import type { CaptionItem, GraphicsItem, GraphicsLayer, MaskGeometry, Transform } from "./timeline";
import { typeSize } from "./type-scale";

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
  measureText(text: string): { width: number };
}

export type OverlayItem = GraphicsItem | CaptionItem;

const LINE_HEIGHT = 1.2;
type Palette = ReadonlyStylePreset["colour"]["palette"];
type TypeStyle = ReadonlyStylePreset["type"];
type LayoutStyle = ReadonlyStylePreset["layout"];

const CAPTION_LINE_HEIGHT = 1.15;
// A word appearing from hidden grows from this scale; an already shown word pops down from PUNCH.
const ENTER_FROM = 0.85;
const ENTER_PUNCH = 1.08;
const PAD = 0.25;

export const captionLookFor = (item: CaptionItem, look: Readonly<CaptionLook>): CaptionLook => ({
  ...look,
  ...item.look,
});

// Top of a block blockHeight tall placed in the caption band by the look's position.
function bandTop(
  look: Readonly<CaptionLook>,
  layout: LayoutStyle,
  height: number,
  blockHeight: number,
) {
  const top = layout.captionBand.top * height;
  const bottom = layout.captionBand.bottom * height;
  if (look.position === "top") return top;
  if (look.position === "middle") return (top + bottom - blockHeight) / 2;
  return bottom - blockHeight;
}

// The widest one-line caption box in pixels; motion presets size caption moves from it.
export function captionBox(
  width: number,
  height: number,
  look: Readonly<CaptionLook> = DEFAULT_STYLE_PRESET.captionLook,
  type: TypeStyle = DEFAULT_STYLE_PRESET.type,
  layout: LayoutStyle = DEFAULT_STYLE_PRESET.layout,
): { x: number; y: number; width: number; height: number } {
  const size = typeSize(look.step, type, width, height);
  const pad = size * PAD;
  const boxWidth = layout.maxTextWidth * width + pad * 2;
  const lineHeight = size * CAPTION_LINE_HEIGHT;
  const y = bandTop(look, layout, height, lineHeight) - pad;
  return { x: (width - boxWidth) / 2, y, width: boxWidth, height: lineHeight + pad * 2 };
}

// breakWords splits a word wider than maxWidth by character, so no line exceeds it.
function wrap(ctx: Canvas2D, text: string, maxWidth: number, breakWords = false): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > maxWidth) {
        lines.push(line);
        line = word;
      } else line = next;
      if (breakWords && ctx.measureText(line).width > maxWidth) {
        let part = "";
        for (const char of line) {
          if (part && ctx.measureText(part + char).width > maxWidth) {
            lines.push(part);
            part = char;
          } else part += char;
        }
        line = part;
      }
    }
    lines.push(line);
  }
  return lines;
}

const FIT_STEPS = 20;

// Shrinks in fixed 5% steps (no float search, so every run picks the same size) until the
// text fits, stopping at floor; at the floor long words break by character instead.
function fitText(
  ctx: Canvas2D,
  text: string,
  start: number,
  floor: number,
  family: string,
  box: { width: number; height: number },
  lineHeight: number,
  trackingPercent?: number,
  fontPrefix = "",
  stretch?: string,
): { size: number; lines: string[] } {
  for (let k = 0; ; k++) {
    const size = Math.max(floor, start * (1 - k / FIT_STEPS));
    ctx.font = `${fontPrefix}${size}px ${family}`;
    // Setting font resets fontStretch, so it goes after.
    if (stretch !== undefined) ctx.fontStretch = stretch;
    if (trackingPercent !== undefined) ctx.letterSpacing = `${(size * trackingPercent) / 100}px`;
    const atFloor = size <= floor;
    const lines = wrap(ctx, text, box.width, atFloor);
    if (atFloor) return { size, lines };
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if (widest <= box.width && lines.length * size * lineHeight <= box.height)
      return { size, lines };
  }
}

function applyTransform(ctx: Canvas2D, t: Transform, width: number, height: number): void {
  ctx.translate(
    width / 2 + (width * t.positionXPermille) / 1000,
    height / 2 + (height * t.positionYPermille) / 1000,
  );
  if (t.rotationMilliDegrees !== 0) ctx.rotate((t.rotationMilliDegrees / 1000 / 180) * Math.PI);
  ctx.scale(t.scaleXPermille / 1000, t.scaleYPermille / 1000);
  ctx.translate(-width / 2, -height / 2);
  ctx.globalAlpha = t.opacityPermille / 1000;
}

type TextLayer = Extract<GraphicsLayer, { kind: "text" }>;
type Box = { x: number; y: number; w: number; h: number };

type ShapeLayer = Extract<GraphicsLayer, { kind: "shape" }>;
type BoxLayer = Exclude<GraphicsLayer, ShapeLayer>;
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
  const raw = (layer.startFrame ?? 0) + (relFrames / sequenceFps) * lottieFps * speed;
  const total = Math.max(1, lottieFrames);
  const f = layer.loop ? raw % total : Math.min(raw, total - 1);
  return Math.round(Math.max(0, f) * 1000) / 1000;
}

function layerBox(layer: BoxLayer, width: number, height: number): Box {
  return {
    x: (layer.box.xPermille * width) / 1000,
    y: (layer.box.yPermille * height) / 1000,
    w: (layer.box.widthPermille * width) / 1000,
    h: (layer.box.heightPermille * height) / 1000,
  };
}

// Shape angles: 0 = 12 o'clock, clockwise; canvas angles start at 3 o'clock.
const toCanvasAngle = (deg: number) => ((deg - 90) * Math.PI) / 180;

function regularPolygonPoints(
  g: Extract<ShapeLayer["geometry"], { type: "regularPolygon" }>,
  width: number,
  height: number,
): [number, number][] {
  const cx = (g.centre[0] * width) / 1000;
  const cy = (g.centre[1] * height) / 1000;
  const r = (g.radius * height) / 1000;
  return Array.from({ length: g.sides }, (_, i) => {
    const a = toCanvasAngle((g.rotationDeg ?? 0) + (i * 360) / g.sides);
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
}

const pixelPoints = (points: readonly (readonly [number, number])[], w: number, h: number) =>
  points.map(([x, y]) => [(x * w) / 1000, (y * h) / 1000] as [number, number]);

function shapePath(ctx: Canvas2D, g: ShapeLayer["geometry"], width: number, height: number) {
  ctx.beginPath();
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
  const points =
    g.type === "regularPolygon"
      ? regularPolygonPoints(g, width, height)
      : pixelPoints(g.points, width, height);
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (g.type !== "line") ctx.closePath();
}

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
  const points =
    g.type === "regularPolygon"
      ? regularPolygonPoints({ ...g, radius: g.radius * scale }, width, height)
      : pixelPoints(g.points, width, height);
  let [cx, cy] = [0, 0];
  if (g.type === "polygon") {
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  }
  points.forEach(([x, y], i) => {
    const [px, py] = g.type === "polygon" ? [cx + (x - cx) * scale, cy + (y - cy) * scale] : [x, y];
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
}

// Layers live within -1..5 frames of the item's origin, so this rect stands in for "everything".
const INVERT_REACH = 8;

// Clips to the item's mask; false when the mask hides everything.
function clipToMask(
  ctx: Canvas2D,
  item: GraphicsItem,
  t: Transform,
  width: number,
  height: number,
) {
  if (!item.mask) return true;
  const scale = Math.max(0, t.maskScalePermille ?? 1000) / 1000;
  if (scale === 0) return !!item.maskInvert;
  ctx.beginPath();
  if (item.maskInvert)
    ctx.rect(
      -INVERT_REACH * width,
      -INVERT_REACH * height,
      (2 * INVERT_REACH + 1) * width,
      (2 * INVERT_REACH + 1) * height,
    );
  maskPath(ctx, item.mask, scale, width, height);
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
export function shapeLength(g: ShapeLayer["geometry"], width: number, height: number): number {
  if (g.type === "arc") {
    const sweep = Math.abs(g.endDeg - g.startDeg) * (Math.PI / 180);
    return ((g.radius * height) / 1000) * Math.min(sweep, 2 * Math.PI);
  }
  if (g.type === "ellipse") {
    const a = (g.rx * height) / 1000;
    const b = (g.ry * height) / 1000;
    return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
  }
  const points =
    g.type === "regularPolygon"
      ? regularPolygonPoints(g, width, height)
      : pixelPoints(g.points, width, height);
  return pathLength(points, g.type !== "line");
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
// draw (0..1000) is the share of the stroke drawn from the path start; fill is never trimmed.
function drawShape(
  ctx: Canvas2D,
  layer: ShapeLayer,
  width: number,
  height: number,
  draw: number,
  palette: Palette,
): void {
  const px = (permille: number) => (permille * height) / 1000;
  ctx.save();
  shapePath(ctx, layer.geometry, width, height);
  if (layer.fill) {
    ctx.fillStyle = captionColour(layer.fill, palette);
    ctx.fill();
  }
  // Nothing drawn means no stroke at all: round caps would otherwise leave a dot.
  if (draw > 0) {
    ctx.strokeStyle = captionColour(layer.stroke, palette);
    ctx.lineWidth = px(layer.strokeWidthPermille);
    ctx.lineCap = layer.cap ?? "butt";
    ctx.lineJoin = layer.join ?? "miter";
    const dash = layer.dashPermille?.map(px);
    const total = draw < 1000 ? shapeLength(layer.geometry, width, height) : 0;
    if (total > 0) ctx.setLineDash(trimDash((total * draw) / 1000, total, dash));
    else if (dash) ctx.setLineDash(dash);
    ctx.stroke();
  }
  ctx.restore();
}

// A layer's pixel bounds: its box, or a shape's extent plus half its stroke (arcs count their full circle).
export function layerBounds(
  layer: GraphicsLayer,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
  if (layer.kind !== "shape") {
    const b = layerBox(layer, width, height);
    return { x: b.x, y: b.y, width: b.w, height: b.h };
  }
  const g = layer.geometry;
  const half = (layer.strokeWidthPermille * height) / 2000;
  let l: number, t: number, r: number, b: number;
  if (g.type === "ellipse" || g.type === "arc") {
    const cx = (g.centre[0] * width) / 1000;
    const cy = (g.centre[1] * height) / 1000;
    const rx = ((g.type === "ellipse" ? g.rx : g.radius) * height) / 1000;
    const ry = ((g.type === "ellipse" ? g.ry : g.radius) * height) / 1000;
    [l, t, r, b] = [cx - rx, cy - ry, cx + rx, cy + ry];
  } else {
    const points =
      g.type === "regularPolygon"
        ? regularPolygonPoints(g, width, height)
        : pixelPoints(g.points, width, height);
    l = Math.min(...points.map((p) => p[0]));
    t = Math.min(...points.map((p) => p[1]));
    r = Math.max(...points.map((p) => p[0]));
    b = Math.max(...points.map((p) => p[1]));
  }
  return { x: l - half, y: t - half, width: r - l + 2 * half, height: b - t + 2 * half };
}

// In permille, so float rounding never tips an in-frame box over the edge.
const crossesFrame = ({ box }: BoxLayer) =>
  box.xPermille < 0 ||
  box.yPermille < 0 ||
  box.xPermille + box.widthPermille > 1000 ||
  box.yPermille + box.heightPermille > 1000;

// Never wider than the box, the style's max text width or the space left in the frame.
// A box crossing the frame edge fits to the box alone, so its text keeps its size and crops.
function fitArea(box: Box, width: number, height: number, layout: LayoutStyle, crosses: boolean) {
  if (crosses) return { width: Math.max(1, box.w), height: Math.max(1, box.h) };
  return {
    width: Math.max(1, Math.min(box.w, layout.maxTextWidth * width, width - box.x)),
    height: Math.max(1, Math.min(box.h, height - box.y)),
  };
}

// A layer with neither role nor step keeps the legacy look: no tracking, default line height.
const isPlain = (layer: TextLayer) => layer.role === undefined && layer.step === undefined;
// Anything that sets letterSpacing, fontStretch or stroke state must not leak into later layers.
const needsSave = (layer: TextLayer) =>
  !isPlain(layer) || layer.width !== undefined || layer.outline !== undefined;
const fontPrefix = (layer: TextLayer) =>
  `${layer.italic ? "italic " : ""}${layer.weight === undefined ? "" : `${layer.weight} `}`;

function textTracking(layer: TextLayer, type: TypeStyle): number | undefined {
  if (isPlain(layer)) return undefined;
  if (layer.role === "display") return type.displayTrackingPercent;
  return (layer.step ?? 0) < 0 ? type.smallTrackingPercent : 0;
}

function textLineHeight(layer: TextLayer, type: TypeStyle): number {
  return layer.role === "display" ? type.displayLineHeight : LINE_HEIGHT;
}

function textStartSize(layer: TextLayer, type: TypeStyle, width: number, height: number): number {
  if (layer.step === undefined) return (layer.fontSizePermille! * height) / 1000;
  return typeSize(layer.step, type, width, height);
}

// Centre on the box, nudged so the fitted text width stays inside the frame.
function textLeft(
  box: Box,
  fitWidth: number,
  width: number,
  centre: boolean,
  crosses: boolean,
): number {
  if (!centre) return box.x;
  if (crosses) return box.x + box.w / 2;
  return Math.min(Math.max(box.x + box.w / 2, fitWidth / 2), width - fitWidth / 2);
}

function drawText(
  ctx: Canvas2D,
  layer: TextLayer,
  box: Box,
  width: number,
  height: number,
  font: string,
  type: TypeStyle,
  layout: LayoutStyle,
  palette: Palette,
): void {
  const crosses = crossesFrame(layer);
  const fit = fitArea(box, width, height, layout, crosses);
  const family = layer.role === undefined ? font : `"${type.roles[layer.role]}"`;
  const start = textStartSize(layer, type, width, height);
  // Text already below the label step keeps its size.
  const floor = Math.min(start, typeSize(-1, type, width, height));
  const lineHeight = textLineHeight(layer, type);
  const centre = (layer.align ?? layout.align) === "centre";
  const fitted = fitText(
    ctx,
    layer.text,
    start,
    floor,
    family,
    fit,
    lineHeight,
    textTracking(layer, type),
    fontPrefix(layer),
    layer.width,
  );
  ctx.textAlign = centre ? "center" : "left";
  ctx.textBaseline = "top";
  const left = textLeft(box, fit.width, width, centre, crosses);
  const { size, lines } = fitted;
  // Lines that would start past the frame's bottom are dropped; the first line always draws.
  const shown = lines.slice(
    0,
    Math.max(1, Math.floor((height - box.y - size) / (size * lineHeight)) + 1),
  );
  const outline = layer.outline;
  if (outline) {
    // Half the stroke hides under the fill, as with caption outlines.
    ctx.strokeStyle = captionColour(outline.color, palette);
    ctx.lineWidth = (2 * outline.widthPermille * size) / 1000;
    ctx.lineJoin = "round";
    shown.forEach((line, i) => ctx.strokeText(line, left, box.y + i * size * lineHeight));
  }
  shown.forEach((line, i) => ctx.fillText(line, left, box.y + i * size * lineHeight));
}

function drawLayer(
  ctx: Canvas2D,
  layer: GraphicsLayer,
  width: number,
  height: number,
  font: string,
  type: TypeStyle,
  layout: LayoutStyle,
  draw: number,
  palette: Palette,
  relFrame: number,
  lottie: LottieDrawer | undefined,
): void {
  if (layer.kind === "shape") {
    drawShape(ctx, layer, width, height, draw, palette);
    return;
  }
  const box = layerBox(layer, width, height);
  if (layer.kind === "lottie") {
    lottie?.(ctx, layer, { x: box.x, y: box.y, width: box.w, height: box.h }, relFrame);
    return;
  }
  const styled = !!layer.rotationMilliDegrees || layer.shadow !== undefined;
  if (styled) {
    ctx.save();
    pivotAndShadow(ctx, layer, box, height, palette);
  }
  ctx.fillStyle = captionColour(layer.color, palette);
  if (layer.kind === "rect") ctx.fillRect(box.x, box.y, box.w, box.h);
  else if (styled || !needsSave(layer))
    drawText(ctx, layer, box, width, height, font, type, layout, palette);
  else {
    ctx.save();
    drawText(ctx, layer, box, width, height, font, type, layout, palette);
    ctx.restore();
  }
  if (styled) ctx.restore();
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
  const shadow = layer.shadow;
  if (shadow) {
    ctx.shadowColor = captionColour(shadow.color, palette);
    ctx.shadowBlur = (shadow.blurPermille * height) / 1000;
    ctx.shadowOffsetX = (shadow.offsetXPermille * height) / 1000;
    ctx.shadowOffsetY = (shadow.offsetYPermille * height) / 1000;
  }
}

type Placed = { text: string; lift: boolean; width: number; x: number; y: number };

// Lays the whole caption out up front (lift words at their lifted width), so centring never shifts
// as words are spoken. The item's own line breaks win when they match the words; else greedy wrap.
function layoutCaption(
  ctx: Canvas2D,
  item: CaptionItem,
  look: CaptionLook,
  type: TypeStyle,
  layout: LayoutStyle,
  width: number,
  height: number,
) {
  const words = item.words?.length ? item.words : undefined;
  const { words: raw, breaks } = captionDisplay(item);
  const texts = look.case === "upper" ? raw.map((t) => t.toUpperCase()) : raw;
  const family = `"${type.roles[look.role]}"`;
  const setFont = (size: number) => {
    ctx.font = `${look.weight} ${size}px ${family}`;
    ctx.letterSpacing = `${(size * look.trackingPercent) / 100}px`;
  };
  const measure = (size: number) => {
    setFont(size);
    const widths = texts.map(
      (t, i) => ctx.measureText(t).width * (words?.[i]?.lift ? look.liftScale : 1),
    );
    // Outlines eat into the gap, so it grows by both outlines to keep words apart.
    return { widths, space: ctx.measureText(" ").width + 2 * look.outlineWidth * size };
  };
  const maxWidth = layout.maxTextWidth * width;
  let size = typeSize(look.step, type, width, height);
  let { widths, space } = measure(size);
  const lines: number[][] = [];
  let next = 0;
  for (const count of breaks) {
    let line: number[] = [];
    let lineWidth = 0;
    for (let i = next; i < next + count; i++) {
      const grown = line.length ? lineWidth + space + widths[i]! : widths[i]!;
      if (line.length && grown > maxWidth) {
        lines.push(line);
        line = [i];
        lineWidth = widths[i]!;
      } else {
        line.push(i);
        lineWidth = grown;
      }
    }
    if (line.length) lines.push(line);
    next += count;
  }
  const lineWidthOf = (line: number[]) =>
    line.reduce((sum, i) => sum + widths[i]!, 0) + space * (line.length - 1);
  // Only a lone overlong word can exceed the width; one fixed shrink fits it (no search).
  const widest = Math.max(0, ...lines.map(lineWidthOf));
  if (widest > maxWidth) {
    size *= maxWidth / widest;
    ({ widths, space } = measure(size));
  }
  const lineHeight = size * CAPTION_LINE_HEIGHT;
  const top = bandTop(look, layout, height, lines.length * lineHeight);
  const placed: Placed[] = [];
  lines.forEach((line, l) => {
    let x = (width - lineWidthOf(line)) / 2;
    for (const i of line) {
      const w = widths[i]!;
      placed[i] = {
        text: texts[i]!,
        lift: !!words?.[i]?.lift,
        width: w,
        x: x + w / 2,
        y: top + (l + 0.5) * lineHeight,
      };
      x += w + space;
    }
  });
  return { size, lines, placed };
}

function drawCaption(
  ctx: Canvas2D,
  item: CaptionItem,
  width: number,
  height: number,
  frame: number | undefined,
  preset: Readonly<CaptionLook>,
  type: TypeStyle,
  layout: LayoutStyle,
  palette: Palette,
): void {
  const look = captionLookFor(item, preset);
  const { size, lines, placed } = layoutCaption(ctx, item, look, type, layout, width, height);
  if (placed.length === 0) return;
  const rel = frame === undefined ? undefined : frame - item.range.in.value;
  const states: CaptionWordState[] = item.words?.length
    ? captionWordStates(item.words, rel, look)
    : placed.map(() => ({ spoken: true, active: false, enter: 1, lift: 0, moving: false }));
  const colour = (ref: string) => captionColour(ref, palette);
  const alpha = ctx.globalAlpha;
  const pad = size * PAD;
  const shown = (i: number) => states[i]!.spoken || look.upcoming !== "hide";
  const pill = (i: number) => look.highlight === "pill" && states[i]!.active;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  if (look.box === "line") {
    ctx.fillStyle = colour(look.boxFill);
    ctx.globalAlpha = alpha * look.boxOpacity;
    for (const line of lines) {
      const visible = line.filter(shown);
      if (visible.length === 0) continue;
      const first = placed[line[0]!]!;
      const last = placed[line.at(-1)!]!;
      const left = first.x - first.width / 2 - pad;
      const right = last.x + last.width / 2 + pad;
      ctx.beginPath();
      ctx.roundRect(left, first.y - size * 0.6 - pad, right - left, size * 1.2 + pad * 2, pad);
      ctx.fill();
    }
    ctx.globalAlpha = alpha;
  }

  // Each word draws around its own centre so entrance and lift scale it in place.
  const withWord = (i: number, paint: (text: string, textWidth: number) => void) => {
    const word = placed[i]!;
    const state = states[i]!;
    if (!shown(i)) return;
    const lift = word.lift ? 1 + (look.liftScale - 1) * state.lift : 1;
    const enter =
      look.upcoming === "hide"
        ? ENTER_FROM + (1 - ENTER_FROM) * state.enter
        : state.spoken
          ? ENTER_PUNCH + (1 - ENTER_PUNCH) * state.enter
          : 1;
    ctx.save();
    if (look.upcoming === "hide") ctx.globalAlpha = alpha * Math.min(1, Math.max(0, state.enter));
    ctx.translate(word.x, word.y);
    ctx.scale(lift * enter, lift * enter);
    paint(word.text, word.width / (word.lift ? look.liftScale : 1));
    ctx.restore();
  };
  const plate = (textWidth: number) => {
    ctx.beginPath();
    ctx.roundRect(
      -textWidth / 2 - pad,
      -size * 0.6 - pad / 2,
      textWidth + pad * 2,
      size * 1.2 + pad,
      pad,
    );
    ctx.fill();
  };

  placed.forEach((_, i) =>
    withWord(i, (_text, textWidth) => {
      if (pill(i)) {
        ctx.fillStyle = colour(look.activeFill);
        plate(textWidth);
      } else if (look.box === "word") {
        ctx.fillStyle = colour(look.boxFill);
        ctx.globalAlpha *= look.boxOpacity;
        plate(textWidth);
      }
    }),
  );
  if (look.outlineWidth > 0) {
    ctx.strokeStyle = colour(look.outlineFill);
    ctx.lineWidth = 2 * look.outlineWidth * size;
    ctx.lineJoin = "round";
    placed.forEach((_, i) => withWord(i, (text) => !pill(i) && ctx.strokeText(text, 0, 0)));
  }
  placed.forEach((word, i) =>
    withWord(i, (text) => {
      const state = states[i]!;
      ctx.fillStyle = colour(
        word.lift && state.spoken
          ? look.liftFill
          : state.active && look.highlight === "colour"
            ? look.activeFill
            : state.spoken || look.upcoming === "show"
              ? look.fill
              : look.upcomingFill,
      );
      ctx.fillText(text, 0, 0);
    }),
  );
}

// Clears the canvas, then draws items in order (bottom first). Sizes are permille of the canvas.
// frame (sequence frames) samples keyframes; without it items draw at their base transform.
export function drawGraphicsFrame(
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
): void {
  ctx.clearRect(0, 0, width, height);
  for (const item of items) {
    ctx.save();
    const base = item.kind === "caption" ? IDENTITY_TRANSFORM : item.transform;
    const t = frame === undefined ? base : transformAt(item, frame);
    applyTransform(ctx, t, width, height);
    if (item.kind === "caption")
      drawCaption(ctx, item, width, height, frame, captionLook, type, layout, palette);
    else if (clipToMask(ctx, item, t, width, height)) {
      const draw = Math.min(1000, Math.max(0, t.drawPermille ?? 1000));
      const relFrame = frame === undefined ? 0 : frame - item.range.in.value;
      for (const layer of item.layers)
        drawLayer(ctx, layer, width, height, font, type, layout, draw, palette, relFrame, lottie);
    }
    ctx.restore();
  }
}
