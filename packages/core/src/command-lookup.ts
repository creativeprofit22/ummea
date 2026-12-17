import { CommandError, type CommandErrorCode } from "./command-error";
import type { Project, Sequence, Track, Transition } from "./timeline";

export function findSequence(project: Project, id: string): Sequence {
  const sequence = project.sequences.find((s) => s.id === id);
  if (!sequence) throw new CommandError("unknown_sequence", `Sequence ${id} does not exist`);
  return sequence;
}

export function findTrack(sequence: Sequence, id: string): Track {
  const track = sequence.tracks.find((t) => t.id === id);
  if (!track) throw new CommandError("unknown_track", `Track ${id} does not exist`);
  return track;
}

export function findItem(sequence: Sequence, id: string): { track: Track; index: number } {
  for (const track of sequence.tracks) {
    const index = track.items.findIndex((item) => item.id === id);
    if (index >= 0) return { track, index };
  }
  throw new CommandError("unknown_item", `Item ${id} does not exist`);
}

type MediaTrack = Extract<Track, { kind: "video" | "audio" }>;

export function findTransition(
  sequence: Sequence,
  id: string,
): { track: MediaTrack; index: number } {
  for (const track of sequence.tracks) {
    if (track.kind !== "video" && track.kind !== "audio") continue;
    const index = track.transitions?.findIndex((t) => t.id === id) ?? -1;
    if (index >= 0) return { track, index };
  }
  throw new CommandError("unknown_transition", `Transition ${id} does not exist`);
}

export function checkIndex(index: number, length: number): void {
  if (index > length) {
    throw new CommandError("bad_index", `Index ${index} is past the end (${length})`);
  }
}

export function findTarget(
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

export const transitionsOf = (track: Track): Transition[] =>
  track.kind === "video" || track.kind === "audio" ? [...(track.transitions ?? [])] : [];
