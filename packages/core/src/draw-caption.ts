// Caption items: layout in the caption band and word-by-word drawing.
import {
  captionDisplay,
  captionDisplayText,
  captionColour,
  captionWordStates,
  type CaptionLook,
  type CaptionWordState,
} from "./caption-style";
import type { Canvas2D } from "./draw-types";
import { DEFAULT_STYLE_PRESET, type ReadonlyStylePreset } from "./style-preset";
import type { CaptionItem } from "./timeline";
import { typeSize } from "./type-scale";

type Palette = ReadonlyStylePreset["colour"]["palette"];
type TypeStyle = ReadonlyStylePreset["type"];
type LayoutStyle = ReadonlyStylePreset["layout"];

const CAPTION_LINE_HEIGHT = 1.15;
const LETTER_HEIGHT = 0.7;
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

// Where the caption's words are at least, in pixels, for letters `letterWidth` font sizes wide: long
// lines count as unwrapped, so the drawn block can only be taller.
export function captionWordsBox(
  item: CaptionItem,
  width: number,
  height: number,
  { captionLook, type, layout }: Pick<ReadonlyStylePreset, "captionLook" | "type" | "layout">,
  letterWidth: number,
): { x: number; y: number; width: number; height: number } {
  const look = captionLookFor(item, captionLook);
  const size = typeSize(look.step, type, width, height);
  const lines = captionDisplayText(item).split("\n");
  const letters = Math.max(...lines.map((line) => line.length));
  const perLetter = Math.max(0.1, letterWidth + look.trackingPercent / 100) * size;
  const boxWidth = Math.min(layout.maxTextWidth * width, letters * perLetter);
  const block = lines.length * size * CAPTION_LINE_HEIGHT;
  // Letters fill only the middle of their line.
  const gap = ((CAPTION_LINE_HEIGHT - LETTER_HEIGHT) / 2) * size;
  return {
    x: (width - boxWidth) / 2,
    y: bandTop(look, layout, height, block) + gap,
    width: boxWidth,
    height: block - 2 * gap,
  };
}

// What a caption is drawn with.
interface CaptionScene {
  width: number;
  height: number;
  frame: number | undefined;
  captionLook: Readonly<CaptionLook>;
  type: TypeStyle;
  layout: LayoutStyle;
  palette: Palette;
}

type Placed = { text: string; lift: boolean; width: number; x: number; y: number };

// Lays the whole caption out up front (lift words at their lifted width), so centring never shifts
// as words are spoken. The item's own line breaks win when they match the words; else greedy wrap.
function layoutCaption(
  ctx: Canvas2D,
  item: CaptionItem,
  look: CaptionLook,
  { type, layout, width, height }: CaptionScene,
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

export function drawCaption(ctx: Canvas2D, item: CaptionItem, scene: CaptionScene): void {
  const { frame, palette } = scene;
  const look = captionLookFor(item, scene.captionLook);
  const { size, lines, placed } = layoutCaption(ctx, item, look, scene);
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
