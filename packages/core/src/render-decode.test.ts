import { describe, expect, test } from "bun:test";
import { parseProbe } from "./media";
import { cardBytes, cardDecoder, halvings, type DecodeMode } from "./render-decode";
import { compileRenderPlan, type DeliveryFrame } from "./render-plan";
import type { Project, TimelineItem, Track } from "./timeline";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};
const UHD = {
  codec_type: "video",
  codec_name: "h264",
  width: 3840,
  height: 2160,
  pix_fmt: "yuv420p",
  color_space: "bt709",
  avg_frame_rate: "30/1",
};
const HD = { ...UHD, width: 1920, height: 1080 };
type Item = Extract<TimelineItem, { kind: "video" }>;
const clip = (n = 0, extra: Partial<Item> = {}): Item => ({
  id: id(30 + n),
  kind: "video",
  range: { in: t(n * 30), out: t((n + 1) * 30) },
  source: { kind: "asset", assetId: id(1) },
  sourceIn: t(30),
  transform,
  gainMilliDecibels: 0,
  ...extra,
});

type Options = {
  items?: Item[];
  decode?: DecodeMode;
  frame?: DeliveryFrame;
  transitions?: Extract<Track, { kind: "video" }>["transitions"];
};
// A draft (960x540) of a 1920x1080 sequence whose clips all read `stream`.
function plan(stream: object, { items = [clip()], decode = "card", ...o }: Options = {}) {
  const track = { id: id(20), kind: "video" as const, items, transitions: o.transitions };
  const project = {
    id: id(99),
    name: "P",
    assets: [{ id: id(1), name: "clip", path: "C:/m/clip.mp4", media: "video" }],
    sequences: [
      {
        id: id(10),
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width: 1920,
        height: 1080,
        audioSampleRate: 48_000,
        tracks: [track],
      },
    ],
    activeSequenceId: id(10),
  } as Project;
  return compileRenderPlan({
    project,
    sequenceId: id(10),
    media: new Map([[id(1), parseProbe({ format: { duration: "60" }, streams: [stream] })]]),
    quality: "draft",
    encoder: "libx264",
    outPath: "C:/m/out.mp4",
    decode,
    ...(o.frame ? { frame: o.frame } : {}),
  });
}

const ON_CARD = ["-hwaccel", "cuda", "-threads", "1", "-hwaccel_output_format", "cuda"];
const HALVE_4K =
  "scale_cuda=1920:1080:interp_algo=bilinear,scale_cuda=960:540:interp_algo=bilinear,hwdownload,format=nv12,format=yuv420p,";
const HALVE_HD = "scale_cuda=960:540:interp_algo=bilinear,hwdownload,format=nv12,format=yuv420p,";
const both = (stream: object, o: Options = {}) => ({
  soft: plan(stream, { ...o, decode: "software" }),
  card: plan(stream, { ...o, decode: "card" }),
  all: plan(stream, { ...o, decode: "card-all" }),
});
// The card's graph is software's with `unpack` put before each clip's first scale or crop.
const unpacked = (filter: string, unpack: string) =>
  filter.replace(/(\[\d+:v:0\]setpts=PTS-STARTPTS,(?:fps=[^,]+,select='[^']+',)?)/g, `$1${unpack}`);

describe("clips read on the card", () => {
  test("a 4K clip in a draft is halved twice, then fitted as in software, keeping its trim", () => {
    const { soft, card } = both(UHD);
    expect(card.inputs).toEqual([[...ON_CARD, ...soft.inputs[0]!]]);
    expect(card.inputs[0]!.slice(6)).toEqual(
      ["-ss", "1.000000", "-t", "1.000000"].concat(["-i", "C:/m/clip.mp4"]),
    );
    expect(card.videoFilter).toBe(unpacked(soft.videoFilter, HALVE_4K));
    expect(card.cardInputs).toEqual([{ index: 0, path: "C:/m/clip.mp4" }]);
    expect(soft.cardInputs).toEqual([]);
  });

  test("software is what a plan without a mode gets", () => {
    const soft = plan(UHD, { decode: "software" });
    expect(soft.inputs.flat()).not.toContain("-hwaccel");
    expect(soft.videoFilter).not.toContain("cuda");
  });

  test("a clip shown at its own size is copied back whole, only when every clip is asked for", () => {
    const frame: DeliveryFrame = { aspect: "1:1", fit: "pad" };
    const small = { ...HD, width: 960, height: 540 };
    const { soft, card, all } = both(small, { frame });
    expect(card.inputs).toEqual(soft.inputs);
    expect(all.inputs).toEqual([["-hwaccel", "cuda", "-threads", "1", ...soft.inputs[0]!]]);
    expect(all.videoFilter).toBe(unpacked(soft.videoFilter, "format=yuv420p,"));
  });

  test("untagged HD is still named BT.709 before the first software scale", () => {
    const { card } = both({ ...HD, color_space: undefined });
    expect(card.videoFilter).toContain(
      `[0:v:0]setpts=PTS-STARTPTS,${HALVE_HD}setparams=colorspace=bt709,scale=960:540:`,
    );
  });

  test("10-bit HEVC is copied back as 10-bit", () => {
    const { card } = both({ ...HD, codec_name: "hevc", pix_fmt: "yuv420p10le" });
    expect(card.videoFilter).toContain("hwdownload,format=p010le,format=yuv420p10le,scale=");
  });

  test("a clip at another frame rate is read on the card and conformed after", () => {
    const { soft, card } = both({ ...HD, avg_frame_rate: "24000/1001" });
    expect(card.videoFilter).toBe(unpacked(soft.videoFilter, HALVE_HD));
  });

  test("crop to fill keeps enough pixels to cover the frame", () => {
    const frame: DeliveryFrame = { aspect: "9:16", fit: "crop" };
    // 960 tall in a draft: 2160 halves once, 1080 not at all.
    const { soft, card } = both(UHD, { frame });
    const once = "scale_cuda=1920:1080:interp_algo=bilinear,hwdownload,format=nv12,format=yuv420p,";
    expect(card.videoFilter).toBe(unpacked(soft.videoFilter, once));
    expect(both(HD, { frame }).card.cardInputs).toEqual([]);
  });

  test("every read of a keyed clip is on the card", () => {
    const keyframes = [
      { property: "scaleXPermille", frame: 0, value: 1_000 },
      { property: "scaleXPermille", frame: 10, value: 1_000 },
      { property: "scaleXPermille", frame: 20, value: 1_200 },
    ] as Item["keyframes"];
    const { soft, card } = both(UHD, { items: [clip(0, { keyframes })] });
    expect(card.inputs.length).toBeGreaterThan(1);
    expect(card.cardInputs.map((i) => i.index)).toEqual(card.inputs.map((_, i) => i));
    expect(card.videoFilter).toBe(unpacked(soft.videoFilter, HALVE_4K));
  });

  test("both sides of a transition are read on the card", () => {
    const transitions = [
      { id: id(50), fromItemId: id(30), toItemId: id(31), kind: "dissolve", durationFrames: 10 },
    ] as Options["transitions"];
    const { soft, card } = both(UHD, { items: [clip(0), clip(1)], transitions });
    expect(card.cardInputs).toHaveLength(2);
    expect(card.videoFilter).toBe(unpacked(soft.videoFilter, HALVE_4K));
  });
});

test("alpha WebM, rotated and unsupported clips stay in software", () => {
  for (const refused of [
    { ...UHD, codec_name: "vp9", tags: { alpha_mode: "1" } },
    { ...UHD, side_data_list: [{ rotation: 90 }] },
    { ...UHD, codec_name: "prores", pix_fmt: "yuv422p10le" },
    { ...UHD, pix_fmt: "yuv420p10le" },
  ]) {
    const { soft, card, all } = both(refused);
    for (const p of [card, all]) {
      expect(p.args()).toEqual(soft.args());
      expect(p.cardInputs).toEqual([]);
    }
  }
});

test("a source is halved only while it stays even and no smaller than it is shown", () => {
  const n = (width: number, height: number, ratio: number) => halvings({ width, height }, ratio);
  expect(n(3840, 2160, 0.25)).toBe(2);
  expect(n(3840, 2160, 0.26)).toBe(1);
  expect(n(3840, 2160, 0.51)).toBe(0);
  expect(n(1920, 1080, 0.1)).toBe(2);
  expect(n(1920, 1082, 0.5)).toBe(0);
  expect(n(1366, 768, 0.5)).toBe(0);
});

test("clips past the memory budget use software, and later smaller ones may still fit", () => {
  const video = (s: object) => parseProbe({ streams: [s] }).video!;
  const [uhd, hd] = [video(UHD), video(HD)];
  const next = cardDecoder("card", cardBytes(uhd) * 3 + cardBytes(hd));
  const shown = (reads: number) => ({ ratio: 0.25, reads });
  expect(next(uhd, shown(2))).not.toBeNull();
  expect(next(uhd, shown(2))).toBeNull();
  expect(next(uhd, shown(1))).not.toBeNull();
  expect(next(uhd, shown(1))).toBeNull();
  expect(next(hd, shown(1))).not.toBeNull();
  const items = Array.from({ length: 30 }, (_, n) => clip(n));
  const many = plan(UHD, { items }).cardInputs.map((i) => i.index);
  expect(many).toEqual([0, 1, 2, 3, 4]);
});
