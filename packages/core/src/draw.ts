// Draws graphics and caption items onto any Canvas 2D context, at whatever size the canvas is.
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import { DEFAULT_STYLE_PRESET, type ReadonlyStylePreset } from "./style-preset";
import type { CaptionItem, GraphicsItem, GraphicsLayer, Transform } from "./timeline";
import { typeSize } from "./type-scale";

// The few Canvas 2D members used here; @napi-rs/canvas and the browser both satisfy it.
export interface Canvas2D {
  globalAlpha: number;
  fillStyle: unknown;
  font: string;
  textAlign: string;
  textBaseline: string;
  letterSpacing?: string;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(radians: number): void;
  scale(x: number, y: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
}

export type OverlayItem = GraphicsItem | CaptionItem;

const LINE_HEIGHT = 1.2;
const CAPTION_SIZE_PERMILLE = 50;
const CAPTION_BOTTOM_PERMILLE = 920;
const CAPTION_WIDTH_PERMILLE = 900;

// The widest one-line caption band in pixels; motion presets size caption moves from it.
export function captionBox(
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
  const size = (CAPTION_SIZE_PERMILLE * height) / 1000;
  const boxWidth = (CAPTION_WIDTH_PERMILLE * width) / 1000 + size * 0.6;
  const boxHeight = size * LINE_HEIGHT + size * 0.6;
  const bottom = (CAPTION_BOTTOM_PERMILLE * height) / 1000;
  return { x: (width - boxWidth) / 2, y: bottom - boxHeight, width: boxWidth, height: boxHeight };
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
): { size: number; lines: string[] } {
  for (let k = 0; ; k++) {
    const size = Math.max(floor, start * (1 - k / FIT_STEPS));
    ctx.font = `${size}px ${family}`;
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

function drawLayer(
  ctx: Canvas2D,
  layer: GraphicsLayer,
  width: number,
  height: number,
  font: string,
  type: ReadonlyStylePreset["type"],
  layout: ReadonlyStylePreset["layout"],
): void {
  const x = (layer.box.xPermille * width) / 1000;
  const y = (layer.box.yPermille * height) / 1000;
  const w = (layer.box.widthPermille * width) / 1000;
  const h = (layer.box.heightPermille * height) / 1000;
  ctx.fillStyle = layer.color;
  if (layer.kind === "rect") {
    ctx.fillRect(x, y, w, h);
    return;
  }
  // Never wider than the box, the style's max text width or the space left in the frame.
  const fit = {
    width: Math.max(1, Math.min(w, layout.maxTextWidth * width, width - x)),
    height: Math.max(1, Math.min(h, height - y)),
  };
  const plain = layer.role === undefined && layer.step === undefined;
  const family = layer.role === undefined ? font : `"${type.roles[layer.role]}"`;
  const start =
    layer.step === undefined
      ? (layer.fontSizePermille! * height) / 1000
      : typeSize(layer.step, type, width, height);
  // Text already below the label step keeps its size.
  const floor = Math.min(start, typeSize(-1, type, width, height));
  const display = layer.role === "display";
  const lineHeight = plain || !display ? LINE_HEIGHT : type.displayLineHeight;
  const tracking = plain
    ? undefined
    : display
      ? type.displayTrackingPercent
      : (layer.step ?? 0) < 0
        ? type.smallTrackingPercent
        : 0;
  const centre = (layer.align ?? layout.align) === "centre";
  if (!plain) ctx.save();
  const { size, lines } = fitText(ctx, layer.text, start, floor, family, fit, lineHeight, tracking);
  ctx.textAlign = centre ? "center" : "left";
  ctx.textBaseline = "top";
  // Centre on the box, nudged so the fitted text width stays inside the frame.
  const left = centre ? Math.min(Math.max(x + w / 2, fit.width / 2), width - fit.width / 2) : x;
  // Lines that would start past the frame's bottom are dropped; the first line always draws.
  const shown = Math.max(1, Math.floor((height - y - size) / (size * lineHeight)) + 1);
  lines.slice(0, shown).forEach((line, i) => ctx.fillText(line, left, y + i * size * lineHeight));
  if (!plain) ctx.restore();
}

function drawCaption(
  ctx: Canvas2D,
  item: CaptionItem,
  width: number,
  height: number,
  font: string,
): void {
  const size = (CAPTION_SIZE_PERMILLE * height) / 1000;
  ctx.font = `${size}px ${font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const lines = wrap(ctx, item.text, (CAPTION_WIDTH_PERMILLE * width) / 1000);
  const pad = size * 0.3;
  const lineHeight = size * LINE_HEIGHT;
  const boxWidth = Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
  const boxHeight = lines.length * lineHeight + pad * 2;
  const top = (CAPTION_BOTTOM_PERMILLE * height) / 1000 - boxHeight;
  ctx.fillStyle = "#000000b3";
  ctx.fillRect((width - boxWidth) / 2, top, boxWidth, boxHeight);
  ctx.fillStyle = "#ffffff";
  lines.forEach((line, i) => ctx.fillText(line, width / 2, top + pad + i * lineHeight));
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
): void {
  ctx.clearRect(0, 0, width, height);
  for (const item of items) {
    ctx.save();
    const base = item.kind === "caption" ? IDENTITY_TRANSFORM : item.transform;
    applyTransform(ctx, frame === undefined ? base : transformAt(item, frame), width, height);
    if (item.kind === "caption") drawCaption(ctx, item, width, height, font);
    else for (const layer of item.layers) drawLayer(ctx, layer, width, height, font, type, layout);
    ctx.restore();
  }
}
