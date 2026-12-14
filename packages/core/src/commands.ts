import { z } from "zod";
import { frameRangeSchema, rationalTimeSchema } from "./time-schema";
import {
  projectSchema,
  timelineItemSchema,
  trackSchema,
  transitionSchema,
  type Project,
  type Sequence,
  type TimelineItem,
  type Track,
  type Transition,
} from "./timeline";

const index = z.int().nonnegative();

export const commandSchema = z.discriminatedUnion("type", [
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
]);

export type Command = z.infer<typeof commandSchema>;

export type CommandErrorCode =
  | "invalid_command"
  | "unknown_sequence"
  | "unknown_track"
  | "unknown_item"
  | "unknown_transition"
  | "unknown_project"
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
const structuralKeys = new Set(["id", "kind", "tracks", "items", "range", "transitions"]);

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

// Mutates the draft (a private clone) and returns the command that undoes it.
function mutate(draft: Project, command: Command): Command {
  switch (command.type) {
    case "addTrack": {
      const sequence = findSequence(draft, command.sequenceId);
      checkIndex(command.index, sequence.tracks.length);
      sequence.tracks.splice(command.index, 0, command.track);
      return { type: "removeTrack", sequenceId: command.sequenceId, trackId: command.track.id };
    }
    case "removeTrack": {
      const sequence = findSequence(draft, command.sequenceId);
      const track = findTrack(sequence, command.trackId);
      const index = sequence.tracks.indexOf(track);
      sequence.tracks.splice(index, 1);
      return { type: "addTrack", sequenceId: command.sequenceId, index, track };
    }
    case "addItem": {
      const sequence = findSequence(draft, command.sequenceId);
      const track = findTrack(sequence, command.trackId);
      checkIndex(command.index, track.items.length);
      (track.items as TimelineItem[]).splice(command.index, 0, command.item);
      return { type: "removeItem", sequenceId: command.sequenceId, itemId: command.item.id };
    }
    case "removeItem": {
      const sequence = findSequence(draft, command.sequenceId);
      const { track, index } = findItem(sequence, command.itemId);
      const [item] = track.items.splice(index, 1) as [TimelineItem];
      return {
        type: "addItem",
        sequenceId: command.sequenceId,
        trackId: track.id,
        index,
        item,
      };
    }
    case "moveItem": {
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
      return {
        type: "moveItem",
        sequenceId: command.sequenceId,
        itemId: item.id,
        toTrackId: from.track.id,
        toIndex: from.index,
        start: oldStart,
      };
    }
    case "trimItem": {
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
      if (command.sourceIn) {
        if (item.kind !== "video" && item.kind !== "audio") {
          throw new CommandError("invalid_command", `A ${item.kind} item has no sourceIn`);
        }
        inverse.sourceIn = item.sourceIn;
        item.sourceIn = command.sourceIn;
      }
      return inverse;
    }
    case "addTransition": {
      const sequence = findSequence(draft, command.sequenceId);
      const track = findTrack(sequence, command.trackId);
      if (track.kind !== "video" && track.kind !== "audio") {
        throw new CommandError("invalid_command", `A ${track.kind} track has no transitions`);
      }
      const list = (track.transitions ??= []);
      const at = command.index ?? list.length;
      checkIndex(at, list.length);
      list.splice(at, 0, command.transition);
      return {
        type: "removeTransition",
        sequenceId: command.sequenceId,
        transitionId: command.transition.id,
      };
    }
    case "removeTransition": {
      const sequence = findSequence(draft, command.sequenceId);
      const { track, index } = findTransition(sequence, command.transitionId);
      const [transition] = track.transitions!.splice(index, 1) as [Transition];
      if (track.transitions!.length === 0) delete track.transitions;
      return {
        type: "addTransition",
        sequenceId: command.sequenceId,
        trackId: track.id,
        index,
        transition,
      };
    }
    case "setProperty": {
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
      return inverse;
    }
  }
}

export function applyCommand(
  project: Project,
  command: Command,
): { project: Project; inverse: Command } {
  const parsedCommand = commandSchema.safeParse(command);
  if (!parsedCommand.success) {
    throw new CommandError("invalid_command", z.prettifyError(parsedCommand.error));
  }
  const draft = structuredClone(project);
  const inverse = mutate(draft, structuredClone(parsedCommand.data));
  const parsed = projectSchema.safeParse(draft);
  if (!parsed.success) {
    throw new CommandError("invalid_project", z.prettifyError(parsed.error));
  }
  return { project: parsed.data, inverse };
}

export function applyCommands(
  project: Project,
  commands: readonly Command[],
): { project: Project; inverse: Command[] } {
  const inverse: Command[] = [];
  let current = project;
  for (const command of commands) {
    const result = applyCommand(current, command);
    current = result.project;
    inverse.push(result.inverse);
  }
  return { project: current, inverse: inverse.reverse() };
}
