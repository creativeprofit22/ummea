// Moves the letters or words of a text layer, each in turn, on their way to the plain line.
import type { Canvas2D, ShadowGroup } from "./draw-types";
import { strokeDraw } from "./draw-shape";
import type { TextLetters } from "./graphics-layer";
import { easeBetween } from "./motion";
import { unit } from "./particles";
import { findLetter, readsFromRight, splitLine, type SplitBy } from "./text-parts";

// A wave spans about seven letters, and scattered ones travel several at a time.
const DEFAULT_STAGGER = { rise: 300, wave: 150, scatter: 120, stretch: 300 } as const;
const DEFAULT_EASING = { rise: "easeOut", scatter: "easeInOut", stretch: "easeInOut" } as const;
// How far a part goes at amount 1000, in font sizes and radians.
const RISE = 0.7;
const WAVE = 0.24;
const WAVE_TURN = 0.1;
const SCATTER = [1.6, 1.3] as const;
const SCATTER_TURN = 0.45;
// Copies of the stretched letter at amount 1000.
const COPIES = 3;
// A copy fades over the last of its way, or its edges would thicken the letter it lands on.
const COPY_FADE = 0.15;

// Where a part is, from its place in the line, in font sizes and radians.
export type PartMove = { x: number; y: number; turn: number; alpha: number };

export const lettersAtRest = ({ move }: TextLetters, permille: number): boolean =>
  move === "wave" ? permille % 1000 === 0 : permille >= 1000;

// Part `index` of `count`'s own way, 0 to 1.
const wayOf = (letters: TextLetters, permille: number, index: number, count: number) =>
  strokeDraw(permille, index, count, letters.stagger ?? DEFAULT_STAGGER[letters.move]) / 1000;

const easingOf = (letters: TextLetters) =>
  letters.easing ?? (letters.move === "wave" ? "linear" : DEFAULT_EASING[letters.move]);

export function partMove(
  letters: TextLetters,
  permille: number,
  index: number,
  count: number,
): PartMove {
  const { move, seed = 0 } = letters;
  const amount = (letters.amount ?? 1000) / 1000;
  if (move === "wave") {
    const way = wayOf(letters, permille % 1000, index, count);
    // Up and down with no speed at either end; it leans the way the crest runs.
    const lift = Math.sin(Math.PI * way) ** 2;
    const turn = -Math.sin(2 * Math.PI * way) * lift * WAVE_TURN * amount;
    return { x: 0, y: -lift * WAVE * amount, turn, alpha: 1 };
  }
  const way = wayOf(letters, Math.max(0, permille), index, count);
  const left = 1 - easeBetween(0, 1, way, easingOf(letters));
  if (move === "rise")
    return { x: 0, y: left * RISE * amount, turn: 0, alpha: Math.min(1, 1.6 * way) };
  const off = (salt: number) => (2 * unit(seed, index, salt) - 1) * left * amount;
  return {
    x: off(1) * SCATTER[0],
    y: off(2) * SCATTER[1],
    turn: off(3) * SCATTER_TURN,
    alpha: 1,
  };
}

// The gaps still open after the stretched letter, one per copy, as shares of its width.
export function stretchGaps(letters: TextLetters, permille: number): number[] {
  const { amount = 1000 } = letters;
  // A small amount still stretches by one copy.
  const copies = amount > 0 ? Math.max(1, Math.round((COPIES * amount) / 1000)) : 0;
  return Array.from({ length: copies }, (_, n) => {
    const way = wayOf(letters, Math.max(0, permille), n, copies);
    return 1 - easeBetween(0, 1, way, easingOf(letters));
  });
}

// One line as it is drawn at rest: x is its left edge, y its top.
export type Row = { text: string; x: number; y: number };
export type MovingText = {
  letters: TextLetters;
  permille: number;
  text: string;
  rows: readonly Row[];
  size: number;
  centre: boolean;
  tracked: boolean;
  // From a line's top to its baseline.
  toBaseline: number;
  // Drawn after the last row, on its baseline.
  suffix: { text: string; x: number; size: number; width: number } | undefined;
  measure: (text: string) => number;
  // Sets font, stroke and fill for one of the passes.
  style: (c: Canvas2D, size: number, method: Method) => void;
  // colour: its paint without alpha, or a stand-in for a texture.
  passes: readonly Pass[];
  // colour: without its alpha.
  shadow: { reach: number; colour: string } | undefined;
  group: ShadowGroup | undefined;
};
export type Method = "strokeText" | "fillText";
export type Pass = { method: Method; seeThrough: boolean; colour: string };

export type Part = {
  text: string;
  x: number;
  y: number;
  width: number;
  size: number;
  baseline: number;
  onBaseline: boolean;
  row: number;
  // Letters of the whole text up to its end, spaces left out.
  end: number;
  dx: number;
  dy: number;
  turn: number;
  alpha: number;
};

export const lettersIn = (text: string) => text.replace(/\s+/gu, "").length;

// The letters or words of its rows, then its suffix, in reading order and at rest.
export function partsOf(
  t: Pick<MovingText, "rows" | "size" | "tracked" | "toBaseline" | "suffix" | "measure">,
  by: SplitBy,
): Part[] {
  const parts: Part[] = [];
  const still = { dx: 0, dy: 0, turn: 0, alpha: 1 };
  let before = 0;
  t.rows.forEach(({ text, x, y }, row) => {
    const fromRight = readsFromRight(text) ? t.measure(text) : undefined;
    for (const { from, to } of splitLine(text, by, t.tracked)) {
      const own = text.slice(from, to);
      const width = t.measure(own);
      // Measured with all before it, so kerning and tracking are the whole line's.
      const through = t.measure(text.slice(0, to));
      parts.push({
        ...still,
        text: own,
        x: x + (fromRight === undefined ? through - width : fromRight - through),
        y,
        width,
        size: t.size,
        baseline: y + t.toBaseline,
        onBaseline: false,
        row,
        end: before + lettersIn(text.slice(0, to)),
      });
    }
    before += lettersIn(text);
  });
  if (t.suffix) {
    const baseline = t.rows.at(-1)!.y + t.toBaseline;
    parts.push({
      ...still,
      ...t.suffix,
      y: baseline,
      baseline,
      onBaseline: true,
      row: -1,
      end: -1,
    });
  }
  return parts;
}

export function stretched(
  t: Pick<MovingText, "letters" | "permille" | "text" | "rows" | "tracked" | "centre">,
  parts: Part[],
): Part[] {
  const found = findLetter(t.text, t.letters.letter!, t.tracked);
  const end = found && lettersIn(t.text.slice(0, found.to));
  const at = parts.findIndex((p) => p.end === end);
  const letter = parts[at];
  if (!letter) return parts;
  const fromRight = readsFromRight(t.rows[letter.row]!.text);
  const forward = fromRight ? -letter.width : letter.width;
  const gaps = stretchGaps(t.letters, t.permille);
  const pushed = gaps.reduce((sum, gap) => sum + gap * forward, 0);
  // The line keeps its middle, or its left edge.
  const start = t.centre ? -pushed / 2 : fromRight ? -pushed : 0;
  const lastRow = letter.row === t.rows.length - 1;
  const out: Part[] = [];
  parts.forEach((part, n) => {
    if (part.row !== letter.row && !(lastRow && part.onBaseline)) return out.push(part);
    out.push({ ...part, dx: start + (n > at ? pushed : 0) });
    if (n !== at) return;
    let dx = start;
    for (const gap of gaps) {
      dx += gap * forward;
      const alpha = Math.min(1, Math.max(0, gap / COPY_FADE));
      if (alpha > 0) out.push({ ...part, dx, alpha });
    }
  });
  return out;
}

function movedParts(t: MovingText): Part[] {
  const parts = partsOf(t, t.letters.move === "stretch" ? "letter" : (t.letters.by ?? "letter"));
  if (t.letters.move === "stretch") return stretched(t, parts);
  return parts.map((part, n) => {
    const { x, y, turn, alpha } = partMove(t.letters, t.permille, n, parts.length);
    return { ...part, dx: x * t.size, dy: y * t.size, turn, alpha };
  });
}

// The canvas puts upright text of up to this many pixels on whole pixels vertically, and sharpens its
// edges to fit. The least turn (radians) stops both.
export const SNAPS_TO = 256;
export const LEAST_TURN = 1e-3;

type Snap = (part: Part) => { dy: number; turn: number };
// How a part is placed so that it moves smoothly and still lands where the plain line's snapped text is.
function snapFor(c: Canvas2D): Snap {
  const m = c.getTransform?.();
  const upright = m && Math.abs(m.b) + Math.abs(m.c) < 1e-4 * Math.abs(m.d);
  return (part) => {
    const { dy, turn, size, width, baseline } = part;
    if (!upright || size * Math.max(Math.abs(m.a), Math.abs(m.d)) > SNAPS_TO) return { dy, turn };
    // Within half a pixel of rest it is the plain line's own letter.
    const [down, across] = [Math.abs(dy * m.d), Math.abs((turn * width * m.a) / 2)];
    if (down <= 0.5 && across <= 0.5) return { dy: 0, turn: 0 };
    const at = m.d * baseline + m.f;
    const least = Math.abs(turn) < LEAST_TURN ? LEAST_TURN : turn;
    return { dy: dy + (Math.round(at) - at) / m.d, turn: least };
  };
}

// The middle of a part's letters, which it turns about.
const middleOf = (p: Part) => [p.x + p.width / 2, p.baseline - 0.35 * p.size] as const;

function boundsOf(parts: readonly Part[]) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const [x, y] = middleOf(part);
    const wide = part.width / 2 + part.size;
    const tall = part.turn ? wide + part.size : 2 * part.size;
    x0 = Math.min(x0, x + part.dx - wide);
    x1 = Math.max(x1, x + part.dx + wide);
    y0 = Math.min(y0, y + part.dy - tall);
    y1 = Math.max(y1, y + part.dy + tall);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// How much of what lies under a see-through part it takes the place of, 0 to 1. At rest none, as the plain
// line's own letters add up where they touch.
function clearedUnder(parts: readonly Part[]): number {
  const ways = parts.map((p) => (Math.hypot(p.dx, p.dy) / p.size + Math.abs(p.turn)) * 8);
  return Math.min(1, Math.max(...ways));
}

function drawParts(
  c: Canvas2D,
  t: MovingText,
  parts: readonly Part[],
  { method, colour }: Pass,
  { opacity = 1, clear = 0, flat }: { opacity?: number; clear?: number; flat?: string } = {},
): void {
  const snap = snapFor(c);
  const style = method === "fillText" ? "fillStyle" : "strokeStyle";
  let size: number | undefined;
  c.save();
  c.textAlign = "left";
  for (const part of parts) {
    if (part.alpha <= 0) continue;
    if (part.size !== size) {
      t.style(c, (size = part.size), method);
      if (flat) c[style] = flat;
    }
    c.save();
    c.textBaseline = part.onBaseline ? "alphabetic" : "top";
    const { dy, turn } = snap(part);
    // Its fill moves along, so a letter keeps its own share of the line's gradient.
    if (part.dx || dy) c.translate(part.dx, dy);
    if (turn) {
      const [x, y] = middleOf(part);
      c.translate(x, y);
      c.rotate(turn);
      c.translate(-x, -y);
    }
    if (clear > 0) {
      c.save();
      c.globalAlpha = clear * part.alpha;
      c.globalCompositeOperation = "destination-out";
      // In the part's own colour, as text edges come out thicker or thinner by it.
      c[style] = flat ?? colour;
      c[method](part.text, part.x, part.y);
      c.restore();
    }
    if (part.alpha < 1 || opacity < 1) c.globalAlpha *= part.alpha * opacity;
    c[method](part.text, part.x, part.y);
    c.restore();
  }
  c.restore();
}

// Lines are drawn one by one, as at rest, until letters go far enough to meet another line's.
function setsOf(t: MovingText, parts: readonly Part[]): Part[][] {
  if (parts.some((p) => Math.abs(p.dy) > 0.25 * t.size)) return [[...parts]];
  const rows = new Map<number, Part[]>();
  for (const part of parts) rows.set(part.row, [...(rows.get(part.row) ?? []), part]);
  return [...rows.values()];
}

// The shadow alone, by drawing the parts left of the canvas. They take its colour, as the plain line's
// shadow does: text edges come out thicker or thinner by the colour they are drawn in.
function castShadow(
  ctx: Canvas2D,
  group: ShadowGroup,
  parts: readonly Part[],
  reach: number,
  paint: (c: Canvas2D) => void,
): boolean {
  const m = ctx.getTransform?.();
  if (!m || !ctx.setTransform) return false;
  const { x, y, width, height } = boundsOf(parts);
  const right = m.e + Math.max(m.a * x, m.a * (x + width)) + Math.max(m.c * y, m.c * (y + height));
  const away = Math.ceil(Math.max(0, right)) + 2;
  const scale = Math.min(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
  const pad = reach / Math.max(scale, 1e-6);
  ctx.save();
  // Without a clip the canvas blurs all of itself, however small the line.
  ctx.beginPath();
  ctx.rect(x - pad, y - pad, width + 2 * pad, height + 2 * pad);
  ctx.clip();
  ctx.setTransform(m.a, m.b, m.c, m.d, m.e - away, m.f);
  ctx.shadowOffsetX += away;
  group(ctx, { x, y, width, height }, reach + away, paint);
  ctx.restore();
  return true;
}

export function drawMovingText(ctx: Canvas2D, t: MovingText): void {
  const parts = movedParts(t);
  if (parts.length === 0 || ctx.globalAlpha === 0) return;
  for (const pass of t.passes) {
    const { seeThrough } = pass;
    // Shadows and see-through paint would show where letters overlap, so those lines are one picture.
    const opacity = ctx.globalAlpha;
    const clears = seeThrough || opacity < 1;
    if (!clears && !t.shadow) {
      drawParts(ctx, t, parts, pass);
      continue;
    }
    if (!t.group) throw new Error("Moving letters need a shadow group");
    ctx.save();
    ctx.globalAlpha = 1;
    for (const set of setsOf(t, parts)) {
      const how = { opacity, clear: clears ? clearedUnder(set) : 0 };
      const { reach = 0, colour } = t.shadow ?? {};
      ctx.save();
      const apart =
        colour !== undefined &&
        !seeThrough &&
        castShadow(ctx, t.group, set, reach, (c) =>
          drawParts(c, t, set, pass, { ...how, flat: colour }),
        );
      if (apart) ctx.shadowColor = "#00000000";
      t.group(ctx, boundsOf(set), apart ? 0 : reach, (c) => drawParts(c, t, set, pass, how));
      ctx.restore();
    }
    ctx.restore();
  }
}
