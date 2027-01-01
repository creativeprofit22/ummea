// Advice notes read from the timeline alone, at export size. Facts for the agent, never a gate.
import {
  layerBounds,
  morphOutline,
  shownGeometry,
  strokeDraw,
  strokeShows,
  type ShapeLayer,
} from "./draw-shape";
import { isBent, leaderAttacher, liesOnPlane, placements, type Leader } from "./follow";
import { isForm, isTarget } from "./form-ends";
import { transformAt } from "./keyframes";
import { overlaps, type FrameRange } from "./render-walk";
import { copiesOf } from "./repeat";
import { outline, type Outline, type Pt } from "./shape-morph";
import type { GraphicsItem, GraphicsLayer, Sequence, Transform } from "./timeline";
import { hasDepth, morphForms } from "./timeline-items";

// Frozen in DETAIL-R4 (docs/research/detail.md); don't retune. `gap` is pixels, the turns are degrees.
const CORNER = { gap: 0.6, maxTurn: 40, net: 12, frames: 2, step: 2 };
const WINDOW = 5;
// Also frozen there. Shares of the host, except `frames`.
const HOST = { out: 0.1, grow: 0.02, near: 0.03, fit: 0.02, frames: 2 };
const HOST_MIN_PX = 60;
const HOST_MAX_OF_WIDTH = 0.95;
const SHARED_FRAMES_MIN = 4;
const HOST_RUN_GAP = 2;
const FEW_POINTS = 8;
const MIN_OPACITY_PERMILLE = 200;
const NOTES_MAX = 12;
const NAMED_MAX = 4;

type Hit = { frame: number; size: number };
type Run = { from: number; to: number; size: number; hits: number };
type Found = Run & { itemId: string };
type Outside = Found & { hostId: string; fitsAfter: boolean };
type Note = { frames: string; text: string };

const turned = (points: readonly Pt[], cx: number, cy: number, radians: number): Pt[] => {
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  return points.map(([x, y]) => [
    cx + (x - cx) * cos - (y - cy) * sin,
    cy + (x - cx) * sin + (y - cy) * cos,
  ]);
};

// A layer's own points where they land in the frame, in pixels. Flat only: turns in 3D are not applied.
function placed(
  item: Leader,
  layer: GraphicsLayer,
  own: Pt[],
  t: Transform,
  frame: number,
  width: number,
  height: number,
): Pt[] {
  let points = own;
  if ("rotationMilliDegrees" in layer && layer.rotationMilliDegrees) {
    const b = layerBounds(layer, width, height, t.morphPermille ?? 0);
    const radians = (layer.rotationMilliDegrees / 1000 / 180) * Math.PI;
    points = turned(points, b.x + b.width / 2, b.y + b.height / 2, radians);
  }
  for (const p of placements(item, t, frame, width, height).reverse()) {
    const scaled = points.map(([x, y]): Pt => [
      p.x + (x - width / 2) * p.scaleX,
      p.y + (y - height / 2) * p.scaleY,
    ]);
    points = turned(scaled, p.x, p.y, p.radians);
  }
  return points;
}

// The layer's outline as placed; a closed one doesn't repeat its first point. Undefined for an arc.
function drawnOutline(
  item: Leader,
  layer: ShapeLayer,
  t: Transform,
  frame: number,
  width: number,
  height: number,
): Outline | undefined {
  const morph = t.morphPermille ?? 0;
  const shown = shownGeometry(layer, morph);
  if (shown.type === "arc") return undefined;
  const drawn =
    morphOutline(layer, morph, width, height) ?? outline(shown, width, height, layer.smooth);
  let { points } = drawn;
  const [first, last] = [points[0]!, points.at(-1)!];
  if (drawn.closed && points.length > 1 && first[0] === last[0] && first[1] === last[1])
    points = points.slice(0, -1);
  points = placed(item, layer, points, t, frame, width, height);
  return { points, closed: drawn.closed };
}

// Joins hits at most `gap` frames apart; a run keeps its largest size.
function frameRuns(hits: readonly Hit[], gap: number): Run[] {
  const runs: Run[] = [];
  for (const { frame, size } of hits) {
    const last = runs.at(-1);
    if (last && frame - last.to <= gap) {
      last.to = frame;
      last.size = Math.max(last.size, size);
      last.hits++;
    } else runs.push({ from: frame, to: frame, size, hits: 1 });
  }
  return runs;
}

// The most pixels a straight piece strays from the smooth curve through the same points (length x
// turn / 8). Points count as a curve when five in a row bend one way, none of them sharply.
function cornerSize({ points, closed }: Outline, width: number, height: number): number {
  const n = points.length;
  if (n < WINDOW) return 0;
  const bends = points.map((q, i) => {
    if (!closed && (i === 0 || i === n - 1)) return { turn: 0, stray: 0 };
    const p = points[(i - 1 + n) % n]!;
    const r = points[(i + 1) % n]!;
    const [ax, ay, bx, by] = [q[0] - p[0], q[1] - p[1], r[0] - q[0], r[1] - q[1]];
    const shorter = Math.min(Math.hypot(ax, ay), Math.hypot(bx, by));
    const radians = shorter ? Math.atan2(ax * by - ay * bx, ax * bx + ay * by) : 0;
    const inFrame = q[0] >= 0 && q[0] <= width && q[1] >= 0 && q[1] <= height;
    return {
      turn: (radians * 180) / Math.PI,
      stray: inFrame ? (shorter * Math.abs(radians)) / 8 : 0,
    };
  });
  let worst = 0;
  for (let start = 0; start < (closed ? n : n - WINDOW + 1); start++) {
    let [net, total, stray, sharp] = [0, 0, 0, false];
    for (let i = start; i < start + WINDOW; i++) {
      const bend = bends[i % n]!;
      net += bend.turn;
      total += Math.abs(bend.turn);
      stray = Math.max(stray, bend.stray);
      sharp ||= Math.abs(bend.turn) > CORNER.maxTurn;
    }
    if (!sharp && Math.abs(net) >= Math.max(CORNER.net, total / 2)) worst = Math.max(worst, stray);
  }
  return worst;
}

type Geometry = ShapeLayer["geometry"];
const listsPoints = (g: Geometry): g is Extract<Geometry, { type: "line" | "polygon" }> =>
  g.type === "line" || g.type === "polygon";

const shapesOf = (item: GraphicsItem) =>
  item.layers.filter((l): l is ShapeLayer => l.kind === "shape");

const mayCurve = (layer: ShapeLayer) =>
  [layer.geometry, ...morphForms(layer)].some((g) => listsPoints(g) && g.points.length >= WINDOW);

// An item in 3D or on a drum is drawn through a camera, so its flat outline would give wrong pixels.
const in3d = (item: GraphicsItem, t: Transform) =>
  liesOnPlane(item) ||
  isBent(item) ||
  !!(t.rotationXMilliDegrees || t.rotationYMilliDegrees || t.rotationZMilliDegrees) ||
  shapesOf(item).some((l) => hasDepth(l.geometry));

// The layers that put something on screen; none for an item too faint or fully masked away. A partly
// open mask or partly drawn stroke counts as showing, unless it has slid off its line's ends. Letters
// that rise are clear at 0; the other moves show there. A form at rest on a loose end draws nothing, nor
// does its near copy on any.
function shownLayers(item: GraphicsItem, t: Transform): GraphicsLayer[] {
  const masked = item.mask && !item.maskInvert && (t.maskScalePermille ?? 1000) <= 0;
  if (masked || t.opacityPermille < MIN_OPACITY_PERMILLE) return [];
  const draw = Math.min(1000, Math.max(0, t.drawPermille ?? 1000));
  const count = shapesOf(item).length;
  let index = 0;
  return item.layers.filter((layer) => {
    if (layer.kind === "text" && layer.letters?.move === "rise")
      return (t.lettersPermille ?? 1000) > 0;
    if (isForm(layer)) {
      const formed = t.formPermille ?? 1000;
      if (layer.show === "near") return formed > 0 && formed < 1000;
      if (formed <= 0) return isTarget(layer.from);
      return formed < 1000 || isTarget(layer.to);
    }
    if (layer.kind !== "shape") return true;
    const own = strokeDraw(draw, index++, count, item.drawStaggerPermille);
    if (layer.fill || layer.texture) return true;
    // Any frame size does: only whether the outline's ends meet is read from it.
    return strokeShows(layer, 1000, 1000, t.morphPermille ?? 0, own, t.drawStartPermille);
  });
}

function itemCorner(item: GraphicsItem, frame: number, width: number, height: number): number {
  const t = transformAt(item, frame);
  if (in3d(item, t)) return 0;
  let worst = 0;
  for (const layer of shownLayers(item, t)) {
    if (
      layer.kind !== "shape" ||
      layer.smooth ||
      !listsPoints(shownGeometry(layer, t.morphPermille ?? 0))
    )
      continue;
    const drawn = drawnOutline(item, layer, t, frame, width, height);
    if (drawn) worst = Math.max(worst, cornerSize(drawn, width, height));
  }
  return worst;
}

function corners({ tracks, width, height, camera }: Sequence, range?: FrameRange) {
  // Hidden items still lead, as in the renderer.
  const withLeader = leaderAttacher(
    tracks.flatMap((track) => track.items),
    camera,
  );
  const found: Found[] = [];
  for (const track of tracks) {
    if (track.kind !== "graphics" || track.hidden) continue;
    for (const item of track.items) {
      if (item.kind !== "graphics" || !shapesOf(item).some(mayCurve)) continue;
      const first = copiesOf(withLeader(item))[0]!;
      const from = Math.max(range?.inFrame ?? 0, item.range.in.value);
      const to = Math.min(range?.outFrame ?? Infinity, item.range.out.value);
      const hits: Hit[] = [];
      for (let frame = from; frame < to; frame += CORNER.step) {
        const size = itemCorner(first, frame, width, height);
        if (size >= CORNER.gap) hits.push({ frame, size });
      }
      for (const run of frameRuns(hits, 3 * CORNER.step))
        if (run.hits * CORNER.step >= CORNER.frames) found.push({ ...run, itemId: item.id });
    }
  }
  return found;
}

type Candidate = {
  item: GraphicsItem;
  track: number;
  from: number;
  to: number;
  points: Map<number, Pt[] | undefined>;
};
type Box = { x0: number; y0: number; x1: number; y1: number };

function boxOf(points: readonly Pt[]): Box {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const [x, y] of points) {
    box.x0 = Math.min(box.x0, x);
    box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x);
    box.y1 = Math.max(box.y1, y);
  }
  return box;
}
const centreOf = (b: Box): Pt => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
const sizeOf = (b: Box) => Math.max(b.x1 - b.x0, b.y1 - b.y0);

// Text, images and arcs count by the corners of their bounds. Undefined when the item is in 3D.
function drawnPoints(
  item: GraphicsItem,
  layers: readonly GraphicsLayer[],
  frame: number,
  width: number,
  height: number,
): Pt[] | undefined {
  const t = transformAt(item, frame);
  if (in3d(item, t)) return undefined;
  return layers.flatMap((layer) => {
    const drawn =
      layer.kind === "shape" && drawnOutline(item, layer, t, frame, width, height)?.points;
    if (drawn) return drawn;
    const { x, y, width: w, height: h } = layerBounds(layer, width, height, t.morphPermille ?? 0);
    const corners: Pt[] = [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ];
    return placed(item, layer, corners, t, frame, width, height);
  });
}

const HOST_SHAPES: ReadonlySet<string> = new Set(["polygon", "ellipse", "regularPolygon"]);
const mayHost = ({ layers: [first], keyframes, drift, follow }: GraphicsItem) =>
  !!first &&
  (first.kind === "rect" ||
    (first.kind === "shape" && !!first.fill && HOST_SHAPES.has(first.geometry.type))) &&
  !!(keyframes?.length || drift || follow);

// How far a point lies past the host's edge, as a share of the host's half size; negative inside.
function reachPast([x, y]: Pt, box: Box, round: boolean): number {
  const [cx, cy] = centreOf(box);
  const across = Math.abs(x - cx) / ((box.x1 - box.x0) / 2 || 1);
  const down = Math.abs(y - cy) / ((box.y1 - box.y0) / 2 || 1);
  return (round ? Math.hypot(across, down) : Math.max(across, down)) - 1;
}

function candidatesOf({ tracks, camera }: Sequence): Candidate[] {
  const withLeader = leaderAttacher(
    tracks.flatMap((track) => track.items),
    camera,
  );
  const found: Candidate[] = [];
  for (const [index, track] of tracks.entries()) {
    if (track.kind !== "graphics" || track.hidden) continue;
    for (const item of track.items) {
      if (item.kind !== "graphics" || item.repeat || !item.layers.length) continue;
      found.push({
        item: withLeader(item),
        track: index,
        from: item.range.in.value,
        to: item.range.out.value,
        points: new Map(),
      });
    }
  }
  return found;
}

// `boxes` and `changing` hold one entry per frame, counted from the host's first.
type Host = {
  candidate: Candidate;
  boxes: Box[];
  changing: boolean[];
  largest: number;
  round: boolean;
};

// The bounds of a layer on each of the item's frames. Undefined when it is ever in 3D.
function boxesOf(
  { item, from, to }: Candidate,
  layer: GraphicsLayer,
  width: number,
  height: number,
): Box[] | undefined {
  const boxes: Box[] = [];
  for (let frame = from; frame < to; frame++) {
    const points = drawnPoints(item, [layer], frame, width, height);
    if (!points) return undefined;
    boxes.push(boxOf(points));
  }
  return boxes;
}

// Undefined when the item can't be a host, or never changes size.
function hostOf(candidate: Candidate, width: number, height: number): Host | undefined {
  if (!mayHost(candidate.item)) return undefined;
  const layer = candidate.item.layers[0]!;
  const boxes = boxesOf(candidate, layer, width, height);
  if (!boxes) return undefined;
  const sizes = boxes.map(sizeOf);
  const largest = sizes.reduce((a, b) => Math.max(a, b), 0);
  if (largest < HOST_MIN_PX || largest > width * HOST_MAX_OF_WIDTH) return undefined;
  const changing = sizes.map(
    (size, i) => Math.abs((sizes[i + 1] ?? size) - (sizes[i - 1] ?? size)) / largest > HOST.grow,
  );
  if (!changing.includes(true)) return undefined;
  const round = layer.kind === "shape" && layer.geometry.type === "ellipse";
  return { candidate, boxes, changing, largest, round };
}

const furthest = (points: readonly Pt[], box: Box, round: boolean) =>
  points.reduce((most, p) => Math.max(most, reachPast(p, box, round)), -1);

function sharesCentre(points: readonly Pt[], box: Box, largest: number): boolean {
  const [cx, cy] = centreOf(box);
  const near = ([x, y]: Pt) => Math.hypot(x - cx, y - cy) <= HOST.near * largest;
  // A clock hand shares it by an end, not its middle.
  return near(centreOf(boxOf(points))) || (points.length < FEW_POINTS && points.some(near));
}

function pointsAt({ item, points }: Candidate, frame: number, width: number, height: number) {
  if (!points.has(frame)) points.set(frame, drawnPoints(item, item.layers, frame, width, height));
  return points.get(frame);
}

const shownAt = ({ item }: Candidate, frame: number) => shownLayers(item, transformAt(item, frame));

type Shared = { from: number; to: number };

// How far the part reaches past the host on each shared frame. Undefined unless it is tied to the
// host throughout and fits whenever the host holds its size.
function tiedReach(
  { candidate, boxes, changing, largest, round }: Host,
  part: Candidate,
  { from, to }: Shared,
  width: number,
  height: number,
): number[] | undefined {
  const follows = part.item.follow?.itemId === candidate.item.id;
  const reach: number[] = [];
  for (let frame = from; frame < to; frame++) {
    const points = pointsAt(part, frame, width, height);
    const box = boxes[frame - candidate.from]!;
    if (!points || (!follows && !sharesCentre(points, box, largest))) return undefined;
    const past = furthest(points, box, round);
    if (!changing[frame - candidate.from] && past > HOST.fit) return undefined;
    reach.push(past);
  }
  return reach;
}

// The tie and the fit use every layer of the part; only what shows is reported.
function shownReach(
  { candidate, boxes, round }: Host,
  part: Candidate,
  frame: number,
  full: number,
  width: number,
  height: number,
): number {
  const shown = shownAt(part, frame);
  if (shown.length >= part.item.layers.length) return full;
  const points = drawnPoints(part.item, shown, frame, width, height);
  return points ? furthest(points, boxes[frame - candidate.from]!, round) : full;
}

function outsideRuns(
  host: Host,
  part: Candidate,
  { width, height }: Sequence,
  range?: FrameRange,
): Outside[] {
  const { candidate, changing } = host;
  const from = Math.max(candidate.from, part.from);
  const to = Math.min(candidate.to, part.to);
  if (to - from < SHARED_FRAMES_MIN || !overlaps(range, from, to)) return [];
  const reach = tiedReach(host, part, { from, to }, width, height);
  if (!reach) return [];
  const lastStill = changing.lastIndexOf(false, to - 1 - candidate.from) + candidate.from;
  if (lastStill < from) return [];
  const hits = reach.flatMap((full, i): Hit[] => {
    const frame = from + i;
    const out = changing[frame - candidate.from] && full > HOST.out;
    if (!out || !overlaps(range, frame, frame + 1) || !shownAt(candidate, frame).length) return [];
    const size = shownReach(host, part, frame, full, width, height);
    return size > HOST.out ? [{ frame, size }] : [];
  });
  return frameRuns(hits, HOST_RUN_GAP)
    .filter((run) => run.hits >= HOST.frames)
    .map((run) => ({
      ...run,
      itemId: part.item.id,
      hostId: candidate.item.id,
      fitsAfter: lastStill > run.to,
    }));
}

// Parts tied to a host (they follow it, or share its centre) that reach outside it only while it
// changes size. Judged over all the time the two share, so a range may cover just the change.
function outsideHosts(sequence: Sequence, range?: FrameRange): Outside[] {
  const { width, height } = sequence;
  const candidates = candidatesOf(sequence);
  return candidates.flatMap((candidate) => {
    const host = overlaps(range, candidate.from, candidate.to)
      ? hostOf(candidate, width, height)
      : undefined;
    if (!host) return [];
    return candidates
      .filter((part) => part !== candidate && part.track >= candidate.track)
      .flatMap((part) => outsideRuns(host, part, sequence, range));
  });
}

const framesOf = (note: Run) => `${note.from}-${note.to}`;

const hostNotes = (found: readonly Outside[]): Note[] =>
  [...found]
    .sort((a, b) => b.size - a.size || a.from - b.from)
    .map((note) => ({
      frames: framesOf(note),
      text: `Frames ${framesOf(note)}: item ${note.itemId} reaches outside item ${note.hostId} while that one changes size; it fits ${note.fitsAfter ? "afterwards" : "before"}. Fine if meant.`,
    }));

// Items over the same frames share a note. Largest first, compared as printed; then the earlier
// frame, then track order.
function cornerNotes(found: readonly Found[]): Note[] {
  const tenths = (note: Run) => Math.round(note.size * 10);
  const byFrames = new Map<string, Found[]>();
  for (const note of [...found].sort((a, b) => tenths(b) - tenths(a) || a.from - b.from))
    byFrames.set(framesOf(note), [...(byFrames.get(framesOf(note)) ?? []), note]);
  return [...byFrames].map(([frames, notes]) => {
    const ids = notes.map((note) => note.itemId);
    const more = ids.length - NAMED_MAX;
    const named = ids.slice(0, NAMED_MAX).join(", ") + (more > 0 ? ` and ${more} more` : "");
    const who =
      ids.length > 1 ? `outlines of items ${named} show` : `outline of item ${named} shows`;
    const size = notes[0]!.size.toFixed(1);
    return {
      frames,
      text: `Frames ${frames}: the ${who} corners, up to ${size} px off a smooth curve. Fine if meant.`,
    };
  });
}

// Host notes come first: they are rare, and past the limit only the frames are given, so no moment
// goes unsaid.
export function timelineNotes(sequence: Sequence, range?: FrameRange): string[] {
  const notes = [
    ...hostNotes(outsideHosts(sequence, range)),
    ...cornerNotes(corners(sequence, range)),
  ];
  const rest = new Set(notes.slice(NOTES_MAX).map((note) => note.frames));
  return [
    ...notes.slice(0, NOTES_MAX).map((note) => note.text),
    ...(rest.size ? [`Also at frames ${[...rest].join(", ")}.`] : []),
  ];
}
