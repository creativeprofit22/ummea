import { z } from "zod";
import type { Sequence, Track } from "./timeline";
import type { Path } from "./timeline-check";
import { type Asset, int, itemLength, sourceFrames, type TimelineItem } from "./timeline-items";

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
export type TransitionKind = (typeof TRANSITION_KINDS)[number];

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
  rate: { numerator: number; denominator: number },
): number | null {
  if ((item.kind !== "video" && item.kind !== "audio") || durationUs == null) return null;
  const frames = Number(
    (BigInt(durationUs) * BigInt(rate.numerator)) / (BigInt(rate.denominator) * 1_000_000n),
  );
  const spare = frames - item.sourceIn.value - sourceFrames(item, itemLength(item));
  const ratio = item.kind === "audio" ? (item.timeRatio ?? 1) : 1;
  return Math.max(0, Math.floor(spare * ratio));
}

export const shortfall = (need: number, have: number, side: "before" | "after", itemId: string) =>
  `Transition needs ${need} frames of source ${side} item ${itemId}'s ${side === "before" ? "in" : "out"} point; it has ${have} (${need - have} short)`;

const REMOVE_FIRST = "remove the transition first";

type PlayableKind = "video" | "audio";
type Playable = Extract<TimelineItem, { kind: PlayableKind }>;
type Report = (message: string, path: Path) => void;

const isPlayable = (item: TimelineItem): item is Playable =>
  item.kind === "video" || item.kind === "audio";

const isNested = (item: TimelineItem) => isPlayable(item) && item.source.kind === "sequence";

// The two items a transition joins, or why it can't join them.
function resolveLink(
  tr: Transition,
  items: ReadonlyMap<string, TimelineItem>,
  trackKind: PlayableKind,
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
  path: Path,
  issue: Report,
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
  ctx: { rate: Sequence["rate"]; assets: ReadonlyMap<string, Asset>; path: Path; issue: Report },
): void {
  const { head, tail } = window;
  if (isPlayable(to)) {
    // Spare source before the in point, in timeline frames (stretched audio plays it longer).
    const ratio = to.kind === "audio" ? (to.timeRatio ?? 1) : 1;
    const have = Math.floor(to.sourceIn.value * ratio);
    if (have < head) ctx.issue(shortfall(head, have, "before", to.id), ctx.path);
  }
  if (!isPlayable(from) || from.source.kind !== "asset") return;
  const have = tailHandleFrames(from, ctx.assets.get(from.source.assetId)?.durationUs, ctx.rate);
  if (have !== null && have < tail) ctx.issue(shortfall(tail, have, "after", from.id), ctx.path);
}

export function checkTransitions(
  track: Track,
  trackPath: Path,
  rate: Sequence["rate"],
  assets: ReadonlyMap<string, Asset>,
  issue: Report,
): void {
  if (track.kind !== "video" && track.kind !== "audio") return;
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
      path,
      issue,
    );
    const nested = [from, to].find(isNested);
    if (nested) {
      issue(`Transitions can't use nested-sequence items yet (item ${nested.id})`, path);
      return;
    }
    checkHandles(from, to, window, { rate, assets, path, issue });
  });
}
