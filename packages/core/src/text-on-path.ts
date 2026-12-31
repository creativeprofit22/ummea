// Sets a line of text along a path, letter by letter: each stands on it at its own width and kerning.
import { layerBounds, pathReach, type PathTextLayer } from "./draw-shape";
import type { Canvas2D, ShadowGroup } from "./draw-types";
import type { TextLetters, TextOnPath } from "./graphics-layer";
import {
  LEAST_TURN,
  lettersAtRest,
  lettersIn,
  type Method,
  type Part,
  partMove,
  partsOf,
  type Pass,
  SNAPS_TO,
  stretched,
} from "./letter-motion";
import { type PathRun, pathRun } from "./path-travel";
import type { Pt } from "./shape-morph";
import { splitLine } from "./text-parts";
import { fitSize, type TypeScale } from "./type-scale";

export type BentText = {
  onPath: TextOnPath;
  // The item's textPathPermille.
  travel: number;
  text: string;
  suffix: { text: string; sizePermille: number } | undefined;
  // The size it starts at and the least it shrinks to.
  start: number;
  floor: number;
  centre: boolean;
  tracked: boolean;
  letters: TextLetters | undefined;
  permille: number;
  // For the canvas it is measured on.
  setSize: (size: number) => void;
  measure: (text: string) => number;
  // Sets font, stroke and fill for one of the passes.
  style: (c: Canvas2D, size: number, method: Method) => void;
  // What a pass is painted with.
  paint: (c: Canvas2D, method: Method) => unknown;
  passes: readonly (Pass & { textured?: boolean })[];
  // How far its shadow reaches, if it casts one.
  shadow: number | undefined;
  group: ShadowGroup | undefined;
};

// Where letters come closest, in shares of a capital's height: just above their feet on the outside of a
// bend, and where small letters end on the inside. Judged by eye in three fonts: at mid-height thick
// letters run together, and at a capital's top small ones gape.
const FEET = 0.15;
const TOPS = 0.65;
// size: fitted. baseline: how far below the path the letters' baseline is, and middle their middle.
type Fitted = { size: number; baseline: number; middle: number; run: PathRun; unit: number };

// Shrinks until the text is no longer than the path, measured where its letters come closest.
function fitText(ctx: Canvas2D, t: BentText, width: number, height: number): Fitted {
  const gap = ((t.onPath.gapPermille ?? 0) * height) / 1000;
  for (let k = 0; ; k++) {
    const size = fitSize(t.start, t.floor, k);
    let unit = 0;
    if (t.suffix) {
      t.setSize((size * t.suffix.sizePermille) / 1000);
      unit = t.measure(t.suffix.text);
    }
    t.setSize(size);
    const cap = ctx.measureText("H").actualBoundingBoxAscent;
    const baseline = t.onPath.side === "under" ? gap + cap : -gap;
    const middle = baseline - cap / 2;
    const run = pathRun(t.onPath, [FEET * cap - baseline, TOPS * cap - baseline], width, height);
    if (size <= t.floor || t.measure(t.text) + unit <= run.length)
      return { size, baseline, middle, run, unit };
  }
}

const spanOf = (parts: readonly Part[]) => ({
  from: Math.min(...parts.map((p) => p.x)),
  to: Math.max(...parts.map((p) => p.x + p.width)),
});

// The letters at rest along a straight line. On a closed path those that would start a second lap go.
function lettersOf(t: BentText, { size, run, unit }: Fitted): Part[] {
  const line = { size, tracked: t.tracked, toBaseline: 0, suffix: undefined, measure: t.measure };
  const parts = partsOf({ ...line, rows: [{ text: t.text, x: 0, y: 0 }] }, "letter");
  if (t.suffix && unit > 0) {
    const small = (size * t.suffix.sizePermille) / 1000;
    const x = t.measure(t.text);
    t.setSize(small);
    const own = partsOf(
      { ...line, size: small, rows: [{ text: t.suffix.text, x, y: 0 }] },
      "letter",
    );
    parts.push(...own.map((p) => ({ ...p, onBaseline: true, row: -1, end: -1 })));
    t.setSize(size);
  }
  if (!run.closed) return parts;
  const over = parts.findIndex((_, n) => {
    const { from, to } = spanOf(parts.slice(0, n + 1));
    return to - from > run.length;
  });
  return over < 0 ? parts : parts.slice(0, over);
}

// What moves as one: each letter, or each word with the suffix as the last.
function unitsOf(t: BentText, parts: readonly Part[]): Part[][] {
  if (t.letters?.by !== "word") return parts.map((part) => [part]);
  const ends = splitLine(t.text, "word", t.tracked).map(({ to }) => lettersIn(t.text.slice(0, to)));
  const words = [...ends, -1].map((end, n) =>
    parts.filter((p) => (end < 0 ? p.end < 0 : p.end <= end && p.end > (ends[n - 1] ?? 0))),
  );
  return words.filter((word) => word.length > 0);
}

// Where a letter stands: the place on the path below its middle, its heading, and how its unit has moved:
// turned about a point, then shifted.
type Placed = {
  part: Part;
  x: number;
  y: number;
  radians: number;
  alpha: number;
  move: { about: Pt; dx: number; dy: number; turn: number } | undefined;
};

function placeLetters(t: BentText, fitted: Fitted): Placed[] {
  const { size, middle, run } = fitted;
  const rest = lettersOf(t, fitted);
  if (rest.length === 0) return [];
  const { from, to } = spanOf(rest);
  const { centre, letters, permille } = t;
  const middles = centre && !run.closed ? 500 : 0;
  const anchor = run.from(middles + (t.onPath.startPermille ?? 0) + t.travel);
  const start = anchor - (centre ? (from + to) / 2 : from);
  const moves = letters && !lettersAtRest(letters, permille) ? letters : undefined;
  const pulls = moves?.move === "stretch";
  const rows = [{ text: t.text, x: 0, y: 0 }];
  const parts = pulls ? stretched({ ...t, letters: moves!, rows }, rest) : rest;
  const units = moves && !pulls ? unitsOf(t, parts) : parts.map((part) => [part]);
  return units.flatMap((unit, n) => {
    let move: Placed["move"];
    let alpha = 1;
    if (moves && !pulls) {
      const own = partMove(moves, permille, n, units.length);
      const span = spanOf(unit);
      const at = run.at(start + (span.from + span.to) / 2);
      const [cos, sin] = [Math.cos(at.radians), Math.sin(at.radians)];
      const [x, y] = [own.x * size, own.y * size];
      const about: Pt = [at.x - middle * sin, at.y + middle * cos];
      move = { about, dx: x * cos - y * sin, dy: x * sin + y * cos, turn: own.turn };
      ({ alpha } = own);
    }
    return unit.map((part) => ({
      part,
      ...run.at(start + part.x + part.width / 2 + part.dx),
      alpha: alpha * part.alpha,
      move,
    }));
  });
}

// Room for every letter, whichever way it faces.
function boundsOf(letters: readonly Placed[], baseline: number) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { part, move, ...at } of letters) {
    let { x, y } = at;
    if (move) {
      const [ax, ay] = move.about;
      const [cos, sin] = [Math.cos(move.turn), Math.sin(move.turn)];
      [x, y] = [
        ax + move.dx + (x - ax) * cos - (y - ay) * sin,
        ay + move.dy + (x - ax) * sin + (y - ay) * cos,
      ];
    }
    const reach = part.width / 2 + Math.abs(baseline) + 1.5 * part.size;
    [x0, y0] = [Math.min(x0, x - reach), Math.min(y0, y - reach)];
    [x1, y1] = [Math.max(x1, x + reach), Math.max(y1, y + reach)];
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// What to add to a letter's turn so that the canvas, which snaps level text to whole pixels, places it as
// smoothly as its turned neighbours.
function unsnapper(c: Canvas2D): (radians: number, size: number) => number {
  const m = c.getTransform?.();
  const [turned, scale] = m ? [Math.atan2(m.b, m.a), Math.hypot(m.a, m.b)] : [0, 1];
  const quarter = Math.PI / 2;
  return (radians, size) => {
    if (size * scale > SNAPS_TO) return 0;
    const all = turned + radians;
    const off = all - quarter * Math.round(all / quarter);
    if (Math.abs(off) >= LEAST_TURN) return 0;
    return (off < 0 ? -LEAST_TURN : LEAST_TURN) - off;
  };
}

function drawLetters(
  c: Canvas2D,
  t: BentText,
  letters: readonly Placed[],
  baseline: number,
  method: Method,
  flat?: string,
): void {
  const unsnap = unsnapper(c);
  let size: number | undefined;
  c.save();
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  for (const { part, x, y, radians, alpha, move } of letters) {
    if (alpha <= 0) continue;
    if (part.size !== size) {
      t.style(c, (size = part.size), method);
      if (flat) c[method === "fillText" ? "fillStyle" : "strokeStyle"] = flat;
    }
    c.save();
    if (move) {
      const [ax, ay] = move.about;
      c.translate(ax + move.dx, ay + move.dy);
      c.rotate(move.turn);
      c.translate(-ax, -ay);
    }
    c.translate(x, y);
    c.rotate(radians + unsnap(radians + (move?.turn ?? 0), part.size));
    if (alpha < 1) c.globalAlpha *= alpha;
    c[method](part.text, -part.width / 2, baseline);
    c.restore();
  }
  c.restore();
}

export function drawTextOnPath(ctx: Canvas2D, t: BentText, width: number, height: number): void {
  if (ctx.globalAlpha === 0) return;
  ctx.textBaseline = "alphabetic";
  const fitted = fitText(ctx, t, width, height);
  const letters = placeLetters(t, fitted);
  if (letters.length === 0) return;
  const { baseline } = fitted;
  const faded = ctx.globalAlpha < 1;
  for (const { method, seeThrough, textured, colour } of t.passes) {
    if (!seeThrough && !textured && !faded && t.shadow === undefined) {
      drawLetters(ctx, t, letters, baseline, method);
      continue;
    }
    // Turned letters would each turn the fill with them, and overlap darker: they are one picture, filled
    // once. In the paint's own colour first, as text edges come out thicker or thinner by it.
    if (!t.group) throw new Error("Text along a path needs a shadow group for this fill");
    const bounds = boundsOf(letters, baseline);
    t.group(ctx, bounds, t.shadow ?? 0, (c) => {
      drawLetters(c, t, letters, baseline, method, colour);
      if (!seeThrough && !textured) return;
      c.save();
      c.globalCompositeOperation = "source-in";
      c.fillStyle = t.paint(c, method);
      c.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
      c.restore();
    });
  }
}

// Points evenly along the path a text layer follows, as its item is `travel` (textPathPermille) through:
// on the path itself, or at the far edge of its letters, sized on `type`.
export function wordPathPoints(
  layer: PathTextLayer,
  travel: number,
  edge: "path" | "letters",
  count: number,
  width: number,
  height: number,
  type?: TypeScale,
): Pt[] {
  const side = layer.onPath.side === "under" ? -1 : 1;
  const offset = edge === "path" ? 0 : side * pathReach(layer, width, height, type);
  const run = pathRun(layer.onPath, [offset, offset], width, height);
  const b = layerBounds(layer, width, height);
  const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
  const turn = ((layer.rotationMilliDegrees ?? 0) / 1000 / 180) * Math.PI;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return Array.from({ length: count + 1 }, (_, n): Pt => {
    const at = run.at(run.from((1000 * n) / count + travel));
    const dx = at.x + offset * Math.sin(at.radians) - cx;
    const dy = at.y - offset * Math.cos(at.radians) - cy;
    return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
  });
}
