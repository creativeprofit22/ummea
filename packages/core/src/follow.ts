// Where a graphics item that follows another item is drawn: as one more layer inside its leader.
import { IDENTITY_TRANSFORM, transformAt, type Keyed } from "./keyframes";
import type { TimelineItem, Transform } from "./timeline";
import type { Follow } from "./timeline-items";

// What a pose needs of an item. Its leader, with its own leader and so on, is attached for drawing.
export type Leader = Keyed & {
  range: { out: { value: number } };
  follow?: Follow | undefined;
  leader?: Leader | undefined;
};

// One step of the canvas transform: centre (pixels), then rotation, then scale.
export type Placement = { x: number; y: number; radians: number; scaleX: number; scaleY: number };

const placementOf = (t: Transform, width: number, height: number): Placement => ({
  x: width / 2 + (width * t.positionXPermille) / 1000,
  y: height / 2 + (height * t.positionYPermille) / 1000,
  radians: (t.rotationMilliDegrees / 1000 / 180) * Math.PI,
  scaleX: t.scaleXPermille / 1000,
  scaleY: t.scaleYPermille / 1000,
});

function leaderOf(item: Leader): Leader | undefined {
  if (item.follow && !item.leader)
    throw new Error(`The item to follow, ${item.follow.itemId}, was not attached for drawing`);
  return item.follow && item.leader;
}

// Keys hold past a leader's range by themselves, but a drift would run on.
const heldPose = (leader: Leader, frame: number): Transform =>
  transformAt(leader, Math.min(leader.range.out.value, Math.max(leader.range.in.value, frame)));

// Steps from the top leader down to the item, whose own transform is t. Leaders are sampled at the
// item's frame; outside its own range each holds its first or last pose.
export function placements(
  item: Leader,
  t: Transform,
  frame: number | undefined,
  width: number,
  height: number,
): Placement[] {
  const own = placementOf(t, width, height);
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

export function leaderMoves(item: Leader): boolean {
  const leader = leaderOf(item);
  return !!leader && (!!leader.keyframes?.length || !!leader.drift || leaderMoves(leader));
}

// Equal keys mean the whole chain above the item holds the same pose.
export function leaderKey(item: Leader, frame: number): string {
  const leader = leaderOf(item);
  if (!leader) return "";
  const t = heldPose(leader, frame);
  return `^${t.positionXPermille}:${t.positionYPermille}:${t.scaleXPermille}:${t.scaleYPermille}:${t.rotationMilliDegrees}${leaderKey(leader, frame)}`;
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
    const up = found.kind === "graphics" ? found.follow : undefined;
    return {
      range,
      transform,
      keyframes,
      drift,
      ...(up && { follow: up, leader: leaderFor(up, new Set([...seen, found.id])) }),
    };
  };
  return <T extends TimelineItem>(item: T): T & { leader?: Leader } =>
    item.kind === "graphics" && item.follow
      ? { ...item, leader: leaderFor(item.follow, new Set([item.id])) }
      : item;
}
