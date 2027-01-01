// Turns one repeated graphics item into the items it stands for, in memory only.
import { isClosedPath } from "./path-travel";
import type { GraphicsItem, GraphicsLayer, TimelineItem, Transform } from "./timeline";
import { EACH_COLOUR, EACH_PLACEHOLDER } from "./timeline-items";

// What sets a copy apart from its item once the item's own keys are read.
export type Copy = {
  xPermille: number;
  yPermille: number;
  pathPermille: number;
  sizePermille: readonly [number, number];
  // Frames its keys run behind the first copy's.
  late?: number;
};

const COLOUR_KEYS: ReadonlySet<string> = new Set([
  "color",
  "stroke",
  "strokeColors",
  "fill",
  "colors",
]);
const STYLED_KEYS: ReadonlySet<string> = new Set(["outline", "shadow", "texture", "from", "to"]);

// The same object back when nothing in it is marked "each".
function recoloured<T extends object>(part: T, colour: string): T {
  let out = part;
  for (const [key, value] of Object.entries(part)) {
    let next: unknown = value;
    if (COLOUR_KEYS.has(key)) {
      if (value === EACH_COLOUR) next = colour;
      else if (Array.isArray(value) && value.includes(EACH_COLOUR))
        next = value.map((c) => (c === EACH_COLOUR ? colour : c));
    } else if (STYLED_KEYS.has(key) && value) next = recoloured(value as object, colour);
    if (next !== value) out = { ...out, [key]: next };
  }
  return out;
}

export const marksColour = (layer: GraphicsLayer): boolean => recoloured(layer, "") !== layer;
export const marksText = (layer: GraphicsLayer): boolean =>
  layer.kind === "text" && layer.text.includes(EACH_PLACEHOLDER);

export const filledText = (text: string, own: string): string =>
  text.replaceAll(EACH_PLACEHOLDER, () => own);

const cycled = <T>(list: readonly T[] | undefined, i: number): T | undefined =>
  list?.[i % list.length];

function layerFor(
  layer: GraphicsLayer,
  colour: string | undefined,
  text: string | undefined,
): GraphicsLayer {
  const out = colour === undefined ? layer : recoloured(layer, colour);
  if (text === undefined || out.kind !== "text" || !marksText(out)) return out;
  return { ...out, text: filledText(out.text, text) };
}

function copyOf({ repeat, path }: GraphicsItem, i: number): Copy {
  const { count, step = [0, 0], columns, gapPermille, sizes } = repeat!;
  const [across, down] = columns ? [i % columns, Math.floor(i / columns)] : [i, i];
  // Copies on a closed path share the lap; on an open one the last sits at its end.
  const even = path ? 1000 / (isClosedPath(path.along) ? count : count - 1) : 0;
  return {
    xPermille: across * step[0],
    yPermille: down * step[1],
    pathPermille: i * (gapPermille ?? even),
    sizePermille: cycled(sizes, i) ?? [1000, 1000],
  };
}

export const withCopy = (t: Transform, copy: Copy): Transform => ({
  ...t,
  positionXPermille: t.positionXPermille + copy.xPermille,
  positionYPermille: t.positionYPermille + copy.yPermille,
  scaleXPermille: (t.scaleXPermille * copy.sizePermille[0]) / 1000,
  scaleYPermille: (t.scaleYPermille * copy.sizePermille[1]) / 1000,
  pathPermille: (t.pathPermille ?? 0) + copy.pathPermille,
});

// What a follower of a repeated item rides: its first copy, whose time a split may have moved on.
export const firstCopy = (item: GraphicsItem): { copy: Copy; startFrame: number } | undefined =>
  item.repeat && { copy: copyOf(item, 0), startFrame: item.repeat.startFrame ?? 0 };

// Frames the last copy runs behind the first.
export const repeatSpread = (item: TimelineItem): number =>
  item.kind === "graphics" && item.repeat
    ? (item.repeat.count - 1) * (item.repeat.delayFrames ?? 0)
    : 0;

// Added to a "needs N frames" error whose N includes the spread.
export const spreadHint = (spread: number): string =>
  spread === 0
    ? ""
    : ` ${spread} of the frames needed are the copies' stagger: lowering the repeat's delayFrames also helps.`;

// Every copy, first at the bottom, or the item itself when it isn't repeated. A copy's range starts
// when its own keys do; it shows from shownFrom, the item's own start.
export function copiesOf<T extends { kind: string }>(
  item: T,
): (T & { copy?: Copy; shownFrom?: number })[] {
  const source = item as unknown as GraphicsItem;
  if (item.kind !== "graphics" || !source.repeat) return [item];
  const { repeat, ...rest } = source;
  const { count, delayFrames = 0, startFrame = 0, colors, texts } = repeat;
  return Array.from({ length: count }, (_, i) => {
    const start = rest.range.in.value + i * delayFrames - startFrame;
    const copy: GraphicsItem & { copy: Copy; shownFrom: number } = {
      ...rest,
      id: `${rest.id}#${i}`,
      range: { ...rest.range, in: { ...rest.range.in, value: start } },
      layers: rest.layers.map((l) => layerFor(l, cycled(colors, i), cycled(texts, i))),
      copy: { ...copyOf(source, i), ...(delayFrames > 0 && { late: i * delayFrames }) },
      shownFrom: rest.range.in.value,
    };
    return copy as unknown as T & { copy: Copy; shownFrom: number };
  });
}
