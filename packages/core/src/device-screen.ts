// Fits layers drawn in thousandths of a device's screen onto that screen, in the frame.
import { roundedOutline, type Rect } from "./device-outline";
import type { GraphicsLayer } from "./timeline";
import type { FillTexture } from "./timeline-items";
import { typeSize, type TypeScale } from "./type-scale";

// The screen in permille of the frame's height, measured from the frame's middle.
export type Screen = Rect & { radius: number };
export type Frame = { width: number; height: number };
type Pair = [number, number];
type Shape = Extract<GraphicsLayer, { kind: "shape" }>;
type RectLayer = Extract<GraphicsLayer, { kind: "rect" }>;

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

const within = ({
  xPermille: x,
  yPermille: y,
  widthPermille: w,
  heightPermille: h,
}: RectLayer["box"]) => x >= 0 && y >= 0 && x + w <= 1000 && y + h <= 1000;
const fillsScreen = ({ box: b, rotationMilliDegrees }: RectLayer) =>
  !rotationMilliDegrees &&
  b.xPermille <= 0 &&
  b.yPermille <= 0 &&
  b.xPermille + b.widthPermille >= 1000 &&
  b.yPermille + b.heightPermille >= 1000;
// A cut rect becomes a shape, which can't show a tilted picture or a shadow.
const canCut = (l: RectLayer) => !l.rotationMilliDegrees && !l.shadow && !isPicture(l.texture);

// Which layers run past the screen and are drawn that way, by index.
export function pastScreen(layers: readonly GraphicsLayer[]): number[] {
  return layers.flatMap((l, i) => {
    if (l.kind === "particles") return [];
    if (l.kind === "rect") {
      if (fillsScreen(l) || canCut(l)) return [];
      const touchesCorner =
        [0, 1000 - l.box.widthPermille].includes(l.box.xPermille) &&
        [0, 1000 - l.box.heightPermille].includes(l.box.yPermille);
      return within(l.box) && !touchesCorner ? [] : [i];
    }
    if (l.kind !== "shape") return within(l.box) ? [] : [i];
    const g = l.geometry;
    const points = "points" in g ? g.points : [g.centre];
    return points.every(([x, y]) => Math.min(x, y) >= 0 && Math.max(x, y) <= 1000) ? [] : [i];
  });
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
      return { ...g, points };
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
    if ("texture" in out && out.texture && "scalePermille" in out.texture) {
      const { scalePermille } = out.texture;
      if (scalePermille !== undefined)
        out.texture = { ...out.texture, scalePermille: Math.max(1, length(scalePermille)) };
    }
    return out as L;
  };

  return layers.flatMap((raw): GraphicsLayer[] => {
    const l = filled(raw);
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
        const { color, texture } = l;
        return [
          {
            kind: "shape",
            geometry: { type: "polygon", points },
            stroke: color,
            strokeWidthPermille: 0.001,
            fill: color,
            ...(texture && { texture }),
          },
        ];
      }
      case "text": {
        const { step, ...text } = l;
        const { width, height } = frame;
        const own =
          step === undefined
            ? l.fontSizePermille!
            : (typeSize(step, type, width, height) / height) * 1000;
        const fontSizePermille = Math.max(1, Math.round(own * size));
        return [{ ...text, fontSizePermille, box: boxInFrame(frame, area(l.box)) }];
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
      case "particles":
        return [
          {
            ...l,
            source:
              l.source.type === "area"
                ? { type: "area", box: boxInFrame(frame, area(l.source.box)) }
                : { type: "line", from: place(...l.source.from), to: place(...l.source.to) },
            speedPermille: length(l.speedPermille),
            sizePermille: l.sizePermille.map(length) as Pair,
            ...(l.gravityPermille && { gravityPermille: length(l.gravityPermille) }),
            ...(l.driftPermille && { driftPermille: length(l.driftPermille) }),
          },
        ];
    }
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
