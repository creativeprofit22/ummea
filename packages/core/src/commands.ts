import { z } from "zod";
import { bendMismatches } from "./bend-check";
import { CommandError } from "./command-error";
import {
  checkIndex,
  findItem,
  findSequence,
  findTarget,
  findTrack,
  findTransition,
} from "./command-lookup";
import { rippleDelete } from "./command-ripple";
import { commandSchema, type Command } from "./command-schema";
import { splitItem, type Step } from "./command-split";
import { solidLayers } from "./form-ends";
import { textDepthMismatches } from "./path-travel";
import { sceneMismatches } from "./scene-camera";
import { projectStyle } from "./style-preset";
import { toneMismatches } from "./item-sound";
import { blendMismatches } from "./timeline-transitions";
import { hasTransitions, isPlayable, itemAssetId } from "./timeline-items";
import { projectSchema, type Project, type TimelineItem, type Transition } from "./timeline";

export { commandSchema, type Command } from "./command-schema";
export { CommandError } from "./command-error";
export { derivedItemId } from "./derived-id";

// These change shape, identity or the source offset; dedicated commands handle them.
const structuralKeys = new Set([
  "id",
  "kind",
  "sequences",
  "tracks",
  "items",
  "source",
  "range",
  "sourceIn",
  "transitions",
  "assets",
]);

type Of<T extends Command["type"]> = Extract<Command, { type: T }>;
type Handler<T extends Command["type"]> = (draft: Project, command: Of<T>) => Command[];

function addAsset(draft: Project, command: Of<"addAsset">): Command[] {
  const at = command.index ?? draft.assets.length;
  checkIndex(at, draft.assets.length);
  draft.assets.splice(at, 0, command.asset);
  return [{ type: "removeAsset", assetId: command.asset.id }];
}

const usesAsset = (item: TimelineItem, assetId: string) =>
  itemAssetId(item) === assetId ||
  (item.kind === "graphics" &&
    item.layers.some(
      (l) =>
        (l.kind === "lottie" && l.assetId === assetId) ||
        solidLayers(l).some(
          ({ layer }) =>
            "texture" in layer &&
            layer.texture?.kind === "image" &&
            layer.texture.assetId === assetId,
        ),
    ));

function removeAsset(draft: Project, command: Of<"removeAsset">): Command[] {
  const index = draft.assets.findIndex((a) => a.id === command.assetId);
  if (index < 0) {
    throw new CommandError("unknown_asset", `Asset ${command.assetId} does not exist`);
  }
  const users = draft.sequences.flatMap((s) =>
    s.tracks.flatMap((t) => t.items.filter((item) => usesAsset(item, command.assetId))),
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
  if (!isPlayable(item)) {
    throw new CommandError("invalid_command", `A ${item.kind} item has no sourceIn`);
  }
  inverse.sourceIn = item.sourceIn;
  item.sourceIn = command.sourceIn;
  return [inverse];
}

function addTransition(draft: Project, command: Of<"addTransition">): Command[] {
  const sequence = findSequence(draft, command.sequenceId);
  const track = findTrack(sequence, command.trackId);
  if (!hasTransitions(track)) {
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
  // Undo and redo replay history that may predate a new-edit rule.
  { replay = false }: { replay?: boolean } = {},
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
  if (!replay) {
    for (const mismatches of [
      blendMismatches,
      sceneMismatches,
      textDepthMismatches,
      bendMismatches,
      toneMismatches,
    ]) {
      const before = mismatches(project.sequences);
      for (const [key, message] of mismatches(parsed.data.sequences)) {
        if (!before.has(key)) throw new CommandError("invalid_project", message);
      }
    }
  }
  // A bad style fails the edit here rather than the next render.
  try {
    projectStyle(parsed.data);
  } catch (error) {
    const message =
      error instanceof z.ZodError ? z.prettifyError(error) : String((error as Error).message);
    throw new CommandError("invalid_project", `style: ${message}`);
  }
  return { project: parsed.data, inverse };
}
