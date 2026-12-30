// Compiles a CORE-2 sequence into one FFmpeg run: inputs, video filter graph, graphics stdin input
// and audio mix (render-audio.ts). Ported (cut down) from supa 7de30c35
// packages/video-render/src/compile-render-plan.ts.
// The track walk lives in render-collect.ts, render-sound.ts and render-walk.ts.
import {
  colorFilter,
  draftCodecArgs,
  draftEncoderOf,
  encoderCodecArgs,
  encoderPixFmt,
  type Encoder,
  type MediaInfo,
} from "./media";
import type { OverlayItem } from "./draw";
import { hasGlow } from "./glow";
import { grainCrop } from "./grain";
import { DEFAULT_STYLE_PRESET, type Palette } from "./style-preset";
import { compileAudio, type Duck, type LoudnessResult, type LoudnessTarget } from "./render-audio";
import { seconds } from "./render-format";
import { cardDecoder, cardInputsOf, type DecodeMode } from "./render-decode";
import { lut3d, type Fit, type Focus } from "./render-video";
import { sequenceUs } from "./time";
import { sequenceEndFrame } from "./timeline";
import type { Project } from "./timeline";
import { collectItems } from "./render-collect";
import { bandLabel, RenderPlanError, type FrameRange, type StretchJob } from "./render-walk";

export { audioStretchJob } from "./render-sound";
export { RenderPlanError, type FrameRange, type StretchJob } from "./render-walk";

// Part of the draft cache key: bump whenever a change here or in draw.ts alters rendered output.
export const RENDER_RECIPE_VERSION = 77;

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
  // Every drawn item, bottom first.
  items: OverlayItem[];
  // The items of each band, bottom band first. A band fills the next `height` rows, then as many hold
  // its light when lights says so.
  layers: OverlayItem[][];
  lights: boolean[];
  // Lottie file path by asset id, for every lottie layer drawn.
  lottie: Record<string, string>;
  // Image path by asset id, for every image texture drawn.
  textures: Record<string, string>;
  // Sequence frames per second, to map item frames to Lottie frames.
  fps: number;
};

type ArgsOptions = {
  measured?: LoudnessResult | null;
  threads?: number;
  // Sidechain key gain per duck, in `ducks` order (from the measure passes).
  keyGainsDb?: readonly number[];
};
type MeasureOptions = { keyGainsDb?: readonly number[]; tapPath?: string };

export type RenderPlan = {
  width: number;
  height: number;
  inputs: string[][];
  // Inputs decoded on the graphics card, by FFmpeg's input number.
  cardInputs: { index: number; path: string }[];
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
  // A non-neutral grade as a .cube file; graphics true also grades graphics and captions. black: what it
  // makes of black, 0 to 1.
  grade?: { lutPath: string; graphics: boolean; black?: readonly number[] } | null;
  // The grain plate (grain.ts) as a raw yuv420p file; null or unset renders without grain.
  grain?: GrainInput | null;
  // Colours for item tints given as palette names.
  palette?: Readonly<Palette>;
  // Prepared stretch output by item id: a WAV of the job's played length, read from 0.
  stretched?: ReadonlyMap<string, string>;
  frame?: DeliveryFrame | null;
  // Render only these sequence frames; audio is still mixed whole so loudness matches the full draft.
  range?: FrameRange | null;
  // Unset decodes in software.
  decode?: DecodeMode;
};

type GrainInput = { platePath: string; width: number; height: number; seed: number };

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

// The frame size a render of this sequence comes out at.
export function planSize(
  sequence: { width: number; height: number },
  frame: DeliveryFrame | null,
  quality: RenderQuality,
): { width: number; height: number } {
  const base = frame ? ASPECT_PRESETS[frame.aspect] : sequence;
  return renderSize(base.width, base.height, quality);
}

// Black adds nothing, so a grade that lifts it would haze the whole frame: taken off again.
function lightFilter(black: readonly number[] | undefined): string {
  if (!black?.some((v) => v > 0)) return "format=gbrp";
  const less = ["r", "g", "b"].map((c, n) => `${c}=max(val-${Math.round(255 * black[n]!)}\\,0)`);
  return `format=gbrp,lutrgb=${less.join(":")}`;
}

// The rawvideo stdin input the graphics are drawn into: each band, then its light if any of it glows,
// stacked top to bottom in one frame, cut back apart and laid in where each band sits in the track
// order. Light is added with screen, which brightens what is there and never darkens it.
function graphicsInput(
  collected: ReturnType<typeof collectItems>,
  fps: number,
  index: number,
  W: number,
  H: number,
  rateText: string,
  lut: string | null,
  black: readonly number[] | undefined,
  range: FrameRange | null,
  offset: string,
): { input: string[]; graphics: GraphicsInput; chains: string[]; last: string } {
  const { bands } = collected;
  const items = bands.flatMap((b) => b.items);
  const endFrame = Math.max(...items.map((o) => o.range.out.value));
  // FFmpeg re-zeroes a lone piped input's start (cancelling -itsoffset), so shift in the graph.
  const pre = [
    ...(range ? [`setpts=PTS-STARTPTS+round(${offset}/TB)`] : []),
    ...(lut ? [lut3d(lut)] : []),
  ];
  const n = bands.length;
  const lights = bands.map((b) => b.items.some(hasGlow));
  const rows = bands.flatMap((_, k) => (lights[k] ? [`${k}`, `${k}g`] : [`${k}`]));
  const many = rows.length > 1;
  const src = `[${index}:v:0]`;
  const split = many
    ? [...pre, `split=${rows.length}${rows.map((r) => `[gs${r}]`).join("")}`]
    : pre;
  const head = split.length ? [`${src}${split.join(",")}${many ? "" : "[gl]"}`] : [];
  const into = (k: number) => (many ? `[gl${k}]` : pre.length ? "[gl]" : src);
  const crops = many ? rows.map((r, k) => `[gs${r}]crop=${W}:${H}:0:${k * H}[gl${r}]`) : [];
  const lit = lightFilter(lut ? black : undefined);
  const out = (k: number) => (n > 1 ? `g${k}` : "g");
  // Only whole bracketed labels: filterPath escapes brackets, so a path can't hold one.
  const named = (chain: string) =>
    chain.replace(/\[g#(\d+)\]/g, (_, k: string) => `[${out(Number(k))}]`);
  const bare = (label: string) => {
    const k = bands.findIndex((_, i) => label === bandLabel(i));
    return k < 0 ? label : out(k);
  };
  // Splice each band's overlay in at its place, top band first so earlier indexes hold.
  const chains = [...collected.chains];
  for (let k = n - 1; k >= 0; k--) {
    const band = bands[k]!;
    const laid = lights[k] ? `go${k}` : out(k);
    const overlay = `[${bare(band.below)}]${into(k)}overlay=x=0:y=0:format=auto:eof_action=pass[${laid}]`;
    const light = lights[k]
      ? [
          `[${laid}]format=gbrp[gb${k}]`,
          `[gl${k}g]${lit}[gg${k}]`,
          `[gb${k}][gg${k}]blend=all_mode=screen:eof_action=pass[${out(k)}]`,
        ]
      : [];
    chains.splice(band.at, 0, ...(k === 0 ? [...head, ...crops] : []), overlay, ...light);
  }
  return {
    input: [
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      `${W}x${H * rows.length}`,
      "-r",
      rateText,
      "-i",
      "pipe:0",
    ],
    graphics: {
      startFrame: range?.inFrame ?? 0,
      endFrame: range ? Math.min(range.outFrame, endFrame) : endFrame,
      items,
      layers: bands.map((b) => b.items),
      lights,
      lottie: collected.lottie,
      textures: collected.textures,
      fps,
    },
    chains: chains.map(named),
    last: bare(collected.last),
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
  rateText: string;
  range: FrameRange | null;
  grain: boolean;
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
  // A ranged mix gets its own graph: sharing one with a heavy video graph starves AAC (exit 234).
  const audio = a ? `${a.filter}${atrim}` : null;
  const joined = audio && !range ? [`${p.videoFilter};${audio}`] : [p.videoFilter, audio];
  const graphs = joined.filter((g): g is string => !!g);
  const threadArgs = threads ? ["-filter_complex_threads", String(threads)] : [];
  return [
    ...threadArgs,
    ...p.inputs.flat(),
    ...(a?.inputs.flat() ?? []),
    ...graphs.flatMap((g) => ["-filter_complex", g]),
    "-map",
    "[vout]",
    ...(a ? audioMapArgs(!!range) : []),
    ...(p.quality === "draft"
      ? draftCodecArgs(draftEncoderOf(p.encoder))
      : encoderCodecArgs(p.encoder)),
    "-threads",
    String(ENCODER_THREADS),
    // The setpts of a range or grain loses the rate and last frame's duration, so players would skip that frame.
    // An fps filter there drops a frame when the range ends with the sequence.
    ...(range || p.grain ? ["-r", p.rateText] : []),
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
  black: readonly number[] | undefined;
  range: FrameRange | null;
  rangeIn: string;
  pix: string;
  grain: GrainInput | null;
  rate: { numerator: number; denominator: number };
};

// Film grain over the finished picture: the looped plate is cropped at a new offset each frame and
// overlaid on luma, strongest in the midtones. Both sides are stamped by frame number so they pair
// up exactly, and it runs before the range trim so a range gets the full render's grain.
function grainChains(last: string, index: number, o: VideoOptions, grain: GrainInput) {
  const stamp = `settb=${o.rate.denominator}/${o.rate.numerator},setpts=N`;
  const tags = "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709";
  const repack = o.pix === "yuv420p" ? "" : `,format=${o.pix}`;
  return {
    input: [
      "-f",
      "rawvideo",
      "-pix_fmt",
      "yuv420p",
      "-s",
      `${grain.width}x${grain.height}`,
      "-r",
      o.rateText,
      "-i",
      grain.platePath,
    ],
    chains: [
      `[${last}]${colorFilter("yuv420p")},${stamp}[gbase]`,
      `[${index}:v:0]loop=loop=-1:size=1,${stamp},${grainCrop(o.W, o.H, grain.seed)},${tags}[gplate]`,
    ],
    tail: `[gbase][gplate]blend=c0_mode=overlay:shortest=1${repack}`,
  };
}

// Adds the graphics layers (when anything is drawn) and the final colour, grain and trim chain.
function buildVideo(
  collected: ReturnType<typeof collectItems>,
  o: VideoOptions,
): { graphics: GraphicsInput | null; videoFilter: string } {
  const { inputs } = collected;
  let { chains, last } = collected;
  let graphics: GraphicsInput | null = null;
  if (collected.bands.length > 0) {
    const g = graphicsInput(
      collected,
      o.fps,
      inputs.length,
      o.W,
      o.H,
      o.rateText,
      o.graphicsLut,
      o.black,
      o.range,
      o.rangeIn,
    );
    inputs.push(g.input);
    graphics = g.graphics;
    ({ chains, last } = g);
  }
  const trim = o.range
    ? `,trim=start_frame=${o.range.inFrame}:end_frame=${o.range.outFrame},setpts=PTS-STARTPTS`
    : "";
  let tail = `[${last}]${colorFilter(o.pix)}`;
  if (o.grain) {
    const g = grainChains(last, inputs.length, o, o.grain);
    inputs.push(g.input);
    chains = [...chains, ...g.chains];
    tail = g.tail;
  }
  return { graphics, videoFilter: [...chains, `${tail}${trim}[vout]`].join(";") };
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
  const { width: W, height: H } = planSize(sequence, frame, quality);

  const lut = options.grade?.lutPath ?? null;
  const palette = options.palette ?? DEFAULT_STYLE_PRESET.colour.palette;
  const ctx = {
    W,
    H,
    rateText,
    quality,
    us,
    dur,
    lut,
    palette,
    ...frameFit(frame),
    cardDecoder: cardDecoder(options.decode ?? "software"),
  };
  const stretched = options.stretched ?? new Map<string, string>();
  const collected = collectItems(sequence, project, media, ctx, stretched, range);
  const { inputs, audioSources } = collected;
  const { graphics, videoFilter } = buildVideo(collected, {
    W,
    H,
    rateText,
    fps: rate.numerator / rate.denominator,
    graphicsLut: options.grade?.graphics ? lut : null,
    black: options.grade?.black,
    range,
    rangeIn: range ? seconds(us(range.inFrame)) : "",
    pix: encoderPixFmt(quality === "draft" ? draftEncoderOf(encoder) : encoder),
    grain: options.grain ?? null,
    rate,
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
    rateText,
    range,
    grain: !!options.grain,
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
    cardInputs: cardInputsOf(inputs),
    graphics,
    videoFilter,
    audio,
    ducks: audio?.ducks ?? [],
    stretchJobs,
    args: (o) => renderArgs(parts, o),
    measureArgs: (o) => measureArgs(parts, o),
  };
}
