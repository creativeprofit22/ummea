// Exits that slide items out and are cut while part of them is still in view, fastest frame last.
import { facesEye } from "./bend";
import { CommandError } from "./command-error";
import type { Command } from "./command-schema";
import { captionWordsBox } from "./draw-caption";
import { layerBounds, maskBox } from "./draw-shape";
import { leaderAttacher, panelMatrix, placements, type Leader, type Placement } from "./follow";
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
import {
  boxCorners,
  everTurns,
  isBentMatrix,
  middleOf,
  panelPoints,
  projectPanel,
  type PanelMatrix,
} from "./panel";
import type { Pt3 } from "./project-3d";
import { copiesOf, repeatSpread, spreadHint } from "./repeat";
import type { ReadonlyStylePreset } from "./style-preset";
import type { GraphicsLayer, Keyframe, Sequence, TimelineItem, Transform } from "./timeline";
import { hasDepth, itemAssetId, MAX_KEYFRAMES } from "./timeline-items";
import { typeSize } from "./type-scale";

export const EXIT_DIRECTIONS = ["left", "right", "up", "down"] as const;
export type ExitDirection = (typeof EXIT_DIRECTIONS)[number];
type Point = readonly [x: number, y: number];

// Share of what was in view that still is on the last frame.
const LEFT_IN_VIEW = 1 / 3;
// A narrow letter's width in font sizes: guessing words too short only leaves more of them in view.
const LETTER_WIDTH = 0.35;

// Upright picture sizes in pixels by asset id.
export type PictureSizes = ReadonlyMap<string, { readonly width: number; readonly height: number }>;
type Look = { readonly style: ReadonlyStylePreset; readonly sizes: PictureSizes };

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

const failOutOfFrame = (): never =>
  fail("The items are already out of the frame as they would start to leave. Drop this exit.");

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

// The part of a whole-item picture that shows: footage without its padding, a caption's words.
// Footage of unknown size counts as filling the frame.
function shownBox(item: PictureItem, { style, sizes }: Look, W: number, H: number): PixelBox {
  if (item.kind === "caption") return captionWordsBox(item, W, H, style, LETTER_WIDTH);
  const assetId = itemAssetId(item);
  const size = assetId === null ? undefined : sizes.get(assetId);
  if (!size) return pictureBox(item, W, H, style);
  // Sliding keys always make the render pad, never crop (layerFit in render-video.ts).
  const ratio = Math.min(W / size.width, H / size.height);
  const [width, height] = [size.width * ratio, size.height * ratio];
  return { x: (W - width) / 2, y: (H - height) / 2, width, height };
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

// The part of a convex outline inside the box; empty when they don't overlap.
function cutTo(corners: readonly Point[], box: PixelBox | undefined): readonly Point[] {
  if (!box) return corners;
  const sides: ((p: Point) => number)[] = [
    ([x]) => x - box.x,
    ([x]) => box.x + box.width - x,
    ([, y]) => y - box.y,
    ([, y]) => box.y + box.height - y,
  ];
  return sides.reduce<readonly Point[]>(
    (points, inside) =>
      points.flatMap((p, i) => {
        const before = points.at(i - 1)!;
        const [a, b] = [inside(before), inside(p)];
        const share = a / (a - b);
        const crossing: Point = [
          before[0] + (p[0] - before[0]) * share,
          before[1] + (p[1] - before[1]) * share,
        ];
        return [...(a > 0 !== b > 0 ? [crossing] : []), ...(b > 0 ? [p] : [])];
      }),
    corners,
  );
}

function boxAround(points: readonly Point[]): PixelBox {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

// The box of the item's mask at the size it has as the item starts to leave.
function maskAtStart(item: PictureItem, start: number, W: number, H: number) {
  if (item.kind !== "graphics") return undefined;
  return maskBox(item, transformAt(item, firstFrame(item) + start), W, H);
}

// As maskAtStart, for a mask that travels with the item.
const travellingMask = (item: PictureItem, start: number, W: number, H: number) =>
  item.kind === "graphics" && item.maskStill ? undefined : maskAtStart(item, start, W, H);

type Seen = { readonly one: Leaving; readonly corners: readonly Point[] };

// The items that show at all as they start to leave, and the box on screen they show in: the frame,
// or for items that all have a mask held still, those masks.
function inSight(all: readonly Seen[], W: number, H: number) {
  const frame: PixelBox = { x: 0, y: 0, width: W, height: H };
  const views: Point[] = [];
  const seen = all.filter(({ one: { item, start }, corners }) => {
    if (corners.length === 0) return false;
    const still = item.kind === "graphics" && item.maskStill;
    const mask = still ? maskAtStart(item, start, W, H) : undefined;
    const view = cutTo(cornersOf(frame), mask);
    if (mask && (!view.length || !cutTo(cornersOf(boxAround(corners)), boxAround(view)).length))
      return false;
    views.push(...view);
    return true;
  });
  if (seen.length === 0) failOutOfFrame();
  return { seen, view: boxAround(views) };
}

type Attach = ReturnType<typeof leaderAttacher>;

// Where the item's corners are on screen as it starts to leave, every copy of it included.
function screenCorners(
  { item, start }: Leaving,
  attach: Attach,
  look: Look,
  { width: W, height: H }: Sequence,
): Point[] {
  return copiesOf(item).flatMap((copy) => {
    const frame = copy.range.in.value + start;
    const pose = transformAt({ ...copy, drift: undefined }, frame);
    const chain = placements(attach(copy) as Leader, pose, frame, W, H);
    const mask = travellingMask(copy, start, W, H);
    const corners =
      copy.kind === "graphics" && copy.layers.length > 0
        ? copy.layers.flatMap((layer) =>
            cutTo(boxCorners(layer, wordsBox(layer, look.style, W, H)), mask),
          )
        : cutTo(cornersOf(shownBox(copy, look, W, H)), mask);
    return corners.map((corner) => onScreen(corner, chain, W, H));
  });
}

// How far (pixels) to slide the corners' joint box so a third of what shows is left at the edge
// of `view`.
function slideOf(corners: readonly Point[], toward: ExitDirection, view: PixelBox): Point {
  const across = toward === "left" || toward === "right";
  const along = corners.map(([x, y]) => (across ? x : y));
  const near = across ? view.x : view.y;
  const far = near + (across ? view.width : view.height);
  const [from, to] = [Math.min(...along), Math.max(...along)];
  const inView = Math.min(to, far) - Math.max(from, near);
  if (inView <= 0) failOutOfFrame();
  const left = inView * LEFT_IN_VIEW;
  const slide = toward === "left" || toward === "up" ? near + left - to : far - left - from;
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

const PLACES = ["positionXPermille", "positionYPermille"] as const;
type Place = (typeof PLACES)[number];
const isPlace = (property: string) => (PLACES as readonly string[]).includes(property);
// Half of what a position can hold, leaving room for where the item rests.
const FARTHEST = 500_000;

function placeKeys(
  property: Place,
  rest: Transform,
  slide: number,
  start: number,
  span: number,
  exit: Exit,
) {
  return Array.from({ length: span + 1 }, (_, i): Keyframe => ({
    property,
    frame: start + i,
    value: rest[property] + slide * exit.ease(i / span),
    easing: "linear",
  }));
}

// A property that doesn't slide keeps its own keys, unless it is one of `held`.
function slideKeys(
  rest: Transform,
  [dx, dy]: Point,
  start: number,
  span: number,
  exit: Exit,
  held: ReadonlySet<string>,
) {
  const track = (property: Place, slide: number) =>
    slide === 0 && !held.has(property)
      ? []
      : pruneKeys(
          placeKeys(property, rest, slide, start, span, exit).map((k) => ({
            ...k,
            value: Math.round(k.value),
          })),
        );
  return [...track("positionXPermille", dx), ...track("positionYPermille", dy)];
}

// Whether the item, or anything it rides on, is drawn with perspective.
const inPerspective = (item: Leader): boolean =>
  !!item.camera ||
  everTurns(item) ||
  item.bendPermille !== undefined ||
  (!!item.leader && inPerspective(item.leader));

const firstFrame = (item: PictureItem) => item.range.in.value;

// As screenCorners, but as drawn at `offset`: through every turn and the camera.
function seenCorners(
  item: PictureItem,
  start: number,
  offset: number,
  attach: Attach,
  look: Look,
  { width: W, height: H }: Sequence,
): Point[] | undefined {
  const out: Point[] = [];
  for (const copy of copiesOf(item)) {
    const frame = firstFrame(copy) + offset;
    const pose = transformAt(copy, frame);
    const matrix = panelMatrix(attach(copy) as Leader, pose, frame, W, H);
    const mask = travellingMask(copy, start, W, H);
    const { flat: corners, deep } = ownPoints(copy, pose, look, W, H, mask);
    const flat = matrix.bend ? alongSides(corners) : corners;
    const [seen, seenDeep] = [projectPanel(flat, matrix), projectPanel(deep, matrix)];
    if (!seen || !seenDeep) return undefined;
    out.push(...seen);
    if (deep.length === 0) continue;
    // Points off the mask's plane are cut where they show. A mask reaching the eye cuts nothing.
    const edge = mask && projectPanel(flatPoints(cornersOf(mask)), matrix);
    out.push(...(edge ? cutTo(cornersOf(boxAround(seenDeep)), boxAround(edge)) : seenDeep));
  }
  return out;
}

const PER_SIDE = 16;
// Places along every line between two corners, as on a drum those lines are curved.
const alongSides = (corners: readonly Pt3[]): Pt3[] =>
  corners.flatMap(([ax, ay], i) => {
    const [bx, by] = corners[(i + 1) % corners.length]!;
    return Array.from({ length: PER_SIDE }, (_, n): Pt3 => {
      const share = n / PER_SIDE;
      return [ax + (bx - ax) * share, ay + (by - ay) * share, 0];
    });
  });

const flatPoints = (corners: readonly Point[]) => corners.map(([x, y]): Pt3 => [x, y, 0]);

// The item's points before it is placed: those on its plane, cut to `mask`, and those with depth.
function ownPoints(
  item: PictureItem,
  { morphPermille = 0 }: Transform,
  look: Look,
  W: number,
  H: number,
  mask?: PixelBox,
): { flat: Pt3[]; deep: Pt3[] } {
  if (item.kind !== "graphics" || item.layers.length === 0)
    return { flat: flatPoints(cutTo(cornersOf(shownBox(item, look, W, H)), mask)), deep: [] };
  const isDeep = (layer: GraphicsLayer) => layer.kind === "shape" && hasDepth(layer.geometry);
  return {
    flat: item.layers
      .filter((layer) => !isDeep(layer))
      .flatMap((layer) =>
        flatPoints(cutTo(boxCorners(layer, wordsBox(layer, look.style, W, H)), mask)),
      ),
    deep: item.layers.filter(isDeep).flatMap((layer) => panelPoints([layer], W, H, morphPermille)),
  };
}

const atTheEye = (id: string): never =>
  fail(
    `Item ${id} reaches the camera's eye as it leaves, so it has no place on screen to slide from. Move it further away (raise its depthPermille or perspectivePermille, or lower the camera's zPermille), or drop this exit.`,
  );

// Small enough to stay clear of the eye, large enough for the perspective to show in the numbers.
const PROBE = 10;

// Turns a move on screen (pixels) into the position change (permille) that makes it. Position goes
// to the screen by a projective map, which four probes give exactly; undefined past its horizon.
function screenToOwn(id: string, screenAt: (own: Point) => Point | undefined) {
  const probe = (x: number, y: number) => screenAt([x * PROBE, y * PROBE]) ?? atTheEye(id);
  const [o, p, q, r] = [probe(0, 0), probe(1, 0), probe(0, 1), probe(1, 1)];
  const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
  const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
  const [pr, qr] = [minus(p, r), minus(q, r)];
  const bend = minus(minus(o, p), minus(q, r));
  const g = cross(bend, qr) / cross(pr, qr);
  const h = cross(pr, bend) / cross(pr, qr);
  return ([sx, sy]: Point): Point | undefined => {
    const to: Point = [o[0] + sx, o[1] + sy];
    const alongX: Point = [p[0] - o[0] + g * (p[0] - to[0]), p[1] - o[1] + g * (p[1] - to[1])];
    const alongY: Point = [q[0] - o[0] + h * (q[0] - to[0]), q[1] - o[1] + h * (q[1] - to[1])];
    const area = cross(alongX, alongY);
    const [u, v] = [cross([sx, sy], alongY) / area, cross(alongX, [sx, sy]) / area];
    return g * u + h * v + 1 > 0 ? [u * PROBE, v * PROBE] : undefined;
  };
}

// As screenToOwn for what slides round a drum, whose place on screen is no such map: it is stepped towards,
// staying on the face that shows. Undefined when it would have to go round the edge.
function screenToDrum(id: string, screenAt: (own: Point) => Point | undefined) {
  const from = screenAt([0, 0]) ?? atTheEye(id);
  return ([sx, sy]: Point): Point | undefined => {
    let own: Point = [0, 0];
    let at = from;
    for (let tries = 0; tries < 60; tries++) {
      const [dx, dy] = [from[0] + sx - at[0], from[1] + sy - at[1]];
      if (Math.hypot(dx, dy) < 0.001) return own;
      const [x, y] = [screenAt([own[0] + 0.1, own[1]]), screenAt([own[0], own[1] + 0.1])];
      if (!x || !y) return undefined;
      const [a, b, c, d] = [x[0] - at[0], y[0] - at[0], x[1] - at[1], y[1] - at[1]];
      const area = (a * d - b * c) / 0.1;
      let step: Point = [(dx * d - dy * b) / area, (dy * a - dx * c) / area];
      let next: Point | undefined;
      for (let halved = 0; halved < 20 && !next; halved++) {
        next = screenAt([own[0] + step[0], own[1] + step[1]]);
        if (!next) step = [step[0] / 2, step[1] / 2];
      }
      if (!next) return undefined;
      own = [own[0] + step[0], own[1] + step[1]];
      at = next;
    }
    return undefined;
  };
}

// Whether moving the item slides it round a drum, instead of taking its own drum along.
const slidesOnDrum = (item: Leader, matrix: PanelMatrix) =>
  matrix.bend !== undefined && (item.bendPermille === undefined || !!item.copy);

// The item to move so that the drum another lies on goes with it.
function drumOf(item: PictureItem, sequence: Sequence): string | undefined {
  const byId = new Map(sequence.tracks.flatMap((t) => t.items).map((i) => [i.id, i]));
  let at: TimelineItem | undefined = item;
  while (at?.kind === "graphics" && at.follow) {
    at = byId.get(at.follow.itemId);
    if (at?.kind === "graphics" && at.bendPermille !== undefined) return at.id;
  }
  return undefined;
}

// Where a function that rises with its input is 0, stepping back from inputs it has no value for.
function rootOf(valueAt: (input: number) => number | undefined): number | undefined {
  let [input, value] = [0, valueAt(0)];
  if (value === undefined) return undefined;
  let step = -value;
  for (let tries = 0; tries < 80; tries++) {
    if (Math.abs(value) < 0.01) return input;
    const next = valueAt(input + step);
    if (next === undefined) {
      step /= 2;
      continue;
    }
    const slope = Math.min(10, Math.max(0.1, (next - value) / step));
    [input, value] = [input + step, next];
    step = -value / slope;
  }
  return undefined;
}

// Each item's position change (permille) when some are drawn in perspective. All of them move the
// same way across the screen, and are measured on their last frames, where the camera then is.
function ownSlidesInPerspective(
  sequence: Sequence,
  leaving: readonly Leaving[],
  ids: ReadonlySet<string>,
  cleared: readonly TimelineItem[],
  span: number,
  exit: Exit,
  look: Look,
): Map<string, Point> {
  const { width: W, height: H, camera } = sequence;
  const across = exit.toward === "left" || exit.toward === "right";
  const drawn = (items: readonly TimelineItem[]) => {
    const attach = leaderAttacher(items, camera);
    return (item: PictureItem, start: number, offset: number) =>
      seenCorners(item, start, offset, attach, look, sequence);
  };

  const resting = drawn(cleared);
  const { seen, view } = inSight(
    leaving.map((one) => ({
      one,
      corners: resting(one.item, one.start, one.start) ?? atTheEye(one.item.id),
    })),
    W,
    H,
  );
  const near = across ? view.x : view.y;
  const size = across ? view.width : view.height;
  // Counted from the edge it leaves by.
  const extentOf = (corners: readonly Point[]) => {
    const along = corners.map(([x, y]) => (across ? x : y));
    const [from, to] = [Math.min(...along), Math.max(...along)];
    return exit.toward === "left" || exit.toward === "up"
      ? [from - near, to - near]
      : [near + size - to, near + size - from];
  };
  const [from, to] = extentOf(seen.flatMap(({ corners }) => corners)) as [number, number];
  const inView = Math.min(to, size) - Math.max(from, 0);
  if (inView <= 0) failOutOfFrame();
  const share = inView / (to - from);

  const moved = ({ item, start }: Leaving, own: Point): PictureItem => {
    const rest = transformAt({ ...item, drift: undefined }, firstFrame(item) + start);
    const kept = item.keyframes?.filter((k) => !isPlace(k.property) || k.frame < start) ?? [];
    const keys = PLACES.flatMap((p, i) => placeKeys(p, rest, own[i]!, start, span, exit));
    return { ...item, keyframes: [...kept, ...keys] };
  };
  const attach = leaderAttacher(cleared, camera);
  const solvers = leaving
    .filter(({ item }) => !rides(item, ids, sequence))
    .map((one) => {
      const screenAt = (own: Point) => {
        const copy = copiesOf(moved(one, own))[0]!;
        const frame = firstFrame(copy) + one.start + span;
        const pose = transformAt(copy, frame);
        const { flat, deep } = ownPoints(copy, pose, look, W, H);
        const middle = middleOf([...flat, ...deep], W, H);
        const matrix = panelMatrix(attach(copy) as Leader, pose, frame, W, H);
        if (isBentMatrix(matrix) && !facesEye(matrix)([middle[0], middle[1]])) return undefined;
        return projectPanel([middle], matrix)?.[0];
      };
      const first = copiesOf(one.item)[0]!;
      const leader = attach(first) as Leader;
      const at = firstFrame(first) + one.start;
      const onDrum = slidesOnDrum(leader, panelMatrix(leader, transformAt(first, at), at, W, H));
      const toOwn = (onDrum ? screenToDrum : screenToOwn)(one.item.id, screenAt);
      return { one, onDrum, toOwn };
    });

  const slidesFor = (slide: number): Map<string, Point> | undefined => {
    const signed = exit.toward === "left" || exit.toward === "up" ? slide : -slide;
    const slides = new Map<string, Point>();
    for (const { one, toOwn } of solvers) {
      const own = toOwn(across ? [signed, 0] : [0, signed]);
      if (!own) return undefined;
      slides.set(one.item.id, own);
    }
    return slides;
  };
  const cornersAfter = (slide: number): Point[] | string | undefined => {
    const slides = slidesFor(slide);
    if (!slides) return undefined;
    const now = new Map<string, PictureItem>(
      solvers.map(({ one }) => [one.item.id, moved(one, slides.get(one.item.id)!)]),
    );
    const cornersIn = drawn(cleared.map((item) => now.get(item.id) ?? item));
    const all: Point[] = [];
    for (const { one } of seen) {
      const { item, start } = one;
      const corners = cornersIn(now.get(item.id) ?? item, start, start + span);
      if (!corners) return item.id;
      all.push(...corners);
    }
    return all;
  };
  const unmoved = cornersAfter(0);
  if (typeof unmoved === "string") atTheEye(unmoved);
  const slide = rootOf((by) => {
    const corners = cornersAfter(by);
    if (!corners || typeof corners === "string") return undefined;
    const [near, far] = extentOf(corners) as [number, number];
    return far - Math.min(share * (far - near), size) * LEFT_IN_VIEW;
  });
  const slides = slide === undefined ? undefined : slidesFor(slide);
  if (!slides || [...slides.values()].flat().some((v) => !(Math.abs(v) < FARTHEST))) {
    const stuck = solvers.find(({ onDrum }) => onDrum)?.one.item;
    if (stuck) {
      const drum = drumOf(stuck, sequence);
      fail(
        `The ${exit.name} move can't take item ${stuck.id} to the ${exit.toward} edge: it goes round the back of the drum it lies on first. ${drum ? `Move item ${drum}, which has bendPermille, instead` : "Put bendPermille on a clear item that this one follows, and move that one instead"}, or leave another way with toward.`,
      );
    }
    fail(
      `The ${exit.name} move can't take the items to the ${exit.toward} edge: tilted this far, they reach the eye or the horizon first. Turn them or the camera less, or leave another way with toward.`,
    );
  }
  return new Map([...slides].map(([id, [x, y]]) => [id, [Math.round(x) || 0, Math.round(y) || 0]]));
}

// Commands sliding the items out together, in one piece, each ending on its own last frame. They
// replace any earlier exit; entrances and other keys stay.
export function exitCommands(
  sequence: Sequence,
  items: readonly PictureItem[],
  exit: Exit,
  look: Look,
): Command[] {
  const { width: W, height: H, rate } = sequence;
  const span = Math.max(1, framesFor(exit.seconds, rate));
  const ids = new Set(items.map((item) => item.id));
  const leaving = items.map((item) => leavingOf(item, exit, span, sequence, look.style));
  // Without their old exits, or a follower would be measured on a leader already sliding out.
  const cleared = new Map(leaving.map(({ item }) => [item.id, item]));
  const all = sequence.tracks.flatMap((track) => track.items);
  const resting = all.map((item) => cleared.get(item.id) ?? item);
  const attach = leaderAttacher(resting, sequence.camera);
  const perspective = leaving.some(({ item }) => inPerspective(attach(item) as Leader));
  const slides = perspective
    ? ownSlidesInPerspective(sequence, leaving, ids, resting, span, exit, look)
    : undefined;
  const flatSlide = (): Point => {
    const all = leaving.map((one) => ({
      one,
      corners: screenCorners(one, attach, look, sequence),
    }));
    const { seen, view } = inSight(all, W, H);
    return slideOf(
      seen.flatMap(({ corners }) => corners),
      exit.toward,
      view,
    );
  };
  const slide = slides ? undefined : flatSlide();
  return leaving.flatMap((one): Command[] => {
    if (rides(one.item, ids, sequence)) {
      const { id, keyframes } = one.item;
      if (JSON.stringify(keyframes) === JSON.stringify(one.original.keyframes)) return [];
      return [
        { type: "setProperty", target: "item", id, key: "keyframes", value: keyframes },
      ] as Command[];
    }
    const own = slide ? ownSlide(one, slide, attach, sequence) : slides!.get(one.item.id)!;
    // In perspective its place on the last frame was worked out for both ways across.
    const later = slide ? [] : (one.item.keyframes ?? []).filter((k) => k.frame > one.start);
    const held = new Set<string>(later.map((k) => k.property));
    const { item, keys } = replaceExit(one.original, one.options, "all", {
      exitStart: one.start,
      wipe: false,
      keysFor: (_, rest) => slideKeys(rest, own, one.start, span, exit, held),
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
