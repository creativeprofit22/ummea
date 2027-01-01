import { describe, expect, test } from "bun:test";
import { CommandError } from "./commands";
import { leaderAttacher, placements } from "./follow";
import { applyCommands, projectSchema, type Command, type Project } from "./index";
import { transformAt } from "./keyframes";
import { cameraAt, type Camera } from "./scene-camera";
import type { SequencePlan } from "./sequence-plan";
import type { TimelineItem } from "./timeline";

const applyCommand = (p: Project, c: Command) => applyCommands(p, [c]);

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
  [
    "setProperty sets the project style",
    {
      type: "setProperty",
      target: "project",
      id: id(99),
      key: "style",
      value: { pacing: { shotDefaultS: 2 } },
    },
  ],
];

describe("applyCommand", () => {
  test.each(roundTrips)("%s inverts back to the original", (_, command) => {
    const original = project();
    const applied = applyCommand(original, command);
    expect(applied.project).not.toEqual(original);
    expect(original).toEqual(project());
    expect(applyCommands(applied.project, applied.inverse).project).toEqual(original);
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
    expect(applyCommands(cleared.project, cleared.inverse).project).toEqual(labelled);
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
      "project mismatch",
      { type: "setProperty", target: "project", id: id(77), key: "name", value: "X" },
      "project_mismatch",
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
      "sourceIn set directly",
      { type: "setProperty", target: "item", id: CLIP, key: "sourceIn", value: 0 },
      "structural_key",
    ],
    [
      "source set directly",
      { type: "setProperty", target: "item", id: CLIP, key: "source", value: null },
      "structural_key",
    ],
    [
      "sequences set directly",
      { type: "setProperty", target: "project", id: id(99), key: "sequences", value: [] },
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
      "bad style value",
      {
        type: "setProperty",
        target: "project",
        id: id(99),
        key: "style",
        value: { colour: { palette: { bg: "red" } } },
      },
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
    const undone = applyCommands(set.project, set.inverse).project;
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
    expect(applyCommands(added.project, added.inverse).project).toEqual(original);

    const removed = applyCommand(added.project, {
      type: "removeTransition",
      sequenceId: SEQ,
      transitionId: TR,
    });
    expect(removed.project).toEqual(original);
    expect(applyCommands(removed.project, removed.inverse).project).toEqual(added.project);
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

describe("splitItem and rippleDelete", () => {
  const CAPS = id(24);
  const TR = id(70);
  const TR2 = id(71);
  const THIRD = id(33);
  const seqOf = (p: Project) => p.sequences[0]!;
  const trackOf = (p: Project, trackId: string) => seqOf(p).tracks.find((x) => x.id === trackId)!;
  const spans = (p: Project, trackId: string) =>
    trackOf(p, trackId).items.map((i) => [i.range.in.value, i.range.out.value]);
  const transitionIds = (p: Project, trackId: string) => {
    const track = trackOf(p, trackId);
    return track.kind === "video" || track.kind === "audio"
      ? (track.transitions ?? []).map((x) => x.id)
      : [];
  };
  const undoes = (original: Project, commands: Command[]) => {
    const applied = applyCommands(original, commands);
    expect(applyCommands(applied.project, applied.inverse).project).toEqual(original);
    return applied.project;
  };
  const keyed = (): Project => {
    const p = project();
    const clip = trackOf(p, V1).items[0]!;
    if (clip.kind === "video") {
      clip.keyframes = [
        { property: "positionXPermille", frame: 0, value: 0, easing: "linear" },
        { property: "positionXPermille", frame: 90, value: 900 },
      ];
    }
    return p;
  };
  const withCut = (): Project => {
    const p = project();
    const track = trackOf(p, V1);
    if (track.kind !== "video") throw new Error("fixture");
    const second = track.items[1]!;
    if (second.kind !== "video") throw new Error("fixture");
    second.sourceIn = t(30);
    track.items.push({ ...second, id: THIRD, range: range(120, 150) });
    track.transitions = [
      { id: TR, fromItemId: CLIP, toItemId: SECOND, kind: "dissolve", durationFrames: 10 },
      { id: TR2, fromItemId: SECOND, toItemId: THIRD, kind: "dissolve", durationFrames: 10 },
    ];
    return p;
  };
  const split = (itemId: string, frame: number): Command => ({
    type: "splitItem",
    sequenceId: SEQ,
    itemId,
    frame,
  });

  test("split cuts a keyframed video in two and undo restores it exactly", () => {
    const original = keyed();
    const result = undoes(original, [split(CLIP, 30)]);
    const [left, right] = trackOf(result, V1).items;
    expect(left).toMatchObject({ id: CLIP, range: range(0, 30), sourceIn: t(0) });
    expect(right).toMatchObject({ range: range(30, 90), sourceIn: t(30) });
    expect(left!.kind === "video" && left!.keyframes).toEqual([
      { property: "positionXPermille", frame: 0, value: 0, easing: "linear" },
      { property: "positionXPermille", frame: 30, value: 300 },
    ]);
    expect(right!.kind === "video" && right!.keyframes).toEqual([
      { property: "positionXPermille", frame: 0, value: 300, easing: "linear" },
      { property: "positionXPermille", frame: 60, value: 900 },
    ]);
  });

  test("splitting or rippling through a spring overshoot stays valid and undoes exactly", () => {
    const original = project();
    const clip = trackOf(original, V1).items[0]!;
    if (clip.kind !== "video") throw new Error("fixture");
    clip.keyframes = [
      { property: "opacityPermille", frame: 0, value: 0, easing: "bouncy" },
      { property: "opacityPermille", frame: 60, value: 1_000 },
    ];
    for (let frame = 1; frame < 60; frame++) undoes(original, [split(CLIP, frame)]);
    undoes(original, [
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [V1], startFrame: 10, endFrame: 20 },
    ]);
  });

  test("split of a time-stretched sound moves sourceIn by source frames", () => {
    const original = project();
    const song = trackOf(original, A1).items[0]!;
    if (song.kind === "audio") song.timeRatio = 2;
    const result = undoes(original, [split(SONG, 30)]);
    const [left, right] = trackOf(result, A1).items;
    expect(left).toMatchObject({ range: range(0, 30), sourceIn: t(0), timeRatio: 2 });
    expect(right).toMatchObject({ range: range(30, 60), sourceIn: t(15), timeRatio: 2 });
  });

  test("split keeps each audio fade on its own end", () => {
    const original = project();
    const song = trackOf(original, A1).items[0]!;
    if (song.kind === "audio") song.fades = { inFrames: 10, outFrames: 20 };
    const result = undoes(original, [split(SONG, 15)]);
    const [left, right] = trackOf(result, A1).items;
    expect(left!.kind === "audio" && left!.fades).toEqual({ inFrames: 10, outFrames: 0 });
    expect(right!.kind === "audio" && right!.fades).toEqual({ inFrames: 0, outFrames: 20 });
  });

  test("split shares caption words (keyword marks kept) between the pieces and undo restores them", () => {
    const original = project();
    seqOf(original).tracks.push({
      id: CAPS,
      kind: "caption",
      items: [
        {
          id: id(80),
          kind: "caption",
          range: range(0, 40),
          text: "a b c",
          words: [
            { text: "a", startFrame: 0, endFrame: 10 },
            { text: "b", startFrame: 10, endFrame: 25, lift: true },
            { text: "c", startFrame: 25, endFrame: 40 },
          ],
        },
      ],
    });
    const result = undoes(original, [split(id(80), 20)]);
    const [left, right] = trackOf(result, CAPS).items;
    expect(left!.kind === "caption" && left!.words).toEqual([
      { text: "a", startFrame: 0, endFrame: 10 },
      { text: "b", startFrame: 10, endFrame: 20, lift: true },
    ]);
    expect(right!.kind === "caption" && right!.words).toEqual([
      { text: "b", startFrame: 0, endFrame: 5, lift: true },
      { text: "c", startFrame: 5, endFrame: 20 },
    ]);
    expect([
      left!.kind === "caption" && left!.text,
      right!.kind === "caption" && right!.text,
    ]).toEqual(["a b", "b c"]);
  });

  test("split gives each caption piece only its own words as text, keeping line breaks", () => {
    const original = project();
    seqOf(original).tracks.push({
      id: CAPS,
      kind: "caption",
      items: [
        {
          id: id(80),
          kind: "caption",
          range: range(0, 60),
          text: "one two\nthree four",
          words: [
            { text: "one", startFrame: 0, endFrame: 10 },
            { text: "two", startFrame: 10, endFrame: 20 },
            { text: "three", startFrame: 20, endFrame: 30 },
            { text: "four", startFrame: 30, endFrame: 40 },
          ],
        },
      ],
    });
    const result = undoes(original, [split(id(80), 15), split(id(80), 5)]);
    const texts = trackOf(result, CAPS).items.map((item) => [
      item.kind === "caption" && item.text,
      item.kind === "caption" && item.words?.map((w) => w.text),
    ]);
    expect(texts).toEqual([
      ["one", ["one"]],
      ["one two", ["one", "two"]],
      ["two\nthree four", ["two", "three", "four"]],
    ]);
    const tail = undoes(original, [split(id(80), 50)]);
    const [, silent] = trackOf(tail, CAPS).items;
    expect(silent).toMatchObject({ text: "one two\nthree four" });
    expect(silent!.kind === "caption" && silent!.words).toBeUndefined();
  });

  test("split of a worded, keyframed caption and a faded sound undoes to the exact original", () => {
    const original = project();
    seqOf(original).tracks.push({
      id: CAPS,
      kind: "caption",
      items: [
        {
          id: id(80),
          kind: "caption",
          range: range(0, 40),
          text: "a b",
          words: [
            { text: "a", startFrame: 0, endFrame: 20 },
            { text: "b", startFrame: 20, endFrame: 40 },
          ],
          keyframes: [
            { property: "opacityPermille", frame: 0, value: 0, easing: "linear" },
            { property: "opacityPermille", frame: 40, value: 1_000 },
          ],
        },
      ],
    });
    const song = trackOf(original, A1).items[0]!;
    if (song.kind === "audio") song.fades = { inFrames: 10, outFrames: 20 };
    const applied = applyCommands(original, [split(id(80), 10), split(SONG, 30)]);
    expect(applyCommands(applied.project, applied.inverse).project).toEqual(original);
  });

  test("split moves the outgoing transition to the right piece", () => {
    const original = withCut();
    const result = undoes(original, [split(CLIP, 45), split(SECOND, 100)]);
    const track = trackOf(result, V1);
    const rightOfClip = track.items[1]!.id;
    expect(track.kind === "video" && track.transitions).toEqual([
      { id: TR, fromItemId: rightOfClip, toItemId: SECOND, kind: "dissolve", durationFrames: 10 },
      {
        id: TR2,
        fromItemId: track.items[3]!.id,
        toItemId: THIRD,
        kind: "dissolve",
        durationFrames: 10,
      },
    ]);
  });

  test("derived ids are deterministic and newItemId wins", () => {
    const a = applyCommand(project(), split(CLIP, 30)).project;
    const b = applyCommand(project(), split(CLIP, 30)).project;
    const other = applyCommand(project(), split(CLIP, 31)).project;
    const rightId = (p: Project) => trackOf(p, V1).items[1]!.id;
    expect(rightId(a)).toBe(rightId(b));
    expect(rightId(a)).not.toBe(rightId(other));
    expect(rightId(a)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const named = applyCommand(project(), { ...split(CLIP, 30), newItemId: id(60) } as Command);
    expect(rightId(named.project)).toBe(id(60));
  });

  test("split refuses frames outside the item and MIDI items", () => {
    const withMidi = project();
    trackOf(withMidi, A1).items.push({
      id: id(34),
      kind: "midi",
      range: range(60, 90),
      ticksPerQuarter: 480,
      lengthTicks: 1_920,
      tempoMap: [{ tick: 0, microsecondsPerQuarter: 500_000 }],
      instrumentId: "piano",
      notes: [],
      gainMilliDecibels: 0,
    });
    for (const [p, command] of [
      [project(), split(CLIP, 90)],
      [project(), split(SECOND, 90)],
      [withMidi, split(id(34), 70)],
    ] as const) {
      expect(() => applyCommand(p, command)).toThrow(
        expect.objectContaining({ code: "invalid_command" }),
      );
    }
  });

  test("ripple delete keeps video, audio and captions in sync and leaves other tracks", () => {
    const original = keyed();
    const caption = (n: number, a: number, b: number) => ({
      id: id(n),
      kind: "caption" as const,
      range: range(a, b),
      text: `line ${n}`,
    });
    seqOf(original).tracks.push({
      id: CAPS,
      kind: "caption",
      items: [caption(80, 0, 40), caption(81, 40, 50), caption(82, 50, 80), caption(83, 80, 100)],
    });
    trackOf(original, V2).items.push({ ...trackOf(original, V1).items[1]!, id: id(84) });
    const result = undoes(original, [
      {
        type: "rippleDelete",
        sequenceId: SEQ,
        trackIds: [V1, A1, CAPS],
        startFrame: 30,
        endFrame: 60,
      },
    ]);
    expect(spans(result, V1)).toEqual([
      [0, 30],
      [30, 60],
      [60, 90],
    ]);
    const [, right] = trackOf(result, V1).items;
    expect(right).toMatchObject({ sourceIn: t(60) });
    expect(right!.kind === "video" && right!.keyframes).toEqual([
      { property: "positionXPermille", frame: 0, value: 600, easing: "linear" },
      { property: "positionXPermille", frame: 30, value: 900 },
    ]);
    expect(spans(result, A1)).toEqual([[0, 30]]);
    expect(spans(result, CAPS)).toEqual([
      [0, 30],
      [30, 50],
      [50, 70],
    ]);
    expect(trackOf(result, CAPS).items.map((i) => i.id)).toEqual([id(80), id(82), id(83)]);
    expect(trackOf(result, V2)).toEqual(trackOf(original, V2));
  });

  test("ripple delete drops transitions it cuts, keeps the rest, and undo restores them", () => {
    const original = withCut();
    const result = undoes(original, [
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [V1], startFrame: 80, endFrame: 100 },
    ]);
    expect(spans(result, V1)).toEqual([
      [0, 80],
      [80, 100],
      [100, 130],
    ]);
    expect(trackOf(result, V1).items[1]).toMatchObject({ id: SECOND, sourceIn: t(40) });
    expect(transitionIds(result, V1)).toEqual([TR2]);
  });

  test("ripple delete inside one item keeps its outgoing transition on the right piece", () => {
    const original = withCut();
    const result = undoes(original, [
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [V1], startFrame: 30, endFrame: 50 },
    ]);
    expect(spans(result, V1)).toEqual([
      [0, 30],
      [30, 70],
      [70, 100],
      [100, 130],
    ]);
    const track = trackOf(result, V1);
    expect(track.kind === "video" && track.transitions).toEqual([
      {
        id: TR,
        fromItemId: track.items[1]!.id,
        toItemId: SECOND,
        kind: "dissolve",
        durationFrames: 10,
      },
      { id: TR2, fromItemId: SECOND, toItemId: THIRD, kind: "dissolve", durationFrames: 10 },
    ]);
  });

  test("ripple delete removes a whole item and its transitions", () => {
    const original = withCut();
    const result = undoes(original, [
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [V1], startFrame: 90, endFrame: 120 },
    ]);
    expect(trackOf(result, V1).items.map((i) => i.id)).toEqual([CLIP, THIRD]);
    expect(spans(result, V1)).toEqual([
      [0, 90],
      [90, 120],
    ]);
    expect(transitionIds(result, V1)).toEqual([]);
  });

  test("ripple delete leaves items before the cut alone and drops only the transition into a trimmed head", () => {
    const original = withCut();
    const result = undoes(original, [
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [V1], startFrame: 120, endFrame: 130 },
    ]);
    expect(spans(result, V1)).toEqual([
      [0, 90],
      [90, 120],
      [120, 140],
    ]);
    expect(trackOf(result, V1).items.slice(0, 2)).toEqual(trackOf(original, V1).items.slice(0, 2));
    expect(trackOf(result, V1).items[2]).toMatchObject({ id: THIRD, sourceIn: t(40) });
    expect(transitionIds(result, V1)).toEqual([TR]);
  });

  test("ripple delete past the last item changes nothing", () => {
    const original = withCut();
    const result = undoes(original, [
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [V1, A1], startFrame: 200, endFrame: 210 },
    ]);
    expect(result).toEqual(original);
  });

  test.each([
    ["an empty range", { startFrame: 30, endFrame: 30, trackIds: [V1] }, "invalid_command"],
    ["repeated tracks", { startFrame: 0, endFrame: 10, trackIds: [V1, V1] }, "invalid_command"],
    ["an unknown track", { startFrame: 0, endFrame: 10, trackIds: [id(77)] }, "unknown_track"],
  ])("ripple delete refuses %s", (_, fields, code) => {
    const original = project();
    expect(() =>
      applyCommand(original, { type: "rippleDelete", sequenceId: SEQ, ...fields } as Command),
    ).toThrow(expect.objectContaining({ code }));
    expect(original).toEqual(project());
  });
});

describe("command branches", () => {
  const IMAGE = id(80);
  const CAPTIONS = id(81);
  const setup: Command[] = [
    {
      type: "addItem",
      sequenceId: SEQ,
      trackId: V2,
      index: 0,
      item: { id: IMAGE, kind: "image", range: range(0, 30), assetId: LOGO, transform },
    },
    {
      type: "addTrack",
      sequenceId: SEQ,
      index: 3,
      track: { id: CAPTIONS, kind: "caption", items: [] },
    },
  ];
  const base = () => applyCommands(project(), setup).project;
  const codeOf = (run: () => unknown) => {
    try {
      run();
    } catch (e) {
      return (e as CommandError).code;
    }
    return undefined;
  };

  test("trimItem without sourceIn works on an image and undoes", () => {
    const original = base();
    const trim: Command = { type: "trimItem", sequenceId: SEQ, itemId: IMAGE, range: range(5, 20) };
    const applied = applyCommand(original, trim);
    expect(applied.inverse).toEqual([
      { type: "trimItem", sequenceId: SEQ, itemId: IMAGE, range: range(0, 30) },
    ]);
    expect(applyCommands(applied.project, applied.inverse).project).toEqual(original);
  });

  test("trimItem refuses sourceIn on an image", () => {
    const trim: Command = {
      type: "trimItem",
      sequenceId: SEQ,
      itemId: IMAGE,
      range: range(5, 20),
      sourceIn: t(5),
    };
    expect(codeOf(() => applyCommand(base(), trim))).toBe("invalid_command");
  });

  test("addTransition refuses a caption track", () => {
    const add: Command = {
      type: "addTransition",
      sequenceId: SEQ,
      trackId: CAPTIONS,
      transition: {
        id: id(82),
        fromItemId: CLIP,
        toItemId: SECOND,
        kind: "dissolve",
        durationFrames: 10,
      },
    };
    expect(codeOf(() => applyCommand(base(), add))).toBe("invalid_command");
  });

  test("setProperty with no value removes the key and undo puts it back", () => {
    const labelled = applyCommand(base(), {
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
    expect(cleared.project).toEqual(base());
    expect(applyCommands(cleared.project, cleared.inverse).project).toEqual(labelled);
  });
});

describe("assets", () => {
  const extra = { id: id(50), name: "song", path: "song.wav", media: "audio" as const };

  test("addAsset then undo restores the project", () => {
    const { project: added, inverse } = applyCommand(project(), { type: "addAsset", asset: extra });
    expect(added.assets.at(-1)).toEqual(extra);
    expect(applyCommands(added, inverse).project).toEqual(project());
  });

  test("removeAsset of an unused asset undoes at the same index", () => {
    const start = applyCommand(project(), { type: "addAsset", asset: extra, index: 0 }).project;
    const { project: removed, inverse } = applyCommand(start, {
      type: "removeAsset",
      assetId: extra.id,
    });
    expect(removed.assets.map((a) => a.id)).toEqual([ASSET, LOGO]);
    expect(inverse).toEqual([{ type: "addAsset", asset: extra, index: 0 }]);
    expect(applyCommands(removed, inverse).project).toEqual(start);
  });

  test("removeAsset refuses an asset items still use, naming them", () => {
    let error: unknown;
    try {
      applyCommand(project(), { type: "removeAsset", assetId: ASSET });
    } catch (e) {
      error = e;
    }
    expect((error as CommandError).code).toBe("asset_in_use");
    expect((error as Error).message).toContain(`${CLIP}, ${SECOND}, ${SONG}`);
    expect((error as Error).message).toContain("remove them first");
  });

  test("assets can't be replaced through setProperty", () => {
    expect(() =>
      applyCommand(project(), {
        type: "setProperty",
        target: "project",
        id: id(99),
        key: "assets",
        value: [],
      }),
    ).toThrow(/cannot be set directly/);
  });
});

test("removeAsset refuses an asset a lottie layer uses", () => {
  const FX = id(5);
  const GFX = id(40);
  const start = applyCommands(project(), [
    { type: "addAsset", asset: { id: FX, name: "fx", path: "fx.json", media: "lottie" } },
    {
      type: "addTrack",
      sequenceId: SEQ,
      index: 3,
      track: { id: id(23), kind: "graphics", items: [] },
    },
    {
      type: "addItem",
      sequenceId: SEQ,
      trackId: id(23),
      index: 0,
      item: {
        id: GFX,
        kind: "graphics",
        range: range(0, 30),
        transform,
        layers: [
          {
            kind: "lottie",
            assetId: FX,
            box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
          },
        ],
      },
    },
  ]).project;
  expect(() => applyCommand(start, { type: "removeAsset", assetId: FX })).toThrow(GFX);
});

test("removeAsset refuses a logo particles form or leave", () => {
  const MARK = id(51);
  const GFX = id(52);
  const box = { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 };
  const mark = {
    kind: "rect" as const,
    box,
    color: "#ffffff",
    texture: { kind: "image" as const, assetId: MARK, fit: "cover" as const },
  };
  const area = { kind: "area" as const, box };
  for (const ends of [
    { from: area, to: mark },
    { from: mark, to: area },
  ]) {
    const start = applyCommands(project(), [
      { type: "addAsset", asset: { id: MARK, name: "mark", path: "mark.png", media: "image" } },
      {
        type: "addTrack",
        sequenceId: SEQ,
        index: 3,
        track: { id: id(53), kind: "graphics", items: [] },
      },
      {
        type: "addItem",
        sequenceId: SEQ,
        trackId: id(53),
        index: 0,
        item: {
          id: GFX,
          kind: "graphics",
          range: range(0, 30),
          transform,
          layers: [{ kind: "particles", shape: "form", seed: 1, ...ends }],
        },
      },
    ]).project;
    expect(() => applyCommand(start, { type: "removeAsset", assetId: MARK })).toThrow(GFX);
  }
});

test("removeAsset refuses an image a layer texture uses", () => {
  const PAPER = id(51);
  const GFX = id(52);
  const start = applyCommands(project(), [
    { type: "addAsset", asset: { id: PAPER, name: "paper", path: "paper.png", media: "image" } },
    {
      type: "addTrack",
      sequenceId: SEQ,
      index: 3,
      track: { id: id(53), kind: "graphics", items: [] },
    },
    {
      type: "addItem",
      sequenceId: SEQ,
      trackId: id(53),
      index: 0,
      item: {
        id: GFX,
        kind: "graphics",
        range: range(0, 30),
        transform,
        layers: [
          {
            kind: "rect",
            color: "#ff0000",
            box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
            texture: { kind: "image", assetId: PAPER, scalePermille: 200 },
          },
        ],
      },
    },
  ]).project;
  expect(() => applyCommand(start, { type: "removeAsset", assetId: PAPER })).toThrow(GFX);
});

describe("blend across a transition", () => {
  const fade: Command = {
    type: "addTransition",
    sequenceId: SEQ,
    trackId: V1,
    transition: {
      id: id(60),
      fromItemId: CLIP,
      toItemId: SECOND,
      kind: "fade",
      durationFrames: 10,
    },
  };
  const blend = (item: string, value: string): Command => ({
    type: "setProperty",
    target: "item",
    id: item,
    key: "blend",
    value,
  });
  // The second clip needs source before its in point for the transition.
  const handled = () => {
    const p = project();
    (p.sequences[0]!.tracks[0]!.items[1] as { sourceIn: unknown }).sourceIn = t(30);
    return p;
  };

  test("rejects a new mismatch but takes one batch for the whole chain", () => {
    const joined = applyCommands(handled(), [fade]).project;
    expect(() => applyCommands(joined, [blend(SECOND, "add")])).toThrow(`Items ${CLIP}`);
    expect(() => applyCommands(handled(), [blend(CLIP, "add"), fade])).toThrow(SECOND);
    applyCommands(joined, [blend(CLIP, "add"), blend(SECOND, "add")]);
    applyCommands(joined, [blend(SECOND, "normal")]);
  });

  test("an old saved mismatch still loads, takes other edits and replays", () => {
    const old = applyCommands(handled(), [blend(CLIP, "add"), fade], { replay: true }).project;
    expect(projectSchema.safeParse(old).success).toBe(true);
    applyCommands(old, [{ type: "removeItem", sequenceId: SEQ, itemId: SONG }]);
    const fixed = applyCommands(old, [blend(SECOND, "add")]);
    applyCommands(fixed.project, fixed.inverse, { replay: true });
  });
});

describe("item tint", () => {
  const tint = (item: string, value: string): Command => ({
    type: "setProperty",
    target: "item",
    id: item,
    key: "tint",
    value,
  });
  const image = id(61);
  const withImage = () =>
    applyCommand(project(), {
      type: "addItem",
      sequenceId: SEQ,
      trackId: V2,
      index: 0,
      item: { id: image, kind: "image", range: range(0, 30), assetId: LOGO, transform },
    }).project;

  test("sets on video and image items and undoes to no tint", () => {
    const start = withImage();
    const set = applyCommands(start, [tint(CLIP, "#ff000080"), tint(image, "accent")]);
    const [first] = set.project.sequences[0]!.tracks[0]!.items;
    expect(first).toMatchObject({ tint: "#ff000080" });
    expect(set.project.sequences[0]!.tracks[1]!.items[0]).toMatchObject({ tint: "accent" });
    expect(applyCommands(set.project, set.inverse).project).toEqual(start);
  });

  test("rejects audio items and bad colours", () => {
    expect(() => applyCommand(project(), tint(SONG, "#ff0000"))).toThrow(CommandError);
    for (const bad of ["red", "#fff", "#ff00000"])
      expect(() => applyCommand(project(), tint(CLIP, bad))).toThrow(CommandError);
  });
});

describe("following a leader", () => {
  const LEAD = id(50);
  const DOT = id(51);
  const LATER = id(52);
  const EARLY = id(53);
  const RING = id(54);
  const G1 = id(23);
  const G2 = id(24);
  type Graphics = Extract<TimelineItem, { kind: "graphics" }>;
  const graphic = (itemId: string, a: number, b: number, extra: Partial<Graphics> = {}) => ({
    id: itemId,
    kind: "graphics" as const,
    range: range(a, b),
    transform: { ...transform, positionXPermille: 100 },
    layers: [],
    ...extra,
  });
  const turn: Graphics["keyframes"] = [
    { property: "positionYPermille", frame: 0, value: 0, easing: "linear" },
    { property: "positionYPermille", frame: 60, value: 600 },
    { property: "rotationMilliDegrees", frame: 0, value: 0, easing: "easeOut" },
    { property: "rotationMilliDegrees", frame: 60, value: 90_000 },
  ];
  const drift = {
    startFrame: 5,
    endFrame: 55,
    easing: "easeInOut",
    scalePermille: 1_500,
    xPermille: 200,
    yPermille: 0,
    pivotXPermille: 0,
    pivotYPermille: 0,
  };
  // Lead 0-60 on one track; on another a dot across the cut, one after it and one before it follow
  // the lead, and a ring follows the dot.
  const led = (lead: Partial<Graphics> = { keyframes: turn }): Project => {
    const p = project();
    const following = (itemId: string) => ({ follow: { itemId } });
    p.sequences[0]!.tracks.push(
      { id: G1, kind: "graphics", items: [graphic(LEAD, 0, 60, lead)] },
      {
        id: G2,
        kind: "graphics",
        items: [
          graphic(DOT, 10, 50, { ...following(LEAD), keyframes: turn.slice(0, 2) as never }),
          graphic(LATER, 40, 60, following(LEAD)),
          graphic(EARLY, 0, 20, { follow: { itemId: LEAD, upright: true } }),
          graphic(RING, 20, 60, following(DOT)),
        ],
      },
    );
    // A key must sit inside its item.
    const dot = p.sequences[0]!.tracks[4]!.items[0]!;
    if (dot.kind === "graphics") dot.keyframes![1]!.frame = 40;
    return projectSchema.parse(p);
  };
  const all = (p: Project) => p.sequences[0]!.tracks.flatMap((track) => track.items);
  const graphics = (p: Project) => all(p).filter((i): i is Graphics => i.kind === "graphics");
  const find = (p: Project, itemId: string) => graphics(p).find((i) => i.id === itemId)!;
  const leaderOf = (p: Project, itemId: string) => find(p, itemId).follow?.itemId;
  const piece = (p: Project, trackId: string, a: number, b: number) =>
    p.sequences[0]!.tracks.find((x) => x.id === trackId)!.items.filter(
      (i) => i.range.in.value === a && i.range.out.value === b,
    ) as Graphics[];
  const undoes = (original: Project, commands: Command[]) => {
    const applied = applyCommands(original, commands);
    expect(applyCommands(applied.project, applied.inverse).project).toEqual(original);
    return applied.project;
  };
  // The canvas matrix of every graphics item showing at a frame, sorted: two equal pictures match.
  const picture = (p: Project, frame: number) => {
    const attach = leaderAttacher(all(p));
    return graphics(p)
      .filter((i) => i.range.in.value <= frame && frame < i.range.out.value)
      .map((i) => {
        let m = [1, 0, 0, 1, 0, 0] as number[];
        for (const s of placements(attach(i), transformAt(i, frame), frame, 1_000, 1_000)) {
          const [c, n] = [Math.cos(s.radians), Math.sin(s.radians)];
          const [a, b, cc, d] = [c * s.scaleX, n * s.scaleX, -n * s.scaleY, c * s.scaleY];
          const [e, f] = [s.x - 500 * a - 500 * cc, s.y - 500 * b - 500 * d];
          const at = (x: number, y: number, o: number) => m[o]! * x + m[o + 2]! * y;
          m = [
            at(a, b, 0),
            at(a, b, 1),
            at(cc, d, 0),
            at(cc, d, 1),
            at(e, f, 0) + m[4]!,
            at(e, f, 1) + m[5]!,
          ];
        }
        return m;
      })
      .sort((x, y) => x[4]! - y[4]! || x[5]! - y[5]!);
  };
  // The centre and a corner of each picture stay within the half-permille keys are rounded to.
  const samePicture = (before: Project, after: Project, frames: number, tolerance: number) => {
    for (let frame = 0; frame < frames; frame++) {
      const [a, b] = [picture(before, frame), picture(after, frame)];
      expect(b).toHaveLength(a.length);
      a.forEach((m, i) => {
        for (const [x, y] of [
          [500, 500],
          [0, 0],
        ] as const)
          for (const o of [0, 1]) {
            const land = (n: number[]) => n[o]! * x + n[o + 2]! * y + n[o + 4]!;
            expect(Math.abs(land(m) - land(b[i]!))).toBeLessThanOrEqual(tolerance);
          }
      });
    }
  };
  const split = (itemId: string, frame: number, newItemId?: string): Command => ({
    type: "splitItem",
    sequenceId: SEQ,
    itemId,
    frame,
    ...(newItemId && { newItemId }),
  });
  const remove = (itemId: string): Command => ({ type: "removeItem", sequenceId: SEQ, itemId });

  test("splitting a leader cuts followers across it and hands later ones to the right piece", () => {
    const after = undoes(led(), [split(LEAD, 30, id(60))]);
    const [dotRight] = piece(after, G2, 30, 50);
    const [ringRight] = piece(after, G2, 30, 60);
    expect(find(after, DOT).range).toEqual(range(10, 30));
    expect(find(after, RING).range).toEqual(range(20, 30));
    expect([DOT, EARLY, LATER, RING].map((i) => leaderOf(after, i))).toEqual([
      LEAD,
      LEAD,
      id(60),
      DOT,
    ]);
    expect(dotRight!.follow).toEqual({ itemId: id(60) });
    expect(ringRight!.follow).toEqual({ itemId: dotRight!.id });
    expect(find(after, EARLY).follow!.upright).toBe(true);
  });

  test("the right half of an upright follower stays upright", () => {
    const original = led();
    find(original, DOT).follow!.upright = true;
    const after = undoes(original, [split(LEAD, 30, id(60))]);
    expect(piece(after, G2, 30, 50)[0]!.follow).toEqual({ itemId: id(60), upright: true });
  });

  test("every frame looks the same after a split, for keyed and drifting leaders", () => {
    // From 20 to 49 every link of the chain crosses the cut; see "Limits" in graphics.md.
    for (const cut of [21, 30, 37, 49]) {
      const keyedLead = led();
      samePicture(keyedLead, undoes(keyedLead, [split(LEAD, cut)]), 60, 3);
      const drifting = led({ drift });
      samePicture(drifting, undoes(drifting, [split(LEAD, cut)]), 60, 2);
    }
  });

  test("a second split at the same frame gets new follower ids", () => {
    const once = applyCommand(led(), split(LEAD, 30, id(60))).project;
    const grown = applyCommands(once, [
      { type: "trimItem", sequenceId: SEQ, itemId: LEAD, range: range(0, 60) },
      { type: "trimItem", sequenceId: SEQ, itemId: DOT, range: range(10, 50) },
    ]).project;
    undoes(grown, [split(LEAD, 30, id(61))]);
  });

  test("a video can lead, and its split carries its followers", () => {
    const original = led();
    find(original, DOT).follow = { itemId: CLIP };
    const after = undoes(original, [split(CLIP, 30, id(60))]);
    expect(piece(after, G2, 30, 50)[0]!.follow).toEqual({ itemId: id(60) });
  });

  test("ripple with followers on the cut tracks closes the gap for both", () => {
    const original = led();
    const after = undoes(original, [
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [G1, G2], startFrame: 25, endFrame: 35 },
    ]);
    const [leadRight] = piece(after, G1, 25, 50);
    expect(piece(after, G2, 25, 40)[0]!.follow).toEqual({ itemId: leadRight!.id });
    expect(leaderOf(after, LATER)).toBe(leadRight!.id);
    for (const [was, now] of [
      [24, 24],
      [35, 25],
      [59, 49],
    ] as const) {
      const [a, b] = [picture(original, was), picture(after, now)];
      expect(b).toHaveLength(a.length);
      a.forEach((m, i) => m.forEach((v, k) => expect(Math.abs(v - b[i]![k]!)).toBeLessThan(3)));
    }
  });

  test("ripple with followers on other tracks cuts them where the leader was cut", () => {
    const after = undoes(led(), [
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [G1], startFrame: 25, endFrame: 35 },
    ]);
    const [leadRight] = piece(after, G1, 25, 50);
    const [dotRight] = piece(after, G2, 25, 50);
    const [ringRight] = piece(after, G2, 25, 60);
    expect(dotRight!.follow).toEqual({ itemId: leadRight!.id });
    expect(ringRight!.follow).toEqual({ itemId: dotRight!.id });
    expect([DOT, EARLY, LATER].map((i) => leaderOf(after, i))).toEqual([LEAD, LEAD, leadRight!.id]);
  });

  test("a leader can't go while an item follows it, by item, track or ripple", () => {
    const original = led();
    const removals: Command[] = [
      remove(LEAD),
      { type: "removeTrack", sequenceId: SEQ, trackId: G1 },
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [G1], startFrame: 0, endFrame: 60 },
    ];
    for (const command of removals)
      expect(() => applyCommand(original, command)).toThrow(
        `follows ${LEAD}, which is not in this sequence. Clear its follow`,
      );
  });

  test("a leader goes when the same step clears follow or removes its followers, and undo restores all", () => {
    const clear = (itemId: string): Command => ({
      type: "setProperty",
      target: "item",
      id: itemId,
      key: "follow",
    });
    const cleared = undoes(led(), [remove(LEAD), ...[DOT, LATER, EARLY].map(clear)]);
    expect(Object.hasOwn(find(cleared, DOT), "follow")).toBe(false);
    undoes(led(), [remove(LEAD), ...[RING, DOT, LATER, EARLY].map(remove)]);
    undoes(led(), [
      { type: "rippleDelete", sequenceId: SEQ, trackIds: [G1, G2], startFrame: 0, endFrame: 60 },
    ]);
  });

  test("trimming a leader leaves its followers, which hold its last pose", () => {
    const after = undoes(led({ drift }), [
      { type: "trimItem", sequenceId: SEQ, itemId: LEAD, range: range(0, 30) },
    ]);
    expect(leaderOf(after, LATER)).toBe(LEAD);
    expect(find(after, LATER).range).toEqual(range(40, 60));
    const early = undoes(led({ keyframes: turn!.map((k) => ({ ...k, frame: k.frame / 2 })) }), [
      { type: "trimItem", sequenceId: SEQ, itemId: LEAD, range: range(0, 30) },
    ]);
    const later = (p: Project, frame: number) =>
      placements(leaderAttacher(all(p))(find(p, LATER)), find(p, LATER).transform, frame, 100, 100);
    expect(later(early, 45)).toEqual(later(early, 30));
    expect(later(after, 30)).toEqual(later(led({ drift }), 30));
    expect([45, 59].map((frame) => later(after, frame))).toEqual([
      later(after, 30),
      later(after, 30),
    ]);
  });
});

describe("text along points with z", () => {
  const WORDS = id(72);
  const along = (z?: number) => ({
    type: "line" as const,
    points: [[100, 500], z === undefined ? [900, 500] : [900, 500, z]] as [number, number][],
  });
  const text = (z?: number) => ({
    kind: "text" as const,
    text: "Wimmi",
    color: "#ffffff",
    fontSizePermille: 50,
    onPath: { along: along(z) },
  });
  const start = () => {
    const p = project();
    p.sequences[0]!.tracks.push({
      id: id(25),
      kind: "graphics",
      items: [{ id: WORDS, kind: "graphics", range: range(0, 60), transform, layers: [text()] }],
    });
    return projectSchema.parse(p);
  };
  const set = (key: string, value: unknown): Command => ({
    type: "setProperty",
    target: "item",
    id: WORDS,
    key,
    value,
  });
  const form = {
    kind: "particles",
    shape: "form",
    seed: 1,
    from: { kind: "line", from: [0, 0], to: [1_000, 0] },
    to: text(800),
  };

  test.each<[string, unknown]>([
    ["z points", text(800)],
    ["z of 0", text(0)],
    ["z points in a form", form],
  ])("%s are refused in a new edit, naming the fix", (_name, layer) => {
    expect(() => applyCommand(start(), set("layers", [layer]))).toThrow(
      `Item ${WORDS}: text can't follow points with z; drop z`,
    );
  });

  test("an old save with z loads, takes other edits, splits and undoes", () => {
    const old = applyCommands(start(), [set("layers", [text(800)])], { replay: true }).project;
    expect(projectSchema.parse(old)).toEqual(old);
    applyCommand(old, set("motionBlur", false));
    const split: Command = {
      type: "splitItem",
      sequenceId: SEQ,
      itemId: WORDS,
      frame: 30,
      newItemId: id(73),
    };
    applyCommand(old, split);
    const fixed = applyCommand(old, set("layers", [text()]));
    expect(applyCommands(fixed.project, fixed.inverse, { replay: true }).project).toEqual(old);
  });

  test("an item may still travel along points with z", () => {
    const moved = applyCommand(start(), set("path", { along: along(800) })).project;
    expect(projectSchema.parse(moved)).toEqual(moved);
  });
});

describe("a sequence plan", () => {
  const part = (startFrame: number, endFrame: number, note: string) => ({
    startFrame,
    endFrame,
    energy: 0.5,
    mood: -0.5,
    tension: 0.25,
    note,
  });
  const plan: SequencePlan = {
    leads: "voice",
    key: { tonic: "D", mode: "minor" },
    tempoBpm: 92.5,
    parts: [part(0, 30, "hook"), part(30, 60, "pain"), part(80, 120, "payoff")],
  };
  const planned = (): Project => {
    const p = project();
    p.sequences[0]!.plan = plan;
    return projectSchema.parse(p);
  };
  const cut = (trackIds: string[], startFrame: number, endFrame: number): Command => ({
    type: "rippleDelete",
    sequenceId: SEQ,
    trackIds,
    startFrame,
    endFrame,
  });

  test("its parts move with a cut of every filled track, and undo is exact", () => {
    const cases: [number, number, [number, number, string][]][] = [
      // Before, across a join, inside a part, a whole part and its gap, past the last part, everything.
      [
        0,
        10,
        [
          [0, 20, "hook"],
          [20, 50, "pain"],
          [70, 110, "payoff"],
        ],
      ],
      [
        20,
        40,
        [
          [0, 20, "hook"],
          [20, 40, "pain"],
          [60, 100, "payoff"],
        ],
      ],
      [
        90,
        100,
        [
          [0, 30, "hook"],
          [30, 60, "pain"],
          [80, 110, "payoff"],
        ],
      ],
      [
        30,
        70,
        [
          [0, 30, "hook"],
          [40, 80, "payoff"],
        ],
      ],
      [
        120,
        130,
        [
          [0, 30, "hook"],
          [30, 60, "pain"],
          [80, 120, "payoff"],
        ],
      ],
      [0, 120, []],
    ];
    for (const [from, to, parts] of cases) {
      const before = planned();
      const { project: after, inverse } = applyCommands(before, [cut([V1, A1], from, to)]);
      expect(after.sequences[0]!.plan).toEqual({ ...plan, parts: parts.map((p) => part(...p)) });
      expect(applyCommands(after, inverse).project).toEqual(before);
    }
  });

  test("a cut that leaves a filled track alone leaves the plan alone", () => {
    const before = planned();
    const { project: after, inverse } = applyCommands(before, [cut([V1], 0, 10)]);
    expect(after.sequences[0]!.plan).toEqual(plan);
    expect(applyCommands(after, inverse).project).toEqual(before);
  });
});

describe("a scene camera", () => {
  const CARD = id(70);
  const OTHER = id(71);
  type Graphics = Extract<TimelineItem, { kind: "graphics" }>;
  const scene = (extra: Partial<Graphics> = {}, camera?: Camera): Project => {
    const p = project();
    const graphic = (itemId: string, more: Partial<Graphics> = {}): Graphics => ({
      id: itemId,
      kind: "graphics",
      range: range(0, 120),
      transform,
      layers: [],
      ...more,
    });
    p.sequences[0]!.tracks.push({
      id: id(25),
      kind: "graphics",
      items: [graphic(CARD, extra), graphic(OTHER)],
    });
    if (camera) p.sequences[0]!.camera = camera;
    return projectSchema.parse(p);
  };
  const set = (key: string, value: unknown): Command => ({
    type: "setProperty",
    target: "item",
    id: CARD,
    key,
    value,
  });

  test("depth beside follow or its own perspective is refused, naming the fix", () => {
    const pairs: [Partial<Graphics>, Command, string][] = [
      [
        { depthPermille: 0 },
        set("follow", { itemId: OTHER }),
        "set it on the leader, or clear follow",
      ],
      [{ follow: { itemId: OTHER } }, set("depthPermille", 0), "Remove depthPermille"],
      [{ depthPermille: 5 }, set("perspectivePermille", 900), "Remove one of the two"],
      [{ perspectivePermille: 900 }, set("depthPermille", 5), "Remove one of the two"],
    ];
    for (const [has, command, fix] of pairs) {
      const p = scene(has);
      expect(() => applyCommand(p, command)).toThrow(fix);
      // History that already holds the pair replays, and the project takes other edits.
      const saved = applyCommands(p, [command], { replay: true }).project;
      expect(() =>
        applyCommand(saved, { ...set("name", "x"), target: "sequence", id: SEQ } as Command),
      ).not.toThrow();
    }
  });

  const glide: Camera = {
    zPermille: 100,
    keyframes: [
      { property: "xPermille", frame: 0, value: -300, easing: "easeInOut" },
      { property: "xPermille", frame: 100, value: 300 },
      { property: "yPermille", frame: 10, value: 0, easing: "linear" },
      { property: "yPermille", frame: 20, value: 50 },
      { property: "rotationYMilliDegrees", frame: 90, value: 0, easing: "spring(0.3,500)" },
      { property: "rotationYMilliDegrees", frame: 110, value: 20_000 },
      { property: "focusPermille", frame: 30, value: 0, easing: "easeInOut" },
      { property: "focusPermille", frame: 80, value: 900 },
      { property: "blurPermille", frame: 5, value: 12, easing: "linear" },
      { property: "blurPermille", frame: 90, value: 30 },
    ],
  };
  const cut = (trackIds: string[], startFrame = 40, endFrame = 60): Command => ({
    type: "rippleDelete",
    sequenceId: SEQ,
    trackIds,
    startFrame,
    endFrame,
  });
  // V2 holds nothing, so it needn't be named.
  const filled = [V1, A1, id(25)];
  const cameraOf = (p: Project) => p.sequences[0]!.camera!;

  test("a ripple over every track with items takes the camera along, and undoes exactly", () => {
    for (const [from, to] of [
      [40, 60],
      [0, 15],
      [95, 130],
      [0, 1],
    ] as const) {
      const before = scene({ depthPermille: 0 }, glide);
      const { project: after, inverse } = applyCommands(before, [cut(filled, from, to)]);
      for (let frame = 0; frame < 120; frame++) {
        const was = cameraAt(glide, frame < from ? frame : frame + to - from);
        const now = cameraAt(cameraOf(after), frame);
        for (const key of Object.keys(was) as (keyof typeof was)[])
          expect(Math.abs(now[key] - was[key])).toBeLessThanOrEqual(0.5 + 1e-9);
      }
      expect(applyCommands(after, inverse).project).toEqual(before);
    }
  });

  test("at the join the view jumps, so motion blur can't sweep across the cut", () => {
    const after = applyCommand(scene({}, glide), cut(filled)).project;
    const x = (frame: number) => cameraAt(cameraOf(after), frame).xPermille;
    expect(x(39.9)).toBe(x(39));
    expect(x(40) - x(39)).toBeGreaterThan(100);
    // What the cut doesn't reach keeps its keys.
    const y = (p: Project) => cameraOf(p).keyframes!.filter((k) => k.property === "yPermille");
    expect(y(after)).toEqual(y(scene({}, glide)));
  });

  test("a ripple that leaves a filled track alone leaves the camera alone", () => {
    const after = applyCommand(scene({}, glide), cut([V1, id(25)])).project;
    expect(cameraOf(after)).toEqual(glide);
  });

  const lateKeys: Camera = {
    keyframes: [
      { property: "xPermille", frame: 60, value: 0, easing: "linear" },
      { property: "xPermille", frame: 90, value: 300 },
    ],
  };
  // The card has a depth; a second graphics track, never cut, holds one more item.
  const withSecondTrack = (extra: Partial<Graphics>): Project => {
    const p = scene({ depthPermille: 0 }, lateKeys);
    const items = [
      {
        id: id(72),
        kind: "graphics" as const,
        range: range(0, 120),
        transform,
        layers: [],
        ...extra,
      },
    ];
    p.sequences[0]!.tracks.push({ id: id(26), kind: "graphics", items });
    return projectSchema.parse(p);
  };
  const keyFrames = (p: Project) => cameraOf(p).keyframes!.map((key) => key.frame);

  test("music and footage left uncut don't hold the camera back, and it undoes exactly", () => {
    const before = scene({ depthPermille: 0 }, lateKeys);
    const { project: after, inverse } = applyCommands(before, [cut([id(25)], 0, 30)]);
    expect(keyFrames(after)).toEqual([30, 60]);
    expect(applyCommands(after, inverse).project).toEqual(before);
  });

  test("an uncut track of fixed graphics doesn't hold the camera back", () => {
    for (const extra of [{}, { follow: { itemId: OTHER } }]) {
      const after = applyCommand(withSecondTrack(extra), cut([id(25)], 0, 30)).project;
      expect(keyFrames(after)).toEqual([30, 60]);
    }
  });

  test("an uncut track with an item under the camera leaves the camera alone", () => {
    for (const extra of [
      { depthPermille: 200 },
      { follow: { itemId: CARD } },
      { follow: { itemId: CARD, upright: true as const } },
    ]) {
      const after = applyCommand(withSecondTrack(extra), cut([V1, A1, id(25)], 0, 30)).project;
      expect(cameraOf(after)).toEqual(lateKeys);
    }
  });
});
