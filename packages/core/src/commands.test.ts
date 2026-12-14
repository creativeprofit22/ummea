import { describe, expect, test } from "bun:test";
import { CommandError, applyCommand } from "./commands";
import { applyCommands, type Command, type Project } from "./index";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const range = (a: number, b: number) => ({ in: t(a), out: t(b) });
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};

const ASSET = id(1);
const LOGO = id(2);
const SEQ = id(10);
const V1 = id(20);
const V2 = id(21);
const A1 = id(22);
const CLIP = id(30);
const SECOND = id(31);
const SONG = id(32);

function project(): Project {
  const clip = (itemId: string, a: number, b: number) => ({
    id: itemId,
    kind: "video" as const,
    range: range(a, b),
    source: { kind: "asset" as const, assetId: ASSET },
    sourceIn: t(0),
    transform,
    gainMilliDecibels: 0,
  });
  return {
    id: id(99),
    name: "Demo",
    assets: [
      { id: ASSET, name: "clip", path: "clip.mp4", media: "video" },
      { id: LOGO, name: "logo", path: "logo.png", media: "image" },
    ],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        rate: { numerator: 30, denominator: 1 },
        width: 1920,
        height: 1080,
        audioSampleRate: 48_000,
        tracks: [
          { id: V1, kind: "video", items: [clip(CLIP, 0, 90), clip(SECOND, 90, 120)] },
          { id: V2, kind: "video", items: [] },
          {
            id: A1,
            kind: "audio",
            items: [
              {
                id: SONG,
                kind: "audio",
                range: range(0, 60),
                source: { kind: "asset", assetId: ASSET },
                sourceIn: t(0),
                gainMilliDecibels: 0,
              },
            ],
          },
        ],
      },
    ],
    activeSequenceId: SEQ,
  };
}

const roundTrips: [string, Command][] = [
  [
    "addTrack",
    {
      type: "addTrack",
      sequenceId: SEQ,
      index: 1,
      track: { id: id(40), kind: "caption", items: [] },
    },
  ],
  ["removeTrack", { type: "removeTrack", sequenceId: SEQ, trackId: V1 }],
  [
    "addItem",
    {
      type: "addItem",
      sequenceId: SEQ,
      trackId: V2,
      index: 0,
      item: { id: id(41), kind: "image", range: range(0, 30), assetId: LOGO, transform },
    },
  ],
  ["removeItem", { type: "removeItem", sequenceId: SEQ, itemId: CLIP }],
  [
    "moveItem across tracks",
    { type: "moveItem", sequenceId: SEQ, itemId: CLIP, toTrackId: V2, toIndex: 0, start: 15 },
  ],
  [
    "moveItem within a track",
    { type: "moveItem", sequenceId: SEQ, itemId: CLIP, toTrackId: V1, toIndex: 1, start: 200 },
  ],
  [
    "trimItem",
    { type: "trimItem", sequenceId: SEQ, itemId: CLIP, range: range(10, 80), sourceIn: t(10) },
  ],
  ["setProperty adds", { type: "setProperty", target: "track", id: V1, key: "label", value: "A" }],
  [
    "setProperty changes",
    { type: "setProperty", target: "project", id: id(99), key: "name", value: "B" },
  ],
  [
    "setProperty changes an item",
    { type: "setProperty", target: "item", id: CLIP, key: "gainMilliDecibels", value: -6_000 },
  ],
];

describe("applyCommand", () => {
  test.each(roundTrips)("%s inverts back to the original", (_, command) => {
    const original = project();
    const applied = applyCommand(original, command);
    expect(applied.project).not.toEqual(original);
    expect(original).toEqual(project());
    expect(applyCommand(applied.project, applied.inverse).project).toEqual(original);
  });

  test("moveItem keeps the length and shifts the range", () => {
    const { project: moved } = applyCommand(project(), {
      type: "moveItem",
      sequenceId: SEQ,
      itemId: CLIP,
      toTrackId: V2,
      toIndex: 0,
      start: 15,
    });
    expect(moved.sequences[0]!.tracks[1]!.items[0]!.range).toEqual(range(15, 105));
  });

  test("removing an optional key inverts to adding it back", () => {
    const labelled = applyCommand(project(), {
      type: "setProperty",
      target: "track",
      id: V1,
      key: "label",
      value: "A",
    }).project;
    const cleared = applyCommand(labelled, {
      type: "setProperty",
      target: "track",
      id: V1,
      key: "label",
    });
    expect(Object.hasOwn(cleared.project.sequences[0]!.tracks[0]!, "label")).toBe(false);
    expect(applyCommand(cleared.project, cleared.inverse).project).toEqual(labelled);
  });

  const refusals: [string, Command, string][] = [
    [
      "wrong track kind",
      {
        type: "addItem",
        sequenceId: SEQ,
        trackId: A1,
        index: 0,
        item: { id: id(41), kind: "image", range: range(0, 30), assetId: LOGO, transform },
      },
      "invalid_project",
    ],
    [
      "unknown project",
      { type: "setProperty", target: "project", id: id(77), key: "name", value: "X" },
      "unknown_project",
    ],
    ["unknown item", { type: "removeItem", sequenceId: SEQ, itemId: id(77) }, "unknown_item"],
    ["unknown track", { type: "removeTrack", sequenceId: SEQ, trackId: id(77) }, "unknown_track"],
    [
      "unknown sequence",
      { type: "removeTrack", sequenceId: id(77), trackId: V1 },
      "unknown_sequence",
    ],
    [
      "structural key",
      { type: "setProperty", target: "track", id: V1, key: "items", value: [] },
      "structural_key",
    ],
    [
      "index past the end",
      { type: "moveItem", sequenceId: SEQ, itemId: CLIP, toTrackId: V2, toIndex: 3, start: 0 },
      "bad_index",
    ],
    [
      "invalid value",
      { type: "setProperty", target: "item", id: CLIP, key: "gainMilliDecibels", value: "loud" },
      "invalid_project",
    ],
    [
      "malformed command",
      { type: "removeItem", sequenceId: "nope", itemId: CLIP } as Command,
      "invalid_command",
    ],
  ];

  test.each(refusals)("refuses %s and leaves the input untouched", (_, command, code) => {
    const original = project();
    let error: unknown;
    try {
      applyCommand(original, command);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe(code as CommandError["code"]);
    expect(original).toEqual(project());
  });
});

describe("applyCommands", () => {
  test("a group inverts in reverse order in one step", () => {
    const original = project();
    const group: Command[] = [
      {
        type: "addTrack",
        sequenceId: SEQ,
        index: 3,
        track: { id: id(50), kind: "video", items: [] },
      },
      {
        type: "moveItem",
        sequenceId: SEQ,
        itemId: SECOND,
        toTrackId: id(50),
        toIndex: 0,
        start: 0,
      },
      { type: "trimItem", sequenceId: SEQ, itemId: SECOND, range: range(0, 10) },
    ];
    const applied = applyCommands(original, group);
    expect(applied.inverse.map((c) => c.type)).toEqual(["trimItem", "moveItem", "removeTrack"]);
    expect(applyCommands(applied.project, applied.inverse).project).toEqual(original);
  });

  test("a failing command leaves the input untouched", () => {
    const original = project();
    expect(() =>
      applyCommands(original, [
        { type: "removeItem", sequenceId: SEQ, itemId: CLIP },
        { type: "removeItem", sequenceId: SEQ, itemId: CLIP },
      ]),
    ).toThrow(CommandError);
    expect(original).toEqual(project());
  });
});

describe("keyframes via setProperty", () => {
  const TITLE = id(50);
  const withGraphics = (): Project => {
    const p = project();
    p.sequences[0]!.tracks.push({
      id: id(23),
      kind: "graphics",
      items: [{ id: TITLE, kind: "graphics", range: range(0, 30), transform, layers: [] }],
    });
    return p;
  };
  const keyframes = [
    { property: "opacityPermille", frame: 0, value: 0, easing: "easeOut" },
    { property: "opacityPermille", frame: 10, value: 1_000 },
  ];

  test("sets keyframes and inverts back in one step", () => {
    const original = withGraphics();
    const set = applyCommand(original, {
      type: "setProperty",
      target: "item",
      id: TITLE,
      key: "keyframes",
      value: keyframes,
    });
    expect(set.project.sequences[0]!.tracks[3]!.items[0]).toMatchObject({ keyframes });
    const undone = applyCommand(set.project, set.inverse).project;
    expect(Object.hasOwn(undone.sequences[0]!.tracks[3]!.items[0]!, "keyframes")).toBe(false);
    expect(undone).toEqual(original);
  });

  test("refuses an invalid keyframe list", () => {
    const command: Command = {
      type: "setProperty",
      target: "item",
      id: TITLE,
      key: "keyframes",
      value: [{ ...keyframes[0], frame: 31 }],
    };
    expect(() => applyCommand(withGraphics(), command)).toThrow(
      expect.objectContaining({ code: "invalid_project" }),
    );
  });
});

describe("transitions", () => {
  const TR = id(70);
  const withHandles = () => {
    const p = project();
    const track = p.sequences[0]!.tracks[0]!;
    if (track.items[1]!.kind === "video") track.items[1]!.sourceIn = t(30);
    return p;
  };
  const add: Command = {
    type: "addTransition",
    sequenceId: SEQ,
    trackId: V1,
    transition: {
      id: TR,
      fromItemId: CLIP,
      toItemId: SECOND,
      kind: "dissolve",
      durationFrames: 10,
    },
  };

  test("add and remove invert back to the original", () => {
    const original = withHandles();
    const added = applyCommand(original, add);
    const track = added.project.sequences[0]!.tracks[0]!;
    expect(track.kind === "video" && track.transitions?.map((x) => x.id)).toEqual([TR]);
    expect(applyCommand(added.project, added.inverse).project).toEqual(original);

    const removed = applyCommand(added.project, {
      type: "removeTransition",
      sequenceId: SEQ,
      transitionId: TR,
    });
    expect(removed.project).toEqual(original);
    expect(applyCommand(removed.project, removed.inverse).project).toEqual(added.project);
  });

  test("refuses an unknown transition id and setting transitions directly", () => {
    const remove = () =>
      applyCommand(withHandles(), { type: "removeTransition", sequenceId: SEQ, transitionId: TR });
    expect(remove).toThrow(
      new CommandError("unknown_transition", `Transition ${TR} does not exist`),
    );
    const set = () =>
      applyCommand(withHandles(), {
        type: "setProperty",
        target: "track",
        id: V1,
        key: "transitions",
        value: [],
      });
    expect(set).toThrow(CommandError);
  });

  test("a trim that breaks a transition fails and says to remove it first", () => {
    const { project: withCut } = applyCommand(withHandles(), add);
    let error: unknown;
    try {
      applyCommand(withCut, {
        type: "trimItem",
        sequenceId: SEQ,
        itemId: CLIP,
        range: range(0, 80),
      });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe("invalid_project");
    expect((error as Error).message).toContain("remove the transition first");
  });
});
