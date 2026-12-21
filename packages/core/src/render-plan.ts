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
export const RENDER_RECIPE_VERSION = 24;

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
  // Image path by asset id, for every image texture drawn.
  textures: Record<string, string>;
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
  textures: Record<string, string>,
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
  // FFmpeg re-zeroes a lone piped input's start (cancelling -itsoffset), so shift in the graph.
  const pre = [
    ...(range ? [`setpts=PTS-STARTPTS+${offset}/TB`] : []),
    ...(lut ? [lut3d(lut)] : []),
  ];
  return {
    input: [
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
      textures,
      fps,
    },
    chains: pre.length
      ? [
          `[${index}:v:0]${pre.join(",")}[gl]`,
          `[${last}][gl]overlay=x=0:y=0:format=auto:eof_action=pass[g]`,
        ]
      : [`[${last}][${index}:v:0]overlay=x=0:y=0:format=auto:eof_action=pass[g]`],
  };
}

type Sequence = Project["sequences"][number];
type Us = ReturnType<typeof sequenceUs>;
type AudioSources = ReturnType<typeof collectItems>["audioSources"];
type AudioOptions = Parameters<typeof compileAudio>[2];

function findRenderSequence(project: Project, sequenceId: string): Sequence {
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) throw new RenderPlanError("unknown_sequence", `sequence ${sequenceId} not found`);
  return sequence;
}

function isValidRange(range: FrameRange, durationFrames: number): boolean {
  return (
    Number.isInteger(range.inFrame) &&
    Number.isInteger(range.outFrame) &&
    range.inFrame >= 0 &&
    range.inFrame < range.outFrame &&
    range.outFrame <= durationFrames
  );
}

function checkRange(range: FrameRange | null, durationFrames: number): void {
  if (!range || isValidRange(range, durationFrames)) return;
  throw new RenderPlanError(
    "bad_range",
    `range ${range.inFrame}-${range.outFrame} must be whole frames with 0 <= in < out <= ${durationFrames}`,
  );
}

function frameFit(frame: DeliveryFrame | null): { fit?: Fit; focus?: Focus } {
  if (!frame) return {};
  return { fit: frame.fit, ...(frame.focus ? { focus: frame.focus } : {}) };
}

function requirePrepared(audioSources: AudioSources): void {
  const pending = audioSources.find(({ source }) => source.stretch);
  if (!pending) return;
  throw new RenderPlanError(
    "stretch_not_prepared",
    `audio item ${pending.source.id} needs its pitch/time stretch prepared before mixing`,
  );
}

type PlanParts = {
  sequence: Sequence;
  quality: RenderQuality;
  encoder: Encoder;
  outPath: string;
  us: Us;
  dur: string;
  range: FrameRange | null;
  inputs: string[][];
  videoFilter: string;
  audioSources: AudioSources;
  audioOptions: AudioOptions;
  audio: ReturnType<typeof compileAudio>;
};

function audioMapArgs(hasRange: boolean): string[] {
  return ["-map", hasRange ? "[arange]" : "[amix]", "-c:a", "aac", "-b:a", AUDIO_BITRATE];
}

function renderArgs(p: PlanParts, { measured, threads, keyGainsDb }: ArgsOptions = {}): string[] {
  requirePrepared(p.audioSources);
  const remix = measured || keyGainsDb?.some((g) => g !== 0);
  const a = remix
    ? compileAudio(p.audioSources, p.sequence, { ...p.audioOptions, measured, keyGainsDb })
    : p.audio;
  const { range, us } = p;
  const atrim = range
    ? `;[amix]atrim=start=${seconds(us(range.inFrame))}:end=${seconds(us(range.outFrame))},asetpts=PTS-STARTPTS[arange]`
    : "";
  const graph = a ? `${p.videoFilter};${a.filter}${atrim}` : p.videoFilter;
  const threadArgs = threads ? ["-filter_complex_threads", String(threads)] : [];
  return [
    ...threadArgs,
    ...p.inputs.flat(),
    ...(a?.inputs.flat() ?? []),
    "-filter_complex",
    graph,
    "-map",
    "[vout]",
    ...(a ? audioMapArgs(!!range) : []),
    ...(p.quality === "draft" ? draftCodecArgs() : encoderCodecArgs(p.encoder)),
    "-threads",
    String(ENCODER_THREADS),
    "-t",
    range ? seconds(us(range.outFrame) - us(range.inFrame)) : p.dur,
    "-movflags",
    "+faststart",
    "-fflags",
    "+bitexact",
    "-map_metadata",
    "-1",
    "-y",
    p.outPath,
  ];
}

function measureArgs(p: PlanParts, { keyGainsDb, tapPath }: MeasureOptions = {}): string[] | null {
  requirePrepared(p.audioSources);
  const tap = !!tapPath && (p.audio?.ducks.length ?? 0) > 0;
  const a = compileAudio(p.audioSources, p.sequence, {
    ...p.audioOptions,
    base: 0,
    json: true,
    keyGainsDb,
    tap,
  });
  if (!a) return null;
  const tapOut = tap ? ["-map", "[tap]", "-t", p.dur, "-f", "f32le", "-y", tapPath] : [];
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
}

type VideoOptions = {
  W: number;
  H: number;
  rateText: string;
  fps: number;
  graphicsLut: string | null;
  range: FrameRange | null;
  rangeIn: string;
  pix: string;
};

// Adds the graphics layer (when anything is drawn) and the final colour/trim chain, in place.
function buildVideo(
  collected: ReturnType<typeof collectItems>,
  o: VideoOptions,
): { graphics: GraphicsInput | null; videoFilter: string } {
  const { inputs, chains, overlays } = collected;
  let last = collected.last;
  let graphics: GraphicsInput | null = null;
  if (overlays.length > 0) {
    const g = graphicsInput(
      overlays,
      collected.lottie,
      collected.textures,
      o.fps,
      inputs.length,
      o.W,
      o.H,
      o.rateText,
      last,
      o.graphicsLut,
      o.range,
      o.rangeIn,
    );
    inputs.push(g.input);
    graphics = g.graphics;
    chains.push(...g.chains);
    last = "g";
  }
  const trim = o.range
    ? `,trim=start_frame=${o.range.inFrame}:end_frame=${o.range.outFrame},setpts=PTS-STARTPTS`
    : "";
  chains.push(`[${last}]${colorFilter(o.pix)}${trim}[vout]`);
  return { graphics, videoFilter: chains.join(";") };
}

export function compileRenderPlan(options: CompileOptions): RenderPlan {
  const { project, media, quality, encoder, outPath } = options;
  const loudness = options.loudness ?? DEFAULT_STYLE_PRESET.mix;
  const sequence = findRenderSequence(project, options.sequenceId);
  const rate = sequence.rate;
  const rateText = `${rate.numerator}/${rate.denominator}`;
  const us = sequenceUs(rate);
  const durationFrames = sequenceEndFrame(sequence);
  if (durationFrames === 0)
    throw new RenderPlanError("empty_sequence", `sequence "${sequence.name}" has no items`);
  const dur = seconds(us(durationFrames));
  const range = options.range ?? null;
  checkRange(range, durationFrames);
  const frame = options.frame ?? null;
  const base = frame ? ASPECT_PRESETS[frame.aspect] : sequence;
  const { width: W, height: H } = renderSize(base.width, base.height, quality);

  const lut = options.grade?.lutPath ?? null;
  const ctx = { W, H, rateText, quality, us, dur, lut, ...frameFit(frame) };
  const stretched = options.stretched ?? new Map<string, string>();
  const collected = collectItems(sequence, project, media, ctx, stretched, range);
  const { inputs, audioSources } = collected;
  const { graphics, videoFilter } = buildVideo(collected, {
    W,
    H,
    rateText,
    fps: rate.numerator / rate.denominator,
    graphicsLut: options.grade?.graphics ? lut : null,
    range,
    rangeIn: range ? seconds(us(range.inFrame)) : "",
    pix: encoderPixFmt(quality === "draft" ? DRAFT_ENCODER : encoder),
  });

  const audioOptions = { base: inputs.length, json: false, loudness, dur };
  const audio = compileAudio(audioSources, sequence, audioOptions);
  const stretchJobs = collected.stretchJobs.map((job) => ({
    ...job,
    sampleRate: sequence.audioSampleRate,
  }));
  const parts: PlanParts = {
    sequence,
    quality,
    encoder,
    outPath,
    us,
    dur,
    range,
    inputs,
    videoFilter,
    audioSources,
    audioOptions,
    audio,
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
    args: (o) => renderArgs(parts, o),
    measureArgs: (o) => measureArgs(parts, o),
  };
}
