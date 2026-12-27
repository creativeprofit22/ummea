// Advice notes read from the timeline alone, at export size. Facts for the agent, never a gate.
import { layerBounds, morphOutline, shownGeometry, type ShapeLayer } from "./draw-shape";
import { leaderAttacher, placements, type Leader } from "./follow";
import { transformAt } from "./keyframes";
import type { FrameRange } from "./render-walk";
import { copiesOf } from "./repeat";
import { outline, type Outline, type Pt } from "./shape-morph";
import type { GraphicsItem, Sequence, Transform } from "./timeline";
import { hasDepth, morphForms } from "./timeline-items";

// Frozen in DETAIL-R4 (docs/research/detail.md); don't retune. `gap` is pixels, the turns are degrees.
const CORNER = { gap: 0.6, maxTurn: 40, net: 12, frames: 2, step: 2 };
const WINDOW = 5;
const MIN_OPACITY_PERMILLE = 200;
const NOTES_MAX = 12;
const NAMED_MAX = 4;

type Hit = { frame: number; size: number };
type Run = { from: number; to: number; size: number; hits: number };
type Found = Run & { itemId: string };

const turned = (points: readonly Pt[], cx: number, cy: number, radians: number): Pt[] => {
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  return points.map(([x, y]) => [
    cx + (x - cx) * cos - (y - cy) * sin,
    cy + (x - cx) * sin + (y - cy) * cos,
  ]);
};

// The layer's outline where it lands in the frame, in pixels; a closed one doesn't repeat its first
// point. Undefined for an arc. Flat only: turns in 3D are not applied.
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
  if (layer.rotationMilliDegrees) {
    const b = layerBounds(layer, width, height, morph);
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

// An item in 3D is drawn through a camera, so its flat outline would give wrong pixels.
const in3d = (t: Transform, shapes: readonly ShapeLayer[]) =>
  !!(t.rotationXMilliDegrees || t.rotationYMilliDegrees || t.rotationZMilliDegrees) ||
  shapes.some((l) => hasDepth(l.geometry));

function itemCorner(item: GraphicsItem, frame: number, width: number, height: number): number {
  const t = transformAt(item, frame);
  const shapes = shapesOf(item);
  if (t.opacityPermille < MIN_OPACITY_PERMILLE || in3d(t, shapes)) return 0;
  let worst = 0;
  for (const layer of shapes) {
    if (layer.smooth || !listsPoints(shownGeometry(layer, t.morphPermille ?? 0))) continue;
    const drawn = drawnOutline(item, layer, t, frame, width, height);
    if (drawn) worst = Math.max(worst, cornerSize(drawn, width, height));
  }
  return worst;
}

function corners({ tracks, width, height }: Sequence, range?: FrameRange) {
  // Hidden items still lead, as in the renderer.
  const withLeader = leaderAttacher(tracks.flatMap((track) => track.items));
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

// Items over the same frames share a note. Largest first, compared as printed; then the earlier
// frame, then track order. Past the limit only the frames are given, so no moment goes unsaid.
function listed(found: readonly Found[], text: (note: Run, itemIds: string[]) => string): string[] {
  const tenths = (note: Run) => Math.round(note.size * 10);
  const sorted = [...found].sort((a, b) => tenths(b) - tenths(a) || a.from - b.from);
  const byFrames = new Map<string, Found[]>();
  for (const note of sorted) {
    const frames = `${note.from}-${note.to}`;
    byFrames.set(frames, [...(byFrames.get(frames) ?? []), note]);
  }
  const groups = [...byFrames];
  const rest = groups.slice(NOTES_MAX).map(([frames]) => frames);
  return [
    ...groups.slice(0, NOTES_MAX).map(([, notes]) =>
      text(
        notes[0]!,
        notes.map((note) => note.itemId),
      ),
    ),
    ...(rest.length ? [`Also at frames ${rest.join(", ")}.`] : []),
  ];
}

export function timelineNotes(sequence: Sequence, range?: FrameRange): string[] {
  return listed(corners(sequence, range), ({ from, to, size }, ids) => {
    const more = ids.length - NAMED_MAX;
    const named = ids.slice(0, NAMED_MAX).join(", ") + (more > 0 ? ` and ${more} more` : "");
    const who =
      ids.length > 1 ? `outlines of items ${named} show` : `outline of item ${named} shows`;
    return `Frames ${from}-${to}: the ${who} corners, up to ${size.toFixed(1)} px off a smooth curve. Fine if meant.`;
  });
}
