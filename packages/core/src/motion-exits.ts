// Exits that slide items out and are cut while part of them is still in view, fastest frame last.
import { CommandError } from "./command-error";
import type { Command } from "./command-schema";
import { layerBounds } from "./draw-shape";
import { leaderAttacher, placements, type Leader, type Placement } from "./follow";
import { pruneKeys, transformAt } from "./keyframes";
import { framesFor, type PixelBox } from "./motion-preset-pose";
import {
  mergeKeys,
  pictureBox,
  replaceExit,
  withoutExits,
  type ExitOptions,
  type PictureItem,
} from "./motion-presets";
import { boxCorners } from "./panel";
import { copiesOf, repeatSpread, spreadHint } from "./repeat";
import type { ReadonlyStylePreset } from "./style-preset";
import type { GraphicsLayer, Keyframe, Sequence, Transform } from "./timeline";
import { MAX_KEYFRAMES } from "./timeline-items";
import { typeSize } from "./type-scale";

export const EXIT_DIRECTIONS = ["left", "right", "up", "down"] as const;
export type ExitDirection = (typeof EXIT_DIRECTIONS)[number];
type Point = readonly [x: number, y: number];

// Share of what was in view that still is on the last frame.
const LEFT_IN_VIEW = 1 / 3;
// A narrow letter's width in font sizes: guessing words too short only leaves more of them in view.
const LETTER_WIDTH = 0.35;

type Exit = {
  readonly name: string;
  readonly seconds: number;
  readonly toward: ExitDirection;
  // Distance covered (0..1) at a share of the time.
  readonly ease: (time: number) => number;
};

// One item, its earlier exits gone, with the frame (item offset) it starts to leave on.
type Leaving = {
  readonly original: PictureItem;
  readonly item: PictureItem;
  readonly start: number;
  readonly options: ExitOptions;
};

function fail(message: string): never {
  throw new CommandError("invalid_command", message);
}

// Words often fill only part of their box, and the rest of it would count as in view.
function wordsBox(
  layer: GraphicsLayer,
  style: ReadonlyStylePreset,
  width: number,
  height: number,
): PixelBox {
  const box = layerBounds(layer, width, height);
  if (layer.kind !== "text" || layer.onPath || layer.count || layer.rotationMilliDegrees)
    return box;
  const size =
    layer.step === undefined
      ? (layer.fontSizePermille! * height) / 1000
      : typeSize(layer.step, style.type, width, height);
  const lines = layer.text.split(/\r?\n/).map((line) => line.length * size * LETTER_WIDTH);
  const w = Math.min(box.width, Math.max(...lines));
  const centred = (layer.align ?? style.layout.align) === "centre";
  return {
    ...box,
    x: centred ? box.x + (box.width - w) / 2 : box.x,
    width: w,
    height: Math.min(box.height, lines.length * size),
  };
}

const cornersOf = ({ x, y, width, height }: PixelBox): Point[] => [
  [x, y],
  [x + width, y],
  [x + width, y + height],
  [x, y + height],
];

function onScreen([x, y]: Point, chain: readonly Placement[], W: number, H: number): Point {
  return chain.reduceRight<Point>(
    ([px, py], p) => {
      const [dx, dy] = [(px - W / 2) * p.scaleX, (py - H / 2) * p.scaleY];
      const [cos, sin] = [Math.cos(p.radians), Math.sin(p.radians)];
      return [p.x + dx * cos - dy * sin, p.y + dx * sin + dy * cos];
    },
    [x, y],
  );
}

type Attach = ReturnType<typeof leaderAttacher>;

// Where the item's corners are on screen as it starts to leave, every copy of it included.
function screenCorners(
  { item, start }: Leaving,
  attach: Attach,
  style: ReadonlyStylePreset,
  { width: W, height: H }: Sequence,
): Point[] {
  return copiesOf(item).flatMap((copy) => {
    const frame = copy.range.in.value + start;
    const pose = transformAt({ ...copy, drift: undefined }, frame);
    const chain = placements(attach(copy) as Leader, pose, frame, W, H);
    const corners =
      copy.kind === "graphics" && copy.layers.length > 0
        ? copy.layers.flatMap((layer) => boxCorners(layer, wordsBox(layer, style, W, H)))
        : cornersOf(pictureBox(copy, W, H, style));
    return corners.map((corner) => onScreen(corner, chain, W, H));
  });
}

// How far (pixels) to slide the corners' joint box so a third of what shows is left at the edge.
function slideOf(corners: readonly Point[], toward: ExitDirection, W: number, H: number): Point {
  const across = toward === "left" || toward === "right";
  const along = corners.map(([x, y]) => (across ? x : y));
  const size = across ? W : H;
  const [from, to] = [Math.min(...along), Math.max(...along)];
  const inView = Math.min(to, size) - Math.max(from, 0);
  if (inView <= 0)
    fail("The items are already out of the frame as they would start to leave. Drop this exit.");
  const left = inView * LEFT_IN_VIEW;
  const slide = toward === "left" || toward === "up" ? left - to : size - left - from;
  return across ? [slide, 0] : [0, slide];
}

// The position change (permille) that moves the item by `slide` on screen, whatever it rides on.
function ownSlide(
  { item, start }: Leaving,
  [sx, sy]: Point,
  attach: Attach,
  { width: W, height: H }: Sequence,
): Point {
  const frame = item.range.in.value + start;
  const pose = transformAt({ ...item, drift: undefined }, frame);
  const at = (x: number, y: number): Point => {
    const t: Transform = {
      ...pose,
      positionXPermille: pose.positionXPermille + x,
      positionYPermille: pose.positionYPermille + y,
    };
    return onScreen([W / 2, H / 2], placements(attach(item) as Leader, t, frame, W, H), W, H);
  };
  const [zero, x, y] = [at(0, 0), at(1000, 0), at(0, 1000)];
  const [a, b, c, d] = [x[0] - zero[0], y[0] - zero[0], x[1] - zero[1], y[1] - zero[1]];
  const area = a * d - b * c;
  const permille = (value: number) => Math.round((value / area) * 1000) || 0;
  return [permille(sx * d - sy * b), permille(sy * a - sx * c)];
}

// Whether the item follows, directly or not, another of the items: it then leaves with that one.
function rides(item: PictureItem, ids: ReadonlySet<string>, sequence: Sequence): boolean {
  const byId = new Map(sequence.tracks.flatMap((t) => t.items).map((i) => [i.id, i]));
  const seen = new Set<string>();
  let up = item.kind === "graphics" ? item.follow?.itemId : undefined;
  while (up !== undefined && !seen.has(up)) {
    if (ids.has(up)) return true;
    seen.add(up);
    const leader = byId.get(up);
    up = leader?.kind === "graphics" ? leader.follow?.itemId : undefined;
  }
  return false;
}

function leavingOf(
  item: PictureItem,
  { name }: Exit,
  span: number,
  { rate, width, height }: Sequence,
  style: ReadonlyStylePreset,
): Leaving {
  const length = item.range.out.value - item.range.in.value;
  const spread = repeatSpread(item);
  if (span + spread > length - 1)
    fail(
      `The ${name} move on item ${item.id} needs ${span + spread + 1} frames; the item has ${length}. Lengthen the item, or lower seconds.${spreadHint(spread)}`,
    );
  const options = {
    box: pictureBox(item, width, height, style),
    frame: { width, height },
    rate,
    length: length - spread,
  };
  const start = options.length - 1 - span;
  return { original: item, item: withoutExits(item, options), start, options };
}

function slideKeys(rest: Transform, [dx, dy]: Point, start: number, span: number, exit: Exit) {
  const track = (property: "positionXPermille" | "positionYPermille", slide: number) =>
    slide === 0
      ? []
      : pruneKeys(
          Array.from({ length: span + 1 }, (_, i): Keyframe => ({
            property,
            frame: start + i,
            value: Math.round(rest[property] + slide * exit.ease(i / span)),
            easing: "linear",
          })),
        );
  return [...track("positionXPermille", dx), ...track("positionYPermille", dy)];
}

// Commands sliding the items out together, in one piece, each ending on its own last frame. They
// replace any earlier exit; entrances and other keys stay.
export function exitCommands(
  sequence: Sequence,
  items: readonly PictureItem[],
  exit: Exit,
  style: ReadonlyStylePreset,
): Command[] {
  const { width: W, height: H, rate } = sequence;
  const span = Math.max(1, framesFor(exit.seconds, rate));
  const ids = new Set(items.map((item) => item.id));
  const leaving = items.map((item) => leavingOf(item, exit, span, sequence, style));
  // Without their old exits, or a follower would be measured on a leader already sliding out.
  const cleared = new Map(leaving.map(({ item }) => [item.id, item]));
  const attach = leaderAttacher(
    sequence.tracks.flatMap((track) => track.items).map((item) => cleared.get(item.id) ?? item),
    sequence.camera,
  );
  const corners = leaving.flatMap((one) => screenCorners(one, attach, style, sequence));
  const slide = slideOf(corners, exit.toward, W, H);
  return leaving.flatMap((one): Command[] => {
    if (rides(one.item, ids, sequence)) {
      const { id, keyframes } = one.item;
      if (JSON.stringify(keyframes) === JSON.stringify(one.original.keyframes)) return [];
      return [
        { type: "setProperty", target: "item", id, key: "keyframes", value: keyframes },
      ] as Command[];
    }
    const own = ownSlide(one, slide, attach, sequence);
    const { item, keys } = replaceExit(one.original, one.options, "all", {
      exitStart: one.start,
      wipe: false,
      keysFor: (_, rest) => slideKeys(rest, own, one.start, span, exit),
    });
    const merged = mergeKeys(item.keyframes ?? [], [], keys, -1, one.start);
    if (merged.length > MAX_KEYFRAMES)
      fail(
        `The ${exit.name} move on item ${item.id} needs ${merged.length} keyframes; an item holds ${MAX_KEYFRAMES}. Lower seconds.`,
      );
    return [
      { type: "setProperty", target: "item", id: item.id, key: "keyframes", value: merged },
    ] as Command[];
  });
}
