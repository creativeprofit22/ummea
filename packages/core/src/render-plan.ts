// Compiles a CORE-2 sequence into one FFmpeg run: inputs, video filter graph, graphics stdin input
// and audio mix (render-audio.ts). Ported (cut down) from supa 7de30c35
// packages/video-render/src/compile-render-plan.ts.
// The track walk lives in render-collect.ts, render-sound.ts and render-walk.ts.
import {
  colorFilter,
  DRAFT_ENCODER,
  draftCodecArgs,
  encoderCodecArgs,
  encoderPixFmt,
  type Encoder,
  type MediaInfo,
} from "./media";
import type { OverlayItem } from "./draw";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import {
  compileAudio,
  type Duck,
  type LoudnessMeasured,
  type LoudnessTarget,
} from "./render-audio";
import { seconds } from "./render-format";
import { lut3d, type Fit, type Focus } from "./render-video";
import { sequenceUs } from "./time";
import { sequenceEndFrame } from "./timeline";
import type { Project } from "./timeline";
import { collectItems } from "./render-collect";
import { RenderPlanError, type FrameRange, type StretchJob } from "./render-walk";

export { audioStretchJob } from "./render-sound";
export { RenderPlanError, type FrameRange, type StretchJob } from "./render-walk";

// Part of the draft cache key: bump whenever a change here or in draw.ts alters rendered output.
export const RENDER_RECIPE_VERSION = 13;

export type RenderQuality = "draft" | "export";

// Delivery frame sizes (supa 7de30c35 docs/features/delivery.md 77-85).
export const ASPECT_PRESETS = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
} as const;
export type Aspect = keyof typeof ASPECT_PRESETS;
// Render at a preset size instead of the sequence's own, cropping around `focus` or padding.
export type DeliveryFrame = { aspect: Aspect; fit: Fit; focus?: Focus };

const DRAFT_SHORT_SIDE = 540;
const AUDIO_BITRATE = "192k";
// libx264 output depends on its thread count, so it stays fixed for the same bytes on every machine.
const ENCODER_THREADS = 6;

type GraphicsInput = {
  // Frames startFrame..endFrame-1 are drawn; the stream is offset to start at startFrame.
  startFrame: number;
  endFrame: number;
  items: OverlayItem[];
  // Lottie file path by asset id, for every lottie layer drawn.
  lottie: Record<string, string>;
  // Sequence frames per second, to map item frames to Lottie frames.
  fps: number;
};

type ArgsOptions = {
  measured?: LoudnessMeasured | null;
  threads?: number;
  // Sidechain key gain per duck, in `ducks` order (from the measure passes).
  keyGainsDb?: readonly number[];
};
type MeasureOptions = { keyGainsDb?: readonly number[]; tapPath?: string };

export type RenderPlan = {
  width: number;
  height: number;
  inputs: string[][];
  graphics: GraphicsInput | null;
  videoFilter: string;
  audio: { inputs: string[][]; filter: string } | null;
  ducks: Duck[];
  stretchJobs: StretchJob[];
  args(options?: ArgsOptions): string[];
  // Loudness measure run; with tapPath and ducks, also writes the ducking tap there as f32le.
  measureArgs(options?: MeasureOptions): string[] | null;
};

type CompileOptions = {
  project: Project;
  sequenceId: string;
  media: ReadonlyMap<string, MediaInfo>;
  quality: RenderQuality;
  encoder: Encoder;
  outPath: string;
  loudness?: LoudnessTarget;
  // A non-neutral grade as a .cube file; graphics true also grades graphics and captions.
  grade?: { lutPath: string; graphics: boolean } | null;
  // Prepared stretch output by item id: a WAV of the job's played length, read from 0.
  stretched?: ReadonlyMap<string, string>;
  frame?: DeliveryFrame | null;
  // Render only these sequence frames; audio is still mixed whole so loudness matches the full draft.
  range?: FrameRange | null;
};

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

// Draft: short side 540 (never upscaled), long side scaled to match, both even.
export function renderSize(
  width: number,
  height: number,
  quality: RenderQuality,
): { width: number; height: number } {
  const short = Math.min(width, height);
  if (quality === "export" || short <= DRAFT_SHORT_SIDE) return { width, height };
  const scale = DRAFT_SHORT_SIDE / short;
  return { width: even(width * scale), height: even(height * scale) };
}

// The rawvideo stdin input the graphics are drawn into, overlaid on `last` as one layer.
function graphicsInput(
  overlays: OverlayItem[],
  lottie: Record<string, string>,
  fps: number,
  index: number,
  W: number,
  H: number,
  rateText: string,
  last: string,
  lut: string | null,
  range: FrameRange | null,
  offset: string,
): { input: string[]; graphics: GraphicsInput; chains: string[] } {
  const endFrame = Math.max(...overlays.map((o) => o.range.out.value));
  return {
    input: [
      ...(range ? ["-itsoffset", offset] : []),
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      `${W}x${H}`,
      "-r",
      rateText,
      "-i",
      "pipe:0",
    ],
    graphics: {
      startFrame: range?.inFrame ?? 0,
      endFrame: range ? Math.min(range.outFrame, endFrame) : endFrame,
      items: overlays,
      lottie,
      fps,
    },
    chains: lut
      ? [
          `[${index}:v:0]${lut3d(lut)}[gl]`,
          `[${last}][gl]overlay=x=0:y=0:format=auto:eof_action=pass[g]`,
        ]
      : [`[${last}][${index}:v:0]overlay=x=0:y=0:format=auto:eof_action=pass[g]`],
  };
}

export function compileRenderPlan(options: CompileOptions): RenderPlan {
  const { project, media, quality, encoder, outPath } = options;
  const loudness = options.loudness ?? DEFAULT_STYLE_PRESET.mix;
  const sequence = project.sequences.find((s) => s.id === options.sequenceId);
  if (!sequence)
    throw new RenderPlanError("unknown_sequence", `sequence ${options.sequenceId} not found`);
  const rate = sequence.rate;
  const rateText = `${rate.numerator}/${rate.denominator}`;
  const us = sequenceUs(rate);
  const durationFrames = sequenceEndFrame(sequence);
  if (durationFrames === 0)
    throw new RenderPlanError("empty_sequence", `sequence "${sequence.name}" has no items`);
  const dur = seconds(us(durationFrames));
  const range = options.range ?? null;
  if (
    range &&
    !(
      Number.isInteger(range.inFrame) &&
      Number.isInteger(range.outFrame) &&
      range.inFrame >= 0 &&
      range.inFrame < range.outFrame &&
      range.outFrame <= durationFrames
    )
  )
    throw new RenderPlanError(
      "bad_range",
      `range ${range.inFrame}-${range.outFrame} must be whole frames with 0 <= in < out <= ${durationFrames}`,
    );
  const rangeIn = range ? seconds(us(range.inFrame)) : "";
  const rangeOut = range ? seconds(us(range.outFrame)) : "";
  const frame = options.frame ?? null;
  const base = frame ? ASPECT_PRESETS[frame.aspect] : sequence;
  const { width: W, height: H } = renderSize(base.width, base.height, quality);

  const lut = options.grade?.lutPath ?? null;
  const fit = frame ? { fit: frame.fit, ...(frame.focus ? { focus: frame.focus } : {}) } : {};
  const ctx = { W, H, rateText, quality, us, dur, lut, ...fit };
  const stretched = options.stretched ?? new Map<string, string>();
  const collected = collectItems(sequence, project, media, ctx, stretched, range);
  const { inputs, chains, overlays, audioSources } = collected;
  let last = collected.last;
  let graphics: GraphicsInput | null = null;
  if (overlays.length > 0) {
    const graphicsLut = options.grade?.graphics ? lut : null;
    const fps = rate.numerator / rate.denominator;
    const g = graphicsInput(
      overlays,
      collected.lottie,
      fps,
      inputs.length,
      W,
      H,
      rateText,
      last,
      graphicsLut,
      range,
      rangeIn,
    );
    inputs.push(g.input);
    graphics = g.graphics;
    chains.push(...g.chains);
    last = "g";
  }
  const pix = encoderPixFmt(quality === "draft" ? DRAFT_ENCODER : encoder);
  const trim = range
    ? `,trim=start_frame=${range.inFrame}:end_frame=${range.outFrame},setpts=PTS-STARTPTS`
    : "";
  chains.push(`[${last}]${colorFilter(pix)}${trim}[vout]`);
  const videoFilter = chains.join(";");

  const audioBase = inputs.length;
  const audioOptions = { base: audioBase, json: false, loudness, dur };
  const audio = compileAudio(audioSources, sequence, audioOptions);
  const stretchJobs = collected.stretchJobs.map((job) => ({
    ...job,
    sampleRate: sequence.audioSampleRate,
  }));
  const requirePrepared = () => {
    const pending = audioSources.find(({ source }) => source.stretch);
    if (pending)
      throw new RenderPlanError(
        "stretch_not_prepared",
        `audio item ${pending.source.id} needs its pitch/time stretch prepared before mixing`,
      );
  };

  return {
    width: W,
    height: H,
    inputs,
    graphics,
    videoFilter,
    audio,
    ducks: audio?.ducks ?? [],
    stretchJobs,
    args({ measured, threads, keyGainsDb } = {}) {
      requirePrepared();
      const a =
        measured || keyGainsDb?.some((g) => g !== 0)
          ? compileAudio(audioSources, sequence, { ...audioOptions, measured, keyGainsDb })
          : audio;
      const atrim = range
        ? `;[amix]atrim=start=${rangeIn}:end=${rangeOut},asetpts=PTS-STARTPTS[arange]`
        : "";
      const graph = a ? `${videoFilter};${a.filter}${atrim}` : videoFilter;
      const threadArgs = threads ? ["-filter_complex_threads", String(threads)] : [];
      return [
        ...threadArgs,
        ...inputs.flat(),
        ...(a?.inputs.flat() ?? []),
        "-filter_complex",
        graph,
        "-map",
        "[vout]",
        ...(a ? ["-map", range ? "[arange]" : "[amix]", "-c:a", "aac", "-b:a", AUDIO_BITRATE] : []),
        ...(quality === "draft" ? draftCodecArgs() : encoderCodecArgs(encoder)),
        "-threads",
        String(ENCODER_THREADS),
        "-t",
        range ? seconds(us(range.outFrame) - us(range.inFrame)) : dur,
        "-movflags",
        "+faststart",
        "-fflags",
        "+bitexact",
        "-map_metadata",
        "-1",
        "-y",
        outPath,
      ];
    },
    measureArgs({ keyGainsDb, tapPath } = {}) {
      requirePrepared();
      const tap = !!tapPath && (audio?.ducks.length ?? 0) > 0;
      const a = compileAudio(audioSources, sequence, {
        ...audioOptions,
        base: 0,
        json: true,
        keyGainsDb,
        tap,
      });
      if (!a) return null;
      const tapOut = tap ? ["-map", "[tap]", "-t", dur, "-f", "f32le", "-y", tapPath] : [];
      return [
        ...a.inputs.flat(),
        "-filter_complex",
        a.filter,
        "-map",
        "[amix]",
        "-f",
        "null",
        "-",
        ...tapOut,
      ];
    },
  };
}
