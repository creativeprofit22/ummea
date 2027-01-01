// Fits layers drawn in thousandths of a device's screen onto that screen, in the frame.
import { roundedOutline, type Rect } from "./device-outline";
import { followsPath, layerBounds, shapePoints3d } from "./draw-shape";
import { type FormEnd, isForm, solidLayers } from "./form-ends";
import { graphicsLayerSchema, type StreamPath } from "./graphics-layer";
import { boxCorners } from "./panel";
import { followsCurve, sourced } from "./particles";
import { PATH_SIZES } from "./path-form";
import { PATH_SPREAD } from "./path-stream";
import type { GraphicsLayer } from "./timeline";
import { morphForms, type FillTexture } from "./timeline-items";
import { wordPathPoints } from "./text-on-path";
import { typeSize, type TypeScale } from "./type-scale";

// The screen in permille of the frame's height, measured from the frame's middle.
export type Screen = Rect & { radius: number };
export type Frame = { width: number; height: number };
type Pair = [number, number];
type Shape = Extract<GraphicsLayer, { kind: "shape" }>;
type RectLayer = Extract<GraphicsLayer, { kind: "rect" }>;
type TextLayer = Extract<GraphicsLayer, { kind: "text" }>;

const round = (n: number) => Math.round(n * 1000) / 1000;
const isPicture = (texture: FillTexture | undefined) => texture?.kind === "image";

// From the middle of the frame, in permille of its height, to permille of its width and height.
export const inFrame = ({ width, height }: Frame, x: number, y: number): Pair => [
  round(500 + (x * height) / width),
  round(500 + y),
];

export function boxInFrame(frame: Frame, { x, y, w, h }: Rect) {
  const [xPermille, yPermille] = inFrame(frame, x, y);
  return {
    xPermille,
    yPermille,
    widthPermille: round((w * frame.height) / frame.width),
    heightPermille: round(h),
  };
}

const fillsScreen = ({ box: b, rotationMilliDegrees }: RectLayer) =>
  !rotationMilliDegrees &&
  b.xPermille <= 0 &&
  b.yPermille <= 0 &&
  b.xPermille + b.widthPermille >= 1000 &&
  b.yPermille + b.heightPermille >= 1000;
// A cut rect becomes a shape, which can't show a tilted picture or a shadow.
const canCut = (l: RectLayer) => !l.rotationMilliDegrees && !l.shadow && !isPicture(l.texture);

// A text layer's size in thousandths of the screen's height. A step is as large a share of the screen
// as it is of the whole frame.
const textSize = ({ step, fontSizePermille }: TextLayer, frame: Frame, type: TypeScale) =>
  step === undefined
    ? fontSizePermille!
    : (typeSize(step, type, frame.width, frame.height) / frame.height) * 1000;

// Under a pixel or so, too little to see, in thousandths of the screen's height.
const SLACK = 1;
// Text along a path is checked at this many places on it.
const PATH_PLACES = 48;

// Which layers run past the screen and are drawn that way, by index. Measured on the screen alone, as
// a canvas 1000 high.
export function pastScreen(
  layers: readonly GraphicsLayer[],
  screen: Screen,
  frame: Frame,
  type: TypeScale,
): number[] {
  const height = 1000;
  const width = (screen.w / screen.h) * height;
  const corner = (screen.radius / screen.h) * height;
  // Whether a circle of radius `reach` round every point stays on a screen with corners this round.
  const fits = (points: readonly (readonly number[])[], reach: number, radius: number) => {
    const r = Math.max(radius, reach);
    return points.every(([x = 0, y = 0]) => {
      const dx = Math.max(r - x, x - (width - r), 0);
      const dy = Math.max(r - y, y - (height - r), 0);
      return Math.hypot(dx, dy) <= r - reach + SLACK;
    });
  };
  const shapeFits = (l: Shape) => {
    const half = l.strokeWidthPermille / 2;
    return [l.geometry, ...morphForms(l)].every((_, form) => {
      const { points, closed } = shapePoints3d(l, width, height, form * 1000);
      if (!closed && l.cap && l.cap !== "butt") return fits(points, half, corner);
      // Both sides of the stroke, so a line may end flush with the edge.
      const sides = points.flatMap((a, i) => {
        const b = points[i + 1] ?? (closed ? points[0]! : a);
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const by = half / (Math.hypot(dx, dy) || 1);
        const [nx, ny] = [-dy * by, dx * by];
        return [a, b].flatMap(([x, y]) => [
          [x + nx, y + ny],
          [x - nx, y - ny],
        ]);
      });
      return fits(sides, 0, corner);
    });
  };
  const layerFits = (l: GraphicsLayer): boolean => {
    if (isForm(l)) return solidLayers(l).every(({ layer }) => layerFits(layer));
    if (l.kind === "particles") return true;
    if (l.kind === "shape") return shapeFits(l);
    if (followsPath(l)) {
      const { step: _, ...text } = l;
      const sized = { ...text, fontSizePermille: textSize(l, frame, type) };
      return (["path", "letters"] as const).every((edge) =>
        fits(wordPathPoints(sized, 0, edge, PATH_PLACES, width, height), 0, 0),
      );
    }
    const b = layerBounds(l, width, height);
    // Text and Lottie rarely fill their box, so only its straight edges count.
    if (l.kind !== "rect") return fits(boxCorners(l, b), 0, 0);
    if (fillsScreen(l) || canCut(l)) return true;
    const r = Math.min(l.radiusPermille ?? 0, b.width / 2, b.height / 2);
    const centres = { x: b.x + r, y: b.y + r, width: b.width - 2 * r, height: b.height - 2 * r };
    return fits(boxCorners(l, centres), r, corner);
  };
  return layers.flatMap((l, i) => (layerFits(l) ? [] : [i]));
}

const valueAt = (layer: GraphicsLayer, path: readonly PropertyKey[]) =>
  path.reduce<unknown>((o, key) => (o as Record<PropertyKey, unknown> | undefined)?.[key], layer);

// Why a layer, fine as given, can't be drawn at this size, in the terms it was given in.
function sizeProblem(
  given: GraphicsLayer,
  drawn: GraphicsLayer,
  screen: Screen,
  frame: Frame,
): string | undefined {
  const issue = graphicsLayerSchema.safeParse(drawn).error?.issues[0];
  if (!issue) return undefined;
  const { path, message } = issue;
  const now = valueAt(drawn, path);
  const big = issue.code === "too_big";
  const limit = big ? issue.maximum : issue.code === "too_small" ? issue.minimum : undefined;
  if (typeof now !== "number" || limit === undefined) return `${path.join(".")}: ${message}.`;
  const [key, parent] = [path.at(-1), path.at(-2)];
  const across =
    key === "xPermille" ||
    key === "widthPermille" ||
    (key === 0 && parent !== "dashPermille" && parent !== "sizePermille");
  const size = across ? (screen.w * frame.height) / frame.width / 1000 : screen.h / 1000;
  const past = (now - Number(limit)) / size;
  // Only a length that must be over 0 can be too small for a small device.
  const device = `${!big && Number(limit) === 0 ? "raise" : "lower"} device.heightPermille`;
  const { step } = (valueAt(given, path.slice(0, -1)) ?? {}) as { step?: number };
  if (step !== undefined && key === "fontSizePermille")
    return `step: ${step} is too big at this device size; use fontSizePermille ${Math.floor(Number(limit) / size)} or less instead, or ${device}.`;
  const value = valueAt(given, path) as number;
  const use = big ? `${Math.floor(value - past)} or less` : `${Math.ceil(value - past)} or more`;
  return `${path.join(".")}: ${value} is too ${big ? "big" : "small"} at this device size; use ${use}, or ${device}.`;
}

export function onScreen(
  layers: readonly GraphicsLayer[],
  screen: Screen,
  frame: Frame,
  type: TypeScale,
): GraphicsLayer[] {
  // What a thousandth of the screen's height is in thousandths of the frame's.
  const size = screen.h / 1000;
  const length = (n: number) => round(n * size);
  // Kept above 0, where a schema asks for more than none.
  const some = (n: number) => Math.max(0.001, length(n));
  const place = (x: number, y: number) =>
    inFrame(frame, screen.x + (x * screen.w) / 1000, screen.y + y * size);
  const area = (b: RectLayer["box"]): Rect => ({
    x: screen.x + (b.xPermille * screen.w) / 1000,
    y: screen.y + b.yPermille * size,
    w: (b.widthPermille * screen.w) / 1000,
    h: b.heightPermille * size,
  });

  const form = <G extends Shape["geometry"]>(g: G): G => {
    if ("points" in g) {
      const points = g.points.map(([x, y, z]) =>
        z === undefined ? place(x, y) : [...place(x, y), Math.round(z * size)],
      );
      if (!("radiusPermille" in g) || g.radiusPermille === undefined) return { ...g, points };
      return { ...g, points, radiusPermille: length(g.radiusPermille) };
    }
    const centre = place(g.centre[0], g.centre[1]);
    if (g.type === "ellipse") return { ...g, centre, rx: some(g.rx), ry: some(g.ry) };
    return { ...g, centre, radius: some((g as { radius: number }).radius) };
  };
  const filled = <L extends GraphicsLayer>(l: L): L => {
    const out: GraphicsLayer = { ...l };
    if ("shadow" in out && out.shadow)
      out.shadow = {
        ...out.shadow,
        blurPermille: length(out.shadow.blurPermille),
        offsetXPermille: length(out.shadow.offsetXPermille),
        offsetYPermille: length(out.shadow.offsetYPermille),
      };
    if (out.glow)
      out.glow = { ...out.glow, reachPermille: Math.max(10, length(out.glow.reachPermille)) };
    if ("texture" in out && out.texture && "scalePermille" in out.texture) {
      const { scalePermille } = out.texture;
      if (scalePermille !== undefined)
        out.texture = { ...out.texture, scalePermille: Math.max(1, length(scalePermille)) };
    }
    return out as L;
  };

  const fitEnd = (end: FormEnd): FormEnd => {
    if (end.kind === "area") return { ...end, box: boxInFrame(frame, area(end.box)) };
    if (end.kind === "line") return { ...end, from: place(...end.from), to: place(...end.to) };
    const [fitted] = fit(end);
    // Cut away whole: kept where it is, off the screen.
    return (fitted ?? { ...end, box: boxInFrame(frame, area((end as RectLayer).box)) }) as FormEnd;
  };
  const alongPath = (path: StreamPath, spread = PATH_SPREAD, sizes: readonly number[]) => ({
    path: {
      ...path,
      points: path.points.map(([x, y, near]): [number, number, number] => [...place(x, y), near]),
    },
    spreadPermille: length(spread),
    sizePermille: sizes.map(some) as Pair,
  });
  const fit = (raw: GraphicsLayer): GraphicsLayer[] => {
    const l = filled(raw);
    if (isForm(l)) {
      const { path, spreadPermille, sizePermille = PATH_SIZES } = l;
      const along = path && alongPath(path, spreadPermille, sizePermille);
      return [{ ...l, ...along, from: fitEnd(l.from), to: fitEnd(l.to) }];
    }
    switch (l.kind) {
      case "rect": {
        const radius = length(l.radiusPermille ?? 0);
        if (fillsScreen(l))
          return [{ ...l, box: boxInFrame(frame, screen), radiusPermille: screen.radius }];
        const box = area(l.box);
        const cut = canCut(l) && cutToScreen(box, radius, screen);
        if (!cut) return [{ ...l, box: boxInFrame(frame, box), radiusPermille: radius }];
        if (cut.length < 3) return [];
        const points = cut.map(([x, y]) => inFrame(frame, x, y));
        const { color, texture, glow } = l;
        return [
          {
            kind: "shape",
            geometry: { type: "polygon", points },
            stroke: color,
            strokeWidthPermille: 0.001,
            fill: color,
            ...(texture && { texture }),
            ...(glow && { glow }),
          },
        ];
      }
      case "text": {
        const { step: _, ...text } = l;
        const fontSizePermille = Math.max(1, Math.round(textSize(l, frame, type) * size));
        if (l.box) return [{ ...text, fontSizePermille, box: boxInFrame(frame, area(l.box)) }];
        const { along, gapPermille, ...path } = l.onPath!;
        const gap = gapPermille !== undefined && { gapPermille: length(gapPermille) };
        return [{ ...text, fontSizePermille, onPath: { ...path, along: form(along), ...gap } }];
      }
      case "lottie":
        return [{ ...l, box: boxInFrame(frame, area(l.box)) }];
      case "shape":
        return [
          {
            ...l,
            geometry: form(l.geometry),
            strokeWidthPermille: some(l.strokeWidthPermille),
            ...(l.dashPermille && { dashPermille: l.dashPermille.map(length) as Pair }),
            ...(l.morphTo && {
              morphTo: Array.isArray(l.morphTo) ? l.morphTo.map(form) : form(l.morphTo),
            }),
          },
        ];
      case "particles": {
        if (followsCurve(l))
          return [{ ...l, ...alongPath(l.path, l.spreadPermille, l.sizePermille) }];
        const { source, speedPermille } = sourced(l);
        return [
          {
            ...l,
            source:
              source.type === "area"
                ? { type: "area", box: boxInFrame(frame, area(source.box)) }
                : { type: "line", from: place(...source.from), to: place(...source.to) },
            speedPermille: length(speedPermille),
            sizePermille: l.sizePermille.map(length) as Pair,
            ...(l.gravityPermille && { gravityPermille: length(l.gravityPermille) }),
            ...(l.driftPermille && { driftPermille: length(l.driftPermille) }),
          },
        ];
      }
    }
  };
  return layers.flatMap((given, i) => {
    const fitted = fit(given);
    for (const drawn of fitted) {
      const problem = sizeProblem(given, drawn, screen, frame);
      if (problem) throw new Error(`device.layers.${i}.${problem}`);
    }
    return fitted;
  });
}

// The rounded rect cut to the screen, both of them bulging outwards everywhere; undefined when it lies
// inside already.
function cutToScreen(box: Rect, radius: number, screen: Screen): Pair[] | undefined {
  const edge = roundedOutline(screen, screen.radius, 8);
  const inside = ([x, y]: Pair, i: number) => {
    const [ax, ay] = edge[i]!;
    const [bx, by] = edge[(i + 1) % edge.length]!;
    return (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  };
  let points = roundedOutline(box, radius, radius > 0 ? 8 : 0);
  if (points.every((p) => edge.every((_, i) => inside(p, i) >= -1e-6))) return undefined;
  for (let i = 0; i < edge.length; i++)
    points = points.flatMap((p, k): Pair[] => {
      const before = points.at(k - 1)!;
      const [a, b] = [inside(before, i), inside(p, i)];
      const s = a / (a - b);
      const crossing: Pair[] =
        a < 0 !== b < 0
          ? [[before[0] + (p[0] - before[0]) * s, before[1] + (p[1] - before[1]) * s]]
          : [];
      return b < 0 ? crossing : [...crossing, p];
    });
  return points;
}
