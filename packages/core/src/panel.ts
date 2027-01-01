// A turned item as one flat panel: a single projective matrix from its own pixels to the screen,
// through every leader above it, with perspective applied once, by the topmost item that turns.
import { type Bend, bendFrom, facesEye, type Flat, joined, onDrum, stepsOnDrum } from "./bend";
import { layerBounds, shapePoints3d } from "./draw-shape";
import type { Placement } from "./follow";
import { morphForms } from "./timeline-items";
import { rotation3d, type Mat3, type Pt3, type View } from "./project-3d";
import type { Pt } from "./shape-morph";
import type { GraphicsLayer, Transform } from "./timeline";
import type { Keyed } from "./keyframes";

const DEFAULT_PERSPECTIVE_PERMILLE = 2_000;
const TURNS = ["rotationXMilliDegrees", "rotationYMilliDegrees", "rotationZMilliDegrees"] as const;

export type Turnable = Keyed & {
  layers?: readonly GraphicsLayer[] | undefined;
  perspectivePermille?: number | undefined;
  bendPermille?: number | undefined;
};

// Whether it is turned at any point in its life, so its drawing never switches ways part-way.
export const everTurns = ({ layers, transform, keyframes }: Turnable): boolean =>
  layers !== undefined &&
  TURNS.some((property) => {
    const keys = keyframes?.filter((k) => k.property === property);
    return keys?.length ? keys.some((k) => k.value !== 0) : !!transform?.[property];
  });

export const pivotMorphs = ({ layers }: Turnable): boolean =>
  !!layers?.some((l) => l.kind === "shape" && morphForms(l).length > 0);

// Layers painted flat, at depth 0, and tilted as a picture.
export const isFlat = ({ kind }: GraphicsLayer) => kind !== "shape" && kind !== "particles";

// The corners of its flat layers and the outlines of its shapes. Particles never turn.
export function panelPoints(
  layers: readonly GraphicsLayer[],
  width: number,
  height: number,
  morph: number,
): Pt3[] {
  return layers.flatMap((layer): Pt3[] => {
    if (layer.kind === "particles") return [];
    if (layer.kind === "shape") return shapePoints3d(layer, width, height, morph).points;
    return boxCorners(layer, layerBounds(layer, width, height)).map(([x, y]) => [x, y, 0]);
  });
}

type Bounds = { x: number; y: number; width: number; height: number };

// A box's corners, turned as its layer is about the middle of the box.
export function boxCorners(layer: GraphicsLayer, b: Bounds): Pt[] {
  const milli = "rotationMilliDegrees" in layer ? (layer.rotationMilliDegrees ?? 0) : 0;
  const a = (milli / 1000 / 180) * Math.PI;
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
  const [w, h] = [b.width / 2, b.height / 2];
  return [
    [-w, -h],
    [w, -h],
    [w, h],
    [-w, h],
  ].map(([dx, dy]) => [cx + dx! * cos - dy! * sin, cy + dx! * sin + dy! * cos]);
}

// The middle of `points`, or of the frame when there are none.
export function middleOf(points: readonly Pt3[], width: number, height: number): Pt3 {
  if (points.length === 0) return [width / 2, height / 2, 0];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points)
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i]!, p[i]!);
      hi[i] = Math.max(hi[i]!, p[i]!);
    }
  return [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2];
}

// The item's own turn about the middle of `points`.
export function viewOf(
  t: Transform,
  points: readonly Pt3[],
  perspectivePermille: number | undefined,
  width: number,
  height: number,
): View {
  return {
    matrix: rotation3d(
      t.rotationXMilliDegrees ?? 0,
      t.rotationYMilliDegrees ?? 0,
      t.rotationZMilliDegrees ?? 0,
    ),
    pivot: middleOf(points, width, height),
    distance: ((perspectivePermille ?? DEFAULT_PERSPECTIVE_PERMILLE) * height) / 1000,
  };
}

// The turn of an item that ever turns; undefined for one that never does.
export function panelView(
  item: Turnable,
  t: Transform,
  width: number,
  height: number,
): View | undefined {
  if (!everTurns(item)) return undefined;
  const points = panelPoints(item.layers ?? [], width, height, t.morphPermille ?? 0);
  return viewOf(t, points, item.perspectivePermille, width, height);
}

// One item of a leader chain: its turn, then its placement in whatever it follows. bend is its
// bendPermille; slides says its placement moves it round that drum, not the drum with it.
export type Step = {
  placement: Placement;
  view: View | undefined;
  bend?: number | undefined;
  slides?: boolean;
};

// Maps (x, y, z, 1) in item pixels to a homogeneous screen point. nearest is the smallest w the eye
// can see (1 px in front of it); stretch is how much the flat placements alone enlarge things. With a
// bend, rows start from the drum's own space, which bend takes item pixels to.
export type PanelMatrix = {
  rows: readonly number[];
  nearest: number;
  stretch: number;
  bend?: Bend;
};
export type BentMatrix = PanelMatrix & { bend: Bend };
export const isBentMatrix = (matrix: PanelMatrix): matrix is BentMatrix =>
  matrix.bend !== undefined;

function multiply(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  for (let r = 0; r < 16; r += 4)
    for (let c = 0; c < 4; c++)
      out.push(
        a[r]! * b[c]! + a[r + 1]! * b[4 + c]! + a[r + 2]! * b[8 + c]! + a[r + 3]! * b[12 + c]!,
      );
  return out;
}

export const stretchOf = (p: Placement) => Math.sqrt(Math.abs(p.scaleX * p.scaleY));

// prettier-ignore
function placed(p: Placement, width: number, height: number): number[] {
  const [cos, sin] = [Math.cos(p.radians), Math.sin(p.radians)];
  const [a, b, c, d] = [cos * p.scaleX, sin * p.scaleX, -sin * p.scaleY, cos * p.scaleY];
  return [
    a, c, 0, p.x - (a * width) / 2 - (c * height) / 2,
    b, d, 0, p.y - (b * width) / 2 - (d * height) / 2,
    0, 0, stretchOf(p), 0,
    0, 0, 0, 1,
  ];
}

const placedFlat = (p: Placement, width: number, height: number): Flat => {
  const m = placed(p, width, height);
  return [m[0]!, m[4]!, m[1]!, m[5]!, m[3]!, m[7]!];
};

// prettier-ignore
function turned({ matrix: m, pivot: [x, y, z] }: View): number[] {
  const moved = (r: number, own: number) => own - (m[r]! * x + m[r + 1]! * y + m[r + 2]! * z);
  return [
    m[0], m[1], m[2], moved(0, x),
    m[3], m[4], m[5], moved(3, y),
    m[6], m[7], m[8], moved(6, z),
    0, 0, 0, 1,
  ];
}

// prettier-ignore
function seen({ pivot: [x, y, z], distance }: Omit<View, "matrix">): number[] {
  const near = 1 / distance;
  const w = 1 - z * near;
  return [
    1, 0, x * near, x * w - x,
    0, 1, y * near, y * w - y,
    0, 0, 1, 0,
    0, 0, near, w,
  ];
}

// steps run from the top leader down to the item, whose turn is its own. scene (scene-camera.ts) puts
// them all under the camera, whose eye is then the only one.
export function matrixOf(
  steps: readonly Step[],
  width: number,
  height: number,
  scene?: readonly number[],
): PanelMatrix {
  let all = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  let nearest = 0;
  if (scene) {
    const distance = (DEFAULT_PERSPECTIVE_PERMILLE * height) / 1000;
    nearest = 1 / distance;
    all = multiply(seen({ pivot: [width / 2, height / 2, 0], distance }), scene);
  }
  let stretch = 1;
  let bend: Bend | undefined;
  for (const { placement, view, bend: permille, slides } of steps) {
    stretch *= stretchOf(placement);
    // What lies on a drum only moves on its surface; the topmost drum is the one.
    if (bend) {
      bend = { ...bend, flat: joined(bend.flat, placedFlat(placement, width, height)) };
      continue;
    }
    if (!slides) all = multiply(all, placed(placement, width, height));
    if (permille !== undefined && view) {
      bend = bendFrom(permille, view.pivot[0], height);
      if (slides) bend = { ...bend, flat: placedFlat(placement, width, height) };
    }
    if (!view) continue;
    if (nearest === 0) {
      nearest = 1 / view.distance;
      all = multiply(all, seen(view));
    }
    all = multiply(all, turned(view));
  }
  return { rows: [...all.slice(0, 8), ...all.slice(12)], nearest, stretch, ...(bend && { bend }) };
}

type Seen = [x: number, y: number, w: number];

export const throughPanel = ({ rows: m, bend }: PanelMatrix, point: Pt3): Seen => {
  const [x, y, z] = bend ? onDrum(bend, point) : point;
  return [
    m[0]! * x + m[1]! * y + m[2]! * z + m[3]!,
    m[4]! * x + m[5]! * y + m[6]! * z + m[7]!,
    m[8]! * x + m[9]! * y + m[10]! * z + m[11]!,
  ];
};

// Screen points, or undefined when any is within 1 px of the eye, as project does.
export function projectPanel(points: readonly Pt3[], matrix: PanelMatrix): Pt[] | undefined {
  const out: Pt[] = [];
  for (const p of points) {
    const [x, y, w] = throughPanel(matrix, p);
    if (w < matrix.nearest) return undefined;
    out.push([x / w, y / w]);
  }
  return out;
}

// A flat outline on screen, cut where it passes behind the eye; empty when all of it does.
export function outlineOnScreen(points: readonly Pt[], matrix: PanelMatrix): Pt[] {
  const seenPoints = points.map(([x, y]) => throughPanel(matrix, [x, y, 0]));
  const { nearest } = matrix;
  return seenPoints.flatMap((b, i): Pt[] => {
    const a = seenPoints.at(i - 1)!;
    const out: Pt[] = [];
    if (a[2] < nearest !== b[2] < nearest) {
      const s = (nearest - a[2]) / (b[2] - a[2]);
      out.push([(a[0] + (b[0] - a[0]) * s) / nearest, (a[1] + (b[1] - a[1]) * s) / nearest]);
    }
    if (b[2] >= nearest) out.push([b[0] / b[2], b[1] / b[2]]);
    return out;
  });
}

// Steps along each side of an outline on a drum.
const SIDE_STEPS = 64;

// The box on screen of a flat outline on a drum, its curved sides included; undefined when any of it
// reaches the eye. What is hidden round the drum's edge counts too.
export function extentOnDrum(
  points: readonly Pt[],
  matrix: BentMatrix,
): { x: number; y: number; width: number; height: number } | undefined {
  const [xs, ys]: [number[], number[]] = [[], []];
  for (const [i, [ax, ay]] of points.entries()) {
    const [bx, by] = points[(i + 1) % points.length]!;
    for (let n = 0; n < SIDE_STEPS; n++) {
      const share = n / SIDE_STEPS;
      const at: Pt3 = [ax + (bx - ax) * share, ay + (by - ay) * share, 0];
      const [x, y, w] = throughPanel(matrix, at);
      if (w < matrix.nearest) return undefined;
      xs.push(x / w);
      ys.push(y / w);
    }
  }
  // Between two steps the curve strays less than a step does from those beside it. Corners aren't curves.
  const strays = (all: readonly number[]) =>
    Math.max(
      ...all.map((v, n) =>
        n % SIDE_STEPS === 0 ? 0 : Math.abs(all[n - 1]! - 2 * v + all[(n + 1) % all.length]!),
      ),
    );
  const grow = Math.max(strays(xs), strays(ys));
  const [x, y] = [Math.min(...xs) - grow, Math.min(...ys) - grow];
  return { x, y, width: Math.max(...xs) + grow - x, height: Math.max(...ys) + grow - y };
}

// The part of the matrix that moves the plane its flat layers lie on.
export const planeOf = ({ rows: m }: PanelMatrix): Mat3 => [
  m[0]!,
  m[1]!,
  m[3]!,
  m[4]!,
  m[5]!,
  m[7]!,
  m[8]!,
  m[9]!,
  m[11]!,
];

// The most any of these points is enlarged on screen, in any direction; 0 when one can't be seen.
export function magnification(points: readonly Pt3[], matrix: PanelMatrix): number {
  const plane = planeOf(matrix);
  let most = 0;
  for (const p of points) {
    const [sx, sy, w] = throughPanel(matrix, p);
    if (w < matrix.nearest) return 0;
    most = Math.max(most, spreadAt(plane, sx / w, sy / w, w));
  }
  return most;
}

// As magnification on a drum, where only what shows inside the frame counts: round its edge a point can be
// far nearer.
export function magnificationOnDrum(
  points: readonly Pt[],
  matrix: BentMatrix,
  width: number,
  height: number,
): number {
  const { rows: m, bend, nearest } = matrix;
  const shows = facesEye(matrix);
  let most = 0;
  for (const [x, y] of points) {
    const [sx, sy, w] = throughPanel(matrix, [x, y, 0]);
    if (w < nearest) continue;
    const at: Pt = [sx / w, sy / w];
    if (at[0] < 0 || at[1] < 0 || at[0] > width || at[1] > height || !shows([x, y])) continue;
    const [u, v] = stepsOnDrum(bend, x, y);
    const through = (r: number, [dx, dy, dz]: Pt3) => m[r]! * dx + m[r + 1]! * dy + m[r + 2]! * dz;
    const plane: Mat3 = [0, 4, 8].flatMap((r) => [through(r, u), through(r, v), 0]) as never;
    most = Math.max(most, spreadAt(plane, ...at, w));
  }
  return most;
}

// The most a plane is enlarged in any direction at a point of the screen, w away.
function spreadAt([a, b, , c, d, , g, h]: Mat3, x: number, y: number, w: number): number {
  const [xu, xv, yu, yv] = [(a - x * g) / w, (b - x * h) / w, (c - y * g) / w, (d - y * h) / w];
  const sum = xu * xu + xv * xv + yu * yu + yv * yv;
  const det = xu * yv - xv * yu;
  return Math.sqrt((sum + Math.sqrt(Math.max(0, sum * sum - 4 * det * det))) / 2);
}
