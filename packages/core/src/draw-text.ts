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
// endWidth is kept free after the last word, for a suffix.
function wrap(
  ctx: Canvas2D,
  text: string,
  maxWidth: number,
  breakWords: boolean,
  endWidth: number,
): string[] {
  const lines: string[] = [];
  const paragraphs = text.split(/\r?\n/);
  paragraphs.forEach((paragraph, p) => {
    let line = "";
    const words = paragraph.split(/\s+/).filter(Boolean);
    words.forEach((word, w) => {
      const isLast = p === paragraphs.length - 1 && w === words.length - 1;
      const room = isLast ? maxWidth - endWidth : maxWidth;
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > room) {
        lines.push(line);
        line = word;
      } else line = next;
      if (breakWords && ctx.measureText(line).width > room) {
        let part = "";
        const chars = [...line];
        chars.forEach((char, c) => {
          const charRoom = c === chars.length - 1 ? room : maxWidth;
          if (part && ctx.measureText(part + char).width > charRoom) {
            lines.push(part);
            part = char;
          } else part += char;
        });
        line = part;
      }
    });
    lines.push(line);
  });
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
  setSize: (size: number) => void,
  box: { width: number; height: number },
  lineHeight: number,
  suffix: TextLayer["suffix"],
): { size: number; lines: string[]; suffixWidth: number } {
  for (let k = 0; ; k++) {
    const size = Math.max(floor, start * (1 - k / FIT_STEPS));
    let suffixWidth = 0;
    if (suffix) {
      setSize((size * suffix.sizePermille) / 1000);
      suffixWidth = ctx.measureText(suffix.text).width;
    }
    setSize(size);
    const atFloor = size <= floor;
    const lines = wrap(ctx, text, box.width, atFloor, suffixWidth);
    if (atFloor) return { size, lines, suffixWidth };
    const widest = Math.max(
      ...lines.map((l, i) => ctx.measureText(l).width + (i === lines.length - 1 ? suffixWidth : 0)),
    );
    if (widest <= box.width && lines.length * size * lineHeight <= box.height)
      return { size, lines, suffixWidth };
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
  !isPlain(layer) ||
  layer.width !== undefined ||
  layer.outline !== undefined ||
  layer.suffix !== undefined;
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

// How far the baseline sits below y when textBaseline is "top", for the current font.
function baselineBelowTop(ctx: Canvas2D): number {
  ctx.textBaseline = "alphabetic";
  const ascent = ctx.measureText("H").actualBoundingBoxAscent;
  ctx.textBaseline = "top";
  return ascent - ctx.measureText("H").actualBoundingBoxAscent;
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
  const tracking = textTracking(layer, type);
  const prefix = fontPrefix(layer);
  const setSize = (px: number) => {
    ctx.font = `${prefix}${px}px ${family}`;
    // Setting font resets fontStretch, so it goes after.
    if (layer.width !== undefined) ctx.fontStretch = layer.width;
    if (tracking !== undefined) ctx.letterSpacing = `${(px * tracking) / 100}px`;
  };
  const fitted = fitText(ctx, layer.text, start, floor, setSize, fit, lineHeight, layer.suffix);
  ctx.textAlign = centre ? "center" : "left";
  ctx.textBaseline = "top";
  const left = textLeft(box, fit.width, width, centre, crosses);
  const { size, lines, suffixWidth } = fitted;
  // Lines that would start past the frame's bottom are dropped; the first line always draws.
  const shown = lines.slice(
    0,
    Math.max(1, Math.floor((height - box.y - size) / (size * lineHeight)) + 1),
  );
  // The suffix goes with the last line, also when that line is dropped.
  const suffix = shown.length === lines.length ? layer.suffix : undefined;
  const whole = suffix ? shown.slice(0, -1) : shown;
  const outline = layer.outline;
  const setStroke = (px: number) => {
    if (outline) ctx.lineWidth = (2 * outline.widthPermille * px) / 1000;
  };
  const drawLines = (method: "strokeText" | "fillText") => {
    whole.forEach((line, i) => ctx[method](line, left, box.y + i * size * lineHeight));
    if (!suffix) return;
    const value = shown.at(-1)!;
    const valueWidth = ctx.measureText(value).width;
    const x = centre ? left - (valueWidth + suffixWidth) / 2 : left;
    const y = box.y + whole.length * size * lineHeight;
    const baseline = y + baselineBelowTop(ctx);
    ctx.textAlign = "left";
    ctx[method](value, x, y);
    const suffixSize = (size * suffix.sizePermille) / 1000;
    setSize(suffixSize);
    setStroke(suffixSize);
    ctx.textBaseline = "alphabetic";
    ctx[method](suffix.text, x + valueWidth, baseline);
    setSize(size);
    ctx.textAlign = centre ? "center" : "left";
    ctx.textBaseline = "top";
  };
  if (outline) {
    // Half the stroke hides under the fill, as with caption outlines.
    ctx.strokeStyle = captionColour(outline.color, palette);
    setStroke(size);
    ctx.lineJoin = "round";
    drawLines("strokeText");
  }
  drawLines("fillText");
}
