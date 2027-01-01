// Where an item is drawn: on its path if it has one, and as one more layer inside its leader if it
// follows another item, tilted with that leader if it turns in 3D or is under the sequence's camera.
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import { facesEye, focusCurve, type FocusCurve } from "./bend";
import { layerBounds } from "./draw-shape";
import {
  boxCorners,
  everTurns,
  isFlat,
  magnification,
  matrixOf,
  middleOf,
  panelPoints,
  panelView,
  pivotMorphs,
  planeOf,
  projectPanel,
  throughPanel,
  viewOf,
  isBentMatrix,
  magnificationOnDrum,
  type PanelMatrix,
  type Step,
  type Turnable,
} from "./panel";
import type { Pt3 } from "./project-3d";
import { pathPose } from "./path-travel";
import type { Pt } from "./shape-morph";
import { firstCopy, withCopy, type Copy } from "./repeat";
import { cameraAt, cameraBlurs, cameraMoves, cameraSpace, type Camera } from "./scene-camera";
import type {
  GraphicsItem,
  GraphicsLayer,
  TimelineItem,
  Transform,
  TransformProperty,
} from "./timeline";
import { hasDepth, MORPH_FORMS_MAX, type Follow, type PathTravel } from "./timeline-items";

// What a pose needs of an item. Its leader, with its own leader and so on, is attached for drawing.
export type Leader = Turnable & {
  range: { out: { value: number } };
  follow?: Follow | undefined;
  leader?: Leader | undefined;
  path?: PathTravel | undefined;
  // On a repeated item's copies, and on a leader standing for its first copy, with that copy's time.
  copy?: Copy | undefined;
  startFrame?: number | undefined;
  // The first frame a repeated item's copy shows, which its delayed or split keys don't start on.
  shownFrom?: number | undefined;
  // Attached for drawing to an item that has a depth and follows nothing; what follows it shares it.
  camera?: Camera | undefined;
  depthPermille?: number | undefined;
};

// One step of the canvas transform: centre (pixels), then rotation, then scale.
export type Placement = { x: number; y: number; radians: number; scaleX: number; scaleY: number };

function placementOf(item: Leader, pose: Transform, width: number, height: number): Placement {
  const t = item.copy ? withCopy(pose, item.copy) : pose;
  const own = {
    x: width / 2 + (width * t.positionXPermille) / 1000,
    y: height / 2 + (height * t.positionYPermille) / 1000,
    radians: (t.rotationMilliDegrees / 1000 / 180) * Math.PI,
    scaleX: t.scaleXPermille / 1000,
    scaleY: t.scaleYPermille / 1000,
  };
  if (!item.path) return own;
  // The path point stands in for the frame centre; facing turns the item's offset with it.
  const on = pathPose(item.path, t.pathPermille ?? 0, width, height);
  const heading = item.path.face ? on.radians : 0;
  const [dx, dy] = [own.x - width / 2, own.y - height / 2];
  const [cos, sin] = [Math.cos(heading), Math.sin(heading)];
  return {
    ...own,
    x: on.x + dx * cos - dy * sin,
    y: on.y + dx * sin + dy * cos,
    radians: own.radians + heading,
  };
}

function leaderOf(item: Leader): Leader | undefined {
  if (item.follow && !item.leader)
    throw new Error(`The item to follow, ${item.follow.itemId}, was not attached for drawing`);
  return item.follow && item.leader;
}

// Keys hold past a leader's range by themselves, but a drift would run on.
const heldPose = (leader: Leader, frame: number): Transform =>
  transformAt(
    leader,
    Math.min(leader.range.out.value, Math.max(leader.range.in.value, frame)) +
      (leader.startFrame ?? 0),
  );

const bends = (item: Turnable) => item.bendPermille !== undefined;
const tilts = (item: Leader) => everTurns(item) || bends(item);

// Whether a leader whose plane the item lies on ever turns or bends. Upright followers only take its point.
function leaderTurns(item: Leader): boolean {
  const leader = item.follow?.upright ? undefined : leaderOf(item);
  return !!leader && (tilts(leader) || leaderTurns(leader));
}

// Whether it lies on a drum: its own, or that of a leader whose plane it lies on.
export function isBent(item: Leader): boolean {
  if (bends(item)) return true;
  const leader = item.follow?.upright ? undefined : leaderOf(item);
  return !!leader && isBent(leader);
}

// Whether the item, or a leader whose plane it lies on, is under the camera.
export function underCamera(item: Leader): boolean {
  const leader = leaderOf(item);
  if (!leader) return !!item.camera;
  return !item.follow?.upright && underCamera(leader);
}

// Whether something besides its own turn tilts it.
export const liesOnPlane = (item: Leader): boolean => underCamera(item) || leaderTurns(item);

function topOf(item: Leader): Leader {
  const leader = leaderOf(item);
  return leader ? topOf(leader) : item;
}

// The camera's part of its matrix at a frame; undefined for an item fixed to the frame.
function sceneOf(item: Leader, frame: number | undefined, width: number, height: number) {
  if (!underCamera(item)) return undefined;
  const { camera, depthPermille = 0 } = topOf(item);
  return cameraSpace(cameraAt(camera!, frame), depthPermille, width, height);
}

// Its turn, which a bend gives it too. Copies share one drum in the middle of the frame, turned as the
// first of them is.
function turnOf(
  item: Leader,
  t: Transform,
  frame: number | undefined,
  width: number,
  height: number,
) {
  if (!bends(item)) return panelView(item, t, width, height);
  const { copy, layers = [], perspectivePermille } = item;
  const points = copy ? [] : panelPoints(layers, width, height, t.morphPermille ?? 0);
  return viewOf(drumPose(item, t, frame), points, perspectivePermille, width, height);
}
const drumPose = (item: Leader, t: Transform, frame: number | undefined): Transform =>
  bends(item) && item.copy?.late && frame !== undefined
    ? transformAt(item, frame + item.copy.late)
    : t;

// Steps from the top leader down to the item, whose own transform is t. Leaders are sampled at the
// item's frame; outside its own range each holds its first or last pose.
function stepsTo(
  item: Leader,
  t: Transform,
  frame: number | undefined,
  width: number,
  height: number,
): Step[] {
  const placement = placementOf(item, t, width, height);
  const own: Step = { placement, view: turnOf(item, t, frame, width, height) };
  if (bends(item)) Object.assign(own, { bend: item.bendPermille, slides: !!item.copy });
  const leader = leaderOf(item);
  if (!leader) return [own];
  const chain = stepsTo(leader, poseAt(leader, frame), frame, width, height);
  if (!item.follow?.upright) return [...chain, own];
  const scene = sceneOf(leader, frame, width, height);
  return [{ ...own, placement: uprightIn(chain, placement, width, height, scene) }];
}

// Level and at its own size, at the point its place in the leader has on screen.
function uprightIn(
  chain: Step[],
  own: Placement,
  width: number,
  height: number,
  scene: readonly number[] | undefined,
): Placement {
  let { x, y } = own;
  if (scene || chain.some((step) => step.view)) {
    const matrix = matrixOf(chain, width, height, scene);
    const hidden = isBentMatrix(matrix) && !facesEye(matrix)([x, y]);
    const at = hidden ? undefined : projectPanel([[x, y, 0]], matrix)?.[0];
    // Behind the eye or round a drum's edge there is no such point, so nothing of it shows.
    return at ? { ...own, x: at[0], y: at[1] } : { ...own, scaleX: 0, scaleY: 0 };
  }
  for (const { placement: p } of chain.reverse()) {
    const dx = (x - width / 2) * p.scaleX;
    const dy = (y - height / 2) * p.scaleY;
    const [cos, sin] = [Math.cos(p.radians), Math.sin(p.radians)];
    x = p.x + dx * cos - dy * sin;
    y = p.y + dx * sin + dy * cos;
  }
  return { ...own, x, y };
}

// The flat part of its place on screen: turns in 3D and the camera are left out, but for the point an
// upright follower takes.
export const placements = (
  item: Leader,
  t: Transform,
  frame: number | undefined,
  width: number,
  height: number,
): Placement[] => stepsTo(item, t, frame, width, height).map((step) => step.placement);

// The middle of what it draws, in its own pixels; of its particles when it has nothing else.
function ownMiddle({ layers = [] }: Leader, t: Transform, width: number, height: number) {
  const points = panelPoints(layers, width, height, t.morphPermille ?? 0);
  if (points.length) return middleOf(points, width, height);
  const boxes = layers.flatMap((l) => boxCorners(l, layerBounds(l, width, height)));
  return middleOf(
    boxes.map(([x, y]) => [x, y, 0]),
    width,
    height,
  );
}

// Its own pixels to the screen, turns, camera and all.
export function panelMatrix(
  item: Leader,
  t: Transform,
  frame: number | undefined,
  width: number,
  height: number,
): PanelMatrix {
  const scene = sceneOf(item, frame, width, height);
  const matrix = matrixOf(stepsTo(item, t, frame, width, height), width, height, scene);
  if (!scene) return matrix;
  // Strokes thin out with distance; behind the eye nothing of it shows.
  const [, , w] = throughPanel(matrix, ownMiddle(item, t, width, height));
  if (w >= matrix.nearest) return { ...matrix, stretch: matrix.stretch / w };
  // The middle of a long item can pass the eye inside a drum while its ends still show.
  return matrix.bend ? matrix : { ...matrix, stretch: 0 };
}

// How far before the eye the middle of its top leader is, in pixels; undefined when that one isn't under
// the camera.
export function sceneDistance(
  item: Leader,
  frame: number,
  width: number,
  height: number,
): number | undefined {
  const top = topOf(item);
  if (!top.camera) return undefined;
  const t = top === item ? transformAt(item, frame) : heldPose(top, frame);
  const matrix = panelMatrix(top, t, frame, width, height);
  return throughPanel(matrix, ownMiddle(top, t, width, height))[2] / matrix.nearest;
}

// Whether the camera ever blurs it: itself, or the point an upright follower takes.
export function everBlurs(item: Leader): boolean {
  const { camera } = topOf(item);
  return camera !== undefined && cameraBlurs(camera);
}

// Gaussian blur radius in pixels at a screen point: |a * x + b * y + c|. A flat panel's distance runs
// straight across the screen as 1 / distance, and so does its blur.
export type FocusLine = readonly [a: number, b: number, c: number];
export type Softness = FocusLine | FocusCurve;

// How soft the item is at a frame, with the focus as it stands at focusFrame; undefined when the camera
// blurs nothing then, or what blurs evenly is behind the eye.
export function focusOf(
  item: Leader,
  t: Transform,
  frame: number | undefined,
  focusFrame: number | undefined,
  width: number,
  height: number,
): Softness | undefined {
  const { camera } = topOf(item);
  if (!camera) return undefined;
  const { zPermille, focusPermille, blurPermille } = cameraAt(camera, frame, focusFrame);
  if (blurPermille === 0) return undefined;
  const blur = (blurPermille * height) / 1000;
  // In w, where the point looked at is 1 away until zPermille moves the eye.
  const sharpAt = (nearest: number) =>
    Math.max(nearest, 1 + ((focusPermille - zPermille) * height * nearest) / 1000);
  if (underCamera(item) && !blursEvenly(item)) {
    const matrix = panelMatrix(item, t, frame, width, height);
    const strength = blur * sharpAt(matrix.nearest);
    const curve = isBentMatrix(matrix) && focusCurve(matrix, blur, strength);
    if (curve) return curve;
    const plane = acrossScreen(matrix);
    if (plane) return [-strength * plane[0], -strength * plane[1], blur - strength * plane[2]];
  }
  const { w, nearest } = distanceTo(
    item,
    t,
    ownMiddle(item, t, width, height),
    frame,
    width,
    height,
  );
  return w < nearest ? undefined : [0, 0, blur * (1 - sharpAt(nearest) / w)];
}

// Shapes with real depth have no one plane unless flat layers give them one, and particles face the eye.
const blursEvenly = ({ layers = [] }: Leader) =>
  (layers.some((l) => l.kind === "shape" && hasDepth(l.geometry)) && !layers.some(isFlat)) ||
  layers.every((l) => l.kind === "particles");

const poseAt = (leader: Leader, frame: number | undefined): Transform =>
  frame === undefined ? (leader.transform ?? IDENTITY_TRANSFORM) : heldPose(leader, frame);

// How far a point in the item's own pixels is, in w. All of an upright follower, and of what lies on
// it, is as far as the leader's point it sits on.
function distanceTo(
  item: Leader,
  t: Transform,
  point: Pt3,
  frame: number | undefined,
  width: number,
  height: number,
): { w: number; nearest: number } {
  if (underCamera(item)) {
    const scene = sceneOf(item, frame, width, height);
    const matrix = matrixOf(stepsTo(item, t, frame, width, height), width, height, scene);
    return { w: throughPanel(matrix, point)[2], nearest: matrix.nearest };
  }
  const leader = leaderOf(item)!;
  const { x, y } = placementOf(item, t, width, height);
  const at: Pt3 = item.follow!.upright ? [x, y, 0] : point;
  return distanceTo(leader, poseAt(leader, frame), at, frame, width, height);
}

// 1 / w over the screen for the plane flat layers lie on, as [a, b, c] of a * x + b * y + c; undefined
// for a plane seen edge-on.
function acrossScreen(matrix: PanelMatrix): FocusLine | undefined {
  const [a, b, c, d, e, f, g, h, i] = planeOf(matrix);
  const [p, q, r] = [d * h - e * g, b * g - a * h, a * e - b * d];
  const det = c * p + f * q + i * r;
  if (Math.abs(det) <= 1e-9 * Math.hypot(a, d) * Math.hypot(b, e)) return undefined;
  return [p / det, q / det, r / det];
}

// Whether a layer is painted into the item's picture: flat ones, and on a drum flat shapes too, so that
// their lines curve.
export const inPicture = (item: Leader, layer: GraphicsLayer): boolean =>
  isFlat(layer) || (layer.kind === "shape" && !hasDepth(layer.geometry) && isBent(item));

const ACROSS = 24;
const DOWN = 8;
// Places all over the layers' boxes, as a drum enlarges them by a different amount at each.
export const spotsOn = (
  layers: readonly GraphicsLayer[],
  width: number,
  height: number,
  morph = 0,
): Pt[] =>
  layers.flatMap((layer) => {
    const box = layerBounds(layer, width, height, morph);
    const [a, b, , d] = boxCorners(layer, box) as [Pt, Pt, Pt, Pt];
    return Array.from({ length: (ACROSS + 1) * (DOWN + 1) }, (_, n): Pt => {
      const [u, v] = [(n % (ACROSS + 1)) / ACROSS, Math.floor(n / (ACROSS + 1)) / DOWN];
      const at = (k: 0 | 1) => a[k] + (b[k] - a[k]) * u + (d[k] - a[k]) * v;
      return [at(0), at(1)];
    });
  });

// The most its flat layers are ever enlarged on screen, over every frame it shows whatever part is
// rendered, so a draft of a few frames draws them as a full render does.
export function panelMagnification(item: Leader, width: number, height: number): number {
  const bent = isBent(item);
  const flat = (item.layers ?? []).filter(
    (l) => l.kind !== "shape" || (bent && inPicture(item, l)),
  );
  const points = panelPoints(flat, width, height, 0);
  let spots: Pt[] = [];
  let spotsMorph: number | undefined;
  const end = item.range.out.value;
  const still = !item.keyframes?.length && !item.drift && !leaderMoves(item);
  let most = 0;
  const start = item.shownFrom ?? item.range.in.value;
  for (let frame = Math.min(start, end - 1); frame < end; frame++) {
    const t = transformAt(item, frame);
    const matrix = panelMatrix(item, t, frame, width, height);
    if (bent) {
      const morph = Math.min(MORPH_FORMS_MAX * 1000, Math.max(0, t.morphPermille ?? 0));
      if (morph !== spotsMorph) spots = spotsOn(flat, width, height, morph);
      spotsMorph = morph;
    }
    const here = isBentMatrix(matrix)
      ? magnificationOnDrum(spots, matrix, width, height)
      : magnification(points, matrix);
    most = Math.max(most, here);
    if (still) break;
  }
  return most;
}

// A turned leader turns about the middle of its layers, which a morph can move.
const morphLeads = (leader: Leader) => tilts(leader) && pivotMorphs(leader);

// What a follower takes from its leader, as in leaderKey: never its count, fade or drawing.
const INHERITED: ReadonlySet<TransformProperty> = new Set<TransformProperty>([
  "positionXPermille",
  "positionYPermille",
  "scaleXPermille",
  "scaleYPermille",
  "rotationMilliDegrees",
  "rotationXMilliDegrees",
  "rotationYMilliDegrees",
  "rotationZMilliDegrees",
  "pathPermille",
]);

// Whether anything above the item, the camera included, moves it.
export function leaderMoves(item: Leader): boolean {
  const leader = leaderOf(item);
  if (!leader) return !!item.camera && cameraMoves(item.camera);
  return (
    !!leader.keyframes?.some((k) => INHERITED.has(k.property)) ||
    (morphLeads(leader) && !!leader.keyframes?.some((k) => k.property === "morphPermille")) ||
    !!leader.drift ||
    leaderMoves(leader)
  );
}

// Equal keys mean the whole chain above the item, up to the camera and its focus, holds the same pose.
export function leaderKey(item: Leader, frame: number, focusFrame = frame): string {
  const above = keyAbove(item, frame, focusFrame);
  if (!bends(item) || !item.copy?.late) return above;
  return `/${turnKey(transformAt(item, frame + item.copy.late))}${above}`;
}

const turnKey = (t: Transform) =>
  `${t.rotationXMilliDegrees ?? 0}:${t.rotationYMilliDegrees ?? 0}:${t.rotationZMilliDegrees ?? 0}`;

function keyAbove(item: Leader, frame: number, focusFrame: number): string {
  const leader = leaderOf(item);
  if (!leader)
    return item.camera && cameraMoves(item.camera)
      ? `=${Object.values(cameraAt(item.camera, frame, focusFrame)).join(":")}`
      : "";
  const t = heldPose(leader, frame);
  const bend = bends(leader) ? `:${leader.bendPermille}` : "";
  const turn = tilts(leader)
    ? `/${turnKey(t)}:${morphLeads(leader) ? (t.morphPermille ?? 0) : 0}${bend}`
    : "";
  return `^${t.positionXPermille}:${t.positionYPermille}:${t.scaleXPermille}:${t.scaleYPermille}:${t.rotationMilliDegrees}:${t.pathPermille ?? 0}${turn}${leaderKey(leader, frame, focusFrame)}`;
}

// Attaches the sequence's camera to items with a depth, and each follower's chain of leaders, found among all the sequence's items: hidden leaders
// and leaders outside the rendered range still lead.
export function leaderAttacher(items: readonly TimelineItem[], camera?: Camera) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const leaderFor = (follow: Follow, seen: ReadonlySet<string>): Leader => {
    const found = byId.get(follow.itemId);
    if (!found || seen.has(found.id) || !("transform" in found))
      throw new Error(`Item ${follow.itemId} can't be followed`);
    const { range, transform, keyframes, drift } = found;
    const {
      follow: up,
      path,
      layers,
      perspectivePermille,
      depthPermille,
      bendPermille,
    }: Partial<GraphicsItem> = found.kind === "graphics" ? found : {};
    return {
      range,
      transform,
      keyframes,
      drift,
      path,
      layers,
      perspectivePermille,
      bendPermille,
      ...(found.kind === "graphics" && firstCopy(found)),
      ...(up
        ? { follow: up, leader: leaderFor(up, new Set([...seen, found.id])) }
        : camera && depthPermille !== undefined && { camera, depthPermille }),
    };
  };
  return <T extends TimelineItem>(item: T): T & { leader?: Leader; camera?: Camera } => {
    if (item.kind !== "graphics") return item;
    if (item.follow) return { ...item, leader: leaderFor(item.follow, new Set([item.id])) };
    return camera && item.depthPermille !== undefined ? { ...item, camera } : item;
  };
}
