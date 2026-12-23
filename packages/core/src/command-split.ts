import type { Command } from "./command-schema";
import { captionDisplay } from "./caption-style";
import { CommandError } from "./command-error";
import { findItem, findSequence, transitionsOf } from "./command-lookup";
import { derivedItemId } from "./derived-id";
import { sampleKeyframes } from "./keyframes";
import { isPlayable, shiftDrift } from "./timeline-items";
import {
  sourceFrames,
  type Keyframe,
  type Project,
  type TimelineItem,
  type Track,
} from "./timeline";

const withEasing = (key: Keyframe, easing: string | undefined): Keyframe =>
  easing === undefined ? key : { ...key, easing };

// Keys inside [from, to] shifted to start at 0, plus rounded boundary keys where keys were cut off.
function sliceKeys(keys: readonly Keyframe[], from: number, to: number): Keyframe[] {
  const out: Keyframe[] = [];
  for (const property of new Set(keys.map((key) => key.property))) {
    const own = keys.filter((key) => key.property === property);
    const inside = own.filter((key) => key.frame >= from && key.frame <= to);
    const before = own.filter((key) => key.frame < from).at(-1);
    const sample = (frame: number) => Math.round(sampleKeyframes(own, property, frame)!);
    if (before && inside[0]?.frame !== from) {
      out.push(withEasing({ property, frame: 0, value: sample(from) }, before.easing));
    }
    for (const key of inside) out.push({ ...key, frame: key.frame - from });
    if (own.some((key) => key.frame > to) && inside.at(-1)?.frame !== to) {
      out.push({ property, frame: to - from, value: sample(to) });
    }
  }
  return out;
}

// Every field sliceItem changes besides range and sourceIn; reshape replays only these, so they must agree.
const SLICED_KEYS = ["keyframes", "drift", "fades", "words", "text"] as const;

type Sliceable = Exclude<TimelineItem, { kind: "midi" }>;
type Caption = Extract<TimelineItem, { kind: "caption" }>;

function assertSliceable(item: TimelineItem): asserts item is Sliceable {
  if (item.kind !== "midi") return;
  throw new CommandError(
    "invalid_command",
    `MIDI item ${item.id} can't be split or cut; move or remove it instead`,
  );
}

function sliceSourceIn(next: Sliceable, item: Sliceable, from: number): void {
  if (!isPlayable(next)) return;
  next.sourceIn = { ...next.sourceIn, value: next.sourceIn.value + sourceFrames(item, from) };
}

function sliceMotion(next: Sliceable, from: number, to: number): void {
  if (next.kind === "audio") return;
  if (next.keyframes) next.keyframes = sliceKeys(next.keyframes, from, to);
  if (next.drift) next.drift = shiftDrift(next.drift, -from);
}

// Each kept word keeps its line, so the text (and the SRT) holds exactly this piece's words.
function wordsWithin(caption: Caption, from: number, to: number) {
  const { breaks } = captionDisplay(caption);
  const lineOf = breaks.flatMap((count, line) => Array<number>(count).fill(line));
  return caption
    .words!.map((word, i) => ({ word, line: lineOf[i]! }))
    .filter(({ word }) => word.endFrame > from && word.startFrame < to);
}

function joinWords(kept: ReturnType<typeof wordsWithin>): string {
  return kept
    .map(({ word, line }, i) => {
      if (i === 0) return word.text;
      return (kept[i - 1]!.line === line ? " " : "\n") + word.text;
    })
    .join("");
}

function sliceCaption(next: Sliceable, item: Sliceable, from: number, to: number): void {
  if (item.kind !== "caption" || next.kind !== "caption" || !item.words?.length) return;
  const kept = wordsWithin(item, from, to);
  if (kept.length === 0) {
    // Nothing spoken here: draw falls back to the text, so keep it whole.
    delete next.words;
    return;
  }
  next.words = kept.map(({ word }) => ({
    ...word,
    startFrame: Math.max(word.startFrame, from) - from,
    endFrame: Math.min(word.endFrame, to) - from,
  }));
  next.text = joinWords(kept);
}

// A fade survives only on the piece that keeps that end of the item.
function sliceFades(next: Sliceable, from: number, to: number, length: number): void {
  if (next.kind !== "audio" || !next.fades) return;
  const inFrames = from === 0 ? Math.min(next.fades.inFrames, to - from) : 0;
  const outFrames = to === length ? Math.min(next.fades.outFrames, to - from) : 0;
  if (inFrames === 0 && outFrames === 0) delete next.fades;
  else next.fades = { inFrames, outFrames };
}

// The part of an item between two offsets from its start, as if it had been trimmed there.
export function sliceItem(item: TimelineItem, from: number, to: number): TimelineItem {
  assertSliceable(item);
  const next = structuredClone(item);
  const start = item.range.in.value;
  next.range = {
    in: { ...item.range.in, value: start + from },
    out: { ...item.range.out, value: start + to },
  };
  sliceSourceIn(next, item, from);
  sliceMotion(next, from, to);
  sliceCaption(next, item, from, to);
  sliceFades(next, from, to, item.range.out.value - start);
  return next;
}

export type Step = (command: Command) => void;

// Turns an item into its slice with trim and setProperty steps, so each part undoes exactly.
export function reshape(
  step: Step,
  sequenceId: string,
  item: TimelineItem,
  next: TimelineItem,
): void {
  const trim: Command = { type: "trimItem", sequenceId, itemId: item.id, range: next.range };
  if (isPlayable(item) && isPlayable(next) && item.sourceIn.value !== next.sourceIn.value) {
    trim.sourceIn = next.sourceIn;
  }
  const before = item as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  const changed = SLICED_KEYS.filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  step(trim);
  for (const key of changed) {
    step({ type: "setProperty", target: "item", id: item.id, key, value: after[key] });
  }
}

// Hands an item's outgoing transition to another item at the same index; `between` runs while it is detached.
export function moveOutgoing(
  step: Step,
  sequenceId: string,
  track: Track,
  fromItemId: string,
  toItemId: string,
  between: () => void = () => {},
): void {
  const all = transitionsOf(track);
  const outgoing = all.find((tr) => tr.fromItemId === fromItemId);
  if (outgoing) step({ type: "removeTransition", sequenceId, transitionId: outgoing.id });
  between();
  if (outgoing) {
    step({
      type: "addTransition",
      sequenceId,
      trackId: track.id,
      index: all.indexOf(outgoing),
      transition: { ...outgoing, fromItemId: toItemId },
    });
  }
}

export function splitItem(
  draft: Project,
  step: Step,
  command: Extract<Command, { type: "splitItem" }>,
): void {
  const { sequenceId, itemId, frame } = command;
  const sequence = findSequence(draft, sequenceId);
  const { track, index } = findItem(sequence, itemId);
  const item = structuredClone(track.items[index]!);
  const start = item.range.in.value;
  const end = item.range.out.value;
  if (frame <= start || frame >= end) {
    throw new CommandError(
      "invalid_command",
      `Frame ${frame} is not inside item ${itemId} (${start}-${end}); use a frame from ${start + 1} to ${end - 1}`,
    );
  }
  const left = sliceItem(item, 0, frame - start);
  const right = sliceItem(item, frame - start, end - start);
  right.id = command.newItemId ?? derivedItemId(`split:${itemId}:${frame}`);
  // The cut out of the item now belongs to the right piece.
  moveOutgoing(step, sequenceId, track, itemId, right.id, () => {
    reshape(step, sequenceId, item, left);
    step({ type: "addItem", sequenceId, trackId: track.id, index: index + 1, item: right });
  });
}
