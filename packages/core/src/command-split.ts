import type { z } from "zod";
import type { Command } from "./command-schema";
import { captionDisplay } from "./caption-style";
import { CommandError } from "./command-error";
import { findItem, findSequence, transitionsOf } from "./command-lookup";
import { derivedItemId } from "./derived-id";
import { DEFAULT_KEYFRAME_EASING, pruneKeys, sampleKeyframes, type Key } from "./keyframes";
import { soundKeyValues } from "./item-sound";
import { isEntering, isLeaving, unmarked } from "./item-transform";
import { easingSpec } from "./motion";
import { isPlayable, MAX_KEYFRAMES, shiftDrift, transformSchema } from "./timeline-items";
import {
  sourceFrames,
  type Keyframe,
  type Project,
  type TimelineItem,
  type Track,
} from "./timeline";

// What each keyed property may hold.
type KeyFields<P extends string> = Record<P, z.ZodNumber | z.ZodOptional<z.ZodNumber>>;

// The nearest whole value a key may hold: springs overshoot what some properties allow.
function keyValue(field: KeyFields<string>[string], value: number): number {
  const { minValue, maxValue } = "unwrap" in field ? field.unwrap() : field;
  const low = minValue ?? -Infinity;
  // minValue is exclusive for scales (positive).
  const min = field.safeParse(low).success ? low : low + 1;
  return Math.min(maxValue ?? Infinity, Math.max(min, Math.round(value)));
}

// Whether a cut segment can keep its easing: straight lines and single-step holds survive a cut.
function survivesCut(easing: string = DEFAULT_KEYFRAME_EASING): boolean {
  const spec = easingSpec(easing);
  if (spec?.kind === "cubicBezier") return spec.x1 === spec.y1 && spec.x2 === spec.y2;
  return spec?.kind === "linear" || (spec?.kind === "steps" && spec.n === 1);
}

// Marks a piece's keys with the moves it still holds: an entrance needs its landing and an exit its
// first key, or a later move would take a pose from the middle for the item's rest.
function markPiece(own: readonly Keyframe[], piece: Keyframe[], from: number, to: number) {
  const [first, landing] = [own.find(isEntering), own.filter(isEntering).at(-1)];
  const [leaving, last] = [own.find(isLeaving), own.filter(isLeaving).at(-1)];
  if (!landing && !leaving) return piece;
  const holds = (key: Keyframe | undefined) => !!key && key.frame >= from && key.frame <= to;
  const within = (frame: number, a: Keyframe, b: Keyframe) => frame >= a.frame && frame <= b.frame;
  return piece.map((k): Keyframe => {
    const key = unmarked(k);
    const enters = holds(landing) && within(key.frame + from, first!, landing!);
    const leaves = holds(leaving) && within(key.frame + from, leaving!, last!);
    if (!enters && !leaves) return key;
    return { ...key, move: enters && leaves ? "both" : enters ? "in" : "out" };
  });
}

// Keys inside [from, to] shifted to start at 0, plus rounded boundary keys where keys were cut off.
// A cut eased segment is keyed frame by frame, as its easing would otherwise start over.
export function sliceKeys<P extends string>(
  keys: readonly Key<P>[],
  from: number,
  to: number,
  fields: KeyFields<P>,
  most = MAX_KEYFRAMES,
): Key<P>[] {
  const pieces = [...new Set(keys.map((key) => key.property))].map((property) => {
    const own = keys.filter((key) => key.property === property);
    const inside = own.filter((key) => key.frame >= from && key.frame <= to);
    const before = own.filter((key) => key.frame < from).at(-1);
    const sample = (frame: number) =>
      keyValue(fields[property], sampleKeyframes(own, property, from + frame)!);
    const out: Key<P>[] = [];
    const cut = new Set<number>();
    if (before && inside[0]?.frame !== from) {
      cut.add(0);
      const { easing } = before;
      out.push({ property, frame: 0, value: sample(0), ...(easing !== undefined && { easing }) });
    }
    for (const key of inside) out.push({ ...key, frame: key.frame - from });
    if (own.some((key) => key.frame > to) && inside.at(-1)?.frame !== to) {
      cut.add(out.length - 1);
      out.push({ property, frame: to - from, value: sample(to - from) });
    }
    return { property, out, cut, sample };
  });
  let total = pieces.reduce((sum, { out }) => sum + out.length, 0);
  return pieces.flatMap(({ property, out, cut, sample }) =>
    out.flatMap((left, i) => {
      const right = out[i + 1];
      if (!right || !cut.has(i) || survivesCut(left.easing)) return [left];
      const frames = Array.from({ length: right.frame - left.frame + 1 }, (_, n) => left.frame + n);
      const baked = pruneKeys(
        frames.map((frame) => ({ property, frame, value: sample(frame), easing: "linear" })),
      ).slice(0, -1);
      if (total + baked.length - 1 > most) return [left];
      total += baked.length - 1;
      return baked;
    }),
  );
}

function sliceItemKeys(keys: readonly Keyframe[], from: number, to: number): Keyframe[] {
  const cut = sliceKeys(keys, from, to, transformSchema.shape) as Keyframe[];
  return [...new Set(keys.map((key) => key.property))].flatMap((property) => {
    const own = (list: readonly Keyframe[]) => list.filter((key) => key.property === property);
    return markPiece(own(keys), own(cut), from, to);
  });
}

// Every field sliceItem changes besides range and sourceIn; reshape replays only these, so they must agree.
const SLICED_KEYS = [
  "keyframes",
  "drift",
  "fades",
  "soundKeys",
  "words",
  "text",
  "repeat",
] as const;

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
  const repeat = next.kind === "graphics" ? next.repeat : undefined;
  if (repeat && (repeat.delayFrames || repeat.startFrame)) {
    // Copies stand at different times, so no one cut fits their keys: note the time played instead.
    const played = repeat.startFrame ?? 0;
    if (next.keyframes) next.keyframes = sliceItemKeys(next.keyframes, 0, played + to);
    if (played + from > 0) repeat.startFrame = played + from;
    return;
  }
  if (next.keyframes) next.keyframes = sliceItemKeys(next.keyframes, from, to);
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

function sliceSound(next: Sliceable, from: number, to: number): void {
  if (!isPlayable(next) || !next.soundKeys) return;
  next.soundKeys = sliceKeys(next.soundKeys, from, to, soundKeyValues);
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
  sliceSound(next, from, to);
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
  followSplit(draft, step, sequenceId, itemId, right.id, frame);
}

// After an item is cut at frame into itself and rightId: followers from the cut on follow the right
// piece, and those across it are cut too, so each part keeps its picture.
export function followSplit(
  draft: Project,
  step: Step,
  sequenceId: string,
  leaderId: string,
  rightId: string,
  frame: number,
): void {
  const followers = findSequence(draft, sequenceId).tracks.flatMap((track) =>
    track.items.flatMap(({ id, range, ...item }) =>
      item.kind === "graphics" && item.follow?.itemId === leaderId && range.out.value > frame
        ? [{ id, crosses: range.in.value < frame, follow: { ...item.follow, itemId: rightId } }]
        : [],
    ),
  );
  for (const { id, crosses, follow } of followers) {
    // Seeded by rightId, which newItemId can change, so a second split at this frame can't clash.
    const newItemId = derivedItemId(`follow:${id}:${rightId}`);
    if (crosses)
      splitItem(draft, step, { type: "splitItem", sequenceId, itemId: id, frame, newItemId });
    step({
      type: "setProperty",
      target: "item",
      id: crosses ? newItemId : id,
      key: "follow",
      value: follow,
    });
  }
}
