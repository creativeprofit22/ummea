import type { Command } from "./command-schema";
import { findItem, findSequence, findTrack, transitionsOf } from "./command-lookup";
import { reshape, sliceItem, type Step } from "./command-split";
import { derivedItemId } from "./derived-id";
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

function moveOutgoing(r: Ripple, fromItemId: string, toItemId: string): void {
  const all = transitionsOf(r.track);
  const outgoing = all.find((tr) => tr.fromItemId === fromItemId);
  if (!outgoing) return;
  const { sequenceId } = r;
  r.step({ type: "removeTransition", sequenceId, transitionId: outgoing.id });
  r.step({
    type: "addTransition",
    sequenceId,
    trackId: r.track.id,
    index: all.indexOf(outgoing),
    transition: { ...outgoing, fromItemId: toItemId },
  });
}

function splitAround(r: Ripple, item: TimelineItem): void {
  trimTail(r, item);
  const right = afterCut(r, item);
  right.id = derivedItemId(`ripple:${item.id}:${r.start}:${r.end}`);
  const index = findItem(r.sequence, item.id).index + 1;
  r.step({ type: "addItem", sequenceId: r.sequenceId, trackId: r.track.id, index, item: right });
  moveOutgoing(r, item.id, right.id);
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

export function rippleDelete(
  draft: Project,
  step: Step,
  command: Extract<Command, { type: "rippleDelete" }>,
): void {
  const { sequenceId, startFrame: start, endFrame: end } = command;
  const sequence = findSequence(draft, sequenceId);
  const tracks = command.trackIds.map((id) => findTrack(sequence, id));
  for (const track of tracks) rippleTrack({ step, sequence, sequenceId, track, start, end });
}
