import type { Command } from "./command-schema";
import { findItem, findSequence, findTrack, transitionsOf } from "./command-lookup";
import {
  followSplit,
  moveOutgoing,
  reshape,
  sliceItem,
  sliceKeys,
  type Step,
} from "./command-split";
import { derivedItemId } from "./derived-id";
import { MAX_KEYFRAMES } from "./item-transform";
import { cameraFields, type CameraKey } from "./scene-camera";
import { cutPlanParts } from "./sequence-plan";
import type { Project, Sequence, TimelineItem, Track } from "./timeline";

// Where an item sits against the cut [start, end): "span" covers it on both sides.
type Overlap = "before" | "removed" | "tail" | "span" | "head" | "after";

function overlapOf(item: TimelineItem, start: number, end: number): Overlap {
  const a = item.range.in.value;
  const b = item.range.out.value;
  if (a >= start && b <= end) return "removed";
  if (a < start && b > end) return "span";
  if (a < start && b > start) return "tail";
  if (a >= start && a < end) return "head";
  return a >= end ? "after" : "before";
}

type Ripple = {
  step: Step;
  sequence: Sequence;
  sequenceId: string;
  track: Track;
  start: number;
  end: number;
  // The items cut in two so far, with their right pieces.
  pieces: { itemId: string; rightId: string }[];
};

// A span's out point survives, so its outgoing transition moves to the right piece instead.
const cutsFrom = new Set<Overlap>(["removed", "tail"]);
const cutsTo = new Set<Overlap>(["removed", "head"]);

function dropCutTransitions(r: Ripple, overlaps: Map<string, Overlap>): void {
  for (const tr of transitionsOf(r.track)) {
    const from = overlaps.get(tr.fromItemId);
    const to = overlaps.get(tr.toItemId);
    const touched = (from && cutsFrom.has(from)) || (to && cutsTo.has(to));
    if (touched)
      r.step({ type: "removeTransition", sequenceId: r.sequenceId, transitionId: tr.id });
  }
}

// The part of the item after the cut, pulled left to start where the cut began.
function afterCut(r: Ripple, item: TimelineItem): TimelineItem {
  const a = item.range.in.value;
  const b = item.range.out.value;
  const next = sliceItem(item, r.end - a, b - a);
  next.range = {
    in: { ...next.range.in, value: r.start },
    out: { ...next.range.out, value: b - (r.end - r.start) },
  };
  return next;
}

function trimTail(r: Ripple, item: TimelineItem): void {
  reshape(r.step, r.sequenceId, item, sliceItem(item, 0, r.start - item.range.in.value));
}

function splitAround(r: Ripple, item: TimelineItem): void {
  trimTail(r, item);
  const right = afterCut(r, item);
  right.id = derivedItemId(`ripple:${item.id}:${r.start}:${r.end}`);
  const index = findItem(r.sequence, item.id).index + 1;
  r.step({ type: "addItem", sequenceId: r.sequenceId, trackId: r.track.id, index, item: right });
  moveOutgoing(r.step, r.sequenceId, r.track, item.id, right.id);
  r.pieces.push({ itemId: item.id, rightId: right.id });
}

function trimHead(r: Ripple, item: TimelineItem): void {
  reshape(r.step, r.sequenceId, item, afterCut(r, item));
}

function shiftLeft(r: Ripple, item: TimelineItem): void {
  r.step({
    type: "moveItem",
    sequenceId: r.sequenceId,
    itemId: item.id,
    toTrackId: r.track.id,
    toIndex: findItem(r.sequence, item.id).index,
    start: item.range.in.value - (r.end - r.start),
  });
}

const leave = (): void => {};
const rippleItem: Record<Overlap, (r: Ripple, item: TimelineItem) => void> = {
  before: leave,
  removed: leave,
  tail: trimTail,
  span: splitAround,
  head: trimHead,
  after: shiftLeft,
};

function rippleTrack(r: Ripple): void {
  const items = structuredClone(r.track.items) as TimelineItem[];
  const overlaps = new Map(items.map((item) => [item.id, overlapOf(item, r.start, r.end)]));
  dropCutTransitions(r, overlaps);
  for (const item of items) {
    if (overlaps.get(item.id) === "removed") {
      r.step({ type: "removeItem", sequenceId: r.sequenceId, itemId: item.id });
    }
  }
  for (const item of items) rippleItem[overlaps.get(item.id)!](r, item);
}

// The camera's keys with the frames [start, end) taken out. The last frame before the cut holds, so the
// view jumps at the join instead of sweeping there.
function cutCameraKeys(keys: readonly CameraKey[], start: number, end: number): CameraKey[] {
  const properties = [...new Set(keys.map((key) => key.property))];
  // A cut eased move is keyed frame by frame while there is room for it.
  let spare = MAX_KEYFRAMES - keys.length - 4 * properties.length;
  return properties.flatMap((property) => {
    const own = keys.filter((key) => key.property === property);
    if (own.at(-1)!.frame < start) return own;
    if (own[0]!.frame >= end)
      return own.map((key) => ({ ...key, frame: key.frame - (end - start) }));
    const slice = (from: number, to: number): CameraKey[] => {
      const inside = own.filter((key) => key.frame >= from && key.frame <= to).length;
      const cut = sliceKeys(own, from, to, cameraFields, inside + 2 + Math.max(0, spare));
      spare -= Math.max(0, cut.length - inside - 2);
      return cut;
    };
    const left = start > 0 ? slice(0, start - 1) : [];
    const right = slice(end, Math.max(end, own.at(-1)!.frame));
    return [
      ...left.map((key) => (key.frame === start - 1 ? { ...key, easing: "steps(1)" } : key)),
      ...right.map((key) => ({ ...key, frame: key.frame + start })),
    ];
  });
}

// Whether the camera moves the item: it has a depth, or its top leader does. Upright followers count,
// as the camera moves the point they take.
function filmed(item: TimelineItem, byId: ReadonlyMap<string, TimelineItem>): boolean {
  const seen = new Set<string>();
  let top: TimelineItem | undefined = item;
  while (top?.kind === "graphics" && top.follow && !seen.has(top.id)) {
    seen.add(top.id);
    top = byId.get(top.follow.itemId);
  }
  return top?.kind === "graphics" && !top.follow && top.depthPermille !== undefined;
}

type SequenceCut = Omit<Ripple, "track" | "pieces">;

const filledTracks = ({ tracks }: Sequence) => tracks.filter((track) => track.items.length > 0);

// Only when the cut covers every track with items under the camera, whatever other tracks stay. With no
// such items, every track with items must be cut.
function rippleCamera(r: SequenceCut, cutTracks: readonly Track[]): void {
  const { camera, tracks } = r.sequence;
  if (!camera?.keyframes?.length) return;
  const byId = new Map(tracks.flatMap((track) => track.items.map((item) => [item.id, item])));
  const underIt = tracks.filter((track) => track.items.some((item) => filmed(item, byId)));
  const needed = underIt.length ? underIt : filledTracks(r.sequence);
  if (needed.some((track) => !cutTracks.includes(track))) return;
  const keyframes = cutCameraKeys(camera.keyframes, r.start, r.end);
  if (JSON.stringify(keyframes) === JSON.stringify(camera.keyframes)) return;
  const value = { ...camera, keyframes };
  r.step({ type: "setProperty", target: "sequence", id: r.sequenceId, key: "camera", value });
}

// Only when the cut covers every track with items, as otherwise the video may keep its length.
function ripplePlan(r: SequenceCut, cutTracks: readonly Track[]): void {
  const { plan } = r.sequence;
  if (!plan || filledTracks(r.sequence).some((track) => !cutTracks.includes(track))) return;
  const parts = cutPlanParts(plan.parts, r.start, r.end);
  if (JSON.stringify(parts) === JSON.stringify(plan.parts)) return;
  const value = { ...plan, parts };
  r.step({ type: "setProperty", target: "sequence", id: r.sequenceId, key: "plan", value });
}

export function rippleDelete(
  draft: Project,
  step: Step,
  command: Extract<Command, { type: "rippleDelete" }>,
): void {
  const { sequenceId, startFrame: start, endFrame: end } = command;
  const sequence = findSequence(draft, sequenceId);
  const tracks = command.trackIds.map((id) => findTrack(sequence, id));
  const cut = { step, sequence, sequenceId, start, end };
  rippleCamera(cut, tracks);
  ripplePlan(cut, tracks);
  const pieces: Ripple["pieces"] = [];
  for (const track of tracks) rippleTrack({ ...cut, track, pieces });
  // Once every track is cut, so followers are where they end up, on these tracks or others.
  for (const { itemId, rightId } of pieces)
    followSplit(draft, step, sequenceId, itemId, rightId, start);
}
