import { describe, expect, test } from "bun:test";
import { CommandError } from "./commands";
import { applyCommands, projectSchema, type Command, type Project } from "./index";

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
