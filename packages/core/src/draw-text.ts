// Text graphics layers: wrapping, shrink-to-fit and drawing.
import { captionColour } from "./caption-style";
import type { Canvas2D } from "./draw";
import type { Box, BoxLayer } from "./draw-shape";
import type { ReadonlyStylePreset } from "./style-preset";
import type { GraphicsLayer } from "./timeline";
import { typeSize } from "./type-scale";

const LINE_HEIGHT = 1.2;
type Palette = ReadonlyStylePreset["colour"]["palette"];
type TypeStyle = ReadonlyStylePreset["type"];
type LayoutStyle = ReadonlyStylePreset["layout"];
type TextLayer = Extract<GraphicsLayer, { kind: "text" }>;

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
export const needsSave = (layer: TextLayer) =>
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

export function drawText(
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
