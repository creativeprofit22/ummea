// Compiles a CORE-2 sequence into one FFmpeg run: inputs, video filter graph, graphics stdin input
// and audio mix (render-audio.ts). Ported (cut down) from supa 7de30c35
// packages/video-render/src/compile-render-plan.ts.
import {
  colorFilter,
  DRAFT_ENCODER,
  draftCodecArgs,
  encoderCodecArgs,
  encoderPixFmt,
  inputPath,
  type Encoder,
  type MediaInfo,
} from "./media";
import type { OverlayItem } from "./draw";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import {
  compileAudio,
  type AudioSource,
  type LoudnessMeasured,
  type LoudnessTarget,
} from "./render-audio";
import { seconds } from "./render-format";
import { lut3d, videoItemChains, type VideoContext } from "./render-video";
import { framesToMicroseconds, rationalTimeToMicroseconds } from "./time";
import { itemAssetId, sequenceEndFrame } from "./timeline";
import type { Project, Sequence, TimelineItem, Track } from "./timeline";

// Part of the draft cache key: bump whenever a change here or in draw.ts alters rendered output.
export const RENDER_RECIPE_VERSION = 2;

export type RenderQuality = "draft" | "export";

const DRAFT_SHORT_SIDE = 540;
const AUDIO_BITRATE = "192k";
// libx264 output depends on its thread count, so it stays fixed for the same bytes on every machine.
const ENCODER_THREADS = 6;

type RenderPlanErrorCode =
  | "nested_sequence_unsupported"
  | "midi_needs_stem"
  | "missing_media"
  | "empty_sequence"
  | "unknown_sequence";

export class RenderPlanError extends Error {
  constructor(
    readonly code: RenderPlanErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RenderPlanError";
  }
}

type GraphicsInput = {
  inputIndex: number;
  endFrame: number;
  items: OverlayItem[];
};

type ArgsOptions = { measured?: LoudnessMeasured | null; threads?: number };

export type RenderPlan = {
  width: number;
  height: number;
  inputs: string[][];
  graphics: GraphicsInput | null;
  videoFilter: string;
  audio: { inputs: string[][]; filter: string } | null;
  args(options?: ArgsOptions): string[];
  measureArgs(): string[] | null;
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

type ItemContext = Omit<VideoContext, "input" | "last"> & { dur: string };

type CollectedItems = {
  inputs: string[][];
  chains: string[];
  last: string;
  overlays: OverlayItem[];
  audioSources: { trackId: string; source: AudioSource }[];
};

type ItemOf<K extends TimelineItem["kind"]> = Extract<TimelineItem, { kind: K }>;
type AssetFor = (
  assetId: string,
  need: "video" | "audio",
  itemId: string,
) => { path: string; info: MediaInfo };

type Walk = {
  ctx: ItemContext;
  assetFor: AssetFor;
  audible: (t: Track) => boolean;
  out: CollectedItems;
};

type Collect<K extends TimelineItem["kind"]> = (walk: Walk, track: Track, item: ItemOf<K>) => void;

const nestedError = (itemId: string) =>
  new RenderPlanError(
    "nested_sequence_unsupported",
    `item ${itemId} uses a nested sequence, which render does not support yet`,
  );

const isHidden = (track: Track) => track.kind !== "audio" && !!track.hidden;

function assetLookup(project: Project, media: ReadonlyMap<string, MediaInfo>): AssetFor {
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  return (assetId, need, itemId) => {
    const asset = assets.get(assetId);
    const info = media.get(assetId);
    if (!asset || !info)
      throw new RenderPlanError("missing_media", `item ${itemId}: no media info for ${assetId}`);
    const hasStream = need === "video" ? !!info.video : info.audio.length > 0;
    if (!hasStream)
      throw new RenderPlanError(
        "missing_media",
        `item ${itemId}: ${asset.name} has no ${need} stream`,
      );
    return { path: inputPath(asset.path), info };
  };
}

// Any soloed audio track silences every unsoloed track, video sound included.
function audibility(sequence: Sequence): (t: Track) => boolean {
  const anySolo = sequence.tracks.some((t) => t.kind === "audio" && t.solo);
  return (t) => {
    if (t.kind === "audio") return !t.muted && (!anySolo || !!t.solo);
    return t.kind === "video" && !anySolo;
  };
}

// The asset a video, image or audio item plays; graphics, caption and midi never get here,
// so null means a nested sequence.
function requireAssetId(item: ItemOf<"video" | "image" | "audio">): string {
  const assetId = itemAssetId(item);
  if (assetId === null) throw nestedError(item.id);
  return assetId;
}

function collectOverlay(walk: Walk, track: Track, item: OverlayItem): void {
  if (!isHidden(track)) walk.out.overlays.push(item);
}

const checkMidi: Collect<"midi"> = (walk, track, item) => {
  if (!walk.audible(track)) return;
  throw new RenderPlanError(
    "midi_needs_stem",
    `MIDI item ${item.id} needs a rendered audio stem before it can be mixed`,
  );
};

const collectAudio: Collect<"audio"> = (walk, track, item) => {
  if (!walk.audible(track)) return;
  const { path } = walk.assetFor(requireAssetId(item), "audio", item.id);
  walk.out.audioSources.push({
    trackId: track.id,
    source: {
      path,
      sourceInUs: rationalTimeToMicroseconds(item.sourceIn, "nearestTiesAwayFromZero"),
      range: item.range,
      gain: item.gainMilliDecibels,
      ...(item.fades ? { fades: item.fades } : {}),
    },
  });
};

// A video item's own sound joins the mix when its track is audible and the file has audio.
function collectClipAudio(
  walk: Walk,
  track: Track,
  item: ItemOf<"video">,
  path: string,
  info: MediaInfo,
  sourceInUs: number,
): void {
  if (!walk.audible(track) || info.audio.length === 0) return;
  walk.out.audioSources.push({
    trackId: track.id,
    source: { path, sourceInUs, range: item.range, gain: item.gainMilliDecibels },
  });
}

function drawVisual(
  walk: Walk,
  item: ItemOf<"video" | "image">,
  path: string,
  sourceInUs: number,
): void {
  const { W, H, rateText, quality, us, lut } = walk.ctx;
  const { out } = walk;
  const startUs = us(item.range.in.value);
  const lenUs = us(item.range.out.value) - startUs;
  const input =
    item.kind === "image"
      ? ["-loop", "1", "-t", seconds(lenUs), "-i", path]
      : ["-ss", seconds(sourceInUs), "-t", seconds(lenUs), "-i", path];
  const built = videoItemChains(item, out.inputs.length, {
    W,
    H,
    rateText,
    quality,
    us,
    input,
    last: out.last,
    lut,
  });
  out.inputs.push(...built.inputs);
  out.chains.push(...built.chains);
  out.last = built.last;
}

const collectVideo: Collect<"video"> = (walk, track, item) => {
  const { path, info } = walk.assetFor(requireAssetId(item), "video", item.id);
  const sourceInUs = rationalTimeToMicroseconds(item.sourceIn, "nearestTiesAwayFromZero");
  collectClipAudio(walk, track, item, path, info, sourceInUs);
  if (!isHidden(track)) drawVisual(walk, item, path, sourceInUs);
};

const collectImage: Collect<"image"> = (walk, track, item) => {
  const { path } = walk.assetFor(requireAssetId(item), "video", item.id);
  if (!isHidden(track)) drawVisual(walk, item, path, 0);
};

const COLLECTORS: { [K in TimelineItem["kind"]]: Collect<K> } = {
  graphics: collectOverlay,
  caption: collectOverlay,
  midi: checkMidi,
  audio: collectAudio,
  video: collectVideo,
  image: collectImage,
};

// Walks the tracks in order: tracks[0] is the bottom layer.
function collectItems(
  sequence: Sequence,
  project: Project,
  media: ReadonlyMap<string, MediaInfo>,
  ctx: ItemContext,
): CollectedItems {
  const { W, H, rateText, dur } = ctx;
  const out: CollectedItems = {
    inputs: [],
    chains: [`color=c=black:s=${W}x${H}:r=${rateText}:d=${dur}[base]`],
    last: "base",
    overlays: [],
    audioSources: [],
  };
  const walk: Walk = {
    ctx,
    assetFor: assetLookup(project, media),
    audible: audibility(sequence),
    out,
  };
  for (const track of sequence.tracks)
    for (const item of track.items)
      (COLLECTORS[item.kind] as Collect<TimelineItem["kind"]>)(walk, track, item);
  return out;
}

// The rawvideo stdin input the graphics are drawn into, overlaid on `last` as one layer.
function graphicsInput(
  overlays: OverlayItem[],
  index: number,
  W: number,
  H: number,
  rateText: string,
  last: string,
  lut: string | null,
): { input: string[]; graphics: GraphicsInput; chains: string[] } {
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
      inputIndex: index,
      endFrame: Math.max(...overlays.map((o) => o.range.out.value)),
      items: overlays,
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
  const us = (frames: number) => framesToMicroseconds(frames, rate, "nearestTiesAwayFromZero");
  const durationFrames = sequenceEndFrame(sequence);
  if (durationFrames === 0)
    throw new RenderPlanError("empty_sequence", `sequence "${sequence.name}" has no items`);
  const dur = seconds(us(durationFrames));
  const { width: W, height: H } = renderSize(sequence.width, sequence.height, quality);

  const lut = options.grade?.lutPath ?? null;
  const ctx = { W, H, rateText, quality, us, dur, lut };
  const collected = collectItems(sequence, project, media, ctx);
  const { inputs, chains, overlays, audioSources } = collected;
  let last = collected.last;
  let graphics: GraphicsInput | null = null;
  if (overlays.length > 0) {
    const graphicsLut = options.grade?.graphics ? lut : null;
    const g = graphicsInput(overlays, inputs.length, W, H, rateText, last, graphicsLut);
    inputs.push(g.input);
    graphics = g.graphics;
    chains.push(...g.chains);
    last = "g";
  }
  const pix = encoderPixFmt(quality === "draft" ? DRAFT_ENCODER : encoder);
  chains.push(`[${last}]${colorFilter(pix)}[vout]`);
  const videoFilter = chains.join(";");

  const audioBase = inputs.length;
  const audioOptions = { base: audioBase, json: false, loudness, dur };
  const audio = compileAudio(audioSources, sequence, audioOptions);

  return {
    width: W,
    height: H,
    inputs,
    graphics,
    videoFilter,
    audio,
    args({ measured, threads } = {}) {
      const a = measured
        ? compileAudio(audioSources, sequence, { ...audioOptions, measured })
        : audio;
      const graph = a ? `${videoFilter};${a.filter}` : videoFilter;
      const threadArgs = threads ? ["-filter_complex_threads", String(threads)] : [];
      return [
        ...threadArgs,
        ...inputs.flat(),
        ...(a?.inputs.flat() ?? []),
        "-filter_complex",
        graph,
        "-map",
        "[vout]",
        ...(a ? ["-map", "[amix]", "-c:a", "aac", "-b:a", AUDIO_BITRATE] : []),
        ...(quality === "draft" ? draftCodecArgs() : encoderCodecArgs(encoder)),
        "-threads",
        String(ENCODER_THREADS),
        "-t",
        dur,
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
    measureArgs() {
      const a = compileAudio(audioSources, sequence, { ...audioOptions, base: 0, json: true });
      if (!a) return null;
      return [...a.inputs.flat(), "-filter_complex", a.filter, "-map", "[amix]", "-f", "null", "-"];
    },
  };
}
