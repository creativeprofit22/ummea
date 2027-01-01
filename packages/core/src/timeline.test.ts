import { describe, expect, test } from "bun:test";
import {
  applyCommands,
  DEFAULT_STYLE_PRESET,
  projectSchema,
  resolveSequence,
  sequenceEndFrame,
  stylePresetSchema,
  type Project,
} from "./index";
import { tailHandleFrames } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number, num = 30, den = 1) => ({
  value,
  rateNumerator: num,
  rateDenominator: den,
});
const range = (a: number, b: number) => ({ in: t(a), out: t(b) });
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};

const VIDEO_ASSET = id(1);
const SONG_ASSET = id(2);
const IMAGE_ASSET = id(3);
const SEQ = id(10);
const NESTED = id(11);
const VIDEO_TRACK = id(20);
const MIX_TRACK = id(21);
const VOICE_TRACK = id(22);

function validProject(): Project {
  return {
    id: id(99),
    name: "Demo",
    assets: [
      { id: VIDEO_ASSET, name: "clip", path: "clip.mp4", media: "video" },
      { id: SONG_ASSET, name: "song", path: "song.wav", media: "audio" },
      { id: IMAGE_ASSET, name: "logo", path: "logo.png", media: "image" },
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
          {
            id: VIDEO_TRACK,
            kind: "video",
            items: [
              {
                id: id(30),
                kind: "video",
                range: range(0, 90),
                source: { kind: "asset", assetId: VIDEO_ASSET },
                sourceIn: t(0),
                transform,
                gainMilliDecibels: 0,
              },
              { id: id(31), kind: "image", range: range(30, 60), assetId: IMAGE_ASSET, transform },
            ],
          },
          {
            id: MIX_TRACK,
            kind: "audio",
            label: "song + tonal hits",
            gainMilliDecibels: -3_000,
            ducking: {
              sidechainTrackIds: [VOICE_TRACK],
              depthMilliDecibels: -9_000,
              attackMs: 20,
              releaseMs: 250,
            },
            items: [
              {
                id: id(32),
                kind: "audio",
                range: range(0, 120),
                source: { kind: "asset", assetId: SONG_ASSET },
                sourceIn: t(0),
                gainMilliDecibels: 0,
                fades: { inFrames: 10, outFrames: 10 },
              },
              {
                id: id(33),
                kind: "midi",
                range: range(15, 75),
                ticksPerQuarter: 480,
                lengthTicks: 1_920,
                tempoMap: [
                  { tick: 0, microsecondsPerQuarter: 500_000 },
                  { tick: 960, microsecondsPerQuarter: 400_000 },
                ],
                instrumentId: "sine-pluck",
                notes: [{ startTick: 0, durationTicks: 480, pitch: 60, velocity: 100 }],
                gainMilliDecibels: -6_000,
              },
              {
                id: id(34),
                kind: "audio",
                range: range(20, 40),
                source: { kind: "asset", assetId: VIDEO_ASSET },
                sourceIn: t(5),
                gainMilliDecibels: 2_000,
              },
            ],
          },
          { id: VOICE_TRACK, kind: "audio", items: [] },
          {
            id: id(23),
            kind: "caption",
            items: [
              { id: id(35), kind: "caption", range: range(0, 30), text: "Hi", language: "en" },
            ],
          },
          {
            id: id(24),
            kind: "graphics",
            items: [
              {
                id: id(36),
                kind: "graphics",
                range: range(0, 60),
                transform,
                layers: [
                  {
                    kind: "rect",
                    box: {
                      xPermille: 0,
                      yPermille: 800,
                      widthPermille: 1_000,
                      heightPermille: 200,
                    },
                    color: "#000000aa",
                  },
                  {
                    kind: "text",
                    box: { xPermille: 50, yPermille: 820, widthPermille: 900, heightPermille: 160 },
                    text: "Title",
                    color: "#FFFFFF",
                    fontSizePermille: 60,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    activeSequenceId: SEQ,
  };
}

function nestedSequence(childOf?: string): Project["sequences"][number] {
  return {
    id: NESTED,
    name: "Nested",
    rate: { numerator: 30, denominator: 1 },
    width: 1280,
    height: 720,
    audioSampleRate: 48_000,
    tracks: childOf
      ? [
          {
            id: id(40),
            kind: "video",
            items: [
              {
                id: id(41),
                kind: "video",
                range: range(0, 10),
                source: { kind: "sequence", sequenceId: childOf },
                sourceIn: t(0),
                transform,
                gainMilliDecibels: 0,
              },
            ],
          },
        ]
      : [],
  };
}

// Tests mutate parsed fixtures freely.
type Loose = any;
const mutate = (fn: (p: Loose) => void): unknown => {
  const project = structuredClone(validProject()) as Loose;
  fn(project);
  return project;
};
const issues = (input: unknown) => {
  const result = projectSchema.safeParse(input);
  expect(result.success).toBe(false);
  return result.error!.issues.map((issue) => ({ path: issue.path, message: issue.message }));
};
const firstPath = (input: unknown) => issues(input)[0]!.path;

describe("timeline project schema", () => {
  test("parses a valid project", () => {
    expect(projectSchema.parse(validProject())).toEqual(validProject());
  });

  test("assets take an optional strict stock source", () => {
    const source = {
      provider: "pexels",
      id: "123",
      pageUrl: "https://www.pexels.com/video/123/",
      creator: "Jo",
      licence: "Pexels License",
    };
    expect(projectSchema.safeParse(mutate((p) => (p.assets[0].source = source))).success).toBe(
      true,
    );
    expect(firstPath(mutate((p) => (p.assets[0].source = { ...source, extra: 1 })))).toEqual([
      "assets",
      0,
      "source",
    ]);
    expect(firstPath(mutate((p) => (p.assets[0].source = { ...source, provider: "x" })))).toEqual([
      "assets",
      0,
      "source",
      "provider",
    ]);
  });

  test("assets take a strict kie source too", () => {
    const source = {
      provider: "kie" as const,
      model: "gpt-image-2-6/economy-text-to-image",
      prompt: "a fox",
    };
    const project = mutate((p) => (p.assets[0].source = source));
    expect(projectSchema.parse(project).assets[0]!.source).toEqual(source);
    expect(
      projectSchema.safeParse(mutate((p) => (p.assets[0].source = { ...source, id: "1" }))).success,
    ).toBe(false);
    expect(
      projectSchema.safeParse(mutate((p) => (p.assets[0].source = { ...source, prompt: "" })))
        .success,
    ).toBe(false);
  });

  test("accepts an empty project with no active sequence", () => {
    expect(
      projectSchema.safeParse({
        id: id(1),
        name: "x",
        assets: [],
        sequences: [],
        activeSequenceId: null,
      }).success,
    ).toBe(true);
  });

  test("accepts overlapping audio and MIDI items on one labelled, ducked audio track", () => {
    const mix = projectSchema.parse(validProject()).sequences[0]!.tracks[1]!;
    expect(mix.kind).toBe("audio");
    expect(mix.items.map((item) => item.kind)).toEqual(["audio", "midi", "audio"]);
  });

  test("audio and video items take an optional boolean voiceCleanup", () => {
    const on = mutate((p) => {
      p.sequences[0].tracks[0].items[0].voiceCleanup = true;
      p.sequences[0].tracks[1].items[0].voiceCleanup = false;
    });
    expect(projectSchema.safeParse(on).success).toBe(true);
    expect(
      firstPath(mutate((p) => (p.sequences[0].tracks[1].items[0].voiceCleanup = "on"))),
    ).toEqual(["sequences", 0, "tracks", 1, "items", 0, "voiceCleanup"]);
  });

  test("audio items take pitchSemitones, formant and timeRatio within finite bounds", () => {
    const at = ["sequences", 0, "tracks", 1, "items", 0];
    const set = (key: string, value: unknown) =>
      mutate((p) => (p.sequences[0].tracks[1].items[0][key] = value));
    const ok = mutate((p) =>
      Object.assign(p.sequences[0].tracks[1].items[0], {
        pitchSemitones: -24,
        formant: { semitones: 3, compensate: true },
        timeRatio: 2.5,
      }),
    );
    expect(projectSchema.safeParse(ok).success).toBe(true);
    expect(firstPath(set("pitchSemitones", 49))).toEqual([...at, "pitchSemitones"]);
    expect(firstPath(set("timeRatio", 0))).toEqual([...at, "timeRatio"]);
    expect(firstPath(set("formant", { semitones: 2 }))).toEqual([...at, "formant", "compensate"]);
    expect(firstPath(mutate((p) => (p.sequences[0].tracks[0].items[0].timeRatio = 2)))).toEqual([
      "sequences",
      0,
      "tracks",
      0,
      "items",
      0,
    ]);
  });

  test("a stretched audio item's tail handle is counted in timeline frames", () => {
    const item = projectSchema.parse(
      mutate((p) => (p.sequences[0].tracks[1].items[0].timeRatio = 2)),
    ).sequences[0]!.tracks[1]!.items[0]!;
    if (item.kind !== "audio") throw new Error("fixture");
    const length = item.range.out.value - item.range.in.value;
    const sourceUs = ((item.sourceIn.value + length / 2 + 30) / 30) * 1_000_000;
    expect(tailHandleFrames(item, sourceUs, { numerator: 30, denominator: 1 })).toBe(60);
    delete item.timeRatio;
    expect(tailHandleFrames(item, sourceUs, { numerator: 30, denominator: 1 })).toBe(0);
  });

  test("rejects unknown fields, including any audio role", () => {
    expect(firstPath(mutate((p) => (p.extra = 1)))).toEqual([]);
    for (const field of ["audioRole", "role"]) {
      expect(firstPath(mutate((p) => (p.sequences[0].tracks[1][field] = "music")))).toEqual([
        "sequences",
        0,
        "tracks",
        1,
      ]);
    }
  });

  test("rejects empty and reversed ranges", () => {
    const at = ["sequences", 0, "tracks", 0, "items", 0, "range"];
    expect(
      firstPath(mutate((p) => (p.sequences[0].tracks[0].items[0].range = range(5, 5)))),
    ).toEqual(at);
    expect(
      firstPath(mutate((p) => (p.sequences[0].tracks[0].items[0].range = range(9, 2)))),
    ).toEqual(at);
  });

  test("rejects items at a different rate from the sequence", () => {
    const item = ["sequences", 0, "tracks", 0, "items", 0];
    expect(
      firstPath(
        mutate((p) => (p.sequences[0].tracks[0].items[0].range = { in: t(0, 25), out: t(10, 25) })),
      ),
    ).toEqual([...item, "range"]);
    expect(
      firstPath(mutate((p) => (p.sequences[0].tracks[0].items[0].sourceIn = t(0, 25)))),
    ).toEqual([...item, "sourceIn"]);
  });

  test("rejects an item kind its track cannot hold", () => {
    const project = mutate((p) =>
      p.sequences[0].tracks[3].items.push(p.sequences[0].tracks[1].items[1]),
    );
    expect(issues(project)).toContainEqual({
      path: ["sequences", 0, "tracks", 3, "items", 1, "kind"],
      message: "A caption track cannot hold a midi item",
    });
  });

  test("rejects unresolved assets and wrong asset media", () => {
    const source = ["sequences", 0, "tracks", 0, "items", 0, "source", "assetId"];
    expect(
      issues(mutate((p) => (p.sequences[0].tracks[0].items[0].source.assetId = id(500)))),
    ).toEqual([{ path: source, message: "Asset does not exist" }]);
    expect(
      issues(mutate((p) => (p.sequences[0].tracks[0].items[0].source.assetId = SONG_ASSET))),
    ).toEqual([{ path: source, message: "A video item cannot use a audio asset" }]);
    expect(
      firstPath(mutate((p) => (p.sequences[0].tracks[0].items[1].assetId = VIDEO_ASSET))),
    ).toEqual(["sequences", 0, "tracks", 0, "items", 1, "assetId"]);
  });

  test("rejects duplicate ids", () => {
    expect(issues(mutate((p) => (p.sequences[0].tracks[2].id = MIX_TRACK)))).toContainEqual({
      path: ["sequences", 0, "tracks", 2, "id"],
      message: "Duplicate id",
    });
  });

  test("rejects ducking that names itself or a non-audio track", () => {
    const at = ["sequences", 0, "tracks", 1, "ducking", "sidechainTrackIds", 0];
    for (const target of [MIX_TRACK, VIDEO_TRACK, id(500)]) {
      expect(
        firstPath(mutate((p) => (p.sequences[0].tracks[1].ducking.sidechainTrackIds = [target]))),
      ).toEqual(at);
    }
  });

  test("rejects a missing or unknown active sequence", () => {
    expect(firstPath(mutate((p) => (p.activeSequenceId = null)))).toEqual(["activeSequenceId"]);
    expect(firstPath(mutate((p) => (p.activeSequenceId = id(500))))).toEqual(["activeSequenceId"]);
  });

  test("rejects bad fades and MIDI timing", () => {
    const mix = ["sequences", 0, "tracks", 1, "items"];
    expect(
      firstPath(
        mutate((p) => (p.sequences[0].tracks[1].items[0].fades = { inFrames: 100, outFrames: 30 })),
      ),
    ).toEqual([...mix, 0, "fades"]);
    expect(
      firstPath(mutate((p) => (p.sequences[0].tracks[1].items[1].tempoMap[1].tick = 0))),
    ).toEqual([...mix, 1, "tempoMap", 1, "tick"]);
  });

  test("accepts caption word timings past the item end but not words going backwards", () => {
    const words = ["sequences", 0, "tracks", 3, "items", 0, "words"];
    const ok = mutate(
      (p) =>
        (p.sequences[0].tracks[3].items[0].words = [
          { text: "Hi", startFrame: 0, endFrame: 10 },
          { text: "there", startFrame: 10, endFrame: 45 },
        ]),
    );
    expect(projectSchema.safeParse(ok).success).toBe(true);
    expect(
      issues(
        mutate(
          (p) =>
            (p.sequences[0].tracks[3].items[0].words = [
              { text: "Hi", startFrame: 10, endFrame: 20 },
              { text: "there", startFrame: 5, endFrame: 25 },
            ]),
        ),
      ),
    ).toEqual([{ path: [...words, 1], message: "Caption word starts must not go backwards" }]);
    expect(
      firstPath(
        mutate(
          (p) =>
            (p.sequences[0].tracks[3].items[0].words = [
              { text: "Hi", startFrame: 5, endFrame: 5 },
            ]),
        ),
      ),
    ).toEqual([...words, 0]);
  });

  test("caption items take a partial look and lifted words; broken look values fail", () => {
    const item = ["sequences", 0, "tracks", 3, "items", 0];
    const ok = mutate((p) => {
      const c = p.sequences[0].tracks[3].items[0];
      c.look = { activeFill: "accent2", highlight: "pill" };
      c.words = [{ text: "Big", startFrame: 0, endFrame: 10, lift: true }];
    });
    expect(projectSchema.safeParse(ok).success).toBe(true);
    expect(
      firstPath(mutate((p) => (p.sequences[0].tracks[3].items[0].look = { fill: "nope" }))),
    ).toEqual([...item, "look", "fill"]);
    expect(
      firstPath(mutate((p) => (p.sequences[0].tracks[3].items[0].look = { colour: "#ffffff" }))),
    ).toEqual([...item, "look"]);
  });

  test("accepts a nested sequence", () => {
    const project = mutate((p) => {
      p.sequences.push(nestedSequence());
      p.sequences[0].tracks[0].items[0].source = { kind: "sequence", sequenceId: NESTED };
    });
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  test("rejects a nesting cycle", () => {
    const project = mutate((p) => {
      p.sequences.push(nestedSequence(SEQ));
      p.sequences[0].tracks[0].items[0].source = { kind: "sequence", sequenceId: NESTED };
    });
    expect(issues(project)).toContainEqual({
      path: ["sequences", 0],
      message: "Nested sequences form a cycle",
    });
  });
});

describe("keyframes", () => {
  const at = ["sequences", 0, "tracks", 4, "items", 0, "keyframes"];
  const withKeys = (keys: unknown[]) =>
    mutate((p) => (p.sequences[0].tracks[4].items[0].keyframes = keys));
  const key = (frame: number, value = 500, extra = {}) => ({
    property: "opacityPermille",
    frame,
    value,
    ...extra,
  });

  test("accepts eased keys on graphics and caption items", () => {
    const project = mutate((p) => {
      p.sequences[0].tracks[4].items[0].keyframes = [
        key(0, 0, { easing: "snappy" }),
        key(10, 1_000),
        { property: "positionYPermille", frame: 0, value: 50, easing: "cubicBezier(0.2,0,0,1)" },
        { property: "positionYPermille", frame: 60, value: 0 },
      ];
      p.sequences[0].tracks[3].items[0].keyframes = [key(0, 0), key(30, 1_000)];
    });
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  test("rejects out-of-order frames, frames past the end, bad values and unknown easing", () => {
    expect(issues(withKeys([key(10), key(10)]))).toEqual([
      {
        path: [...at, 1, "frame"],
        message: "Keyframe frames must strictly increase per property, in array order",
      },
    ]);
    expect(issues(withKeys([key(61)]))).toEqual([
      { path: [...at, 0, "frame"], message: "Keyframe must be within the item" },
    ]);
    expect(issues(withKeys([key(0, 1_001)]))).toEqual([
      { path: [...at, 0, "value"], message: "Keyframe value is out of range for opacityPermille" },
    ]);
    expect(firstPath(withKeys([key(0, 0, { easing: "wobbly" })]))).toEqual([...at, 0, "easing"]);
    expect(firstPath(withKeys([key(0, 0, { easing: "steps(0)" })]))).toEqual([...at, 0, "easing"]);
    expect(issues(withKeys([key(0, 0, { easing: "wobbly" })]))[0]!.message).toContain("easeInOut");
  });
  const media = ["sequences", 0, "tracks", 0, "items"];
  test("accepts scale, position and rotation keys on video and image items", () => {
    const project = mutate((p) => {
      p.sequences[0].tracks[0].items[0].keyframes = [
        { property: "scaleXPermille", frame: 0, value: 1_000, easing: "easeOut" },
        { property: "scaleXPermille", frame: 90, value: 1_100 },
        { property: "positionXPermille", frame: 10, value: -50 },
      ];
      p.sequences[0].tracks[0].items[1].keyframes = [
        { property: "rotationMilliDegrees", frame: 0, value: 0, easing: "gentle" },
        { property: "rotationMilliDegrees", frame: 30, value: 5_000 },
      ];
    });
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  test("accepts opacity keys and rejects keys past the end on video and image items", () => {
    const opacity = mutate((p) => {
      p.sequences[0].tracks[0].items[0].keyframes = [key(0, 0), key(30, 1_000)];
      p.sequences[0].tracks[0].items[1].keyframes = [key(0)];
    });
    expect(projectSchema.safeParse(opacity).success).toBe(true);
    const late = mutate(
      (p) =>
        (p.sequences[0].tracks[0].items[1].keyframes = [
          { property: "scaleYPermille", frame: 31, value: 1_200 },
        ]),
    );
    expect(issues(late)).toEqual([
      { path: [...media, 1, "keyframes", 0, "frame"], message: "Keyframe must be within the item" },
    ]);
  });

  test("rejects drawPermille keys on video and caption items, not graphics", () => {
    const draw = [
      { property: "drawPermille", frame: 0, value: 0 },
      { property: "drawPermille", frame: 20, value: 1_000 },
    ];
    const trackOf = (p: Loose, kind: string): number =>
      p.sequences[0].tracks.findIndex((t: Loose) => t.kind === kind);
    const message = "Only graphics items can key drawPermille (shape draw-on)";
    const onVideo = mutate((p) => (p.sequences[0].tracks[0].items[0].keyframes = draw));
    expect(issues(onVideo)).toEqual([
      { path: [...media, 0, "keyframes", 0, "property"], message },
      { path: [...media, 0, "keyframes", 1, "property"], message },
    ]);
    let captionTrack = -1;
    const onCaption = mutate((p) => {
      captionTrack = trackOf(p, "caption");
      p.sequences[0].tracks[captionTrack].items[0].keyframes = draw;
    });
    expect(issues(onCaption)[0]).toEqual({
      path: ["sequences", 0, "tracks", captionTrack, "items", 0, "keyframes", 0, "property"],
      message,
    });
    const onGraphics = mutate((p) => {
      p.sequences[0].tracks[trackOf(p, "graphics")].items[0].keyframes = draw;
    });
    expect(projectSchema.safeParse(onGraphics).success).toBe(true);
  });

  test("rejects countPermille keys on video items, not graphics", () => {
    const count = [{ property: "countPermille", frame: 0, value: 0 }];
    const message = "Only graphics items can key countPermille (number count)";
    const onVideo = mutate((p) => (p.sequences[0].tracks[0].items[0].keyframes = count));
    expect(issues(onVideo)).toEqual([{ path: [...media, 0, "keyframes", 0, "property"], message }]);
    const onGraphics = mutate((p) => {
      const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
      p.sequences[0].tracks[track].items[0].keyframes = count;
    });
    expect(projectSchema.safeParse(onGraphics).success).toBe(true);
  });

  test("rejects maskScalePermille keys on video items, not graphics", () => {
    const mask = [{ property: "maskScalePermille", frame: 0, value: 0 }];
    const message = "Only graphics items can key maskScalePermille (shape mask)";
    const onVideo = mutate((p) => (p.sequences[0].tracks[0].items[0].keyframes = mask));
    expect(issues(onVideo)).toEqual([{ path: [...media, 0, "keyframes", 0, "property"], message }]);
    const onGraphics = mutate((p) => {
      const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
      p.sequences[0].tracks[track].items[0].keyframes = mask;
    });
    expect(projectSchema.safeParse(onGraphics).success).toBe(true);
  });

  test("rejects morphPermille keys on video items, not graphics", () => {
    const morph = [{ property: "morphPermille", frame: 0, value: 500 }];
    const message = "Only graphics items can key morphPermille (shape morph)";
    const onVideo = mutate((p) => (p.sequences[0].tracks[0].items[0].keyframes = morph));
    expect(issues(onVideo)).toEqual([{ path: [...media, 0, "keyframes", 0, "property"], message }]);
    const onGraphics = mutate((p) => {
      const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
      p.sequences[0].tracks[track].items[0].keyframes = morph;
    });
    expect(projectSchema.safeParse(onGraphics).success).toBe(true);
  });

  test("rejects 3D rotation keys on video items, not graphics", () => {
    const turn = [{ property: "rotationYMilliDegrees", frame: 0, value: 30_000 }];
    const message = "Only graphics items can key rotationYMilliDegrees (3D turn)";
    const onVideo = mutate((p) => (p.sequences[0].tracks[0].items[0].keyframes = turn));
    expect(issues(onVideo)).toEqual([{ path: [...media, 0, "keyframes", 0, "property"], message }]);
    const onGraphics = mutate((p) => {
      const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
      p.sequences[0].tracks[track].items[0].keyframes = turn;
    });
    expect(projectSchema.safeParse(onGraphics).success).toBe(true);
  });

  test("rejects a fixed 3D turn on video items; identity values pass", () => {
    const turned = mutate((p) => {
      const item = p.sequences[0].tracks[0].items[0];
      item.transform = { ...item.transform, rotationYMilliDegrees: 30_000 };
    });
    expect(issues(turned)).toEqual([
      {
        path: [...media, 0, "transform", "rotationYMilliDegrees"],
        message: "Only graphics items can use rotationYMilliDegrees (3D turn)",
      },
    ]);
    const flat = mutate((p) => {
      const item = p.sequences[0].tracks[0].items[0];
      item.transform = {
        ...item.transform,
        rotationYMilliDegrees: 0,
        drawPermille: 1_000,
        morphPermille: 0,
      };
    });
    expect(projectSchema.safeParse(flat).success).toBe(true);
  });

  test("shape layers take z points and an eye distance; z points can't morph", () => {
    const square = {
      type: "polygon",
      points: [
        [400, 400, -100],
        [600, 400, -100],
        [600, 600, 100],
      ],
    };
    const withShape = (extra: Loose) =>
      mutate((p) => {
        const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
        const item = p.sequences[0].tracks[track].items[0];
        item.perspectivePermille = 1_500;
        item.layers.push({
          kind: "shape",
          geometry: square,
          stroke: "#FFFFFF",
          strokeWidthPermille: 4,
          ...extra,
        });
      });
    expect(projectSchema.safeParse(withShape({})).success).toBe(true);
    const morph = { morphTo: { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 } };
    expect(issues(withShape(morph)).map((i) => i.message)).toEqual([
      "a shape with z points can't morph; drop z or morphTo",
    ]);
  });
});

describe("sequenceEndFrame", () => {
  test("is 0 for a sequence with no tracks or items", () => {
    const seq = validProject().sequences[0]!;
    expect(sequenceEndFrame({ ...seq, tracks: [] })).toBe(0);
    expect(sequenceEndFrame({ ...seq, tracks: seq.tracks.map((t) => ({ ...t, items: [] })) })).toBe(
      0,
    );
  });

  test("is the latest out point across overlapping tracks", () => {
    const seq = validProject().sequences[0]!;
    const [video, mix] = seq.tracks;
    const tracks = [
      {
        ...video!,
        items: video!.items.map((i, n) => ({ ...i, range: n ? range(30, 140) : range(0, 90) })),
      },
      { ...mix!, items: mix!.items.slice(0, 1).map((i) => ({ ...i, range: range(10, 120) })) },
    ] as typeof seq.tracks;
    expect(sequenceEndFrame({ ...seq, tracks })).toBe(140);
  });
});

describe("resolveSequence", () => {
  const seq = (n: number) => ({ id: id(n) }) as Project["sequences"][number];
  const project = { activeSequenceId: id(51), sequences: [seq(50), seq(51)] } as Project;

  test("returns the requested sequence, else the active one", () => {
    expect(resolveSequence(project, id(50)).id).toBe(id(50));
    expect(resolveSequence(project).id).toBe(id(51));
  });

  test("names an unknown id", () => {
    expect(() => resolveSequence(project, id(99))).toThrow(`No sequence ${id(99)}.`);
  });

  test("says when the project has no sequence", () => {
    const empty = { activeSequenceId: null, sequences: [] } as unknown as Project;
    expect(() => resolveSequence(empty)).toThrow("The project has no sequence yet.");
  });
});

describe("graphics text layers", () => {
  const textLayer = (p: Loose): Loose => {
    for (const track of p.sequences[0].tracks)
      for (const item of track.items)
        if (item.kind === "graphics") return item.layers.find((l: Loose) => l.kind === "text");
    throw new Error("no text layer");
  };

  test("role and step are accepted, with or without fontSizePermille", () => {
    const project = mutate((p) => {
      const layer = textLayer(p);
      delete layer.fontSizePermille;
      Object.assign(layer, { role: "display", step: 3 });
    });
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  test("a text layer without fontSizePermille or step is rejected", () => {
    const project = mutate((p) => {
      const layer = textLayer(p);
      delete layer.fontSizePermille;
      layer.role = "text";
    });
    expect(issues(project).map((i) => i.message)).toContain(
      "text layer needs fontSizePermille or step",
    );
  });

  test("weight, italic, width and outline are accepted", () => {
    const project = mutate((p) =>
      Object.assign(textLayer(p), {
        weight: 900,
        italic: true,
        width: "expanded",
        outline: { color: "ink", widthPermille: 60 },
      }),
    );
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  test("a suffix is accepted", () => {
    const project = mutate((p) =>
      Object.assign(textLayer(p), { suffix: { text: " HR", sizePermille: 280 } }),
    );
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  test.each([
    { suffix: { text: "", sizePermille: 280 } },
    { suffix: { text: "x".repeat(41), sizePermille: 280 } },
    { suffix: { text: "HR", sizePermille: 0 } },
    { suffix: { text: "HR", sizePermille: 1_001 } },
    { suffix: { text: "HR" } },
    { suffix: { text: "HR", sizePermille: 280, color: "ink" } },
    { weight: 950 },
    { weight: 50 },
    { width: "wide" },
    { outline: { color: "#000000", widthPermille: 60, join: "miter" } },
    { outline: { color: "#000000", widthPermille: 0 } },
  ])("a bad text style is rejected: %j", (style) => {
    const project = mutate((p) => Object.assign(textLayer(p), style));
    expect(projectSchema.safeParse(project).success).toBe(false);
  });

  test("a count fills {count}; without count the placeholder is plain text", () => {
    const ok = (style: object) =>
      projectSchema.safeParse(mutate((p) => Object.assign(textLayer(p), style))).success;
    expect(ok({ text: "${count}", count: { from: 100, to: 359 } })).toBe(true);
    expect(ok({ text: "{count}%", count: { from: -1.5, to: 1e12, decimals: 3 } })).toBe(true);
    expect(ok({ text: "{count}" })).toBe(true);
  });

  test("a count without its placeholder says where the number goes", () => {
    const project = mutate((p) =>
      Object.assign(textLayer(p), { text: "359", count: { from: 0, to: 359 } }),
    );
    expect(issues(project).map((i) => i.message)).toContain(
      "count needs {count} in the layer's text, where the number goes",
    );
  });

  test.each([
    { from: 0 },
    { from: 0, to: 1e12 + 1 },
    { from: 0, to: Infinity },
    { from: 0, to: 1, decimals: 4 },
    { from: 0, to: 1, decimals: 0.5 },
    { from: 0, to: 1, locale: "en" },
  ])("a bad count is rejected: %j", (count) => {
    const project = mutate((p) => Object.assign(textLayer(p), { text: "{count}", count }));
    expect(projectSchema.safeParse(project).success).toBe(false);
  });

  test("boxes may bleed past the frame within a fixed bound", () => {
    const box = (b: object) => mutate((p) => Object.assign(textLayer(p).box, b));
    const ok = (b: object) => projectSchema.safeParse(box(b)).success;
    expect(ok({ xPermille: -200, widthPermille: 1_400 })).toBe(true);
    expect(ok({ yPermille: 1_500, heightPermille: 3_000 })).toBe(true);
    expect(ok({ xPermille: 369.62, widthPermille: 0.4 })).toBe(true);
    expect(ok({ widthPermille: 0 })).toBe(false);
    expect(ok({ xPermille: -1_001 })).toBe(false);
    expect(ok({ widthPermille: 3_001 })).toBe(false);
  });

  test("layer rotation and shadow are accepted and bounded", () => {
    const shadow = {
      color: "#00000080",
      blurPermille: 30,
      offsetXPermille: 10,
      offsetYPermille: 20,
    };
    const ok = (extra: object) =>
      projectSchema.safeParse(mutate((p) => Object.assign(textLayer(p), extra))).success;
    expect(ok({ rotationMilliDegrees: 7_000, shadow })).toBe(true);
    expect(ok({ rotationMilliDegrees: 360_001 })).toBe(false);
    expect(ok({ shadow: { ...shadow, blurPermille: 201 } })).toBe(false);
    const shape = {
      kind: "shape",
      geometry: { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 },
      stroke: "#FFFFFF",
      strokeWidthPermille: 4,
    };
    const shaped = (extra: object) =>
      projectSchema.safeParse(
        mutate((p) => {
          const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
          p.sequences[0].tracks[track].items[0].layers.push({ ...shape, ...extra });
        }),
      ).success;
    expect(shaped({ shadow })).toBe(true);
    expect(shaped({ shadow: { ...shadow, blurPermille: 201 } })).toBe(false);
    const halo = (...colors: string[]) => ({ shadow: { ...shadow, colors } });
    expect([ok(halo("#ff0000", "accent")), shaped(halo("#ff0000", "accent"))]).toEqual([
      true,
      true,
    ]);
    expect(ok(halo("#ff0000"))).toBe(false);
    expect(ok(halo("#ff0000", "#00ff00", "#0000ff", "#ffffff", "#000000"))).toBe(false);
  });

  test("fill textures are accepted and bounded", () => {
    const ok = (texture: object) =>
      projectSchema.safeParse(mutate((p) => Object.assign(textLayer(p), { texture }))).success;
    const noise = { kind: "noise", seed: 7, scalePermille: 4, colors: ["#000000", "#ffffff80"] };
    expect(ok(noise)).toBe(true);
    expect(ok({ kind: "halftone", scalePermille: 12, dotPermille: 700, colors: ["ink"] })).toBe(
      true,
    );
    expect(
      ok({ kind: "stripes", scalePermille: 20, angleDeg: 45, colors: ["ink", "surface"] }),
    ).toBe(true);
    expect(ok({ kind: "image", assetId: IMAGE_ASSET, scalePermille: 200 })).toBe(true);
    expect(ok({ kind: "image", assetId: "nope", scalePermille: 200 })).toBe(false);
    expect(ok({ kind: "image", assetId: IMAGE_ASSET, fit: "cover", angleDeg: 5 })).toBe(true);
    expect(ok({ kind: "image", assetId: IMAGE_ASSET, fit: "cover", scalePermille: 200 })).toBe(
      true,
    );
    expect(ok({ kind: "image", assetId: IMAGE_ASSET })).toBe(false);
    expect(ok({ kind: "image", assetId: IMAGE_ASSET, fit: "contain" })).toBe(false);
    expect(ok({ ...noise, colors: ["#000000"] })).toBe(false);
    expect(ok({ ...noise, scalePermille: 0 })).toBe(false);
    expect(ok({ kind: "halftone", scalePermille: 12, colors: ["ink", "surface", "ink"] })).toBe(
      false,
    );
    expect(
      ok({ kind: "stripes", scalePermille: 20, angleDeg: 400, colors: ["ink", "surface"] }),
    ).toBe(false);
    const fade = { kind: "linearGradient", colors: ["accent", "#00000000"] };
    expect(ok(fade)).toBe(true);
    expect(ok({ ...fade, angleDeg: 90, colors: ["ink", "bg", "ink", "bg"] })).toBe(true);
    expect(ok({ ...fade, colors: ["ink"] })).toBe(false);
    expect(ok({ ...fade, colors: ["ink", "bg", "ink", "bg", "ink"] })).toBe(false);
    expect(ok({ ...fade, angleDeg: 400 })).toBe(false);
    expect(ok({ ...fade, scalePermille: 20 })).toBe(false);
    const cloud = { ...fade, kind: "radialGradient" };
    expect(ok(cloud)).toBe(true);
    expect(ok({ ...cloud, angleDeg: 90 })).toBe(false);
  });
});

describe("graphics motionBlur", () => {
  const withBlur = (motionBlur: unknown) =>
    mutate((p) => {
      for (const track of p.sequences[0].tracks)
        for (const item of track.items) if (item.kind === "graphics") item.motionBlur = motionBlur;
    });

  test("a boolean is accepted and a non-boolean rejected", () => {
    expect(projectSchema.safeParse(withBlur(false)).success).toBe(true);
    expect(projectSchema.safeParse(withBlur(true)).success).toBe(true);
    expect(projectSchema.safeParse(withBlur("off")).success).toBe(false);
    expect(projectSchema.safeParse(withBlur(0)).success).toBe(false);
  });
});

describe("transitions", () => {
  const A = id(50);
  const B = id(51);
  const C = id(52);
  const TR = id(60);
  const at = ["sequences", 0, "tracks", 0, "transitions", 0];
  const clip = (itemId: string, a: number, b: number, sourceIn: number) => ({
    id: itemId,
    kind: "video",
    range: range(a, b),
    source: { kind: "asset", assetId: VIDEO_ASSET },
    sourceIn: t(sourceIn),
    transform,
    gainMilliDecibels: 0,
  });
  const cut = (extra: Record<string, unknown> = {}) => ({
    id: TR,
    fromItemId: A,
    toItemId: B,
    kind: "dissolve",
    durationFrames: 16,
    ...extra,
  });
  const withCut = (fn: (p: Loose) => void = () => {}) =>
    mutate((p) => {
      p.sequences[0].tracks[0].items = [clip(A, 0, 60, 0), clip(B, 60, 120, 30)];
      p.sequences[0].tracks[0].transitions = [cut()];
      fn(p);
    });

  test("accepts a transition between adjacent items with enough handle", () => {
    expect(projectSchema.safeParse(withCut()).success).toBe(true);
  });

  test("rejects items that are not adjacent, naming the fix", () => {
    const gap = withCut((p) => (p.sequences[0].tracks[0].items[1].range = range(61, 120)));
    expect(issues(gap)).toEqual([
      {
        path: at,
        message: `Transition ${TR} needs item ${A} to end where item ${B} starts (frame 60 vs 61); remove the transition first`,
      },
    ]);
    const gone = withCut((p) => p.sequences[0].tracks[0].items.pop());
    expect(issues(gone)[0]!.message).toBe(
      `Transition ${TR} links item ${B}, which is not on this track; remove the transition first`,
    );
  });

  test("names a missing outgoing item and items the track can't join", () => {
    const gone = withCut((p) => p.sequences[0].tracks[0].items.shift());
    expect(issues(gone)[0]!.message).toBe(
      `Transition ${TR} links item ${A}, which is not on this track; remove the transition first`,
    );
    const audio = withCut((p) => {
      const item = p.sequences[0].tracks[0].items[1];
      item.kind = "audio";
      delete item.transform;
    });
    expect(issues(audio).map((i) => i.message)).toContain(
      "A transition on a video track joins video or image items only",
    );
  });

  test("rejects a second transition on the same cut and duplicate ids", () => {
    const twice = withCut((p) => p.sequences[0].tracks[0].transitions.push(cut({ id: id(61) })));
    expect(issues(twice)).toEqual([
      {
        path: ["sequences", 0, "tracks", 0, "transitions", 1],
        message: `The cut between items ${A} and ${B} already has a transition`,
      },
    ]);
    const dup = withCut((p) => (p.sequences[0].tracks[0].transitions[0].id = A));
    expect(issues(dup)[0]!.message).toBe("Duplicate id");
  });

  test("names the head handle shortfall in frames", () => {
    const short = withCut((p) => (p.sequences[0].tracks[0].items[1].sourceIn = t(3)));
    expect(issues(short)).toEqual([
      {
        path: at,
        message: `Transition needs 8 frames of source before item ${B}'s in point; it has 3 (5 short)`,
      },
    ]);
  });

  test("counts a stretched audio item's head handle in source frames, as render reads it", () => {
    const fadeOnAudio = (ratio: number, sourceIn = 10) =>
      withCut((p) => {
        const track = p.sequences[0].tracks[0];
        track.kind = "audio";
        for (const item of track.items) {
          item.kind = "audio";
          delete item.transform;
        }
        track.items[1].sourceIn = t(sourceIn);
        track.items[1].timeRatio = ratio;
        track.transitions[0].kind = "fade";
      });
    expect(issues(fadeOnAudio(0.5)).map((i) => i.message)).toEqual([
      `Transition needs 16 frames of source before item ${B}'s in point; it has 10 (6 short)`,
    ]);
    expect(issues(fadeOnAudio(0.5, 8)).map((i) => i.message)).toEqual([
      `Transition needs 16 frames of source before item ${B}'s in point; it has 8 (8 short)`,
    ]);
    expect(projectSchema.safeParse(fadeOnAudio(2)).success).toBe(true);
    expect(projectSchema.safeParse(fadeOnAudio(2, 4)).success).toBe(true);
    // Render reads round(8 / 1.5) = 5 source frames before the in point.
    expect(projectSchema.safeParse(fadeOnAudio(1.5, 5)).success).toBe(true);
  });

  test("checks the tail handle when the asset knows its length", () => {
    // 2.1 s at 30 fps = 63 frames: item A (0..60 from 0) leaves 3 after its out point.
    const short = withCut((p) => (p.assets[0].durationUs = 2_100_000));
    expect(issues(short)).toEqual([
      {
        path: at,
        message: `Transition needs 8 frames of source after item ${A}'s out point; it has 3 (5 short)`,
      },
    ]);
    expect(
      projectSchema.safeParse(withCut((p) => (p.assets[0].durationUs = 2_300_000))).success,
    ).toBe(true);
  });

  test("rejects a window longer than an item and overlapping windows on one item", () => {
    const long = withCut((p) => {
      p.sequences[0].tracks[0].items[0].sourceIn = t(500);
      p.sequences[0].tracks[0].items[1].sourceIn = t(500);
      p.sequences[0].tracks[0].transitions[0].durationFrames = 130;
    });
    expect(issues(long).map((i) => i.message)).toEqual([
      `Transition ${TR} is too long: item ${A} is 60 frames, but the transitions on it need 65`,
      `Transition ${TR} is too long: item ${B} is 60 frames, but the transitions on it need 65`,
    ]);
    const overlap = withCut((p) => {
      const track = p.sequences[0].tracks[0];
      track.items = [clip(A, 0, 60, 0), clip(B, 60, 78, 30), clip(C, 78, 140, 30)];
      track.transitions = [
        cut({ durationFrames: 20 }),
        cut({ id: id(61), fromItemId: B, toItemId: C, durationFrames: 20 }),
      ];
    });
    expect(issues(overlap)[0]!.message).toBe(
      `Transition ${id(61)} is too long: item ${B} is 18 frames, but the transitions on it need 20`,
    );
  });

  test("audio tracks take fade only", () => {
    const audio = mutate((p) => {
      const track = p.sequences[0].tracks[2];
      track.items = [clip(A, 0, 60, 30), clip(B, 60, 120, 30)].map((item) => {
        const sound: Loose = { ...item, kind: "audio" };
        delete sound.transform;
        return sound;
      });
      track.transitions = [cut({ kind: "wipeleft" })];
    });
    expect(issues(audio)).toEqual([
      {
        path: ["sequences", 0, "tracks", 2, "transitions", 0, "kind"],
        message: 'Audio transitions are crossfades: use kind "fade", not "wipeleft"',
      },
    ]);
  });

  test("refuses nested-sequence items and allows image items without handles", () => {
    const nested = withCut((p) => {
      p.sequences.push(nestedSequence());
      p.sequences[0].tracks[0].items[1].source = { kind: "sequence", sequenceId: NESTED };
    });
    expect(issues(nested)[0]!.message).toBe(
      `Transitions can't use nested-sequence items yet (item ${B})`,
    );
    const image = withCut((p) => {
      p.sequences[0].tracks[0].items[1] = {
        id: B,
        kind: "image",
        range: range(60, 120),
        assetId: IMAGE_ASSET,
        transform,
      };
    });
    expect(projectSchema.safeParse(image).success).toBe(true);
  });
});

describe("project look", () => {
  test("is optional and takes a known look name", () => {
    expect(projectSchema.safeParse(validProject()).success).toBe(true);
    expect(projectSchema.parse({ ...validProject(), look: "warm" }).look).toBe("warm");
  });

  test("an unknown look fails with the list of looks", () => {
    const result = projectSchema.safeParse({ ...validProject(), look: "neon" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      'unknown look "neon"; looks: punch, editorial, tech, warm, playful, gallery, collage, brutalist, relay',
    );
  });

  test("setProperty on the project sets the look and undoes it", () => {
    const project = validProject();
    const set = applyCommands(project, [
      { type: "setProperty", target: "project", id: project.id, key: "look", value: "punch" },
    ]);
    expect(set.project.look).toBe("punch");
    expect(applyCommands(set.project, set.inverse).project).toEqual(project);
    expect(() =>
      applyCommands(project, [
        { type: "setProperty", target: "project", id: project.id, key: "look", value: "neon" },
      ]),
    ).toThrow('unknown look "neon"');
  });
});

describe("graphics shape layers", () => {
  const withShape = (geometry: Loose) =>
    mutate((p) => {
      for (const track of p.sequences[0].tracks)
        for (const item of track.items)
          if (item.kind === "graphics")
            item.layers.push({
              kind: "shape",
              geometry,
              stroke: "#ffffff",
              strokeWidthPermille: 0.5,
              dashPermille: [10, 5],
              cap: "round",
              join: "bevel",
              fill: "#00000080",
            });
    });

  test("a shape layer parses", () => {
    for (const geometry of [
      {
        type: "line",
        points: [
          [0, 0],
          [1000, 1000],
        ],
      },
      {
        type: "polygon",
        points: [
          [0, 0],
          [1000, 0],
          [500, 1000],
        ],
      },
      { type: "regularPolygon", centre: [500, 500], radius: 200, sides: 6, rotationDeg: 30 },
      { type: "ellipse", centre: [500, 500], rx: 100, ry: 50 },
      { type: "arc", centre: [500, 500], radius: 100, startDeg: 0, endDeg: 90 },
    ])
      expect(projectSchema.safeParse(withShape(geometry)).success).toBe(true);
  });

  test("points may be fractions of a thousandth, with or without a depth", () => {
    const points = [
      [0.25, 10.5],
      [900.125, 10.5, 40],
      [900.125, 700],
    ];
    expect(projectSchema.safeParse(withShape({ type: "polygon", points })).success).toBe(true);
  });

  test("a 2-sided regular polygon and an out-of-range point are rejected", () => {
    const twoSided = { type: "regularPolygon", centre: [500, 500], radius: 200, sides: 2 };
    expect(projectSchema.safeParse(withShape(twoSided)).success).toBe(false);
    const far = {
      type: "line",
      points: [
        [0, 0],
        [2000, 0],
      ],
    };
    expect(projectSchema.safeParse(withShape(far)).success).toBe(false);
  });

  test("a shape can morph to any geometry but an arc, and an arc can't morph", () => {
    const hexagon = { type: "regularPolygon", centre: [500, 500], radius: 200, sides: 6 };
    const arc = { type: "arc", centre: [500, 500], radius: 100, startDeg: 0, endDeg: 90 };
    const morphing = (geometry: Loose, morphTo: Loose) =>
      mutate((p) => {
        const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
        p.sequences[0].tracks[track].items[0].layers.push({
          kind: "shape",
          geometry,
          morphTo,
          stroke: "#ffffff",
          strokeWidthPermille: 2,
        });
      });
    const ellipse = { type: "ellipse", centre: [500, 500], rx: 100, ry: 50 };
    expect(projectSchema.safeParse(morphing(ellipse, hexagon)).success).toBe(true);
    expect(projectSchema.safeParse(morphing(arc, hexagon)).success).toBe(false);
    expect(projectSchema.safeParse(morphing(hexagon, arc)).success).toBe(false);
  });

  test("morphMatch points needs a morphTo of the same kind with as many points", () => {
    const shape = (type: string, count: number) => ({
      type,
      points: Array.from({ length: count }, (_, i) => [i * 100, i * i * 10]),
    });
    const matching = (geometry: Loose, morphTo?: Loose) =>
      mutate((p) => {
        const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
        p.sequences[0].tracks[track].items[0].layers.push({
          kind: "shape",
          geometry,
          ...(morphTo && { morphTo }),
          morphMatch: "points",
          stroke: "#ffffff",
          strokeWidthPermille: 2,
        });
      });
    const messages = (input: unknown) => issues(input).map((i) => i.message);
    for (const type of ["line", "polygon"])
      expect(projectSchema.safeParse(matching(shape(type, 4), shape(type, 4))).success).toBe(true);
    expect(messages(matching(shape("line", 4)))).toEqual(["morphMatch needs morphTo"]);
    expect(messages(matching(shape("line", 4), shape("polygon", 4)))).toEqual([
      'morphMatch "points" needs line to line or polygon to polygon, not line to polygon',
    ]);
    const circle = { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 };
    expect(messages(matching(circle, circle))).toEqual([
      'morphMatch "points" needs line to line or polygon to polygon, not ellipse to ellipse',
    ]);
    expect(messages(matching(shape("polygon", 4), shape("polygon", 6)))).toEqual([
      'morphMatch "points" needs equal point counts: geometry has 4, morphTo has 6',
    ]);
  });

  test("smooth needs a line or polygon somewhere in the shape layer", () => {
    const curve = (type: string, z: number[] = []) => ({
      type,
      points: [
        [100, 100, ...z],
        [500, 300],
        [500, 300],
        [900, 100],
      ],
    });
    const circle = { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 };
    const shape = (geometry: Loose, extra: Loose = {}) =>
      mutate((p) => {
        const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
        p.sequences[0].tracks[track].items[0].layers.push({
          kind: "shape",
          geometry,
          stroke: "#ffffff",
          strokeWidthPermille: 2,
          ...extra,
        });
      });
    const messages = (...args: Parameters<typeof shape>) =>
      issues(shape(...args)).map((i) => i.message);
    const accepted = (...args: Parameters<typeof shape>) =>
      projectSchema.safeParse(shape(...args)).success;
    const smooth = { smooth: true };
    for (const type of ["line", "polygon"]) {
      expect(accepted(curve(type))).toBe(true);
      expect(accepted(curve(type), smooth)).toBe(true);
      expect(accepted(curve(type, [200]), smooth)).toBe(true);
    }
    expect(accepted(circle, { ...smooth, morphTo: [circle, curve("polygon")] })).toBe(true);
    expect(accepted(circle, { smooth: false })).toBe(true);
    const refusal = "smooth needs a line or polygon in the layer; other shapes are already exact";
    expect(messages(circle, smooth)).toEqual([refusal]);
    expect(messages(circle, { ...smooth, morphTo: circle })).toEqual([refusal]);
  });

  test("morphTo takes 1 to 20 forms, and errors name the form or step", () => {
    const shape = (type: string, count: number) => ({
      type,
      points: Array.from({ length: count }, (_, i) => [i * 100, i * i * 10]),
    });
    const circle = { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 };
    const arc = { type: "arc", centre: [500, 500], radius: 100, startDeg: 0, endDeg: 90 };
    const forms = (morphTo: Loose, extra: Loose = {}) =>
      mutate((p) => {
        const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
        p.sequences[0].tracks[track].items[0].layers.push({
          kind: "shape",
          geometry: shape("polygon", 4),
          morphTo,
          stroke: "#ffffff",
          strokeWidthPermille: 2,
          ...extra,
        });
      });
    const messages = (...args: Parameters<typeof forms>) =>
      issues(forms(...args)).map((i) => i.message);
    const accepted = (...args: Parameters<typeof forms>) =>
      projectSchema.safeParse(forms(...args)).success;
    for (const count of [1, 20]) expect(accepted(Array(count).fill(circle))).toBe(true);
    expect(messages([])).toEqual(["morphTo takes 1 to 20 forms, got 0"]);
    expect(messages(Array(21).fill(circle))).toEqual(["morphTo takes 1 to 20 forms, got 21"]);
    expect(messages([circle, arc])).toEqual([
      "form 2 in morphTo: a shape can't morph into an arc; use a line, polygon or ellipse",
    ]);
    const small = { path: expect.arrayContaining(["morphTo", 1, "rx"]) };
    expect(issues(forms([circle, { ...circle, rx: -1 }]))).toMatchObject([small]);
    expect(messages([circle, { ...circle, rx: "a" }])[0]).toMatch(
      /^form 2 in morphTo: rx: Invalid/,
    );
    expect(messages({ ...circle, rx: "a" })[0]).toMatch(/^rx: Invalid input: expected number/);
    const points = { morphMatch: "points" };
    expect(accepted([shape("polygon", 4), shape("polygon", 4)], points)).toBe(true);
    expect(messages([shape("polygon", 4), shape("polygon", 6)], points)).toEqual([
      'morphMatch "points" needs equal point counts: step 2 goes from 4 points to 6',
    ]);
    expect(messages([shape("polygon", 4), shape("line", 4)], points)).toEqual([
      'morphMatch "points" needs line to line or polygon to polygon: step 2 goes from polygon to line',
    ]);
  });

  test("morphPermille keys reach 1000 per form, up to 20 forms", () => {
    const keyed = (value: number) =>
      mutate((p) => {
        const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
        p.sequences[0].tracks[track].items[0].keyframes = [
          { property: "morphPermille", frame: 0, value },
        ];
      });
    expect(projectSchema.safeParse(keyed(20_000)).success).toBe(true);
    expect(issues(keyed(20_001)).map((i) => i.message)).toEqual([
      "Keyframe value is out of range for morphPermille",
    ]);
  });
});

describe("path travel", () => {
  const on = (path: Loose, value = 500, transform: Loose = {}) =>
    mutate((p) => {
      const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
      const item = p.sequences[0].tracks[track].items[0];
      if (path) item.path = path;
      if (value) item.keyframes = [{ property: "pathPermille", frame: 0, value }];
      item.transform = { ...item.transform, ...transform };
    });
  const messages = (input: unknown) => issues(input).map((i) => i.message);
  const points = (type: string, ...list: number[][]) => ({ along: { type, points: list } });
  const arc = { type: "arc", centre: [500, 500], radius: 100, startDeg: 90 };

  test("any shape can be a path, on graphics items", () => {
    for (const path of [
      { ...points("line", [0, 0], [500, 500]), smooth: true, face: true },
      points("polygon", [0, 0], [500, 500], [0, 500, 100]),
      { along: { type: "regularPolygon", centre: [500, 500], radius: 200, sides: 6 } },
      { along: { type: "ellipse", centre: [500, 500], rx: 100, ry: 50 }, face: false },
      { along: { ...arc, endDeg: -90 } },
    ])
      for (const value of [500, -3_000]) {
        const project = on(path, value);
        expect(projectSchema.parse(project)).toEqual(project as Loose);
      }
    const onVideo = mutate((p) => {
      p.sequences[0].tracks[0].items[0].keyframes = [
        { property: "pathPermille", frame: 0, value: 500 },
      ];
    });
    expect(messages(onVideo)).toEqual(["Only graphics items can key pathPermille (path travel)"]);
  });

  test("too few points or no length is a clear error", () => {
    expect(messages(on(points("line", [1, 1])))).toEqual(["A line needs at least 2 points"]);
    expect(messages(on(points("polygon", [1, 1], [2, 2])))).toEqual([
      "A polygon needs at least 3 points",
    ]);
    const flat = ["The path has no length: give at least two different points"];
    expect(messages(on(points("line", [1, 1], [1, 1, 50])))).toEqual(flat);
    expect(messages(on(points("polygon", [1, 1], [1, 1], [1, 1])))).toEqual(flat);
    expect(messages(on({ along: { ...arc, endDeg: 90 } }))).toEqual([
      "The path has no length: startDeg and endDeg must differ",
    ]);
  });

  test("pathPermille without a path is an error, except at rest", () => {
    expect(issues(on(undefined))).toMatchObject([
      {
        message: "pathPermille needs path",
        path: expect.arrayContaining(["keyframes", 0, "property"]),
      },
    ]);
    expect(messages(on(undefined, 0, { pathPermille: 200 }))).toEqual(["pathPermille needs path"]);
    expect(projectSchema.safeParse(on(undefined, 0, { pathPermille: 0 })).success).toBe(true);
  });
});

describe("glow", () => {
  const glow = { strengthPermille: 1_000, reachPermille: 120 };
  const with_ = (layer: Loose, transform: Loose = {}, value?: number) =>
    mutate((p) => {
      const track = p.sequences[0].tracks.find((t: Loose) => t.kind === "graphics");
      const item = track.items[0];
      item.layers = [layer];
      if (value !== undefined) item.keyframes = [{ property: "glowPermille", frame: 0, value }];
      item.transform = { ...item.transform, ...transform };
    });
  const messages = (input: unknown) => issues(input).map((i) => i.message);
  const box = { xPermille: 0, yPermille: 0, widthPermille: 100, heightPermille: 100 };
  const rect = { kind: "rect", box, color: "#ffffff" };
  const line = { type: "line", from: [0, 0], to: [100, 100] };
  const LAYERS: Loose[] = [
    rect,
    { kind: "text", box, text: "Hi", color: "#ffffff", fontSizePermille: 50 },
    {
      kind: "shape",
      geometry: { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 },
      stroke: "#ffffff",
      strokeWidthPermille: 5,
    },
    {
      kind: "particles",
      seed: 1,
      source: line,
      ratePerSecond: 10,
      lifetimeMs: 100,
      speedPermille: 0,
      directionDeg: 0,
      spreadDeg: 0,
      sizePermille: [1, 1],
      opacityPermille: [1_000, 0],
      colors: ["#ffffff"],
      shape: "dot",
    },
  ];

  test("any layer can glow, and the strength can be keyed", () => {
    for (const layer of LAYERS) {
      const project = with_({ ...layer, glow: { ...glow, hotPermille: 400 } }, {}, 0);
      expect(projectSchema.parse(project)).toEqual(project as Loose);
    }
  });

  test("values past the limits are refused", () => {
    for (const wrong of [
      { strengthPermille: 4_001 },
      { reachPermille: 9 },
      { reachPermille: 501 },
      { hotPermille: 1_001 },
      { color: "#ffffff" },
    ])
      expect(issues(with_({ ...rect, glow: { ...glow, ...wrong } }))).toHaveLength(1);
    expect(messages(with_({ ...rect, glow }, {}, 4_001))).toEqual([
      "Keyframe value is out of range for glowPermille",
    ]);
  });

  test("glowPermille without a glow is an error, except at rest", () => {
    const needs = "glowPermille needs a layer with glow";
    expect(messages(with_(rect, {}, 500))).toEqual([needs]);
    expect(messages(with_(rect, { glowPermille: 0 }))).toEqual([needs]);
    expect(projectSchema.safeParse(with_(rect, { glowPermille: 1_000 })).success).toBe(true);
  });
});

describe("gradient flow", () => {
  const on = (texture: Loose, transform: Loose = {}, value?: number) =>
    mutate((p) => {
      const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
      const item = p.sequences[0].tracks[track].items[0];
      item.layers = [
        {
          kind: "rect",
          box: { xPermille: 0, yPermille: 0, widthPermille: 100, heightPermille: 100 },
          color: "#ffffff",
          ...(texture && { texture }),
        },
      ];
      if (value !== undefined) item.keyframes = [{ property: "flowPermille", frame: 0, value }];
      item.transform = { ...item.transform, ...transform };
    });
  const messages = (input: unknown) => issues(input).map((i) => i.message);
  const colors = ["accent", "#00000000"];

  test("either gradient can flow, both ways", () => {
    for (const kind of ["linearGradient", "radialGradient"])
      for (const value of [500, -3_000]) {
        const project = on({ kind, colors }, { flowPermille: value }, value);
        expect(projectSchema.parse(project)).toEqual(project as Loose);
      }
  });

  test("outline colours can flow, and only a shape's drawn part can start elsewhere", () => {
    const shape = {
      kind: "shape",
      geometry: { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 },
      stroke: "#ffffff",
      strokeColors: colors,
      strokeWidthPermille: 5,
    };
    const project = on(undefined, { drawStartPermille: -200 }, 500) as Loose;
    const tracks: Loose[] = project.sequences[0]!.tracks;
    tracks.find((t) => t.kind === "graphics").items[0].layers = [shape];
    expect(projectSchema.parse(project)).toEqual(project as Loose);
    expect(messages(on(undefined, { drawStartPermille: 200 }))).toEqual([
      "drawStartPermille needs a shape layer",
    ]);
  });

  test("a halo's colours can flow, a one-colour shadow's can't", () => {
    const shadow = { color: "#000000", blurPermille: 9, offsetXPermille: 0, offsetYPermille: 0 };
    const withShadow = (extra: object) => {
      const project = on(undefined, {}, 500) as Loose;
      const track = project.sequences[0]!.tracks.find((t: Loose) => t.kind === "graphics");
      Object.assign(track.items[0].layers[0], { shadow: { ...shadow, ...extra } });
      return project;
    };
    expect(projectSchema.safeParse(withShadow({ colors })).success).toBe(true);
    expect(messages(withShadow({}))).toHaveLength(1);
  });

  test("flow without a gradient is an error, except at rest", () => {
    const needs =
      "flowPermille needs a layer with a gradient texture, strokeColors or shadow colors";
    expect(messages(on(undefined, {}, 0))).toEqual([needs]);
    expect(messages(on(undefined, { flowPermille: 200 }))).toEqual([needs]);
    expect(messages(on({ kind: "stripes", scalePermille: 20, colors }, {}, 5))).toEqual([needs]);
    const still = { kind: "linearGradient", colors, still: true };
    expect(messages(on(still, {}, 5))).toEqual([needs]);
    expect(messages(on(still, { flowPermille: 200 }))).toEqual([needs]);
    expect(projectSchema.safeParse(on(undefined, { flowPermille: 0 })).success).toBe(true);
  });

  test("an angle on a round gradient names the field to leave out", () => {
    expect(issues(on({ kind: "radialGradient", colors, angleDeg: 90 }))).toMatchObject([
      {
        message: "A radialGradient has no angle; leave out angleDeg",
        path: expect.arrayContaining(["texture", "angleDeg"]),
      },
    ]);
  });
});

describe("repeat", () => {
  const rect = {
    kind: "rect",
    box: { xPermille: 0, yPermille: 0, widthPermille: 100, heightPermille: 100 },
    color: "#ffffff",
  };
  const each = { ...rect, color: "each" };
  const text = { ...rect, kind: "text", text: "Q{each}", fontSizePermille: 50 };
  const ring = { along: { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 } };
  const on = (repeat: Loose, layers: Loose[] = [rect], extra: Loose = {}) =>
    mutate((p) => {
      const track = p.sequences[0].tracks.findIndex((t: Loose) => t.kind === "graphics");
      Object.assign(p.sequences[0].tracks[track].items[0], { layers, ...extra });
      if (repeat) p.sequences[0].tracks[track].items[0].repeat = repeat;
    });
  const messages = (input: unknown) => issues(input).map((i) => i.message);

  test("a row, a grid and copies along a path, with a value list per copy", () => {
    const lists = { colors: ["ink", "#ff0000"], texts: ["1", ""], sizes: [[1_000, 700]] };
    for (const project of [
      on({ count: 2, step: [60, 0] }),
      on({ count: 500, step: [60, -40], columns: 10, delayFrames: 3 }),
      on({ count: 8 }, [rect], { path: ring }),
      on({ count: 8, gapPermille: -20 }, [rect], { path: ring }),
      on({ count: 3, step: [60, 0], ...lists }, [each, text]),
    ])
      expect(projectSchema.parse(project)).toEqual(project as Loose);
  });

  test("the number of copies has a limit", () => {
    for (const count of [1, 501])
      expect(messages(on({ count, step: [1, 0] }))).toEqual([
        `repeat takes 2 to 500 copies, got ${count}`,
      ]);
  });

  test("spacing needs a step or a path, not both", () => {
    const both = "Use step or path for spacing, not both";
    expect(messages(on({ count: 3 }))).toEqual(["repeat needs step, or a path to spread along"]);
    expect(messages(on({ count: 3, step: [1, 0], gapPermille: 5 }))).toEqual([
      "gapPermille needs path",
    ]);
    expect(messages(on({ count: 3, step: [1, 0] }, [rect], { path: ring }))).toEqual([both]);
    expect(messages(on({ count: 3, columns: 2 }, [rect], { path: ring }))).toEqual([both]);
  });

  test("a mark needs its list, and a list its mark", () => {
    const row = { count: 3, step: [1, 0] };
    const colour = ['Colour "each" needs repeat.colors'];
    expect(messages(on(undefined, [each]))).toEqual(colour);
    expect(messages(on(row, [rect, each]))).toEqual(colour);
    expect(messages(on(undefined, [text]))).toEqual(["{each} in text needs repeat.texts"]);
    expect(messages(on({ ...row, colors: ["ink"] }))).toEqual([
      'repeat.colors needs a layer with colour "each"',
    ]);
    expect(messages(on({ ...row, texts: ["a"] }))).toEqual([
      "repeat.texts needs {each} in a layer's text",
    ]);
  });

  test("each repeat issue points at its field, in a fixed order", () => {
    const found = (input: unknown) =>
      issues(input).map(({ message, path }) => [
        message,
        path.join(".").replace(/^.*items\.\d+\./, ""),
      ]);
    const both = "Use step or path for spacing, not both";
    const along = { path: ring };
    expect(found(on({ count: 3, step: [1, 0], columns: 2 }, [rect], along))).toEqual([
      [both, "repeat.step"],
    ]);
    expect(found(on({ count: 3, columns: 2 }, [rect], along))).toEqual([[both, "repeat.columns"]]);
    expect(found(on({ count: 3, gapPermille: 5 }, [rect, each, text]))).toEqual([
      ["repeat needs step, or a path to spread along", "repeat"],
      ["gapPermille needs path", "repeat.gapPermille"],
      ['Colour "each" needs repeat.colors', "layers.1"],
      ["{each} in text needs repeat.texts", "layers.2.text"],
    ]);
    const row = { count: 3, step: [1, 0] };
    expect(found(on({ ...row, colors: ["ink"], texts: ["a"] }))).toEqual([
      ['repeat.colors needs a layer with colour "each"', "repeat.colors"],
      ["repeat.texts needs {each} in a layer's text", "repeat.texts"],
    ]);
    expect(found(on({ ...row, colors: ["ink"] }, [rect, text]))).toEqual([
      ["{each} in text needs repeat.texts", "layers.1.text"],
      ['repeat.colors needs a layer with colour "each"', "repeat.colors"],
    ]);
  });

  test('"each" works in every layer colour, and nowhere else', () => {
    const row = { count: 3, step: [1, 0], colors: ["ink"] };
    const shadow = { color: "each", blurPermille: 1, offsetXPermille: 0, offsetYPermille: 0 };
    const plainText = { ...text, text: "a" };
    const shape = { kind: "shape", geometry: ring.along, stroke: "ink", strokeWidthPermille: 1 };
    for (const layer of [
      { ...rect, shadow },
      { ...rect, shadow: { ...shadow, color: "ink", colors: ["ink", "each"] } },
      { ...rect, texture: { kind: "stripes", scalePermille: 9, colors: ["ink", "each"] } },
      { ...plainText, color: "each" },
      { ...plainText, outline: { color: "each", widthPermille: 10 } },
      { ...shape, stroke: "each" },
      { ...shape, fill: "each" },
    ])
      expect(projectSchema.safeParse(on(row, [layer])).success).toBe(true);
    expect(messages(on({ ...row, colors: ["each"] }, [each]))[0]).toStartWith("Colour must be");
    const tinted = mutate((p) => (p.sequences[0].tracks[0].items[0].tint = "each"));
    expect(messages(tinted)[0]).toStartWith("Colour must be");
    const styled = (color: string) =>
      stylePresetSchema.safeParse({
        ...DEFAULT_STYLE_PRESET,
        shape: { ...DEFAULT_STYLE_PRESET.shape, shadow: { ...shadow, color } },
      }).success;
    expect([styled("ink"), styled("each")]).toEqual([true, false]);
  });

  test("keys may run past the item only by the frames a split already played", () => {
    const keyframes = (frame: number) => ({
      keyframes: [{ property: "opacityPermille", frame, value: 0 }],
    });
    const row = { count: 3, step: [1, 0], delayFrames: 2 };
    const length = (p: Loose) => {
      const track = p.sequences[0].tracks.find((t: Loose) => t.kind === "graphics");
      return track.items[0].range.out.value - track.items[0].range.in.value;
    };
    const end = length(on(row));
    const played = on({ ...row, startFrame: 7 }, [rect], keyframes(end + 7));
    expect(projectSchema.safeParse(played).success).toBe(true);
    const late = ["Keyframe must be within the item"];
    expect(messages(on({ ...row, startFrame: 7 }, [rect], keyframes(end + 8)))).toEqual(late);
    expect(messages(on(row, [rect], keyframes(end + 1)))).toEqual(late);
  });
});

describe("lottie layers", () => {
  const FX = id(4);
  const lottieLayer = {
    kind: "lottie",
    assetId: FX,
    box: { xPermille: 0, yPermille: 0, widthPermille: 500, heightPermille: 500 },
    startFrame: 5,
    speedPermille: 1_500,
    loop: true,
  };
  const withLottie = (assetId: string) =>
    mutate((p) => {
      p.assets.push({ id: FX, name: "sparkle", path: "sparkle.json", media: "lottie" });
      p.sequences[0].tracks[4].items[0].layers.push({ ...lottieLayer, assetId });
    });
  const at = ["sequences", 0, "tracks", 4, "items", 0, "layers", 2, "assetId"];

  test("a lottie asset and layer parse", () => {
    const parsed = projectSchema.parse(withLottie(FX));
    expect(parsed.assets.at(-1)!.media).toBe("lottie");
    expect(parsed.sequences[0]!.tracks[4]!.items[0]).toMatchObject({
      layers: [{}, {}, lottieLayer],
    });
  });

  test("a lottie layer needs an existing lottie asset", () => {
    expect(issues(withLottie(VIDEO_ASSET))).toEqual([
      { path: at, message: "A lottie item cannot use a video asset" },
    ]);
    expect(issues(withLottie(id(500)))).toEqual([{ path: at, message: "Asset does not exist" }]);
  });

  test("video and image items refuse a lottie asset", () => {
    const project = mutate((p) => {
      p.assets.push({ id: FX, name: "sparkle", path: "sparkle.json", media: "lottie" });
      p.sequences[0].tracks[0].items[1].assetId = FX;
    });
    expect(issues(project)).toEqual([
      {
        path: ["sequences", 0, "tracks", 0, "items", 1, "assetId"],
        message: "A image item cannot use a lottie asset",
      },
    ]);
  });
});

describe("image textures", () => {
  const withTexture = (assetId: string) =>
    mutate((p) => {
      const layers = p.sequences[0].tracks[4].items[0].layers;
      layers[0].texture = { kind: "image", assetId, scalePermille: 200 };
    });
  const at = ["sequences", 0, "tracks", 4, "items", 0, "layers", 0, "texture", "assetId"];

  test("an image texture needs an existing image asset", () => {
    expect(projectSchema.safeParse(withTexture(IMAGE_ASSET)).success).toBe(true);
    expect(issues(withTexture(VIDEO_ASSET))).toEqual([
      { path: at, message: "A texture item cannot use a video asset" },
    ]);
    expect(issues(withTexture(id(500)))).toEqual([{ path: at, message: "Asset does not exist" }]);
  });
});

describe("particle layers", () => {
  const particles = {
    kind: "particles",
    seed: 42,
    source: { type: "line", from: [0, 200], to: [0, 800] },
    ratePerSecond: 200,
    lifetimeMs: 1_500,
    speedPermille: 500,
    directionDeg: 0,
    spreadDeg: 25,
    driftPermille: 0,
    sizePermille: [5, 1],
    opacityPermille: [0, 1_000, 0],
    colors: ["#ff8a00", "accent"],
    shape: "streak",
  };
  const withParticles = (over: object) =>
    mutate((p) => p.sequences[0].tracks[4].items[0].layers.push({ ...particles, ...over }));

  test("a particles layer parses", () => {
    const parsed = projectSchema.parse(withParticles({}));
    expect(parsed.sequences[0]!.tracks[4]!.items[0]).toMatchObject({
      layers: [{}, {}, particles],
    });
  });

  test("too many live particles is refused with the fix named", () => {
    expect(issues(withParticles({ ratePerSecond: 2_000, lifetimeMs: 2_000 }))).toEqual([
      {
        path: ["sequences", 0, "tracks", 4, "items", 0, "layers", 2],
        message: "over 3000 live particles; lower ratePerSecond or lifetimeMs",
      },
    ]);
  });

  test("dots and leaves can be soft; a project without softness stays as written", () => {
    for (const over of [
      { shape: "dot", softnessPermille: 0 },
      { shape: "leaf", softnessPermille: 1_000 },
      { shape: "leaf" },
      { shape: "dot" },
    ]) {
      const [, , layer] = (projectSchema.parse(withParticles(over)) as Loose).sequences[0].tracks[4]
        .items[0].layers;
      expect(layer).toEqual({ ...particles, ...over });
    }
  });

  test.each(["streak", "shard", "lightning", "glass", "smoke"])(
    "softness on %s is refused",
    (shape) => {
      const area = {
        type: "area",
        box: { xPermille: 0, yPermille: 0, widthPermille: 9, heightPermille: 9 },
      };
      expect(issues(withParticles({ shape, source: area, softnessPermille: 0 }))).toEqual([
        {
          path: ["sequences", 0, "tracks", 4, "items", 0, "layers", 2, "softnessPermille"],
          message: "softnessPermille only works on dot and leaf; use one of those, or leave it out",
        },
      ]);
    },
  );
});

describe("a stream along a path", () => {
  const points = [
    [0, 500, 0],
    [500, 200, 1_000],
    [1_000, 500, 300],
  ];
  const grains = {
    kind: "particles",
    seed: 1,
    path: { points },
    ratePerSecond: 50,
    lifetimeMs: 2_000,
    sizePermille: [4, 40],
    opacityPermille: [0, 1_000, 0],
    colors: ["accent"],
    shape: "leaf",
  };
  const box = { xPermille: 0, yPermille: 0, widthPermille: 9, heightPermille: 9 };
  const source = { type: "area", box };
  const flying = { source, speedPermille: 9, directionDeg: 0, spreadDeg: 0 };
  // The same without a path; undefined counts as left out.
  const free = { path: undefined, ...flying };
  const with_ = (layer: Loose) =>
    mutate((p) => {
      p.sequences[0].tracks[4].items[0].layers = [layer];
    });
  const at = ["sequences", 0, "tracks", 4, "items", 0, "layers", 0];

  test("the new fields are kept as written", () => {
    for (const over of [
      {},
      { shape: "dot", softnessPermille: 400, spreadPermille: 0, emitMs: 900 },
      { path: { points, closed: true }, spreadPermille: 80, show: "near" },
      { path: { points: [...points, points[0]], closed: true }, show: "far" },
      { ...free, emitMs: 900 },
      { ...free, shape: "smoke", emitMs: 900 },
    ]) {
      const layer = { ...grains, ...over };
      const made = projectSchema.parse(with_(layer)) as Loose;
      expect(made.sequences[0].tracks[4].items[0].layers).toEqual([layer]);
    }
  });

  test("births that stop early allow a higher rate", () => {
    const many = { ...grains, ratePerSecond: 2_000, lifetimeMs: 9_000 };
    expect(issues(with_(many)).map((i) => i.message)).toEqual([
      "over 3000 live particles; lower ratePerSecond or lifetimeMs",
    ]);
    expect(projectSchema.safeParse(with_({ ...many, emitMs: 1_500 })).success).toBe(true);
  });

  const pace = "lifetimeMs sets how long a grain takes along it";
  const way = "the path's points say where grains go";
  test.each([
    ["source", source, "grains are born on the path itself"],
    ["speedPermille", 9, pace],
    ["speedSpreadPermille", 9, `${pace}, and lifetimeSpreadPermille varies it`],
    ["directionDeg", 0, way],
    ["spreadDeg", 0, "spreadPermille sets how wide the stream is"],
    ["gravityPermille", 0, way],
    ["driftPermille", 0, way],
  ])("%s beside a path is refused", (field, value, why) => {
    const message = `${field} does nothing beside a path: ${why}; leave out ${field}`;
    expect(issues(with_({ ...grains, [field as string]: value }))).toEqual([
      { path: [...at, field as string], message },
    ]);
  });

  const other = "only dot and leaf follow a path; use one of those, or leave out path";
  const only = (field: string) =>
    `${field} only works with a path; add path, or leave out ${field}`;
  test.each<[string, Loose, (string | number)[], string]>([
    ["another shape", { shape: "shard" }, ["shape"], other],
    ["glass", { shape: "glass" }, ["shape"], other],
    [
      "a size of 0",
      { sizePermille: [4, 0] },
      ["sizePermille", 1],
      "beside a path sizes go [far, near] and grow by multiplying, so neither can be 0; use 1 or more",
    ],
    [
      "a path that stays put",
      { path: { points: [points[0], [0, 500, 900]] } },
      ["path"],
      "the path has no length; give it points at different places",
    ],
    [
      "a closed path of two places",
      { path: { points: [points[0], points[1], points[0]], closed: true } },
      ["path"],
      "a closed path needs at least 3 points at different places; add one or leave out closed",
    ],
    ["a width alone", { ...free, spreadPermille: 9 }, ["spreadPermille"], only("spreadPermille")],
    ["show alone", { ...free, show: "far" }, ["show"], only("show")],
    [
      "neither a path nor a source",
      { path: undefined, speedPermille: 9 },
      ["source"],
      "a stream needs source, directionDeg, spreadDeg, or a path to follow",
    ],
    [
      "glass that stops",
      { ...free, shape: "glass", emitMs: 9 },
      ["emitMs"],
      "glass shards all start at once; leave out emitMs",
    ],
  ])("%s is refused with the fix named", (_name, over, path, message) => {
    expect(issues(with_({ ...grains, ...over }))).toEqual([{ path: [...at, ...path], message }]);
  });

  test("emitMs on a form says it is for streams", () => {
    const to = { kind: "rect", box, color: "accent" };
    const form = { kind: "particles", shape: "form", seed: 1, from: { kind: "area", box }, to };
    expect(projectSchema.safeParse(with_(form)).success).toBe(true);
    const message =
      'emitMs works on streams only, not on a form; leave it out, or use shape "dot" or "leaf"';
    for (const over of [{}, { path: { points } }])
      expect(issues(with_({ ...form, ...over, emitMs: 9 }))).toEqual([{ path: at, message }]);
  });
});

describe("particles that form a layer", () => {
  const box = { xPermille: 0, yPermille: 0, widthPermille: 900, heightPermille: 100 };
  const word = { kind: "text", box, text: "Go", color: "#ffffff", fontSizePermille: 50 };
  const area = { kind: "area", box };
  const line = { kind: "line", from: [0, 0], to: [1_000, 1_000] };
  const drop = {
    kind: "shape",
    geometry: { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 },
    stroke: "#ffffff",
    strokeWidthPermille: 5,
  };
  const form = { kind: "particles", shape: "form", seed: 1, from: area, to: word };
  const path = {
    points: [
      [0, 100, 300],
      [1_000, 600, 900],
    ],
  };
  const only = (field: string) =>
    `${field} only works with a path; add path, or leave out ${field}`;
  const at = ["sequences", 0, "tracks", 4, "items", 0];
  const with_ = (over: Loose, value = 0) =>
    mutate((p) => {
      const item = p.sequences[0].tracks[4].items[0];
      item.layers = [{ ...form, ...over }];
      item.keyframes = [{ property: "formPermille", frame: 0, value }];
    });

  test("every kind of end is kept as written, and the flight can be keyed", () => {
    for (const over of [
      {},
      {
        from: line,
        to: { ...drop, strokeFixed: true },
        count: 3_000,
        swirlPermille: 0,
        softnessPermille: 600,
        colors: ["accent", "each"],
      },
      { from: word, to: area, glow: { strengthPermille: 1_000, reachPermille: 40 } },
      { path },
      { path: { points: [...path.points, [0, 900, 0]], closed: true }, show: "near" },
      { path, spreadPermille: 0, sizePermille: [3, 40], show: "far", lingerPermille: 500 },
      { path, to: area, from: word, lingerPermille: 0 },
    ]) {
      const project = with_(over) as Loose;
      if (over.colors)
        project.sequences[0].tracks[4].items[0].repeat = {
          count: 2,
          step: [0, 100],
          colors: ["#ffffff"],
        };
      expect(projectSchema.parse(project)).toEqual(project);
    }
  });

  test.each<[string, Loose, (string | number)[], string]>([
    ["too many", { count: 3_001 }, ["count"], "over 3000 particles; lower count"],
    ["two loose ends", { to: line }, ["to"], "form needs a text, shape or rect as from or to"],
    [
      "glow inside",
      { to: { ...word, glow: { strengthPermille: 1_000, reachPermille: 40 } } },
      ["to", "glow"],
      "glow does nothing in a form's to; put glow on the particles layer",
    ],
    [
      "moving letters inside",
      { to: { ...word, letters: { move: "rise" } } },
      ["to", "letters"],
      "letters does nothing in a form's to; leave out letters",
    ],
    [
      "a count inside",
      { from: { ...word, text: "{count}", count: { from: 0, to: 9 } } },
      ["from", "count"],
      "count does nothing in a form's from; write the final number in text and leave out count",
    ],
    [
      "a morph inside",
      { to: { ...drop, morphTo: { ...drop.geometry, rx: 50 } } },
      ["to", "morphTo"],
      "morphTo does nothing in a form's to; use the shape it ends as and leave out morphTo",
    ],
    [
      "a copy's text inside",
      { to: { ...word, text: "{each}" } },
      ["to", "text"],
      "{each} does nothing in a form's to; write the text out",
    ],
    [
      "swirl beside a path",
      { path, swirlPermille: 0 },
      ["swirlPermille"],
      "swirlPermille does nothing beside a path: the path's points say where grains go; leave out swirlPermille",
    ],
    ["a width alone", { spreadPermille: 9 }, ["spreadPermille"], only("spreadPermille")],
    ["sizes alone", { sizePermille: [4, 9] }, ["sizePermille"], only("sizePermille")],
    ["show alone", { show: "far" }, ["show"], only("show")],
    ["lingering alone", { lingerPermille: 0 }, ["lingerPermille"], only("lingerPermille")],
    [
      "a size of 0",
      { path, sizePermille: [0, 9] },
      ["sizePermille", 0],
      "beside a path sizes go [far, near] and grow by multiplying, so neither can be 0; use 1 or more",
    ],
    [
      "a path that stays put",
      { path: { points: [path.points[0], path.points[0]] } },
      ["path"],
      "the path has no length; give it points at different places",
    ],
    [
      "nothing to cling to",
      { path, from: word, to: line, lingerPermille: 1 },
      ["lingerPermille"],
      "lingerPermille needs a real layer for its grains to cling to; make to a text, shape or rect, or leave out lingerPermille",
    ],
  ])("%s is refused with the fix named", (_name, over, path, message) => {
    expect(issues(with_(over))).toEqual([{ path: [...at, "layers", 0, ...path], message }]);
  });

  test("a logo that is not an image asset is an error where it stands", () => {
    const texture = { kind: "image", assetId: id(500), fit: "cover" };
    const found = issues(with_({ to: { kind: "rect", box, color: "#ffffff", texture } }));
    expect(found).toEqual([
      { path: [...at, "layers", 0, "to", "texture", "assetId"], message: "Asset does not exist" },
    ]);
  });

  test("formPermille without a form is an error, except at rest", () => {
    const bare = (value: number) => {
      const project = with_({}, value) as Loose;
      project.sequences[0].tracks[4].items[0].layers = [word];
      return project;
    };
    expect(issues(bare(0)).map((i) => i.message)).toEqual([
      'formPermille needs a particles layer with shape "form"',
    ]);
    expect(issues(bare(1_000))).toHaveLength(1);
  });
});

describe("follow", () => {
  const GRAPHIC = id(36);
  const items = (p: Loose, track: number) => p.sequences[0].tracks[track].items;
  // A second graphics item following `itemId`, beside the fixture's one.
  const following = (itemId: string, change: (p: Loose) => void = () => {}) =>
    mutate((p) => {
      items(p, 4).push({ ...items(p, 4)[0], id: id(37), follow: { itemId } });
      change(p);
    });

  test.each([
    ["a graphics item", GRAPHIC],
    ["a video", id(30)],
    ["an image", id(31)],
  ])("an item can follow %s", (_, itemId) => {
    const project = following(itemId);
    expect(projectSchema.parse(project)).toEqual(project as Project);
  });

  test("upright takes true or false, and nothing else is allowed", () => {
    const upright = (value: unknown) =>
      projectSchema.safeParse(following(GRAPHIC, (p) => (items(p, 4)[1].follow.upright = value)))
        .success;
    expect([upright(true), upright(false), upright(1)]).toEqual([true, true, false]);
    expect(
      projectSchema.safeParse(following(GRAPHIC, (p) => (items(p, 4)[1].follow.extra = 1))).success,
    ).toBe(false);
  });

  test("only graphics items can follow", () => {
    const project = mutate((p) => (items(p, 0)[0].follow = { itemId: GRAPHIC }));
    expect(projectSchema.safeParse(project).success).toBe(false);
  });

  const at = ["sequences", 0, "tracks", 4, "items", 1, "follow"];
  test("a missing leader, or one in another sequence, is named with the fix", () => {
    const elsewhere = following(id(41), (p) => p.sequences.push(nestedSequence(SEQ)));
    for (const [project, leader] of [
      [following(id(77)), id(77)],
      [elsewhere, id(41)],
    ] as const)
      expect(issues(project)).toEqual([
        {
          path: [...at, "itemId"],
          message: `Item ${id(37)} follows ${leader}, which is not in this sequence. Clear its follow or follow another item`,
        },
      ]);
  });

  test.each([
    ["caption", id(35)],
    ["audio", id(32)],
    ["midi", id(33)],
  ])("a %s item can't lead", (kind, itemId) => {
    expect(issues(following(itemId))).toEqual([
      {
        path: [...at, "itemId"],
        message: `Item ${id(37)} can't follow ${itemId} (${kind}). Follow a video, image or graphics item`,
      },
    ]);
  });

  test("following itself or in a circle is refused", () => {
    const circle = (itemId: string) =>
      `Item ${itemId} follows in a circle. Clear follow on one item in the circle`;
    expect(issues(following(id(37)))).toEqual([{ path: at, message: circle(id(37)) }]);
    const pair = following(GRAPHIC, (p) => (items(p, 4)[0].follow = { itemId: id(37) }));
    expect(issues(pair).map((i) => i.message)).toEqual([circle(GRAPHIC)]);
    // The first item only leads into the circle, so clearing its follow would not help.
    const tail = following(id(38), (p) => {
      items(p, 4)[0].follow = { itemId: id(37) };
      items(p, 4).push({ ...items(p, 4)[1], id: id(38), follow: { itemId: id(37) } });
    });
    expect(issues(tail)).toEqual([{ path: at, message: circle(id(37)) }]);
  });
});

describe("moving letters", () => {
  const with_ = (letters: Loose, layer: Loose = {}, transform: Loose = {}, value?: number) =>
    mutate((p) => {
      const track = p.sequences[0].tracks.find((t: Loose) => t.kind === "graphics");
      const item = track.items[0];
      const box = { xPermille: 0, yPermille: 0, widthPermille: 900, heightPermille: 100 };
      item.layers = [
        {
          kind: "text",
          box,
          text: "more office",
          color: "#ffffff",
          fontSizePermille: 50,
          ...layer,
        },
      ];
      if (letters) item.layers[0].letters = letters;
      if (value !== undefined) item.keyframes = [{ property: "lettersPermille", frame: 0, value }];
      item.transform = { ...item.transform, ...transform };
    });
  const messages = (input: unknown) => issues(input).map((i) => i.message);

  test("every move is kept as written, and its progress can be keyed", () => {
    for (const letters of [
      { move: "rise", by: "word", stagger: 200, amount: 500, easing: "bouncy" },
      { move: "wave", amount: 4_000 },
      { move: "scatter", seed: 7 },
      { move: "stretch", letter: "mo" },
    ]) {
      const project = with_(letters, {}, {}, 0);
      expect(projectSchema.parse(project)).toEqual(project as Loose);
    }
  });

  test.each<[string, Loose, Loose, string]>([
    ["with a count", { move: "rise" }, { text: "{count}", count: { from: 0, to: 9 } }, "own layer"],
    ["a seed on a rise", { move: "rise", seed: 1 }, {}, "leave out seed"],
    ["an easing on a wave", { move: "wave", easing: "linear" }, {}, "leave out easing"],
    ["a letter on a scatter", { move: "scatter", letter: "o" }, {}, "leave out letter"],
    ["by on a stretch", { move: "stretch", letter: "o", by: "word" }, {}, "leave out by"],
    ["a stretch without a letter", { move: "stretch" }, {}, "stretch needs letter"],
    [
      "a letter not in the text",
      { move: "stretch", letter: "z" },
      {},
      "is not in the layer's text",
    ],
    ["a letter inside a pair", { move: "stretch", letter: "of" }, {}, "joined to its neighbour"],
    ["an unknown easing", { move: "rise", easing: "wobbly" }, {}, "Unknown easing"],
    ["an amount past the limit", { move: "rise", amount: 4_001 }, {}, "<=4000"],
  ])("%s", (_name, letters, layer, message) => {
    const found = messages(with_(letters, layer));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(message);
  });

  test("a letter of repeated text is only looked for when drawn", () => {
    const project = with_({ move: "stretch", letter: "z" }, { text: "{each}" }) as Loose;
    const { items } = project.sequences[0].tracks.find((t: Loose) => t.kind === "graphics");
    items[0].repeat = { count: 2, step: [0, 100], texts: ["zoo", "far"] };
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  test("lettersPermille without letters is an error, except at rest", () => {
    const needs = "lettersPermille needs a text layer with letters";
    expect(messages(with_(undefined, {}, {}, 500))).toEqual([needs]);
    expect(messages(with_(undefined, {}, { lettersPermille: 0 }))).toEqual([needs]);
    expect(projectSchema.safeParse(with_(undefined, {}, { lettersPermille: 1_000 })).success).toBe(
      true,
    );
  });
});

describe("text along a path", () => {
  const circle = { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 };
  const box = { xPermille: 0, yPermille: 0, widthPermille: 900, heightPermille: 100 };
  const with_ = (layer: Loose = {}, item: Loose = {}, transform: Loose = {}) =>
    mutate((p) => {
      const one = p.sequences[0].tracks.find((t: Loose) => t.kind === "graphics").items[0];
      const text = { kind: "text", text: "Wimmi", color: "#ffffff", fontSizePermille: 50 };
      one.layers = [{ ...text, onPath: { along: circle }, ...layer }];
      Object.assign(one, item);
      one.transform = { ...one.transform, ...transform };
    });
  const messages = (input: unknown) => issues(input).map((i) => i.message);

  test("every setting is kept as written, and the travel can be keyed", () => {
    const onPath = { along: circle, reverse: true, side: "under", startPermille: 500 };
    const keyframes = [{ property: "textPathPermille", frame: 0, value: -2_000 }];
    const points = [
      [100, 500],
      [500, 300],
      [900, 500],
    ];
    const wave = { along: { type: "line", points }, smooth: true, gapPermille: -4.5 };
    for (const project of [with_({ onPath }, { keyframes }), with_({ onPath: wave })])
      expect(projectSchema.parse(project)).toEqual(project as Loose);
  });

  test.each<[string, Loose, string]>([
    ["a box too", { box }, "exactly one of box and onPath"],
    ["neither", { onPath: undefined }, "exactly one of box and onPath"],
    ["a count", { text: "{count}", count: { from: 0, to: 9 } }, "put the number in its own layer"],
    ["two lines", { text: "a\nb" }, "give each line its own layer"],
    ["Arabic", { text: "سلام" }, "use a straight text layer"],
    ["mixed directions", { text: "abc שלום" }, "split them"],
    ["an Arabic suffix", { suffix: { text: "كم", sizePermille: 500 } }, "use a straight"],
    ["an unknown side", { onPath: { along: circle, side: "over" } }, "under"],
    [
      "no length",
      { onPath: { along: { type: "arc", centre: [1, 1], radius: 9, startDeg: 5, endDeg: 5 } } },
      "The path has no length",
    ],
  ])("%s is refused", (_name, layer, message) => {
    const found = messages(with_(layer));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(message);
  });

  test("the words of a repeat are checked once filled in", () => {
    const repeat = (texts: string[]) => ({ repeat: { count: 2, step: [0, 100], texts } });
    const [plain, hebrew] = [{ text: "{each}" }, { text: "{each} עולם" }];
    for (const fine of [with_(plain, repeat(["one", "שלום"])), with_(hebrew, repeat(["שלום"]))])
      expect(projectSchema.safeParse(fine).success).toBe(true);
    const found = issues(with_(plain, repeat(["one", "سلام"])));
    expect(found).toMatchObject([{ message: expect.stringContaining("straight text layer") }]);
    expect(found[0]!.path.slice(-3)).toEqual(["repeat", "texts", 1]);
    expect(messages(with_(hebrew, repeat(["two"])))[0]).toContain("split them");
  });

  test("textPathPermille without onPath is an error, except at rest", () => {
    const straight = { onPath: undefined, box };
    const needs = ["textPathPermille needs a text layer with onPath"];
    expect(messages(with_(straight, {}, { textPathPermille: 5 }))).toEqual(needs);
    const rest = with_(straight, {}, { textPathPermille: 0 });
    expect(projectSchema.safeParse(rest).success).toBe(true);
  });
});
