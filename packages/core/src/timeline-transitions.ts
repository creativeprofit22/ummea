import { z } from "zod";
import type { Sequence, Track } from "./timeline";
import type { Path } from "./timeline-check";
import { type Asset, int, itemLength, type TimelineItem } from "./timeline-items";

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
  return Math.max(0, frames - item.sourceIn.value - itemLength(item));
}

export const shortfall = (need: number, have: number, side: "before" | "after", itemId: string) =>
  `Transition needs ${need} frames of source ${side} item ${itemId}'s ${side === "before" ? "in" : "out"} point; it has ${have} (${need - have} short)`;

const REMOVE_FIRST = "remove the transition first";

export function checkTransitions(
  track: Track,
  trackPath: Path,
  rate: Sequence["rate"],
  assets: ReadonlyMap<string, Asset>,
  issue: (message: string, path: Path) => void,
): void {
  if (track.kind !== "video" && track.kind !== "audio") return;
  const items = new Map(track.items.map((item) => [item.id, item]));
  const joinable: readonly string[] = track.kind === "video" ? ["video", "image"] : ["audio"];
  const used = new Map<string, number>();
  const outgoing = new Set<string>();
  const incoming = new Set<string>();
  track.transitions?.forEach((tr, n) => {
    const path = [...trackPath, "transitions", n];
    const from = items.get(tr.fromItemId);
    const to = items.get(tr.toItemId);
    if (!from || !to) {
      const missing = from ? tr.toItemId : tr.fromItemId;
      issue(
        `Transition ${tr.id} links item ${missing}, which is not on this track; ${REMOVE_FIRST}`,
        path,
      );
      return;
    }
    if (!joinable.includes(from.kind) || !joinable.includes(to.kind)) {
      issue(
        `A transition on a ${track.kind} track joins ${joinable.join(" or ")} items only`,
        path,
      );
      return;
    }
    if (from.range.out.value !== to.range.in.value) {
      issue(
        `Transition ${tr.id} needs item ${from.id} to end where item ${to.id} starts (frame ${from.range.out.value} vs ${to.range.in.value}); ${REMOVE_FIRST}`,
        path,
      );
      return;
    }
    if (outgoing.has(from.id) || incoming.has(to.id)) {
      issue(`The cut between items ${from.id} and ${to.id} already has a transition`, path);
      return;
    }
    outgoing.add(from.id);
    incoming.add(to.id);
    if (track.kind === "audio" && tr.kind !== "fade") {
      issue(`Audio transitions are crossfades: use kind "fade", not "${tr.kind}"`, [
        ...path,
        "kind",
      ]);
    }
    const { head, tail } = transitionWindow(tr.durationFrames);
    // Window halves on each item: `head` at the end of `from`, `tail` at the start of `to`.
    for (const [item, frames] of [
      [from, head],
      [to, tail],
    ] as const) {
      const total = (used.get(item.id) ?? 0) + frames;
      used.set(item.id, total);
      if (total > itemLength(item)) {
        issue(
          `Transition ${tr.id} is too long: item ${item.id} is ${itemLength(item)} frames, but the transitions on it need ${total}`,
          [...path, "durationFrames"],
        );
      }
    }
    for (const item of [from, to]) {
      if ((item.kind === "video" || item.kind === "audio") && item.source.kind === "sequence") {
        issue(`Transitions can't use nested-sequence items yet (item ${item.id})`, path);
        return;
      }
    }
    if (to.kind === "video" || to.kind === "audio") {
      if (to.sourceIn.value < head)
        issue(shortfall(head, to.sourceIn.value, "before", to.id), path);
    }
    if ((from.kind === "video" || from.kind === "audio") && from.source.kind === "asset") {
      const have = tailHandleFrames(from, assets.get(from.source.assetId)?.durationUs, rate);
      if (have !== null && have < tail) issue(shortfall(tail, have, "after", from.id), path);
    }
  });
}
