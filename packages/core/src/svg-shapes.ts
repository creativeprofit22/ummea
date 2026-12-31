// Turns a clean SVG (svg.ts) into ordinary shape layers, or says what in it can't be one.
import type { ShapeLayer } from "./draw-shape";
import {
  CLEAR,
  CURVE_TOLERANCE,
  shapeOf,
  solidAreas,
  withoutRepeats,
  type IconLook,
  type Outline,
} from "./icon";
import { linksIn, ruleFinder, svgLength, type CleanSvg, type SvgNode } from "./svg";
import { simplifyClosed, simplifyOpen, type Point } from "./trace";

const MAX_LAYERS = 200;
const MAX_POINTS = 1_000;
const MAX_OUTLINES = 1_000;
// A path this long is a drawing of its own, and slow to nest.
const MAX_PATH = 300_000;
// How far a line may move to fit the points, and how far a part may pass the edge, of the longer side.
const MAX_SHIFT = 1 / 1_000;
const EDGE = 1 / 100;

type Matrix = readonly [number, number, number, number, number, number];
const SAME: Matrix = [1, 0, 0, 1, 0, 0];
const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const moved = (m: Matrix, [x, y]: Point): Point => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];
// How much it enlarges, and whether alike both ways.
function scaleOf([a, b, c, d]: Matrix) {
  const size = Math.sqrt(Math.abs(a * d - b * c));
  const off = Math.min(Math.hypot(a - d, b + c), Math.hypot(a + d, b - c));
  return { size, even: off <= 1e-4 * size };
}

/** Thrown inside the walk; the message is what the drawing uses. */
class NotShapes extends Error {}
const unlike = (uses: string): never => {
  throw new NotShapes(uses);
};

function transformOf(text: string | undefined): Matrix {
  if (!text || text === "none") return SAME;
  if (text.replace(/(\w+)\s*\(([^()]*)\)[\s,]*/g, "").trim()) unlike("a transform we can't read");
  let m = SAME;
  for (const [, name, inside] of text.matchAll(/(\w+)\s*\(([^()]*)\)/g)) {
    const n = inside!
      .trim()
      .split(/[\s,]+/)
      .map((v) => Number(v.replace(/(?:px|deg)$/, "")));
    if (n.some((v) => !Number.isFinite(v))) unlike("a transform we can't read");
    const [a = 0, b, c = 0] = n;
    const turn = (a * Math.PI) / 180;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    if (name === "matrix" && n.length === 6) m = times(m, n as unknown as Matrix);
    else if (name === "translate") m = times(m, [1, 0, 0, 1, a, b ?? 0]);
    else if (name === "scale") m = times(m, [a, 0, 0, b ?? a, 0, 0]);
    else if (name === "rotate") {
      m = times(m, [1, 0, 0, 1, b ?? 0, c]);
      m = times(m, [cos, sin, -sin, cos, 0, 0]);
      m = times(m, [1, 0, 0, 1, -(b ?? 0), -c]);
    } else if (name === "skewX") m = times(m, [1, 0, Math.tan(turn), 1, 0, 0]);
    else if (name === "skewY") m = times(m, [1, Math.tan(turn), 0, 1, 0, 0]);
    else unlike("a transform we can't read");
  }
  return m;
}

type Look = ReadonlyMap<string, string>;
const INHERITED = new Set(
  `fill stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray fill-rule
   fill-opacity stroke-opacity color visibility paint-order marker marker-start marker-mid
   marker-end`.split(/\s+/),
);

// Attributes, then rules by how exact their selector is, then the part's own style; important last.
function lookFinder(svg: CleanSvg) {
  const rulesFor = ruleFinder(svg.rules);
  const exactness = (selector: string) =>
    (selector.match(/#/g)?.length ?? 0) * 10_000 +
    (selector.match(/\./g)?.length ?? 0) * 100 +
    (/^[a-z]/i.test(selector) ? 1 : 0);
  return (node: SvgNode, from: Look): Look => {
    const look = new Map([...from].filter(([name]) => INHERITED.has(name)));
    const set = (name: string, value: string) => {
      const kept = value === "inherit" ? from.get(name) : value;
      if (kept === undefined) look.delete(name);
      else look.set(name, kept);
    };
    for (const [name, value] of node.at) set(name, value);
    const rules = rulesFor(node).sort((a, b) => exactness(a.selector) - exactness(b.selector));
    if (rules.some((r) => /[\s>]/.test(r.selector))) unlike("complex styles");
    const all = [...rules.flatMap((r) => r.style), ...node.style];
    for (const important of [false, true])
      for (const [name, value, isImportant] of all) if (isImportant === important) set(name, value);
    return look;
  };
}

const NOT_DRAWN = new Set(
  "defs symbol linearGradient radialGradient pattern clipPath mask marker filter stop".split(" "),
);
const PART_USES: Readonly<Record<string, string>> = {
  text: "text",
  image: "a picture inside it",
  use: "repeated parts",
  svg: "a drawing inside a drawing",
};
const LOOK_USES = {
  "clip-path": "clipping",
  mask: "masks",
  filter: "filters",
  marker: "line markers",
  "marker-start": "line markers",
  "marker-mid": "line markers",
  "marker-end": "line markers",
  "stroke-dasharray": "dashed lines",
} as const;

const share = (value: string | undefined): number => {
  if (value === undefined) return 1;
  const n = value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
};

// A corner's miter length over the line width. SVG cuts corners past its own limit, our lines past 10.
const OUR_MITER_LIMIT = 10;
function cornerBetween(points: readonly Point[], closed: boolean, low: number, high: number) {
  const n = points.length;
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
    const [a, b, c] = [points[(i + n - 1) % n]!, points[i]!, points[(i + 1) % n]!];
    const [ux, uy, vx, vy] = [a[0] - b[0], a[1] - b[1], c[0] - b[0], c[1] - b[1]];
    const cos = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
    const ratio = 1 / Math.sqrt(Math.max(1e-9, (1 - cos) / 2));
    if (ratio > low && ratio < high) return true;
  }
  return false;
}

type Ellipse = Exclude<ReturnType<typeof shapeOf>, Outline[]>;
// Left, top, right and bottom with a line reaching `half` to each side, and past open ends if they do.
function extentOf(shape: Ellipse | Outline[], half: number, pastEnds: boolean) {
  if (!Array.isArray(shape)) {
    const { centre, rx, ry } = shape;
    const [w, h] = [rx + half, ry + half];
    return [centre[0] - w, centre[1] - h, centre[0] + w, centre[1] + h] as const;
  }
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { points, closed } of shape)
    points.forEach(([x, y], i) => {
      const [u, v] = points[i + 1] ?? points[closed ? 0 : i - 1] ?? [x, y];
      const length = Math.hypot(u - x, v - y);
      const [across, down] =
        pastEnds || length === 0
          ? [half, half]
          : [(Math.abs(v - y) / length) * half, (Math.abs(u - x) / length) * half];
      left = Math.min(left, x - across, u - across);
      right = Math.max(right, x + across, u + across);
      top = Math.min(top, y - down, v - down);
      bottom = Math.max(bottom, y + down, v + down);
    });
  return [left, top, right, bottom] as const;
}

/** Any CSS colour as "#rrggbbaa", or undefined when it isn't one. */
export type ReadColour = (css: string) => string | undefined;
export type SvgLook = Pick<IconLook, "sizePermille" | "lineWidth"> & {
  /** Paints every part; the file's own colours when absent. */
  readonly color?: string | undefined;
};
export type SvgShapes = { layers: ShapeLayer[]; colours: number; lines: number } | { uses: string };

/** The drawing's parts as shape layers, its middle on the middle of the frame; or what it uses that has none. */
export function svgShapes(
  svg: CleanSvg,
  frame: { readonly width: number; readonly height: number },
  { sizePermille, color, lineWidth }: SvgLook,
  readColour: ReadColour,
): SvgShapes {
  const side = Math.max(svg.width, svg.height);
  const scale = sizePermille / side;
  const trim = (v: number) => Math.round(v * 1_000) / 1_000;
  const place = ([x, y]: Point): Point => [
    trim(500 + ((x - svg.width / 2) * scale * frame.height) / frame.width),
    trim(500 + (y - svg.height / 2) * scale),
  ];
  const layers: ShapeLayer[] = [];
  const colours = new Set<string>();
  let [lines, outlineCount] = [0, 0];
  const lookOf = lookFinder(svg);

  const paintOf = (look: Look, name: "fill" | "stroke", opacity: number): string | undefined => {
    const value = look.get(name) ?? (name === "fill" ? "black" : "none");
    if (value === "none" || value === "transparent") return undefined;
    const [link] = linksIn(value);
    if (link !== undefined)
      return unlike(svg.byId.get(link)?.tag === "pattern" ? "patterns" : "gradients");
    const own = readColour(
      value.replace(/(?<![\w-])currentcolor(?![\w-])/gi, () => look.get("color") ?? "black"),
    );
    if (!own) return unlike(`a colour we can't read (${value.slice(0, 30)})`);
    const alpha = Math.round(
      Number.parseInt(own.slice(7), 16) * share(look.get(`${name}-opacity`)) * opacity,
    );
    if (alpha === 0) return undefined;
    const shown = own.slice(0, 7) + (alpha < 255 ? alpha.toString(16).padStart(2, "0") : "");
    colours.add(shown);
    return color ?? shown;
  };

  const outlinesOf = (node: SvgNode, look: Look, m: Matrix, tolerance: number) => {
    const [, , w, h] = svg.viewBox;
    const at: Record<string, string> = {};
    for (const [name, value] of look) {
      if (!/^(?:c?x|c?y|r|rx|ry|width|height|[xy][12])$/.test(name) || value === "auto") continue;
      const across = /^(?:c?x|x[12]|rx|width)$/.test(name);
      const whole = name === "r" ? Math.hypot(w, h) / Math.SQRT2 : across ? w : h;
      const length = svgLength(value, whole);
      at[name] = String(length ?? unlike("sizes we can't read"));
    }
    at.d = look.get("d") ?? "";
    at.points = look.get("points") ?? "";
    if (at.d.length > MAX_PATH || at.points.length > MAX_PATH) unlike("too much detail");
    if (node.tag === "ellipse") {
      at.rx ??= at.ry ?? "0";
      at.ry ??= at.rx;
    }
    if (node.tag === "rect" && !(Number(at.width) > 0 && Number(at.height) > 0)) return [];
    if (node.tag.startsWith("poly") && at.points.trim() === "") return [];
    let shape: ReturnType<typeof shapeOf>;
    try {
      shape = shapeOf(node.tag, at, tolerance);
    } catch {
      return unlike("a path we can't read");
    }
    if (Array.isArray(shape))
      return shape.map((o): Outline => ({ ...o, points: o.points.map((p) => moved(m, p)) }));
    const { centre, rx, ry } = shape;
    if (!(rx > 0 && ry > 0)) return [];
    const { size, even } = scaleOf(m);
    const upright = Math.abs(m[1]) + Math.abs(m[2]) < 1e-9 * size;
    if (even && (rx === ry || upright))
      return { centre: moved(m, centre), rx: rx * size, ry: ry * size };
    const [cx, cy] = centre;
    const d = `M${cx - rx} ${cy}a${rx} ${ry} 0 1 1 ${2 * rx} 0a${rx} ${ry} 0 1 1 ${-2 * rx} 0z`;
    const [round] = shapeOf("path", { d }, tolerance) as Outline[];
    return [{ closed: true, points: round!.points.map((p) => moved(m, p)) }];
  };

  // Fewer points, a little farther off, until the polygon holds them.
  const fitted = (outlines: Outline[], polygons: (o: Outline[]) => Point[][]): Point[][] => {
    let made = polygons(outlines);
    for (let by = 1 / 16_000; made.some((p) => p.length > MAX_POINTS); by *= 2) {
      if (by > MAX_SHIFT) return unlike("too much detail");
      const simple = outlines.map((o) => ({
        ...o,
        points: (o.closed ? simplifyClosed : simplifyOpen)(o.points, by * side),
      }));
      made = polygons(simple);
    }
    return made;
  };

  const addPart = (node: SvgNode, look: Look, m: Matrix) => {
    const opacity = share(look.get("opacity"));
    const fill = node.tag === "line" ? undefined : paintOf(look, "fill", opacity);
    const { size, even } = scaleOf(m);
    const set = look.get("stroke-width");
    const own =
      set === undefined ? 1 : svgLength(set, Math.hypot(...svg.viewBox.slice(2)) / Math.SQRT2);
    if (own === undefined) unlike("sizes we can't read");
    const stroke = own! > 0 ? paintOf(look, "stroke", opacity) : undefined;
    if (!fill && !stroke) return;
    if (size === 0) return;
    const width = lineWidth === undefined ? own! * size : (lineWidth * side) / 24;
    const shape = outlinesOf(node, look, m, (side * CURVE_TOLERANCE) / size);

    const [left, top, right, bottom] = extentOf(
      shape,
      stroke ? (own! * size) / 2 : 0,
      (look.get("stroke-linecap") ?? "butt") !== "butt",
    );
    if (left >= svg.width || right <= 0 || top >= svg.height || bottom <= 0) return;
    const over = Math.max(-left, -top, right - svg.width, bottom - svg.height);
    if (over > EDGE * side) unlike("parts cut off at its edge");

    if (Array.isArray(shape) && (outlineCount += shape.length) > MAX_OUTLINES)
      unlike("too many parts");
    if (fill && stroke && opacity < 1) unlike("see-through parts that overlap");
    if (stroke && !even) unlike("lines stretched one way");
    const ellipse = (e: Exclude<typeof shape, Outline[]>) => ({
      type: "ellipse" as const,
      centre: place(e.centre),
      rx: Math.max(0.001, trim(e.rx * scale)),
      ry: Math.max(0.001, trim(e.ry * scale)),
    });

    const addFill = () => {
      if (!fill) return;
      const solid = { kind: "shape", stroke: CLEAR, strokeWidthPermille: 0.001, fill } as const;
      if (!Array.isArray(shape)) {
        layers.push({ ...solid, geometry: ellipse(shape) });
        return;
      }
      const rule = look.get("fill-rule") === "evenodd" ? "evenodd" : "nonzero";
      const closed = shape.map((o) => ({ ...o, closed: true }));
      for (const area of fitted(closed, (o) => solidAreas(o, rule)))
        layers.push({ ...solid, geometry: { type: "polygon", points: area.map(place) } });
    };
    const addStroke = () => {
      if (!stroke) return;
      lines++;
      const cap = (["round", "square"] as const).find((c) => c === look.get("stroke-linecap"));
      const join = (["round", "bevel"] as const).find((j) => j === look.get("stroke-linejoin"));
      const strokeWidthPermille = trim(width * scale);
      if (strokeWidthPermille > 200) unlike("very thick lines");
      const line = {
        kind: "shape",
        stroke,
        strokeWidthPermille: Math.max(0.001, strokeWidthPermille),
        cap: cap ?? "butt",
        join: join ?? "miter",
      } as const;
      if (!Array.isArray(shape)) {
        layers.push({ ...line, geometry: ellipse(shape) });
        return;
      }
      if (/^#.{8}$/.test(stroke) && shape.length > 1) unlike("see-through parts that overlap");
      for (const outline of shape) {
        const kept = withoutRepeats(outline);
        const [x, y] = kept[0]!;
        // A path that goes nowhere is a dot with these ends, and nothing without.
        if (kept.length === 1) {
          if (!cap || (!outline.closed && outline.points.length === 1)) continue;
          kept.push([x + side / 2_400, y]);
        }
        const limit = Number(look.get("stroke-miterlimit") ?? 4);
        const [low, high] = [Math.min(limit, OUR_MITER_LIMIT), Math.max(limit, OUR_MITER_LIMIT)];
        if (!join && cornerBetween(kept, outline.closed, low, high)) unlike("very sharp corners");
        const closed = outline.closed && kept.length > 2;
        const [points] = fitted([{ points: kept, closed }], ([o]) => [o!.points]);
        const geometry = { type: closed ? "polygon" : "line", points: points!.map(place) } as const;
        layers.push({ ...line, geometry });
      }
    };
    const strokeFirst = look.get("paint-order")?.trim().startsWith("stroke");
    for (const draw of strokeFirst ? [addStroke, addFill] : [addFill, addStroke]) draw();
    if (layers.length > MAX_LAYERS) unlike("too many parts");
  };

  const walk = (node: SvgNode, from: Look, outer: Matrix) => {
    if (NOT_DRAWN.has(node.tag)) return;
    const look = lookOf(node, from);
    if (look.get("display") === "none") return;
    const isGroup = node.tag === "g" || node.tag === "switch" || node === svg.root;
    if (!isGroup && look.get("visibility") !== undefined && look.get("visibility") !== "visible")
      return;
    if (!isGroup && PART_USES[node.tag]) unlike(PART_USES[node.tag]!);
    for (const [name, uses] of Object.entries(LOOK_USES))
      if ((look.get(name) ?? "none") !== "none") unlike(uses);
    if ((look.get("mix-blend-mode") ?? "normal") !== "normal") unlike("blend modes");
    if ((look.get("vector-effect") ?? "none") !== "none") unlike("lines of fixed width");
    if (look.has("transform-origin")) unlike("a transform we can't read");
    const m = times(outer, transformOf(look.get("transform")));
    if (!isGroup) {
      addPart(node, look, m);
      return;
    }
    if (share(look.get("opacity")) < 1) unlike("see-through groups");
    for (const child of node.children) if (typeof child !== "string") walk(child, look, m);
  };

  const [x, y, w, h] = svg.viewBox;
  let [kx, ky] = [svg.width / w, svg.height / h];
  const fit = svg.root.at.get("preserveAspectRatio")?.trim() ?? "xMidYMid";
  if (Math.abs(kx / ky - 1) > 1e-3 && fit !== "none") {
    if (!/^xMidYMid(?: meet)?$/.test(fit)) return { uses: "its own way to fit its size" };
    kx = ky = Math.min(kx, ky);
  }
  const middle: Matrix = [
    kx,
    0,
    0,
    ky,
    svg.width / 2 - (x + w / 2) * kx,
    svg.height / 2 - (y + h / 2) * ky,
  ];
  try {
    walk(svg.root, new Map(), middle);
  } catch (error) {
    if (error instanceof NotShapes) return { uses: error.message };
    throw error;
  }
  if (layers.length === 0) return { uses: "nothing we can turn into shapes" };
  return { layers, colours: colours.size, lines };
}
