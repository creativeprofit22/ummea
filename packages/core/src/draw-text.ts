// Text graphics layers: wrapping, shrink-to-fit and drawing.
import { captionColour } from "./caption-style";
import { shadowReach } from "./draw-shadow";
import type { Box, BoxLayer } from "./draw-shape";
import type { Canvas2D, ShadowGroup, TexturePaint } from "./draw-types";
import { drawMovingText, lettersAtRest } from "./letter-motion";
import type { ReadonlyStylePreset } from "./style-preset";
import type { GraphicsLayer } from "./timeline";
import { COUNT_PLACEHOLDER, countText, type TextCount } from "./text-count";
import { parseColour } from "./texture";
import { drawTextOnPath } from "./text-on-path";
import { fitSize, typeSize } from "./type-scale";

const LINE_HEIGHT = 1.2;
type Palette = ReadonlyStylePreset["colour"]["palette"];
type TypeStyle = ReadonlyStylePreset["type"];
type LayoutStyle = ReadonlyStylePreset["layout"];
type TextLayer = Extract<GraphicsLayer, { kind: "text" }>;

type DrawMethod = "strokeText" | "fillText";
// Measures and draws one line in the current font; draw starts at the left edge x.
type LinePen = {
  measure: (line: string) => number;
  draw: (method: DrawMethod, line: string, x: number, y: number) => void;
};

// Stands in for the number while wrapping: one unbreakable character that text never holds.
const SLOT = "\uffff";
const DIGITS = [..."0123456789"];
const isDigit = (char: string) => char >= "0" && char <= "9";

// Lines whose number sits right-aligned in a slot as wide as the wider end of the count, each digit
// in a cell as wide as the widest digit, so no value moves anything else.
function countPen(ctx: Canvas2D, count: TextCount, permille: number): LinePen {
  const value = countText(count, permille);
  const ends = [countText(count, 0), countText(count, 1000)];
  const widthOf = (text: string) => ctx.measureText(text).width;
  const numberWidth = (text: string, cell: number) =>
    [...text].reduce((sum, char) => sum + (isDigit(char) ? cell : widthOf(char)), 0);
  const sizes = new Map<string, { cell: number; slot: number }>();
  const sizesNow = () => {
    let now = sizes.get(ctx.font);
    if (now) return now;
    const cell = Math.max(...DIGITS.map(widthOf));
    now = { cell, slot: Math.max(...ends.map((end) => numberWidth(end, cell))) };
    sizes.set(ctx.font, now);
    return now;
  };
  const drawNumber = (method: DrawMethod, right: number, y: number, cell: number) => {
    let x = right - numberWidth(value, cell);
    for (const char of value) {
      const own = widthOf(char);
      const room = isDigit(char) ? cell : own;
      ctx[method](char, x + (room - own) / 2, y);
      x += room;
    }
  };
  return {
    measure: (line) => {
      const parts = line.split(SLOT);
      const words = parts.reduce((sum, part) => sum + (part ? widthOf(part) : 0), 0);
      return words + (parts.length - 1) * sizesNow().slot;
    },
    draw: (method, line, x, y) => {
      const { cell, slot } = sizesNow();
      line.split(SLOT).forEach((part, i) => {
        if (i > 0) {
          x += slot;
          drawNumber(method, x, y, cell);
        }
        if (!part) return;
        ctx[method](part, x, y);
        x += widthOf(part);
      });
    },
  };
}

const plainPen = (ctx: Canvas2D): LinePen => ({
  measure: (line) => ctx.measureText(line).width,
  draw: (method, line, x, y) => ctx[method](line, x, y),
});

// breakWords splits a word wider than maxWidth by character, so no line exceeds it.
// endWidth is kept free after the last word, for a suffix.
function wrap(
  measure: LinePen["measure"],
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
      if (line && measure(next) > room) {
        lines.push(line);
        line = word;
      } else line = next;
      if (breakWords && measure(line) > room) {
        let part = "";
        const chars = [...line];
        chars.forEach((char, c) => {
          const charRoom = c === chars.length - 1 ? room : maxWidth;
          if (part && measure(part + char) > charRoom) {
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

interface FitInput {
  text: string;
  start: number;
  floor: number;
  box: { width: number; height: number };
  lineHeight: number;
  suffix: TextLayer["suffix"];
}

// Shrinks step by step until the text fits, stopping at floor; at the floor long words break by
// character instead.
function fitText(
  ctx: Canvas2D,
  measure: LinePen["measure"],
  setSize: (size: number) => void,
  { text, start, floor, box, lineHeight, suffix }: FitInput,
): { size: number; lines: string[]; suffixWidth: number } {
  for (let k = 0; ; k++) {
    const size = fitSize(start, floor, k);
    let suffixWidth = 0;
    if (suffix) {
      setSize((size * suffix.sizePermille) / 1000);
      suffixWidth = ctx.measureText(suffix.text).width;
    }
    setSize(size);
    const atFloor = size <= floor;
    const lines = wrap(measure, text, box.width, atFloor, suffixWidth);
    if (atFloor) return { size, lines, suffixWidth };
    const widest = Math.max(
      ...lines.map((l, i) => measure(l) + (i === lines.length - 1 ? suffixWidth : 0)),
    );
    if (widest <= box.width && lines.length * size * lineHeight <= box.height)
      return { size, lines, suffixWidth };
  }
}

// In permille, so float rounding never tips an in-frame box over the edge.
const crossesFrame = (box: NonNullable<BoxLayer["box"]>) =>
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

// What a text layer is drawn with; count is how far the layer's count has run, 0..1000, and letters how far
// its letters have moved; travel is how far its words are along their path. fill makes the layer's fill for another canvas.
export interface TextScene {
  width: number;
  height: number;
  font: string;
  type: TypeStyle;
  layout: LayoutStyle;
  palette: Palette;
  count?: number;
  letters?: number;
  travel?: number;
  fill?: (c: Canvas2D) => unknown;
  paint?: TexturePaint | undefined;
  group?: ShadowGroup | undefined;
}

const seeThroughFill = (layer: TextLayer, { paint, palette }: TextScene): boolean =>
  layer.texture && paint
    ? !paint.opaque?.(layer.texture)
    : parseColour(layer.color, palette)[3] < 255;

// How a layer's words are set, before any shrinking.
function textStyle(layer: TextLayer, { width, height, font, type, layout }: TextScene) {
  const family = layer.role === undefined ? font : `"${type.roles[layer.role]}"`;
  const start = textStartSize(layer, type, width, height);
  // Text already below the label step keeps its size.
  const floor = Math.min(start, typeSize(-1, type, width, height));
  const lineHeight = textLineHeight(layer, type);
  const centre = (layer.align ?? layout.align) === "centre";
  const tracking = textTracking(layer, type);
  const prefix = fontPrefix(layer);
  const setSizeOn = (c: Canvas2D, px: number) => {
    c.font = `${prefix}${px}px ${family}`;
    // Setting font resets fontStretch, so it goes after.
    if (layer.width !== undefined) c.fontStretch = layer.width;
    if (tracking !== undefined) c.letterSpacing = `${(px * tracking) / 100}px`;
  };
  return { start, floor, lineHeight, centre, tracking, setSizeOn };
}

// The lines a layer in a box comes to, and where they go.
function fitLayer(ctx: Canvas2D, layer: TextLayer, box: Box, scene: TextScene) {
  const { width, height, layout, count: countPermille = 1000 } = scene;
  const { start, floor, lineHeight, centre, setSizeOn } = textStyle(layer, scene);
  const crosses = crossesFrame(layer.box!);
  const fit = fitArea(box, width, height, layout, crosses);
  const { count, suffix } = layer;
  const pen = count ? countPen(ctx, count, countPermille) : plainPen(ctx);
  const text = count ? layer.text.replaceAll(COUNT_PLACEHOLDER, SLOT) : layer.text;
  const { size, lines, suffixWidth } = fitText(ctx, pen.measure, (px) => setSizeOn(ctx, px), {
    text,
    start,
    floor,
    box: fit,
    lineHeight,
    suffix,
  });
  const left = textLeft(box, fit.width, width, centre, crosses);
  // Lines that would start past the frame's bottom are dropped; the first line always draws.
  const shown = lines.slice(
    0,
    Math.max(1, Math.floor((height - box.y - size) / (size * lineHeight)) + 1),
  );
  // The suffix goes with the last line, also when that line is dropped.
  const whole = suffix && shown.length === lines.length ? shown.slice(0, -1) : shown;
  return { pen, text, size, shown, whole, suffixWidth, left };
}

// The box round a layer's lines at rest, and the size they are set in.
export function textExtent(
  ctx: Canvas2D,
  layer: TextLayer,
  box: Box,
  scene: TextScene,
): Box & { size: number } {
  const { lineHeight, centre } = textStyle(layer, scene);
  ctx.save();
  const { pen, size, shown, whole, suffixWidth, left } = fitLayer(ctx, layer, box, scene);
  const w = Math.max(
    ...shown.map((line, i) => pen.measure(line) + (i === whole.length ? suffixWidth : 0)),
  );
  ctx.restore();
  const h = ((shown.length - 1) * lineHeight + 1) * size;
  return { x: centre ? left - w / 2 : left, y: box.y, w, h, size };
}

export function drawText(ctx: Canvas2D, layer: TextLayer, box: Box, scene: TextScene): void {
  const { width, height, palette } = scene;
  const { start, floor, lineHeight, centre, tracking, setSizeOn } = textStyle(layer, scene);
  const setSize = (px: number) => setSizeOn(ctx, px);
  const outline = layer.outline;
  const setStroke = (px: number, c = ctx) => {
    if (outline) c.lineWidth = (2 * outline.widthPermille * px) / 1000;
  };
  const solid = (ref: string) => captionColour(ref, palette).slice(0, 7);
  // How letters placed one by one are painted.
  const styleLetters = (c: Canvas2D, px: number, method: DrawMethod) => {
    setSizeOn(c, px);
    if (method === "fillText") {
      if (scene.fill) c.fillStyle = scene.fill(c);
      return;
    }
    c.strokeStyle = captionColour(outline!.color, palette);
    setStroke(px, c);
    c.lineJoin = "round";
  };
  const letterPasses = () => {
    const fill = {
      method: "fillText" as const,
      seeThrough: seeThroughFill(layer, scene),
      textured: layer.texture !== undefined,
      colour: layer.texture ? "#808080" : solid(layer.color),
    };
    if (!outline) return [fill];
    const seeThrough = parseColour(outline.color, palette)[3] < 255;
    return [{ method: "strokeText" as const, seeThrough, colour: solid(outline.color) }, fill];
  };
  const { letters: lettersPermille = 1000 } = scene;
  if (layer.onPath) {
    ctx.save();
    drawTextOnPath(
      ctx,
      {
        onPath: layer.onPath,
        travel: scene.travel ?? 0,
        // One line, its words a space apart, as in a box.
        text: layer.text.split(/\s+/).filter(Boolean).join(" "),
        suffix: layer.suffix,
        start,
        floor,
        centre,
        tracked: !!tracking,
        letters: layer.letters,
        permille: lettersPermille,
        setSize,
        measure: plainPen(ctx).measure,
        style: styleLetters,
        paint: (c, method) =>
          method === "strokeText"
            ? captionColour(outline!.color, palette)
            : (scene.fill?.(c) ?? captionColour(layer.color, palette)),
        passes: letterPasses(),
        shadow: layer.shadow && shadowReach(ctx),
        group: scene.group,
      },
      width,
      height,
    );
    ctx.restore();
    return;
  }
  const { pen, text, size, shown, whole, suffixWidth, left } = fitLayer(ctx, layer, box, scene);
  const suffix = whole.length < shown.length ? layer.suffix : undefined;
  // A counting line is drawn in pieces, so it is centred by hand.
  const byHand = centre && layer.count !== undefined;
  const align = centre && !byHand ? "center" : "left";
  ctx.textAlign = align;
  ctx.textBaseline = "top";
  if (layer.letters && !lettersAtRest(layer.letters, lettersPermille)) {
    const rows = shown.map((line, i) => {
      const lineWidth = pen.measure(line) + (i === whole.length ? suffixWidth : 0);
      return {
        text: line,
        x: centre ? left - lineWidth / 2 : left,
        y: box.y + i * size * lineHeight,
      };
    });
    const last = rows.at(-1)!;
    drawMovingText(ctx, {
      letters: layer.letters,
      permille: lettersPermille,
      text,
      rows,
      size,
      centre,
      tracked: !!tracking,
      toBaseline: baselineBelowTop(ctx),
      suffix: suffix && {
        text: suffix.text,
        x: last.x + pen.measure(last.text),
        size: (size * suffix.sizePermille) / 1000,
        width: suffixWidth,
      },
      measure: pen.measure,
      style: styleLetters,
      passes: letterPasses(),
      shadow: layer.shadow && {
        reach: shadowReach(ctx),
        colour: solid(layer.shadow.color),
      },
      group: scene.group,
    });
    return;
  }
  const drawLines = (method: DrawMethod) => {
    whole.forEach((line, i) => {
      const x = byHand ? left - pen.measure(line) / 2 : left;
      pen.draw(method, line, x, box.y + i * size * lineHeight);
    });
    if (!suffix) return;
    const value = shown.at(-1)!;
    const valueWidth = pen.measure(value);
    const x = centre ? left - (valueWidth + suffixWidth) / 2 : left;
    const y = box.y + whole.length * size * lineHeight;
    const baseline = y + baselineBelowTop(ctx);
    ctx.textAlign = "left";
    pen.draw(method, value, x, y);
    const suffixSize = (size * suffix.sizePermille) / 1000;
    setSize(suffixSize);
    setStroke(suffixSize);
    ctx.textBaseline = "alphabetic";
    ctx[method](suffix.text, x + valueWidth, baseline);
    setSize(size);
    ctx.textAlign = align;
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
