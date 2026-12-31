// Finds an icon by name and turns its drawing into ordinary shape layers. Reads only what the
// bundled sets use (scripts/vendor-icons.ts); anything else throws, so a new set can't lose parts.
import type { ShapeLayer } from "./draw-shape";
import type { Point } from "./trace";

export interface IconSet {
  /** Side of the square grid the icons are drawn on. */
  readonly size: number;
  readonly icons: Readonly<Record<string, string>>;
  /** Other name to icon name. */
  readonly aliases: Readonly<Record<string, string>>;
  /** Icon name to extra search words, most telling first. */
  readonly words: Readonly<Record<string, string>>;
}

export type Outline = { points: Point[]; closed: boolean };

// Farthest a flat piece may lie from the true curve, as a share of the grid: under a tenth of a
// pixel with the icon 1080 px tall.
export const CURVE_TOLERANCE = 1 / 12_000;
const TURN = 2 * Math.PI;
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/iy;
export const CLEAR = "#00000000";

function numbersIn(text: string, isArc: boolean): number[] {
  const found: number[] = [];
  for (let at = 0; at < text.length;) {
    if (/[\s,]/.test(text[at]!)) {
      at++;
      continue;
    }
    // An arc's two flags are single digits that may touch what follows: "a2 2 0 01.5 3".
    const flag = isArc && (found.length % 7 === 3 || found.length % 7 === 4);
    NUMBER.lastIndex = at;
    const token = flag ? text[at]!.match(/[01]/)?.[0] : NUMBER.exec(text)?.[0];
    if (!token) throw new Error(`Bad number in icon path: ${text.slice(at, at + 20)}`);
    found.push(Number(token));
    at += token.length;
  }
  return found;
}

function cubicPoints(p0: Point, p1: Point, p2: Point, p3: Point, tolerance: number): Point[] {
  const bend = Math.max(
    Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]),
    Math.hypot(p1[0] - 2 * p2[0] + p3[0], p1[1] - 2 * p2[1] + p3[1]),
  );
  const steps = Math.max(1, Math.ceil(Math.sqrt((0.75 * bend) / tolerance)));
  return Array.from({ length: steps }, (_, i): Point => {
    if (i === steps - 1) return p3;
    const t = (i + 1) / steps;
    const u = 1 - t;
    const at = (k: 0 | 1) =>
      u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k];
    return [at(0), at(1)];
  });
}

// SVG's end-point arc, turned into its centre and angles (SVG 2, appendix B.2.4).
function arcPoints(from: Point, args: number[], to: Point, tolerance: number): Point[] {
  let [rx, ry] = [Math.abs(args[0]!), Math.abs(args[1]!)];
  const [large, sweep] = [args[3] === 1, args[4] === 1];
  if (rx === 0 || ry === 0) return [to];
  if (from[0] === to[0] && from[1] === to[1]) return [];
  const tilt = (args[2]! * Math.PI) / 180;
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
  const [dx, dy] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2];
  const [x, y] = [cos * dx + sin * dy, cos * dy - sin * dx];
  const short = Math.hypot(x / rx, y / ry);
  if (short > 1) [rx, ry] = [rx * short, ry * short];
  const reach = (x / rx) ** 2 + (y / ry) ** 2;
  const k = Math.sqrt(Math.max(0, 1 / reach - 1)) * (large === sweep ? -1 : 1);
  const [cx, cy] = [(k * rx * y) / ry, (-k * ry * x) / rx];
  const start = Math.atan2((y - cy) / ry, (x - cx) / rx);
  let angle = Math.atan2((-y - cy) / ry, (-x - cx) / rx) - start;
  if (sweep && angle < 0) angle += TURN;
  if (!sweep && angle > 0) angle -= TURN;
  const step = 2 * Math.acos(Math.max(0, 1 - tolerance / Math.max(rx, ry)));
  const steps = Math.max(1, Math.ceil(Math.abs(angle) / step));
  const [mx, my] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  return Array.from({ length: steps }, (_, i): Point => {
    if (i === steps - 1) return to;
    const a = start + (angle * (i + 1)) / steps;
    const [u, v] = [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
    return [mx + cos * u - sin * v, my + sin * u + cos * v];
  });
}

const ARGUMENTS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };

/** An SVG path's outlines, curves split into pieces no farther than `tolerance` from the curve. */
export function pathOutlines(d: string, tolerance: number): Outline[] {
  const outlines: Outline[] = [];
  let open: Outline | undefined;
  let at: Point = [0, 0];
  let start: Point = [0, 0];
  // The last curve's control point, which S and T mirror.
  let control: { of: "cubic" | "quadratic"; point: Point } | undefined;
  const begin = () => {
    start = at;
    open = { points: [at], closed: false };
    outlines.push(open);
    return open;
  };

  const draw = (letter: string, given: number[], relative: boolean) => {
    const line = open ?? begin();
    const from = at;
    const [ox, oy] = relative ? from : [0, 0];
    const point = (i: number): Point => [given[i]! + ox, given[i + 1]! + oy];
    const mirrored = (of: "cubic" | "quadratic"): Point =>
      control?.of === of ? [2 * from[0] - control.point[0], 2 * from[1] - control.point[1]] : from;
    const last = control;
    control = undefined;
    if (letter === "H") at = [given[0]! + ox, from[1]];
    else if (letter === "V") at = [from[0], given[0]! + oy];
    else at = point(given.length - 2);
    if (letter === "A") line.points.push(...arcPoints(from, given, at, tolerance));
    else if (letter === "C" || letter === "S") {
      control = last;
      const first = letter === "C" ? point(0) : mirrored("cubic");
      const second = point(letter === "C" ? 2 : 0);
      line.points.push(...cubicPoints(from, first, second, at, tolerance));
      control = { of: "cubic", point: second };
    } else if (letter === "Q" || letter === "T") {
      control = last;
      const q = letter === "Q" ? point(0) : mirrored("quadratic");
      const toward = (p: Point): Point => [
        p[0] + (2 / 3) * (q[0] - p[0]),
        p[1] + (2 / 3) * (q[1] - p[1]),
      ];
      line.points.push(...cubicPoints(from, toward(from), toward(at), at, tolerance));
      control = { of: "quadratic", point: q };
    } else line.points.push(at);
  };

  // e is part of a number, never a command.
  for (const [, command, rest] of d.matchAll(/([a-df-z])([^a-df-z]*)/gi)) {
    const letter = command!.toUpperCase();
    const relative = command !== letter;
    if (letter === "Z") {
      if (open) open.closed = true;
      open = undefined;
      control = undefined;
      at = start;
      continue;
    }
    const size = ARGUMENTS[letter];
    if (!size) throw new Error(`Icon path command ${command} is not supported`);
    const given = numbersIn(rest!, letter === "A");
    if (given.length === 0 || given.length % size !== 0)
      throw new Error(`Icon path command ${command} has ${given.length} numbers`);
    for (let i = 0; i < given.length; i += size) {
      const part = given.slice(i, i + size);
      if (letter === "M" && i === 0) {
        at = relative ? [at[0] + part[0]!, at[1] + part[1]!] : [part[0]!, part[1]!];
        control = undefined;
        begin();
      } else draw(letter === "M" ? "L" : letter, part, relative);
    }
  }
  return outlines;
}

const same = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

export function withoutRepeats({ points, closed }: Outline): Point[] {
  const kept = points.filter((p, i) => i === 0 || !same(p, points[i - 1]!));
  while (closed && kept.length > 1 && same(kept[0]!, kept.at(-1)!)) kept.pop();
  return kept;
}

const signedArea = (loop: Point[]) =>
  loop.reduce((sum, a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0) / 2;

function contains(loop: Point[], [x, y]: Point): boolean {
  let within = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [a, b] = [loop[i]!, loop[j]!];
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
      within = !within;
  }
  return within;
}

type Box = [left: number, top: number, right: number, bottom: number];
function boxOf(loop: Point[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of loop) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

const meet = (a: Box, b: Box) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

// Most points decide, as loops may touch at one. The outer loop's box spares most of the looking.
const isInside = (inner: Point[], outer: Point[], [left, top, right, bottom]: Box) => {
  const near = inner.filter(([x, y]) => x >= left && x <= right && y >= top && y <= bottom);
  if (near.length * 2 <= inner.length) return false;
  return near.filter((p) => contains(outer, p)).length * 2 > inner.length;
};

// Joins a hole to its outline by a cut of no width, so one polygon keeps a see-through hole.
function joined(outline: Point[], hole: Point[]): Point[] {
  let best = { gap: Infinity, i: 0, j: 0 };
  outline.forEach((a, i) =>
    hole.forEach((b, j) => {
      const gap = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
      if (gap < best.gap) best = { gap, i, j };
    }),
  );
  const { i, j } = best;
  return [
    ...outline.slice(0, i + 1),
    ...hole.slice(j),
    ...hole.slice(0, j + 1),
    ...outline.slice(i),
  ];
}

type FillRule = "nonzero" | "evenodd";
export type NestedArea = { outline: Point[]; holes: Point[][] };

/** Solid areas of nested outlines under SVG's fill rule, in their order, each with its holes. */
export function nestedAreas(outlines: Outline[], rule: FillRule = "nonzero"): NestedArea[] {
  const loops = outlines
    .map((o) => withoutRepeats({ ...o, closed: true }))
    .filter((points) => points.length > 2)
    .map((points) => ({ points, area: signedArea(points), box: boxOf(points) }));
  const nested = loops.map((loop) => {
    const around = loops.filter(
      (o) =>
        Math.abs(o.area) > Math.abs(loop.area) &&
        meet(loop.box, o.box) &&
        isInside(loop.points, o.points, o.box),
    );
    if (rule === "evenodd") {
      const outside = around.length % 2;
      return { ...loop, around, outside, within: 1 - outside };
    }
    const outside = around.reduce((sum, o) => sum + Math.sign(o.area), 0);
    return { ...loop, around, outside, within: outside + Math.sign(loop.area) };
  });
  const solids = nested.filter((l) => l.outside === 0 && l.within !== 0);
  const holes = nested.filter((l) => l.outside !== 0 && l.within === 0);
  const holesOf = new Map(solids.map((s) => [s.points, [] as typeof holes]));
  for (const hole of holes) {
    // Its own solid is the smallest one around it.
    const owners = hole.around.filter((a) => holesOf.has(a.points));
    const own = Math.min(...owners.map((o) => Math.abs(o.area)));
    for (const o of owners) if (Math.abs(o.area) === own) holesOf.get(o.points)!.push(hole);
  }
  return solids.map((solid) => ({
    outline: solid.points,
    holes: holesOf
      .get(solid.points)!
      .sort((a, b) => b.box[2] - a.box[2])
      .map((hole) =>
        Math.sign(hole.area) === Math.sign(solid.area) ? [...hole.points].reverse() : hole.points,
      ),
  }));
}

/** An area as one polygon, its holes cut open. */
export const cutOpen = ({ outline, holes }: NestedArea): Point[] => holes.reduce(joined, outline);

/** Solid areas of nested outlines under SVG's fill rule, each with its holes cut open. */
export const solidAreas = (outlines: Outline[], rule?: FillRule): Point[][] =>
  nestedAreas(outlines, rule).map(cutOpen);

type Attributes = Readonly<Record<string, string>>;
const PAINT = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"];
const PLACES: Record<string, string[]> = {
  g: [],
  path: ["d"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  rect: ["x", "y", "width", "height", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  polyline: ["points"],
  polygon: ["points"],
};

function attributesOf(tag: string, text: string): Attributes {
  const known = PLACES[tag];
  if (!known) throw new Error(`Icon element <${tag}> is not supported`);
  const found = [...text.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!] as const);
  for (const [name, value] of found) {
    if (!known.includes(name) && !PAINT.includes(name))
      throw new Error(`Icon attribute ${name} on <${tag}> is not supported`);
    if ((name === "fill" || name === "stroke") && value !== "none" && value !== "currentColor")
      throw new Error(`Icon ${name} ${value} is not supported`);
    if ((name === "stroke-linecap" || name === "stroke-linejoin") && value !== "round")
      throw new Error(`Icon ${name} ${value} is not supported`);
  }
  return Object.fromEntries(found);
}

function rectPath(n: (name: string) => number, at: Attributes): string {
  const [x, y, w, h] = [n("x"), n("y"), n("width"), n("height")];
  const rx = Math.min(at.rx === undefined ? n("ry") : n("rx"), w / 2);
  const ry = Math.min(at.ry === undefined ? n("rx") : n("ry"), h / 2);
  if (rx === 0 || ry === 0) return `M${x} ${y}h${w}v${h}h${-w}z`;
  const corner = (dx: number, dy: number) => `a${rx} ${ry} 0 0 1 ${dx} ${dy}`;
  const [across, down] = [w - 2 * rx, h - 2 * ry];
  return `M${x + rx} ${y}h${across}${corner(rx, ry)}v${down}${corner(-rx, ry)}h${-across}${corner(-rx, -ry)}v${-down}${corner(rx, -ry)}z`;
}

type Ellipse = { centre: Point; rx: number; ry: number };

export function shapeOf(tag: string, at: Attributes, tolerance: number): Ellipse | Outline[] {
  const n = (name: string) => Number(at[name] ?? 0);
  if (tag === "circle") return { centre: [n("cx"), n("cy")], rx: n("r"), ry: n("r") };
  if (tag === "ellipse") return { centre: [n("cx"), n("cy")], rx: n("rx"), ry: n("ry") };
  if (tag === "line") return pathOutlines(`M${n("x1")} ${n("y1")}L${n("x2")} ${n("y2")}`, 1);
  if (tag === "rect") return pathOutlines(rectPath(n, at), tolerance);
  if (tag === "path") return pathOutlines(at.d ?? "", tolerance);
  return pathOutlines(`M${at.points ?? ""}${tag === "polygon" ? "z" : ""}`, tolerance);
}

export interface IconLook {
  /** Side of the icon's grid, permille of frame height. */
  readonly sizePermille: number;
  readonly color: string;
  /** In units of a 24-unit grid; the icon's own when absent. Solid icons have none. */
  readonly lineWidth?: number | undefined;
}

/** The icon's parts as shape layers, the middle of its grid on the middle of the frame. */
export function iconLayers(
  body: string,
  grid: number,
  frame: { readonly width: number; readonly height: number },
  { sizePermille, color, lineWidth }: IconLook,
): ShapeLayer[] {
  const layers: ShapeLayer[] = [];
  const scale = sizePermille / grid;
  // Thousandths of a permille: far below a pixel, and short enough to save.
  const trim = (v: number) => Math.round(v * 1_000) / 1_000;
  const place = ([x, y]: Point): Point => [
    trim(500 + ((x - grid / 2) * scale * frame.height) / frame.width),
    trim(500 + (y - grid / 2) * scale),
  ];
  const groups: Attributes[] = [{}];

  const add = (tag: string, own: Attributes) => {
    const at = { ...groups.at(-1)!, ...own };
    const filled = (at.fill ?? "currentColor") !== "none";
    const shape = shapeOf(tag, at, grid * CURVE_TOLERANCE);
    if ((at.stroke ?? "none") === "none") {
      if (!filled) return;
      const solid = {
        kind: "shape",
        stroke: CLEAR,
        strokeWidthPermille: 0.001,
        fill: color,
      } as const;
      if (Array.isArray(shape))
        for (const area of solidAreas(shape))
          layers.push({ ...solid, geometry: { type: "polygon", points: area.map(place) } });
      else layers.push({ ...solid, geometry: ellipse(shape) });
      return;
    }
    const width =
      lineWidth === undefined ? Number(at["stroke-width"] ?? 1) : (lineWidth * grid) / 24;
    const line = {
      kind: "shape",
      stroke: color,
      strokeWidthPermille: trim(width * scale),
      cap: "round",
      join: "round",
      ...(filled && { fill: color }),
    } as const;
    if (!Array.isArray(shape)) {
      layers.push({ ...line, geometry: ellipse(shape) });
      return;
    }
    for (const outline of shape) {
      const kept = withoutRepeats(outline);
      const [x, y] = kept[0]!;
      // A round end on a path that goes nowhere is a dot; our lines need a little length to show it.
      if (kept.length === 1) {
        if (!outline.closed && outline.points.length === 1) continue;
        kept.push([x + grid / 2_400, y]);
      }
      const points = kept.map(place);
      const type = outline.closed && points.length > 2 ? "polygon" : "line";
      layers.push({ ...line, geometry: { type, points } });
    }
  };
  const ellipse = ({ centre, rx, ry }: Ellipse) => ({
    type: "ellipse" as const,
    centre: place(centre),
    rx: trim(rx * scale),
    ry: trim(ry * scale),
  });

  for (const [, close, tag, text, alone] of body.matchAll(/<(\/?)(\w+)([^>]*?)(\/?)>/g)) {
    if (close) {
      if (tag === "g") groups.pop();
      continue;
    }
    const own = attributesOf(tag!, text!);
    if (tag !== "g") add(tag!, own);
    else if (!alone) groups.push({ ...groups.at(-1)!, ...own });
  }
  return layers;
}

const partsOf = (words: string) => words.toLowerCase().match(/[a-z0-9]+/g) ?? [];

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)),
      );
    row = next;
  }
  return row[b.length]!;
}

export interface IconMatch {
  /** Absent when nothing fits the words. */
  readonly name?: string;
  /** Other fits, or the nearest names when nothing fits. */
  readonly others: string[];
}

type Named = { name: string; icon: string; parts: string[]; words: string[] };

// How well one word fits an icon: 0 in its name, more the later it stands among its search words.
function wordCost(word: string, { parts, words }: Named): number | undefined {
  const alike = (other: string) => other === word || other === `${word}s` || `${other}s` === word;
  if (parts.some(alike)) return 0;
  const at = words.findIndex(alike);
  return at < 0 ? undefined : 0.6 + 0.02 * at;
}

// Words the name adds: "phone" should find phone before phone-off, and card before id-card.
function extraWords(asked: readonly string[], { parts }: Named): number {
  const extra = parts.filter((p) => !asked.includes(p)).length;
  return extra * (parts[0] === asked[0] ? 0.65 : 1);
}

const plainest = (a: Named, b: Named) =>
  a.parts.length - b.parts.length || a.name.length - b.name.length || (a.name < b.name ? -1 : 1);

function ranked(names: readonly Named[], cost: (n: Named) => number | undefined): string[] {
  const costs = names.flatMap((n) => {
    const c = cost(n);
    return c === undefined ? [] : [{ n, c }];
  });
  costs.sort((a, b) => a.c - b.c || plainest(a.n, b.n));
  return [...new Set(costs.map(({ n }) => n.icon))];
}

/** An icon by its name, another name, or words that fit it; best first. */
export function findIcon(set: IconSet, words: string, most = 5): IconMatch {
  const asked = partsOf(words);
  if (asked.length === 0) return { others: [] };
  const names = [...Object.keys(set.icons), ...Object.keys(set.aliases)].map((name): Named => {
    const icon = Object.hasOwn(set.icons, name) ? name : set.aliases[name]!;
    return { name, icon, parts: name.split("-"), words: set.words[icon]?.split(" ") ?? [] };
  });
  const whole = [asked.join("-"), asked.join("")];
  const fits = ranked(names, (n) => {
    if (whole.includes(n.name)) return -1;
    const costs = asked.map((word) => wordCost(word, n));
    return costs.includes(undefined)
      ? undefined
      : costs.reduce<number>((sum, c) => sum + c!, extraWords(asked, n));
  });
  if (fits.length > 0) return { name: fits[0]!, others: fits.slice(1, most + 1) };

  // Each word's distance from the closest word of the name, 0 to 1.
  const near = ranked(names, (n) =>
    asked.reduce(
      (sum, word) =>
        sum +
        Math.min(
          wordCost(word, n) === undefined ? 1 : 0.3,
          ...n.parts.map((part) => distance(word, part) / Math.max(word.length, part.length)),
        ),
      0,
    ),
  );
  return { others: near.slice(0, most) };
}
