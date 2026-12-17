import { describe, expect, test } from "bun:test";
import { CommandError } from "./command-error";
import {
  checkIndex,
  findItem,
  findSequence,
  findTarget,
  findTrack,
  findTransition,
  transitionsOf,
} from "./command-lookup";
import type { Project, Sequence, Track } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

const PROJECT = id(1);
const SEQ = id(10);
const VIDEO = id(20);
const AUDIO = id(21);
const CAPTION = id(22);
const CLIP = id(50);
const SOUND = id(51);
const WORDS = id(52);
const CUT = id(60);
const FADE = id(61);
const MISSING = id(99);

// oxlint-disable-next-line typescript/no-explicit-any -- lookups only read ids and kinds
type Loose = any;
const track = (trackId: string, kind: string, items: string[], extra: Loose = {}) =>
  ({ id: trackId, kind, items: items.map((i) => ({ id: i })), ...extra }) as Track;

const video = track(VIDEO, "video", [CLIP], { transitions: [{ id: CUT }] });
const audio = track(AUDIO, "audio", [SOUND], { transitions: [{ id: FADE }] });
// A caption track carrying a stray transitions field must still be skipped.
const caption = track(CAPTION, "caption", [WORDS], { transitions: [{ id: id(62) }] });
const sequence = { id: SEQ, tracks: [video, audio, caption] } as Sequence;
const project = { id: PROJECT, sequences: [sequence] } as Project;

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(CommandError);
    return (error as CommandError).code;
  }
  throw new Error("expected a CommandError");
}

describe("find by id", () => {
  test("returns the sequence, track and item with its track and index", () => {
    expect(findSequence(project, SEQ)).toBe(sequence);
    expect(findTrack(sequence, AUDIO)).toBe(audio);
    expect(findItem(sequence, SOUND)).toEqual({ track: audio, index: 0 });
  });

  test("unknown ids throw their own codes", () => {
    expect(codeOf(() => findSequence(project, MISSING))).toBe("unknown_sequence");
    expect(codeOf(() => findTrack(sequence, MISSING))).toBe("unknown_track");
    expect(codeOf(() => findItem(sequence, MISSING))).toBe("unknown_item");
  });
});

describe("findTransition", () => {
  test("finds transitions on video and audio tracks", () => {
    expect(findTransition(sequence, CUT)).toEqual({ track: video as Loose, index: 0 });
    expect(findTransition(sequence, FADE)).toEqual({ track: audio as Loose, index: 0 });
  });

  test("ignores tracks that cannot hold transitions", () => {
    expect(codeOf(() => findTransition(sequence, id(62)))).toBe("unknown_transition");
  });

  test("a media track without a transitions list is skipped, not a crash", () => {
    const bare = { id: SEQ, tracks: [track(VIDEO, "video", [CLIP])] } as Sequence;
    expect(codeOf(() => findTransition(bare, CUT))).toBe("unknown_transition");
  });
});

describe("transitionsOf", () => {
  test("copies media track transitions and gives none for other kinds", () => {
    const list = transitionsOf(video);
    expect(list).toEqual([{ id: CUT }] as Loose);
    list.pop();
    expect(transitionsOf(video)).toHaveLength(1);
    expect(transitionsOf(caption)).toEqual([]);
    expect(transitionsOf(track(VIDEO, "video", []))).toEqual([]);
  });
});

describe("checkIndex", () => {
  test("allows up to the end and rejects past it", () => {
    expect(() => checkIndex(0, 0)).not.toThrow();
    expect(() => checkIndex(3, 3)).not.toThrow();
    expect(codeOf(() => checkIndex(4, 3))).toBe("bad_index");
  });
});

describe("findTarget", () => {
  test("returns each target kind by id", () => {
    expect(findTarget(project, "project", PROJECT)).toBe(project as Loose);
    expect(findTarget(project, "sequence", SEQ)).toBe(sequence as Loose);
    expect(findTarget(project, "track", CAPTION)).toBe(caption as Loose);
    expect(findTarget(project, "item", WORDS)).toBe(caption.items[0] as Loose);
  });

  test("a different project id is a mismatch, not an unknown project", () => {
    expect(codeOf(() => findTarget(project, "project", MISSING))).toBe("project_mismatch");
  });

  test("an id of the wrong kind is not found", () => {
    expect(codeOf(() => findTarget(project, "sequence", VIDEO))).toBe("unknown_sequence");
    expect(codeOf(() => findTarget(project, "track", CLIP))).toBe("unknown_track");
    expect(codeOf(() => findTarget(project, "item", SEQ))).toBe("unknown_item");
  });
});
