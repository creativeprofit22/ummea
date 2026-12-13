// Draws graphics and caption items onto any Canvas 2D context, at whatever size the canvas is.
import { transformAt } from "./keyframes";
import type { CaptionItem, GraphicsItem, GraphicsLayer, Transform } from "./timeline";

// The few Canvas 2D members used here; @napi-rs/canvas and the browser both satisfy it.
export interface Canvas2D {
  globalAlpha: number;
  fillStyle: unknown;
  font: string;
  textAlign: string;
  textBaseline: string;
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

function wrap(ctx: Canvas2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > maxWidth) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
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
  const size = (layer.fontSizePermille * height) / 1000;
  ctx.font = `${size}px ${font}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  wrap(ctx, layer.text, w).forEach((line, i) => ctx.fillText(line, x, y + i * size * LINE_HEIGHT));
}

function drawCaption(
  ctx: Canvas2D,
  item: CaptionItem,
  width: number,
  height: number,
  font: string,
  alpha = 1,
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
  ctx.globalAlpha = alpha;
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
  font = "Arial",
  frame?: number,
): void {
  ctx.clearRect(0, 0, width, height);
  for (const item of items) {
    ctx.save();
    const keyed = frame !== undefined && !!item.keyframes?.length;
    if (item.kind === "caption") {
      if (keyed) {
        const t = transformAt(item, frame);
        applyTransform(ctx, t, width, height);
        drawCaption(ctx, item, width, height, font, t.opacityPermille / 1000);
      } else drawCaption(ctx, item, width, height, font);
    } else {
      applyTransform(ctx, keyed ? transformAt(item, frame) : item.transform, width, height);
      for (const layer of item.layers) drawLayer(ctx, layer, width, height, font);
    }
    ctx.restore();
  }
}
