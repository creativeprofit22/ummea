import { describe, expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import type { FormLayer } from "./form-ends";
import type { MediaInfo } from "./media";
import { collectItems } from "./render-collect";
import { bandLabel, type FrameRange } from "./render-walk";
import type { Project, Sequence, TimelineItem, Track } from "./timeline";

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
const CLIP = id(1);
const LOGO = id(2);
const PAPER = id(3);
const FX = id(4);

const video: MediaInfo = {
  durationUs: 10_000_000,
  video: { width: 1920, height: 1080, rate: { numerator: 30, denominator: 1 } },
  audio: [],
};
const alpha: MediaInfo = {
  ...video,
  video: { ...video.video!, alphaDecoder: "libvpx-vp9" },
};
const media = new Map<string, MediaInfo>([
  [CLIP, video],
  [LOGO, { ...video, durationUs: null }],
]);

const clip = (n: number, a: number, b: number): TimelineItem => ({
  id: id(n),
  kind: "video",
  range: range(a, b),
  source: { kind: "asset", assetId: CLIP },
  sourceIn: t(15),
  transform,
  gainMilliDecibels: 0,
});
const box = { xPermille: 0, yPermille: 0, widthPermille: 500, heightPermille: 100 };
type Graphics = Extract<TimelineItem, { kind: "graphics" }>;
const graphic = (n: number, a = 0, b = 30, layers?: Graphics["layers"]): Graphics => ({
  id: id(n),
  kind: "graphics",
  range: range(a, b),
  transform,
  layers: layers ?? [{ kind: "rect", box, color: "#ff0000" }],
});
const textured = (assetId: string): Graphics["layers"] => [
  {
    kind: "rect",
    box,
    color: "#000000",
    texture: { kind: "image", assetId, scalePermille: 100 },
  },
];
const videoTrack = (n: number, items: TimelineItem[]): Track => ({
  id: id(n),
  kind: "video",
  items,
});
const graphicsTrack = (n: number, items: TimelineItem[]): Track => ({
  id: id(n),
  kind: "graphics",
  items,
});

const collect = (
  tracks: Track[],
  frames: FrameRange | null = null,
  info: ReadonlyMap<string, MediaInfo> = media,
) => {
  const sequence: Sequence = {
    id: id(10),
    name: "S",
    rate: { numerator: 30, denominator: 1 },
    width: 1080,
    height: 1920,
    audioSampleRate: 48_000,
    tracks,
  };
  const project: Project = {
    id: id(99),
    name: "P",
    assets: [
      { id: CLIP, name: "clip", path: "C:/m/clip.mp4", media: "video" },
      { id: LOGO, name: "logo", path: "C:/m/logo.png", media: "image" },
      { id: PAPER, name: "paper", path: "C:/m/paper.png", media: "image" },
      { id: FX, name: "fx", path: "C:/m/fx.json", media: "lottie" },
    ],
    sequences: [sequence],
    activeSequenceId: sequence.id,
  };
  const ctx = {
    W: 540,
    H: 960,
    rateText: "30/1",
    quality: "draft" as const,
    us: (f: number) => Math.round((f * 1_000_000) / 30),
    dur: "3.000000",
    lut: null,
    palette: DEFAULT_STYLE_PRESET.colour.palette,
  };
  return collectItems(sequence, project, info, ctx, new Map(), frames);
};
const bandIds = (out: ReturnType<typeof collect>) => out.bands.map((b) => b.items.map((i) => i.id));

describe("graphics bands", () => {
  test("tracks with no footage between them share a band; footage starts a new one", () => {
    const out = collect([
      graphicsTrack(20, [graphic(40)]),
      graphicsTrack(21, [graphic(41)]),
      videoTrack(22, [clip(30, 0, 30)]),
      graphicsTrack(23, [graphic(42)]),
    ]);
    expect(bandIds(out)).toEqual([[id(40), id(41)], [id(42)]]);
    expect(out.bands.map((b) => [b.at, b.below])).toEqual([
      [1, "base"],
      [out.chains.length, "c0"],
    ]);
    expect(out.last).toBe(bandLabel(1));
  });

  test("hidden graphics tracks add no band and collect no files", () => {
    const hidden: Track = {
      ...graphicsTrack(20, [graphic(40, 0, 30, textured(PAPER))]),
      hidden: true,
    } as Track;
    const out = collect([hidden]);
    expect(out.bands).toEqual([]);
    expect(out.textures).toEqual({});
    expect(out.last).toBe("base");
  });
});

describe("files graphics draw", () => {
  test("lottie files and image textures are listed by asset id", () => {
    const layers: Graphics["layers"] = [{ kind: "lottie", box, assetId: FX }, ...textured(PAPER)];
    const out = collect([graphicsTrack(20, [graphic(40, 0, 30, layers)])]);
    expect(out.lottie).toEqual({ [FX]: "C:/m/fx.json" });
    expect(out.textures).toEqual({ [PAPER]: "C:/m/paper.png" });
  });

  test("so are the logos particles fly between", () => {
    const [from] = textured(PAPER) as [FormLayer["from"]];
    const [to] = textured(LOGO) as [FormLayer["to"]];
    const layers: Graphics["layers"] = [{ kind: "particles", shape: "form", seed: 1, from, to }];
    const out = collect([graphicsTrack(20, [graphic(40, 0, 30, layers)])]);
    expect(out.textures).toEqual({ [PAPER]: "C:/m/paper.png", [LOGO]: "C:/m/logo.png" });
  });

  test("a texture that is not an image asset is missing media", () => {
    for (const assetId of [CLIP, id(500)])
      expect(() => collect([graphicsTrack(20, [graphic(40, 0, 30, textured(assetId))])])).toThrow(
        `no texture image asset ${assetId}`,
      );
  });
});

describe("alpha video", () => {
  const withAlpha = new Map(media).set(CLIP, alpha);
  const decoders = (out: ReturnType<typeof collect>) =>
    out.inputs.map((i) => i[i.indexOf("-c:v") + 1]);

  test("a clip's alpha decoder goes on its input", () => {
    const out = collect([videoTrack(20, [clip(30, 0, 30)])], null, withAlpha);
    expect(decoders(out)).toEqual(["libvpx-vp9"]);
  });

  test("every clip in a transition chain keeps its decoder, and the chain is drawn once", () => {
    const track: Track = {
      id: id(20),
      kind: "video",
      items: [clip(30, 0, 30), clip(31, 30, 60)],
      transitions: [
        { id: id(60), fromItemId: id(30), toItemId: id(31), kind: "fade", durationFrames: 10 },
      ],
    };
    const out = collect([track], null, withAlpha);
    expect(decoders(out)).toEqual(["libvpx-vp9", "libvpx-vp9"]);
  });
});

describe("untagged HD video", () => {
  const LOGO_CLIP = { ...clip(31, 30, 60), source: { kind: "asset", assetId: LOGO } };
  const untagged = new Map(media).set(CLIP, {
    ...video,
    video: { ...video.video!, assumeBt709: true },
  });
  const named = (out: ReturnType<typeof collect>) =>
    out.chains.filter((c) => /^\[\d+:v:0\]/.test(c)).map((c) => c.includes("colorspace=bt709"));

  test("only the untagged clip's chain names BT.709, alone or in a transition", () => {
    const items = [clip(30, 0, 30), LOGO_CLIP as TimelineItem];
    const info = untagged.set(LOGO, video);
    expect(named(collect([videoTrack(20, items)], null, info))).toEqual([true, false]);
    const joined: Track = {
      id: id(20),
      kind: "video",
      items,
      transitions: [
        { id: id(60), fromItemId: id(30), toItemId: id(31), kind: "fade", durationFrames: 10 },
      ],
    };
    expect(named(collect([joined], null, info))).toEqual([true, false]);
  });
});

describe("frame range", () => {
  const chain = (): Track => ({
    id: id(20),
    kind: "video",
    items: [clip(30, 0, 30), clip(31, 30, 60)],
    transitions: [
      { id: id(60), fromItemId: id(30), toItemId: id(31), kind: "fade", durationFrames: 10 },
    ],
  });

  test("items that only touch the range's edges are left out", () => {
    const out = collect(
      [
        videoTrack(20, [clip(30, 0, 30), clip(31, 30, 60), clip(32, 60, 90)]),
        graphicsTrack(21, [graphic(40, 0, 30), graphic(41, 59, 90), graphic(42, 60, 90)]),
      ],
      { inFrame: 30, outFrame: 60 },
    );
    expect(out.inputs).toHaveLength(1);
    expect(bandIds(out)).toEqual([[id(41)]]);
  });

  test("a transition chain is drawn whole if any of it is in range, else not at all", () => {
    expect(collect([chain()], { inFrame: 45, outFrame: 50 }).inputs).toHaveLength(2);
    const outside = collect([chain()], { inFrame: 60, outFrame: 70 });
    expect(outside.inputs).toEqual([]);
    expect(outside.last).toBe("base");
  });

  test("a chain outside the range still fails when a clip lacks handle", () => {
    const short = new Map(media).set(CLIP, { ...video, durationUs: 1_500_000 });
    expect(() => collect([chain()], { inFrame: 60, outFrame: 70 }, short)).toThrow(
      "frames of source after",
    );
  });
});

describe("leaders", () => {
  const follower = (itemId: string, a = 0, b = 30): Graphics => ({
    ...graphic(41, a, b),
    follow: { itemId },
  });
  const drawnFollower = (tracks: Track[], frames: FrameRange | null = null) => {
    const found = collect(tracks, frames)
      .bands.flatMap((b) => b.items)
      .find((i) => i.id === id(41));
    if (found?.kind !== "graphics") throw new Error("the follower was not drawn");
    return found;
  };
  const keyframes = [{ property: "positionXPermille" as const, frame: 0, value: 300 }];

  test("a hidden leader still leads, without being drawn", () => {
    const hidden = {
      ...graphicsTrack(20, [{ ...graphic(40), keyframes }]),
      hidden: true,
    } as Track;
    const tracks = [hidden, graphicsTrack(21, [follower(id(40))])];
    expect(drawnFollower(tracks).leader).toMatchObject({ keyframes });
    expect(bandIds(collect(tracks))).toEqual([[id(41)]]);
  });

  test("a leader in another band, or outside the rendered range, still leads", () => {
    const tracks = [
      graphicsTrack(20, [{ ...graphic(40, 0, 30), keyframes }]),
      videoTrack(22, [clip(30, 0, 90)]),
      graphicsTrack(21, [follower(id(40), 0, 90)]),
    ];
    expect(drawnFollower(tracks).leader).toMatchObject({ keyframes });
    const late = { inFrame: 60, outFrame: 90 };
    expect(drawnFollower(tracks, late).leader).toMatchObject({ keyframes, range: range(0, 30) });
    expect(bandIds(collect(tracks, late))).toEqual([[id(41)]]);
  });

  test("a video leads, and so does a leader's own leader", () => {
    const middle: Graphics = { ...graphic(40), follow: { itemId: id(30), upright: true } };
    const tracks = [
      videoTrack(22, [{ ...clip(30, 0, 30), keyframes } as TimelineItem]),
      graphicsTrack(21, [middle, follower(id(40))]),
    ];
    expect(drawnFollower(tracks).leader).toMatchObject({
      follow: { itemId: id(30), upright: true },
      leader: { keyframes },
    });
  });
});
