import { z } from "zod";
import { sampleKeyframes } from "./keyframes";
import { frameRangeSchema, rationalTimeSchema } from "./time-schema";
import { assetSchema, itemAssetId } from "./timeline-items";
import {
  projectSchema,
  sourceFrames,
  timelineItemSchema,
  trackSchema,
  transitionSchema,
  type Keyframe,
  type Project,
  type Sequence,
  type TimelineItem,
  type Track,
  type Transition,
} from "./timeline";

const index = z.int().nonnegative();

export const commandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("addAsset"), asset: assetSchema, index: index.optional() }).strict(),
  z.object({ type: z.literal("removeAsset"), assetId: z.uuid() }).strict(),
  z
    .object({ type: z.literal("addTrack"), sequenceId: z.uuid(), index, track: trackSchema })
    .strict(),
  z.object({ type: z.literal("removeTrack"), sequenceId: z.uuid(), trackId: z.uuid() }).strict(),
  z
    .object({
      type: z.literal("addItem"),
      sequenceId: z.uuid(),
      trackId: z.uuid(),
      index,
      item: timelineItemSchema,
    })
    .strict(),
  z.object({ type: z.literal("removeItem"), sequenceId: z.uuid(), itemId: z.uuid() }).strict(),
  z
    .object({
      type: z.literal("moveItem"),
      sequenceId: z.uuid(),
      itemId: z.uuid(),
      toTrackId: z.uuid(),
      toIndex: index,
      start: z.int().nonnegative(),
    })
    .strict(),
  z
    .object({
      type: z.literal("trimItem"),
      sequenceId: z.uuid(),
      itemId: z.uuid(),
      range: frameRangeSchema,
      sourceIn: rationalTimeSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("addTransition"),
      sequenceId: z.uuid(),
      trackId: z.uuid(),
      index: index.optional(),
      transition: transitionSchema,
    })
    .strict(),
  z
    .object({ type: z.literal("removeTransition"), sequenceId: z.uuid(), transitionId: z.uuid() })
    .strict(),
  z
    .object({
      type: z.literal("setProperty"),
      target: z.enum(["project", "sequence", "track", "item"]),
      id: z.uuid(),
      key: z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/, "Property key must be a plain name"),
      value: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("splitItem"),
      sequenceId: z.uuid(),
      itemId: z.uuid(),
      frame: z.int().positive().describe("Sequence frame to cut at, inside the item"),
      newItemId: z
        .uuid()
        .optional()
        .describe("Id for the right piece; omitted, it is derived from itemId and frame"),
    })
    .strict(),
  z
    .object({
      type: z.literal("rippleDelete"),
      sequenceId: z.uuid(),
      trackIds: z
        .array(z.uuid())
        .min(1)
        .refine((ids) => new Set(ids).size === ids.length, "trackIds must not repeat")
        .describe("Tracks to cut; later items on them move left, other tracks stay"),
      startFrame: z.int().nonnegative().describe("First sequence frame removed"),
      endFrame: z.int().positive().describe("First sequence frame kept (half-open range)"),
    })
    .strict()
    .refine((c) => c.endFrame > c.startFrame, {
      message: "endFrame must be after startFrame",
      path: ["endFrame"],
    }),
]);

export type Command = z.infer<typeof commandSchema>;

export type CommandErrorCode =
  | "invalid_command"
  | "unknown_sequence"
  | "unknown_track"
  | "unknown_item"
  | "unknown_transition"
  | "unknown_project"
  | "unknown_asset"
  | "asset_in_use"
  | "bad_index"
  | "structural_key"
  | "invalid_project";

export class CommandError extends Error {
  readonly code: CommandErrorCode;

  constructor(code: CommandErrorCode, message: string) {
    super(message);
    this.name = "CommandError";
    this.code = code;
  }
}

// These change shape or identity; dedicated commands handle them.
const structuralKeys = new Set(["id", "kind", "tracks", "items", "range", "transitions", "assets"]);

function findSequence(project: Project, id: string): Sequence {
  const sequence = project.sequences.find((s) => s.id === id);
  if (!sequence) throw new CommandError("unknown_sequence", `Sequence ${id} does not exist`);
  return sequence;
}

function findTrack(sequence: Sequence, id: string): Track {
  const track = sequence.tracks.find((t) => t.id === id);
  if (!track) throw new CommandError("unknown_track", `Track ${id} does not exist`);
  return track;
}

function findItem(sequence: Sequence, id: string): { track: Track; index: number } {
  for (const track of sequence.tracks) {
    const index = track.items.findIndex((item) => item.id === id);
    if (index >= 0) return { track, index };
  }
  throw new CommandError("unknown_item", `Item ${id} does not exist`);
}

type MediaTrack = Extract<Track, { kind: "video" | "audio" }>;

function findTransition(sequence: Sequence, id: string): { track: MediaTrack; index: number } {
  for (const track of sequence.tracks) {
    if (track.kind !== "video" && track.kind !== "audio") continue;
    const index = track.transitions?.findIndex((t) => t.id === id) ?? -1;
    if (index >= 0) return { track, index };
  }
  throw new CommandError("unknown_transition", `Transition ${id} does not exist`);
}

function checkIndex(index: number, length: number): void {
  if (index > length) {
    throw new CommandError("bad_index", `Index ${index} is past the end (${length})`);
  }
}

function findTarget(
  project: Project,
  target: "project" | "sequence" | "track" | "item",
  id: string,
): Record<string, unknown> {
  if (target === "project") {
    if (project.id !== id)
      throw new CommandError("unknown_project", `Project ${id} does not match`);
    return project;
  }
  for (const sequence of project.sequences) {
    if (target === "sequence" && sequence.id === id) return sequence;
    for (const track of sequence.tracks) {
      if (target === "track" && track.id === id) return track;
      for (const item of track.items) if (target === "item" && item.id === id) return item;
    }
  }
  const code: CommandErrorCode =
    target === "sequence"
      ? "unknown_sequence"
      : target === "track"
        ? "unknown_track"
        : "unknown_item";
  throw new CommandError(code, `${target} ${id} does not exist`);
}

// cyrb128: a small pure-JS hash (core also runs in the view, so no node:crypto), shaped as a v4 UUID.
export function derivedItemId(seed: string): string {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < seed.length; i++) {
    const k = seed.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  const hex = [h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, "0")).join("");
  const variant = ((parseInt(hex[16]!, 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}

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

// The part of an item between two offsets from its start, as if it had been trimmed there.
function sliceItem(item: TimelineItem, from: number, to: number): TimelineItem {
  if (item.kind === "midi") {
    throw new CommandError(
      "invalid_command",
      `MIDI item ${item.id} can't be split or cut; move or remove it instead`,
    );
  }
  const next = structuredClone(item);
  const start = item.range.in.value;
  const length = item.range.out.value - start;
  next.range = {
    in: { ...item.range.in, value: start + from },
    out: { ...item.range.out, value: start + to },
  };
  if (next.kind === "video" || next.kind === "audio") {
    next.sourceIn = { ...next.sourceIn, value: next.sourceIn.value + sourceFrames(item, from) };
  }
  if (next.kind !== "audio" && next.keyframes) next.keyframes = sliceKeys(next.keyframes, from, to);
  if (next.kind === "caption" && next.words) {
    next.words = next.words
      .filter((w) => w.endFrame > from && w.startFrame < to)
      .map((w) => ({
        ...w,
        startFrame: Math.max(w.startFrame, from) - from,
        endFrame: Math.min(w.endFrame, to) - from,
      }));
  }
  if (next.kind === "audio" && next.fades) {
    const inFrames = from === 0 ? Math.min(next.fades.inFrames, to - from) : 0;
    const outFrames = to === length ? Math.min(next.fades.outFrames, to - from) : 0;
    if (inFrames === 0 && outFrames === 0) delete next.fades;
    else next.fades = { inFrames, outFrames };
  }
  return next;
}

type Step = (command: Command) => void;

// Turns an item into its slice with trim and setProperty steps, so each part undoes exactly.
function reshape(step: Step, sequenceId: string, item: TimelineItem, next: TimelineItem): void {
  const trim: Command = { type: "trimItem", sequenceId, itemId: item.id, range: next.range };
  if (
    (item.kind === "video" || item.kind === "audio") &&
    (next.kind === "video" || next.kind === "audio") &&
    item.sourceIn.value !== next.sourceIn.value
  ) {
    trim.sourceIn = next.sourceIn;
  }
  const before = item as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  const changed = (["keyframes", "fades", "words"] as const).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  step(trim);
  for (const key of changed) {
    step({ type: "setProperty", target: "item", id: item.id, key, value: after[key] });
  }
}

const transitionsOf = (track: Track): Transition[] =>
  track.kind === "video" || track.kind === "audio" ? [...(track.transitions ?? [])] : [];

function splitItem(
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
  const all = transitionsOf(track);
  const outgoing = all.find((tr) => tr.fromItemId === itemId);
  const at = outgoing ? all.indexOf(outgoing) : -1;
  if (outgoing) step({ type: "removeTransition", sequenceId, transitionId: outgoing.id });
  reshape(step, sequenceId, item, left);
  step({ type: "addItem", sequenceId, trackId: track.id, index: index + 1, item: right });
  if (outgoing) {
    step({
      type: "addTransition",
      sequenceId,
      trackId: track.id,
      index: at,
      transition: { ...outgoing, fromItemId: right.id },
    });
  }
}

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

function rippleDelete(
  draft: Project,
  step: Step,
  command: Extract<Command, { type: "rippleDelete" }>,
): void {
  const { sequenceId, startFrame: start, endFrame: end } = command;
  const sequence = findSequence(draft, sequenceId);
  const tracks = command.trackIds.map((id) => findTrack(sequence, id));
  for (const track of tracks) rippleTrack({ step, sequence, sequenceId, track, start, end });
}

type Of<T extends Command["type"]> = Extract<Command, { type: T }>;
type Handler<T extends Command["type"]> = (draft: Project, command: Of<T>) => Command[];

function addAsset(draft: Project, command: Of<"addAsset">): Command[] {
  const at = command.index ?? draft.assets.length;
  checkIndex(at, draft.assets.length);
  draft.assets.splice(at, 0, command.asset);
  return [{ type: "removeAsset", assetId: command.asset.id }];
}

function removeAsset(draft: Project, command: Of<"removeAsset">): Command[] {
  const index = draft.assets.findIndex((a) => a.id === command.assetId);
  if (index < 0) {
    throw new CommandError("unknown_asset", `Asset ${command.assetId} does not exist`);
  }
  const users = draft.sequences.flatMap((s) =>
    s.tracks.flatMap((t) => t.items.filter((item) => itemAssetId(item) === command.assetId)),
  );
  if (users.length > 0) {
    throw new CommandError(
      "asset_in_use",
      `Asset ${command.assetId} is used by items ${users.map((i) => i.id).join(", ")}; remove them first`,
    );
  }
  const [asset] = draft.assets.splice(index, 1);
  return [{ type: "addAsset", asset: asset!, index }];
}

function addTrack(draft: Project, command: Of<"addTrack">): Command[] {
  const sequence = findSequence(draft, command.sequenceId);
  checkIndex(command.index, sequence.tracks.length);
  sequence.tracks.splice(command.index, 0, command.track);
  return [{ type: "removeTrack", sequenceId: command.sequenceId, trackId: command.track.id }];
}

function removeTrack(draft: Project, command: Of<"removeTrack">): Command[] {
  const sequence = findSequence(draft, command.sequenceId);
  const track = findTrack(sequence, command.trackId);
  const index = sequence.tracks.indexOf(track);
  sequence.tracks.splice(index, 1);
  return [{ type: "addTrack", sequenceId: command.sequenceId, index, track }];
}

function addItem(draft: Project, command: Of<"addItem">): Command[] {
  const sequence = findSequence(draft, command.sequenceId);
  const track = findTrack(sequence, command.trackId);
  checkIndex(command.index, track.items.length);
  (track.items as TimelineItem[]).splice(command.index, 0, command.item);
  return [{ type: "removeItem", sequenceId: command.sequenceId, itemId: command.item.id }];
}

function removeItem(draft: Project, command: Of<"removeItem">): Command[] {
  const sequence = findSequence(draft, command.sequenceId);
  const { track, index } = findItem(sequence, command.itemId);
  const [item] = track.items.splice(index, 1) as [TimelineItem];
  return [{ type: "addItem", sequenceId: command.sequenceId, trackId: track.id, index, item }];
}

function moveItem(draft: Project, command: Of<"moveItem">): Command[] {
  const sequence = findSequence(draft, command.sequenceId);
  const from = findItem(sequence, command.itemId);
  const to = findTrack(sequence, command.toTrackId);
  const [item] = from.track.items.splice(from.index, 1) as [TimelineItem];
  checkIndex(command.toIndex, to.items.length);
  const oldStart = item.range.in.value;
  const length = item.range.out.value - oldStart;
  item.range = {
    in: { ...item.range.in, value: command.start },
    out: { ...item.range.out, value: command.start + length },
  };
  (to.items as TimelineItem[]).splice(command.toIndex, 0, item);
  return [
    {
      type: "moveItem",
      sequenceId: command.sequenceId,
      itemId: item.id,
      toTrackId: from.track.id,
      toIndex: from.index,
      start: oldStart,
    },
  ];
}

function trimItem(draft: Project, command: Of<"trimItem">): Command[] {
  const sequence = findSequence(draft, command.sequenceId);
  const { track, index } = findItem(sequence, command.itemId);
  const item = track.items[index]!;
  const inverse: Command = {
    type: "trimItem",
    sequenceId: command.sequenceId,
    itemId: item.id,
    range: item.range,
  };
  item.range = command.range;
  if (!command.sourceIn) return [inverse];
  if (item.kind !== "video" && item.kind !== "audio") {
    throw new CommandError("invalid_command", `A ${item.kind} item has no sourceIn`);
  }
  inverse.sourceIn = item.sourceIn;
  item.sourceIn = command.sourceIn;
  return [inverse];
}

function addTransition(draft: Project, command: Of<"addTransition">): Command[] {
  const sequence = findSequence(draft, command.sequenceId);
  const track = findTrack(sequence, command.trackId);
  if (track.kind !== "video" && track.kind !== "audio") {
    throw new CommandError("invalid_command", `A ${track.kind} track has no transitions`);
  }
  const list = (track.transitions ??= []);
  const at = command.index ?? list.length;
  checkIndex(at, list.length);
  list.splice(at, 0, command.transition);
  return [
    {
      type: "removeTransition",
      sequenceId: command.sequenceId,
      transitionId: command.transition.id,
    },
  ];
}

function removeTransition(draft: Project, command: Of<"removeTransition">): Command[] {
  const sequence = findSequence(draft, command.sequenceId);
  const { track, index } = findTransition(sequence, command.transitionId);
  const [transition] = track.transitions!.splice(index, 1) as [Transition];
  if (track.transitions!.length === 0) delete track.transitions;
  return [
    { type: "addTransition", sequenceId: command.sequenceId, trackId: track.id, index, transition },
  ];
}

// Runs a compound command as a series of simple steps and collects their undo commands.
function compound<C extends Command>(
  run: (draft: Project, step: Step, command: C) => void,
): (draft: Project, command: C) => Command[] {
  return (draft, command) => {
    const inverse: Command[] = [];
    run(draft, (c) => inverse.unshift(...mutate(draft, c)), command);
    return inverse;
  };
}

function setProperty(draft: Project, command: Of<"setProperty">): Command[] {
  if (structuralKeys.has(command.key)) {
    throw new CommandError(
      "structural_key",
      `"${command.key}" cannot be set directly; use the add, remove, move or trim commands`,
    );
  }
  const target = findTarget(draft, command.target, command.id);
  const inverse: Command = { ...command, value: target[command.key] };
  if (!Object.hasOwn(target, command.key)) delete inverse.value;
  if (command.value === undefined) delete target[command.key];
  else target[command.key] = command.value;
  return [inverse];
}

const handlers: { [T in Command["type"]]: Handler<T> } = {
  addAsset,
  removeAsset,
  addTrack,
  removeTrack,
  addItem,
  removeItem,
  moveItem,
  trimItem,
  addTransition,
  removeTransition,
  splitItem: compound(splitItem),
  rippleDelete: compound(rippleDelete),
  setProperty,
};

// Mutates the draft (a private clone) and returns the commands that undo it, in undo order.
function mutate(draft: Project, command: Command): Command[] {
  return (handlers[command.type] as Handler<Command["type"]>)(draft, command as never);
}

// Validates once at the end, so a list may pass through invalid states (undoing a ripple does).
export function applyCommands(
  project: Project,
  commands: readonly Command[],
): { project: Project; inverse: Command[] } {
  const parsedCommands = commands.map((command) => {
    const parsed = commandSchema.safeParse(command);
    if (!parsed.success) throw new CommandError("invalid_command", z.prettifyError(parsed.error));
    return parsed.data;
  });
  const draft = structuredClone(project);
  const inverse: Command[] = [];
  for (const command of parsedCommands) inverse.unshift(...mutate(draft, structuredClone(command)));
  const parsed = projectSchema.safeParse(draft);
  if (!parsed.success) {
    throw new CommandError("invalid_project", z.prettifyError(parsed.error));
  }
  return { project: parsed.data, inverse };
}

export function applyCommand(
  project: Project,
  command: Command,
): { project: Project; inverse: Command[] } {
  return applyCommands(project, [command]);
}
