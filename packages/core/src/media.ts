// Pure FFmpeg helpers: encoder arguments and choice, -progress and ffprobe parsing, input paths.
import { z } from "zod";
import { createFrameRate, type FrameRate } from "./time";

export const ENCODERS = ["h264_nvenc", "h264_mf", "libx264"] as const;
export type Encoder = (typeof ENCODERS)[number];
export type FfmpegBuild = "8.1.2" | "7.1";
// The build for analysis, stretched sound and renders, except NVENC renders that need OLDER_NVENC_BUILD; bump only here on an FFmpeg upgrade.
export const DEFAULT_BUILD: FfmpegBuild = "8.1.2";
// NVENC API 12.x build for drivers too old for DEFAULT_BUILD; the ladder and the probe skip rule both use it.
export const OLDER_NVENC_BUILD: FfmpegBuild = "7.1";
export type EncoderCandidate = { encoder: Encoder; build: FfmpegBuild };

const encoderSettingSchema = z.enum(["auto", ...ENCODERS]);
type EncoderSetting = z.infer<typeof encoderSettingSchema>;
export const settingsSchema = z.object({ encoder: encoderSettingSchema.default("auto") });
export type Settings = z.infer<typeof settingsSchema>;

const COLOR = [
  "-colorspace",
  "bt709",
  "-color_primaries",
  "bt709",
  "-color_trc",
  "bt709",
  "-color_range",
  "tv",
];

// Explicit bt709 matrix: swscale defaults to bt601 for rgb->yuv, which would shift colours.
// setparams too: untagged rawvideo frame props otherwise override the -color_* output flags.
export const colorFilter = (pix: string) =>
  `scale=out_color_matrix=bt709:out_range=tv,format=${pix},setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709`;

// Wraps a source video's filters: names BT.709 before the first scale or RGB conversion when
// MediaInfo.video.assumeBt709 is set. Part of the caches PROBE_VERSION names, so bump it if this changes.
export const sourceFilter = (assumeBt709: boolean | undefined, filter: string) =>
  assumeBt709 ? `setparams=colorspace=bt709,${filter}` : filter;

export const encoderPixFmt = (encoder: Encoder) => (encoder === "h264_mf" ? "nv12" : "yuv420p");

// Codec and colour tags without -vf: FFmpeg refuses -vf on a -filter_complex output.
export function encoderCodecArgs(encoder: Encoder): string[] {
  switch (encoder) {
    case "libx264":
      return ["-c:v", "libx264", "-crf", "18", "-preset", "slow", "-tune", "animation", ...COLOR];
    case "h264_mf":
      return [
        "-c:v",
        "h264_mf",
        "-hw_encoding",
        "1",
        "-profile:v",
        "100",
        "-b:v",
        "12007k",
        ...COLOR,
      ];
    case "h264_nvenc":
      return ["-c:v", "h264_nvenc", "-preset", "p5", "-cq", "19", ...COLOR];
  }
}

export type DraftEncoder = Exclude<Encoder, "h264_mf">;
const DRAFT_CODECS: Record<DraftEncoder, string[]> = {
  libx264: ["-preset", "ultrafast", "-crf", "23"],
  // Text and thin lines at least as clean as libx264's above; see GPU-5 in docs/benchmarks/render.md.
  h264_nvenc: ["-preset", "p1", "-rc", "vbr", "-cq", "21", "-b:v", "0"],
};
export const draftEncoderOf = (encoder: Encoder): DraftEncoder =>
  encoder === "h264_nvenc" ? encoder : "libx264";
export const draftCodecArgs = (encoder: DraftEncoder): string[] => [
  "-c:v",
  encoder,
  ...DRAFT_CODECS[encoder],
  ...COLOR,
];

// H.264 sizes every NVENC card takes: the smallest allowed varies by card, so this stays above all.
const NVENC_MIN_SIDE = 160;
const NVENC_MAX_SIDE = 4096;
export const fitsNvenc = ({ width, height }: { width: number; height: number }) =>
  Math.min(width, height) >= NVENC_MIN_SIDE && Math.max(width, height) <= NVENC_MAX_SIDE;

export function encoderArgs(encoder: Encoder): string[] {
  const codec = encoderCodecArgs(encoder);
  const at = codec.indexOf("-colorspace");
  return [...codec.slice(0, at), "-vf", colorFilter(encoderPixFmt(encoder)), ...codec.slice(at)];
}

const LIBX264: EncoderCandidate = { encoder: "libx264", build: DEFAULT_BUILD };
const NVENC: EncoderCandidate[] = [
  { encoder: "h264_nvenc", build: DEFAULT_BUILD },
  // 7.1 (NVENC API 12.x) only for drivers older than 8.1.2's API 13.1 needs; see needsOlderNvenc.
  { encoder: "h264_nvenc", build: OLDER_NVENC_BUILD },
];

export function encoderLadder(setting: EncoderSetting, platform: string): EncoderCandidate[] {
  const mf: EncoderCandidate = { encoder: "h264_mf", build: DEFAULT_BUILD };
  switch (setting) {
    case "auto":
      return [...NVENC, ...(platform === "win32" ? [mf] : []), LIBX264];
    case "h264_nvenc":
      return [...NVENC, LIBX264];
    case "h264_mf":
      return [mf, LIBX264];
    case "libx264":
      return [LIBX264];
  }
}

// FFmpeg 8.1.2's NVENC refuses drivers below its API version; only then is 7.1 worth fetching.
export const needsOlderNvenc = (detail: string) =>
  /required nvenc api version|minimum required nvidia driver/i.test(detail);

export type ProbeResult = EncoderCandidate & { ok: boolean; detail: string };

// Walks the ladder downwards only; the first encoder that works wins, else libx264.
export async function pickEncoder(
  ladder: EncoderCandidate[],
  probe: (candidate: EncoderCandidate, earlier: ProbeResult[]) => Promise<ProbeResult>,
): Promise<{ chosen: EncoderCandidate; results: ProbeResult[] }> {
  const results: ProbeResult[] = [];
  for (const candidate of ladder) {
    const result = await probe(candidate, results);
    results.push(result);
    if (result.ok) return { chosen: candidate, results };
  }
  return { chosen: LIBX264, results };
}

export type Progress = {
  frame: number | null;
  outTimeUs: number | null;
  speed: number | null;
  done: boolean;
};

const num = (value: string | undefined) => {
  const n = value === undefined ? NaN : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
};

// Consumes complete `-progress` blocks (key=value lines ending in progress=continue|end).
export function parseProgress(text: string): { events: Progress[]; rest: string } {
  const events: Progress[] = [];
  let fields: Record<string, string> = {};
  let consumed = 0;
  const lineEnd = /\r?\n/g;
  let start = 0;
  for (let m = lineEnd.exec(text); m; m = lineEnd.exec(text)) {
    const line = text.slice(start, m.index);
    start = m.index + m[0].length;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key !== "progress") {
      fields[key] = value;
      continue;
    }
    events.push({
      frame: num(fields.frame),
      outTimeUs: num(fields.out_time_us),
      speed: num(fields.speed),
      done: value === "end",
    });
    fields = {};
    consumed = start;
  }
  return { events, rest: text.slice(consumed) };
}

export type MediaInfo = {
  durationUs: number | null;
  video: {
    width: number;
    height: number;
    rate: FrameRate;
    // Display rotation in degrees (90, 180 or 270); absent when the picture is stored upright.
    rotation?: number;
    // FFmpeg's native VP8/VP9 decoders drop the alpha side channel; libvpx keeps it.
    alphaDecoder?: "libvpx" | "libvpx-vp9";
    // HD YUV with no colour tag: nearly always BT.709, but FFmpeg would read it as BT.601.
    assumeBt709?: true;
    // Set when an NVIDIA card can decode it: the format software decoding gives, to unpack to.
    cardFormat?: "yuv420p" | "yuv420p10le";
  } | null;
  // index counts audio streams only, as in FFmpeg's `0:a:<index>`.
  // mono: one channel, for placing it left or right. Only the render, which probes afresh, reads it.
  audio: { index: number; mono?: true }[];
};

const probeSchema = z.object({
  format: z.object({ duration: z.string().optional() }).optional(),
  streams: z.array(
    z.object({
      codec_type: z.string().optional(),
      codec_name: z.string().optional(),
      channels: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      pix_fmt: z.string().optional(),
      field_order: z.string().optional(),
      color_space: z.string().optional(),
      avg_frame_rate: z.string().optional(),
      r_frame_rate: z.string().optional(),
      disposition: z.object({ attached_pic: z.number().optional() }).optional(),
      tags: z
        .object({
          rotate: z.string().optional(),
          alpha_mode: z.string().optional(),
          ALPHA_MODE: z.string().optional(),
        })
        .optional(),
      side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional(),
    }),
  ),
});

const rate = (text: string | undefined): FrameRate | null => {
  const [n, d] = (text ?? "").split("/").map(Number);
  return Number.isInteger(n) && Number.isInteger(d) && n! > 0 && d! > 0
    ? createFrameRate(n!, d!)
    : null;
};

const HD_SHORT_SIDE = 720;
const YUV_FORMAT = /^(yuv|yuyv|uyvy|ayuv|vuy|nv\d|p[024]1|y21|xv|v30)/;
type ProbeStream = z.infer<typeof probeSchema>["streams"][number];
const untaggedHd = (s: ProbeStream) =>
  (s.color_space ?? "unknown") === "unknown" &&
  YUV_FORMAT.test(s.pix_fmt ?? "") &&
  Math.min(s.width ?? 0, s.height ?? 0) >= HD_SHORT_SIDE;

const isPicture = (s: ProbeStream) => s.codec_type === "video" && s.disposition?.attached_pic !== 1;

// Display rotation as 0, 90, 180 or 270: side data first, then the legacy rotate tag.
function displayRotation(s: ProbeStream): number {
  const side = s.side_data_list?.find((d) => d.rotation !== undefined)?.rotation;
  const degrees = side ?? num(s.tags?.rotate) ?? 0;
  return (((Math.round(degrees / 90) * 90) % 360) + 360) % 360;
}

const ALPHA_DECODERS = new Map([
  ["vp8", "libvpx"],
  ["vp9", "libvpx-vp9"],
] as const);
function alphaDecoder(s: ProbeStream) {
  if ((s.tags?.alpha_mode ?? s.tags?.ALPHA_MODE) !== "1") return undefined;
  return ALPHA_DECODERS.get(s.codec_name as "vp8" | "vp9");
}

const CARD_FORMATS = new Map<string | undefined, readonly string[]>([
  ["h264", ["yuv420p"]],
  ["hevc", ["yuv420p", "yuv420p10le"]],
]);
// Sizes every card since 2014 decodes in both codecs.
const CARD_MIN_SIDE = 144;
const CARD_MAX_SIDE = 4096;
// FFmpeg doesn't turn frames that are still on the card, so rotated clips are left out.
function cardFormat(s: ProbeStream, rotation: number) {
  const sides = [s.width ?? 0, s.height ?? 0];
  const interlaced = !["progressive", "unknown", undefined].includes(s.field_order);
  if (rotation || interlaced || !CARD_FORMATS.get(s.codec_name)?.includes(s.pix_fmt ?? ""))
    return undefined;
  if (Math.min(...sides) < CARD_MIN_SIDE || Math.max(...sides) > CARD_MAX_SIDE) return undefined;
  return s.pix_fmt as "yuv420p" | "yuv420p10le";
}

function videoInfo(s: ProbeStream): NonNullable<MediaInfo["video"]> {
  const r = rate(s.avg_frame_rate) ?? rate(s.r_frame_rate);
  if (!s.width || !s.height || !r) throw new Error("video stream without size or frame rate");
  const rotation = displayRotation(s);
  const decoder = alphaDecoder(s);
  const card = cardFormat(s, rotation);
  return {
    width: s.width,
    height: s.height,
    rate: r,
    ...(rotation && { rotation }),
    ...(decoder && { alphaDecoder: decoder }),
    ...(untaggedHd(s) && { assumeBt709: true }),
    ...(card && { cardFormat: card }),
  };
}

// ffprobe -print_format json -show_format -show_streams output → what the timeline needs.
// Part of the probe cache name, and of every cache made of pixels: bump when a field those read changes.
export const PROBE_VERSION = 5;
export function parseProbe(json: unknown): MediaInfo {
  const probe = probeSchema.parse(json);
  const seconds = num(probe.format?.duration);
  const picture = probe.streams.find(isPicture);
  const audio = probe.streams
    .filter((s) => s.codec_type === "audio")
    .map((s, index) => ({ index, ...(s.channels === 1 && { mono: true as const }) }));
  return {
    durationUs: seconds === null ? null : Math.round(seconds * 1e6),
    video: picture ? videoInfo(picture) : null,
    audio,
  };
}

// Only absolute paths reach FFmpeg as inputs, so a file named `-y` can never become an option.
export function inputPath(path: string): string {
  const absolute = /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\]/.test(path) || path.startsWith("/");
  if (!absolute || path.includes("\0")) throw new Error(`media path must be absolute: ${path}`);
  return path;
}
