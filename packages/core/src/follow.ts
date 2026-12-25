// Where an item is drawn: on its path if it has one, and as one more layer inside its leader if it
// follows another item.
import { IDENTITY_TRANSFORM, transformAt, type Keyed } from "./keyframes";
import { pathPose } from "./path-travel";
import { firstCopy, withCopy, type Copy } from "./repeat";
import type { TimelineItem, Transform, TransformProperty } from "./timeline";
import type { Follow, PathTravel } from "./timeline-items";

// What a pose needs of an item. Its leader, with its own leader and so on, is attached for drawing.
export type Leader = Keyed & {
  range: { out: { value: number } };
  follow?: Follow | undefined;
  leader?: Leader | undefined;
  path?: PathTravel | undefined;
  // On a repeated item's copies, and on a leader standing for its first copy, with that copy's time.
  copy?: Copy | undefined;
  startFrame?: number | undefined;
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

// Steps from the top leader down to the item, whose own transform is t. Leaders are sampled at the
// item's frame; outside its own range each holds its first or last pose.
export function placements(
  item: Leader,
  t: Transform,
  frame: number | undefined,
  width: number,
  height: number,
): Placement[] {
  const own = placementOf(item, t, width, height);
  const leader = leaderOf(item);
  if (!leader) return [own];
  const pose =
    frame === undefined ? (leader.transform ?? IDENTITY_TRANSFORM) : heldPose(leader, frame);
  const chain = placements(leader, pose, frame, width, height);
  if (!item.follow?.upright) return [...chain, own];
  let { x, y } = own;
  for (const p of chain.reverse()) {
    const dx = (x - width / 2) * p.scaleX;
    const dy = (y - height / 2) * p.scaleY;
    const [cos, sin] = [Math.cos(p.radians), Math.sin(p.radians)];
    x = p.x + dx * cos - dy * sin;
    y = p.y + dx * sin + dy * cos;
  }
  return [{ ...own, x, y }];
}

// What a follower takes from its leader, as in leaderKey: never its count, fade, drawing or morph.
const INHERITED: ReadonlySet<TransformProperty> = new Set<TransformProperty>([
  "positionXPermille",
  "positionYPermille",
  "scaleXPermille",
  "scaleYPermille",
  "rotationMilliDegrees",
  "pathPermille",
]);

export function leaderMoves(item: Leader): boolean {
  const leader = leaderOf(item);
  return (
    !!leader &&
    (!!leader.keyframes?.some((k) => INHERITED.has(k.property)) ||
      !!leader.drift ||
      leaderMoves(leader))
  );
}

// Equal keys mean the whole chain above the item holds the same pose.
export function leaderKey(item: Leader, frame: number): string {
  const leader = leaderOf(item);
  if (!leader) return "";
  const t = heldPose(leader, frame);
  return `^${t.positionXPermille}:${t.positionYPermille}:${t.scaleXPermille}:${t.scaleYPermille}:${t.rotationMilliDegrees}:${t.pathPermille ?? 0}${leaderKey(leader, frame)}`;
}

// Attaches each follower's chain of leaders, found among all the sequence's items: hidden leaders
// and leaders outside the rendered range still lead.
export function leaderAttacher(items: readonly TimelineItem[]) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const leaderFor = (follow: Follow, seen: ReadonlySet<string>): Leader => {
    const found = byId.get(follow.itemId);
    if (!found || seen.has(found.id) || !("transform" in found))
      throw new Error(`Item ${follow.itemId} can't be followed`);
    const { range, transform, keyframes, drift } = found;
    const { follow: up, path } =
      found.kind === "graphics" ? found : { follow: undefined, path: undefined };
    return {
      range,
      transform,
      keyframes,
      drift,
      path,
      ...(found.kind === "graphics" && firstCopy(found)),
      ...(up && { follow: up, leader: leaderFor(up, new Set([...seen, found.id])) }),
    };
  };
  return <T extends TimelineItem>(item: T): T & { leader?: Leader } =>
    item.kind === "graphics" && item.follow
      ? { ...item, leader: leaderFor(item.follow, new Set([item.id])) }
      : item;
}
