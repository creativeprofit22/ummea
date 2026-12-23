import { z } from "zod";
import type { Sequence, Track } from "./timeline";
import type { Path, ProjectCheckContext } from "./timeline-check";
import { type FrameRate, microsecondsToFrames } from "./time";
import {
  hasTransitions,
  int,
  isPlayable,
  itemLength,
  sourceFrames,
  type TimelineItem,
} from "./timeline-items";

// FFmpeg xfade names present in 6.1 too (CI runs Ubuntu's FFmpeg); directions are in the name.
export const TRANSITION_KINDS = [
  "fade",
  "dissolve",
  "fadeblack",
  "fadewhite",
  ...(["wipe", "slide", "smooth"] as const).flatMap(
    (k) => [`${k}left`, `${k}right`, `${k}up`, `${k}down`] as const,
  ),
  "circleopen",
  "circleclose",
  "zoomin",
  "pixelize",
  "radial",
  "hblur",
  "distance",
] as const;

// A transition sits on the cut between two adjacent items and is filled from source beyond their
// edges (handles), so no item moves: see transitionWindow.
export const transitionSchema = z
  .object({
    id: z.uuid(),
    fromItemId: z.uuid(),
    toItemId: z.uuid(),
    kind: z.enum(TRANSITION_KINDS),
    durationFrames: int.positive().max(100_000),
  })
  .strict();

export const transitionsField = z.array(transitionSchema).max(1000).optional();

export type Transition = z.infer<typeof transitionSchema>;

// A cut at frame c with d frames covers [c - head, c + tail): the incoming item shows `head` frames
// of source before its in point, the outgoing item `tail` frames after its out point.
export function transitionWindow(durationFrames: number): { head: number; tail: number } {
  const tail = Math.floor(durationFrames / 2);
  return { head: durationFrames - tail, tail };
}

// Whole frames of source after an item's out point, given the source length; null when unknown.
export function tailHandleFrames(
  item: TimelineItem,
  durationUs: number | null | undefined,
  rate: FrameRate,
): number | null {
  if (!isPlayable(item) || durationUs == null) return null;
  const frames = microsecondsToFrames(durationUs, rate, "floor");
  const spare = frames - item.sourceIn.value - sourceFrames(item, itemLength(item));
  const ratio = item.kind === "audio" ? (item.timeRatio ?? 1) : 1;
  return Math.max(0, Math.floor(spare * ratio));
}

export const shortfall = (need: number, have: number, side: "before" | "after", itemId: string) =>
  `Transition needs ${need} frames of source ${side} item ${itemId}'s ${side === "before" ? "in" : "out"} point; it has ${have} (${need - have} short)`;

const REMOVE_FIRST = "remove the transition first";

export type TransitionCheckContext = Pick<ProjectCheckContext, "assets" | "issue"> & {
  rate: Sequence["rate"];
};
type TransitionAt = TransitionCheckContext & { path: Path };

const isNested = (item: TimelineItem) => isPlayable(item) && item.source.kind === "sequence";

// The two items a transition joins, or why it can't join them.
function resolveLink(
  tr: Transition,
  items: ReadonlyMap<string, TimelineItem>,
  trackKind: "video" | "audio",
  joinable: readonly string[],
): string | readonly [TimelineItem, TimelineItem] {
  const from = items.get(tr.fromItemId);
  const to = items.get(tr.toItemId);
  if (!from || !to) {
    const missing = from ? tr.toItemId : tr.fromItemId;
    return `Transition ${tr.id} links item ${missing}, which is not on this track; ${REMOVE_FIRST}`;
  }
  if (!joinable.includes(from.kind) || !joinable.includes(to.kind)) {
    return `A transition on a ${trackKind} track joins ${joinable.join(" or ")} items only`;
  }
  if (from.range.out.value !== to.range.in.value) {
    return `Transition ${tr.id} needs item ${from.id} to end where item ${to.id} starts (frame ${from.range.out.value} vs ${to.range.in.value}); ${REMOVE_FIRST}`;
  }
  return [from, to];
}

// Adds each window half to its item's running total and reports any item it overflows.
function checkWindowLengths(
  tr: Transition,
  halves: readonly (readonly [TimelineItem, number])[],
  used: Map<string, number>,
  { path, issue }: Pick<TransitionAt, "path" | "issue">,
): void {
  for (const [item, frames] of halves) {
    const total = (used.get(item.id) ?? 0) + frames;
    used.set(item.id, total);
    if (total > itemLength(item)) {
      issue(
        `Transition ${tr.id} is too long: item ${item.id} is ${itemLength(item)} frames, but the transitions on it need ${total}`,
        [...path, "durationFrames"],
      );
    }
  }
}

function checkHandles(
  from: TimelineItem,
  to: TimelineItem,
  window: { head: number; tail: number },
  ctx: TransitionAt,
): void {
  const { head, tail } = window;
  if (isPlayable(to)) {
    // Counted in source frames, exactly as render reads them before the in point.
    const need = sourceFrames(to, head);
    const have = to.sourceIn.value;
    if (have < need) ctx.issue(shortfall(need, have, "before", to.id), ctx.path);
  }
  if (!isPlayable(from) || from.source.kind !== "asset") return;
  const have = tailHandleFrames(from, ctx.assets.get(from.source.assetId)?.durationUs, ctx.rate);
  if (have !== null && have < tail) ctx.issue(shortfall(tail, have, "after", from.id), ctx.path);
}

const blendName = (item: TimelineItem) =>
  item.kind === "video" || item.kind === "image" ? (item.blend ?? "normal") : "normal";

// Transitions joining items of different blend modes: a chain renders with its first item's mode only.
// Not part of checkTransitions, which runs on load: old saves may already hold a mismatch.
export function blendMismatches(sequences: readonly Sequence[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const track of sequences.flatMap((s) => s.tracks)) {
    if (!hasTransitions(track) || !track.transitions) continue;
    const items = new Map(track.items.map((item) => [item.id, item]));
    for (const tr of track.transitions) {
      const from = items.get(tr.fromItemId);
      const to = items.get(tr.toItemId);
      if (!from || !to || blendName(from) === blendName(to)) continue;
      found.set(
        `${tr.id} ${blendName(from)} ${blendName(to)}`,
        `Items ${from.id} (blend ${blendName(from)}) and ${to.id} (blend ${blendName(to)}) are joined by a transition, so they need the same blend: set it on every clip in the chain, in one batch of commands`,
      );
    }
  }
  return found;
}

export function checkTransitions(track: Track, trackPath: Path, ctx: TransitionCheckContext): void {
  if (!hasTransitions(track)) return;
  const { issue } = ctx;
  const trackKind = track.kind;
  const items = new Map(track.items.map((item) => [item.id, item]));
  const joinable: readonly string[] = trackKind === "video" ? ["video", "image"] : ["audio"];
  const used = new Map<string, number>();
  const outgoing = new Set<string>();
  const incoming = new Set<string>();
  track.transitions?.forEach((tr, n) => {
    const path = [...trackPath, "transitions", n];
    const link = resolveLink(tr, items, trackKind, joinable);
    if (typeof link === "string") {
      issue(link, path);
      return;
    }
    const [from, to] = link;
    if (outgoing.has(from.id) || incoming.has(to.id)) {
      issue(`The cut between items ${from.id} and ${to.id} already has a transition`, path);
      return;
    }
    outgoing.add(from.id);
    incoming.add(to.id);
    if (trackKind === "audio" && tr.kind !== "fade") {
      issue(`Audio transitions are crossfades: use kind "fade", not "${tr.kind}"`, [
        ...path,
        "kind",
      ]);
    }
    const window = transitionWindow(tr.durationFrames);
    // Window halves on each item: `head` at the end of `from`, `tail` at the start of `to`.
    checkWindowLengths(
      tr,
      [
        [from, window.head],
        [to, window.tail],
      ],
      used,
      { path, issue },
    );
    const nested = [from, to].find(isNested);
    if (nested) {
      issue(`Transitions can't use nested-sequence items yet (item ${nested.id})`, path);
      return;
    }
    checkHandles(from, to, window, { ...ctx, path });
  });
}
