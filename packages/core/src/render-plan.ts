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
  type Duck,
  type LoudnessMeasured,
  type LoudnessTarget,
} from "./render-audio";
import { seconds } from "./render-format";
import type { StretchParams } from "./stretch";
import {
  itemInput,
  lut3d,
  transitionChains,
  videoItemChains,
  type ChainMember,
  type Fit,
  type Focus,
  type VideoContext,
} from "./render-video";
import { rationalTimeToMicroseconds, sequenceUs } from "./time";
import {
  itemAssetId,
  sequenceEndFrame,
  shortfall,
  sourceFrames,
  tailHandleFrames,
  transitionWindow,
} from "./timeline";
import type { Project, Sequence, TimelineItem, Track, Transition } from "./timeline";
import { hasTransitions } from "./timeline-items";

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

type RenderPlanErrorCode =
  | "nested_sequence_unsupported"
  | "midi_needs_stem"
  | "missing_media"
  | "empty_sequence"
  | "unknown_sequence"
  | "not_enough_handle"
  | "stretch_not_prepared";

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

// One stretched audio item: its source window (handles included) and the length it plays over.
export type StretchJob = {
  itemId: string;
  path: string;
  sourceInUs: number;
  sourceLenUs: number;
  outLenUs: number;
  sampleRate: number;
  params: StretchParams;
};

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
  lottie: Record<string, string>;
  audioSources: { trackId: string; source: AudioSource }[];
  stretchJobs: Omit<StretchJob, "sampleRate">[];
};

type ItemOf<K extends TimelineItem["kind"]> = Extract<TimelineItem, { kind: K }>;
type AssetFor = (
  assetId: string,
  need: "video" | "audio",
  itemId: string,
) => { path: string; info: MediaInfo };

// The transitions of the track being walked, by the item they leave and the item they enter.
type Links = {
  items: ReadonlyMap<string, TimelineItem>;
  outgoing: ReadonlyMap<string, Transition>;
  incoming: ReadonlyMap<string, Transition>;
};

type Walk = {
  ctx: ItemContext;
  assetFor: AssetFor;
  lottiePath: (assetId: string, itemId: string) => string;
  audible: (t: Track) => boolean;
  out: CollectedItems;
  media: ReadonlyMap<string, MediaInfo>;
  rate: Sequence["rate"];
  links: Links;
  stretched: ReadonlyMap<string, string>;
  // Items already drawn as part of a transition chain.
  drawn: Set<string>;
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
  if (isHidden(track)) return;
  walk.out.overlays.push(item);
  if (item.kind !== "graphics") return;
  for (const layer of item.layers)
    if (layer.kind === "lottie")
      walk.out.lottie[layer.assetId] = walk.lottiePath(layer.assetId, item.id);
}

function lottieLookup(project: Project): Walk["lottiePath"] {
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  return (assetId, itemId) => {
    const asset = assets.get(assetId);
    if (asset?.media !== "lottie")
      throw new RenderPlanError("missing_media", `item ${itemId}: no Lottie asset ${assetId}`);
    return inputPath(asset.path);
  };
}

const checkMidi: Collect<"midi"> = (walk, track, item) => {
  if (!walk.audible(track)) return;
  throw new RenderPlanError(
    "midi_needs_stem",
    `MIDI item ${item.id} needs a rendered audio stem before it can be mixed`,
  );
};

function trackLinks(track: Track): Links {
  const transitions = hasTransitions(track) ? track.transitions : [];
  return {
    items: new Map(track.items.map((item) => [item.id, item])),
    outgoing: new Map(transitions?.map((t) => [t.fromItemId, t])),
    incoming: new Map(transitions?.map((t) => [t.toItemId, t])),
  };
}

// Source after the out point that a transition reads, re-checked against the probed length.
function tailFor(walk: Walk, item: TimelineItem, transition: Transition): number {
  const { tail } = transitionWindow(transition.durationFrames);
  const assetId = itemAssetId(item);
  const info = assetId === null ? undefined : walk.media.get(assetId);
  const have = tailHandleFrames(item, info?.durationUs, walk.rate);
  if (item.kind !== "image" && have !== null && have < tail)
    throw new RenderPlanError("not_enough_handle", shortfall(tail, have, "after", item.id));
  return tail;
}

const sourceStartUs = (item: ItemOf<"video" | "audio">, head: number) =>
  rationalTimeToMicroseconds(
    { ...item.sourceIn, value: item.sourceIn.value - sourceFrames(item, head) },
    "nearestTiesAwayFromZero",
  );

function hasSound(walk: Walk, track: Track, item: TimelineItem | undefined): boolean {
  if (!item || !walk.audible(track)) return false;
  if (item.kind === "audio") return true;
  const assetId = item.kind === "video" ? itemAssetId(item) : null;
  return assetId !== null && (walk.media.get(assetId)?.audio.length ?? 0) > 0;
}

// Crossfade handles for an item's sound: only where the neighbour across the cut has sound too,
// otherwise that side is a hard cut.
function soundLink(
  walk: Walk,
  track: Track,
  item: ItemOf<"video" | "audio">,
): Pick<AudioSource, "id" | "sourceInUs" | "handles" | "crossfadeNext"> {
  const into = walk.links.incoming.get(item.id);
  const outOf = walk.links.outgoing.get(item.id);
  const fromSound = !!into && hasSound(walk, track, walk.links.items.get(into.fromItemId));
  const toSound = !!outOf && hasSound(walk, track, walk.links.items.get(outOf.toItemId));
  const head = fromSound ? transitionWindow(into.durationFrames).head : 0;
  const tail = toSound ? tailFor(walk, item, outOf) : 0;
  return {
    id: item.id,
    sourceInUs: sourceStartUs(item, head),
    ...(head + tail > 0 ? { handles: { head, tail } } : {}),
    ...(toSound ? { crossfadeNext: outOf.toItemId } : {}),
  };
}

function stretchParams(item: ItemOf<"audio">): StretchParams | null {
  const { pitchSemitones = 0, formant, timeRatio = 1 } = item;
  if (pitchSemitones === 0 && timeRatio === 1 && (formant?.semitones ?? 0) === 0) return null;
  return {
    ...(pitchSemitones !== 0 ? { pitchSemitones } : {}),
    ...(formant ? { formant } : {}),
    ...(timeRatio !== 1 ? { timeRatio } : {}),
  };
}

// The stretch job of an audio item reading `path` (handles in frames), or null when it plays as is.
// Exported so sound placement can prepare (and re-measure) the same cached file the render uses.
export function audioStretchJob(
  item: ItemOf<"audio">,
  path: string,
  rate: Sequence["rate"],
  handles = { head: 0, tail: 0 },
): Omit<StretchJob, "sampleRate"> | null {
  const params = stretchParams(item);
  if (!params) return null;
  const us = sequenceUs(rate);
  const { head, tail } = handles;
  const played = head + item.range.out.value - item.range.in.value + tail;
  return {
    itemId: item.id,
    path,
    sourceInUs: sourceStartUs(item, head),
    sourceLenUs: us(sourceFrames(item, played)),
    outLenUs: us(item.range.out.value + tail) - us(item.range.in.value - head),
    params,
  };
}

// A stretched item plays its prepared file from 0; until then it carries the params and the job.
function stretchSource(walk: Walk, item: ItemOf<"audio">, source: AudioSource): AudioSource {
  const job = audioStretchJob(item, source.path, walk.rate, source.handles);
  if (!job) return source;
  const params = job.params;
  walk.out.stretchJobs.push(job);
  const prepared = walk.stretched.get(item.id);
  return prepared ? { ...source, path: prepared, sourceInUs: 0 } : { ...source, stretch: params };
}

const collectAudio: Collect<"audio"> = (walk, track, item) => {
  if (!walk.audible(track)) return;
  const { path } = walk.assetFor(requireAssetId(item), "audio", item.id);
  const source: AudioSource = {
    path,
    range: item.range,
    gain: item.gainMilliDecibels,
    ...(item.fades ? { fades: item.fades } : {}),
    ...(item.voiceCleanup ? { cleanup: true } : {}),
    ...soundLink(walk, track, item),
  };
  walk.out.audioSources.push({ trackId: track.id, source: stretchSource(walk, item, source) });
};

// A video item's own sound joins the mix when its track is audible and the file has audio.
function collectClipAudio(
  walk: Walk,
  track: Track,
  item: ItemOf<"video">,
  path: string,
  info: MediaInfo,
): void {
  if (!walk.audible(track) || info.audio.length === 0) return;
  walk.out.audioSources.push({
    trackId: track.id,
    source: {
      path,
      range: item.range,
      gain: item.gainMilliDecibels,
      ...(item.voiceCleanup ? { cleanup: true } : {}),
      ...soundLink(walk, track, item),
    },
  });
}

function drawVisual(
  walk: Walk,
  item: ItemOf<"video" | "image">,
  path: string,
  sourceInUs: number,
): void {
  const { us } = walk.ctx;
  const startUs = us(item.range.in.value);
  const lenUs = us(item.range.out.value) - startUs;
  const input = itemInput(item.kind, path, sourceInUs, lenUs);
  emit(walk.out, videoItemChains(item, walk.out.inputs.length, videoCtx(walk, input)));
}

function videoCtx(walk: Walk, input: string[]): VideoContext {
  const { dur: _dur, ...ctx } = walk.ctx;
  return { ...ctx, input, last: walk.out.last };
}

function emit(out: Walk["out"], built: { inputs: string[][]; chains: string[]; last: string }) {
  out.inputs.push(...built.inputs);
  out.chains.push(...built.chains);
  out.last = built.last;
}

// A run of items joined by transitions, drawn once, where its first item in track order is met.
function drawChain(walk: Walk, item: ItemOf<"video" | "image">): void {
  if (walk.drawn.has(item.id)) return;
  const { links } = walk;
  let first: TimelineItem = item;
  for (let t = links.incoming.get(first.id); t; t = links.incoming.get(first.id))
    first = links.items.get(t.fromItemId)!;
  const members: ChainMember[] = [];
  for (let m: TimelineItem | undefined = first; m;) {
    if (m.kind !== "video" && m.kind !== "image") break;
    const into = links.incoming.get(m.id);
    const outOf = links.outgoing.get(m.id);
    const head = into ? transitionWindow(into.durationFrames).head : 0;
    const tail = outOf ? tailFor(walk, m, outOf) : 0;
    const { path } = walk.assetFor(requireAssetId(m), "video", m.id);
    const sourceInUs = m.kind === "video" ? sourceStartUs(m, head) : 0;
    members.push({ item: m, path, sourceInUs, head, tail, into: into ?? null });
    walk.drawn.add(m.id);
    m = outOf ? links.items.get(outOf.toItemId) : undefined;
  }
  emit(walk.out, transitionChains(members, walk.out.inputs.length, videoCtx(walk, [])));
}

const linked = (walk: Walk, item: TimelineItem) =>
  walk.links.incoming.has(item.id) || walk.links.outgoing.has(item.id);

const collectVideo: Collect<"video"> = (walk, track, item) => {
  const { path, info } = walk.assetFor(requireAssetId(item), "video", item.id);
  collectClipAudio(walk, track, item, path, info);
  if (isHidden(track)) return;
  if (linked(walk, item)) drawChain(walk, item);
  else drawVisual(walk, item, path, sourceStartUs(item, 0));
};

const collectImage: Collect<"image"> = (walk, track, item) => {
  const { path } = walk.assetFor(requireAssetId(item), "video", item.id);
  if (isHidden(track)) return;
  if (linked(walk, item)) drawChain(walk, item);
  else drawVisual(walk, item, path, 0);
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
  stretched: ReadonlyMap<string, string>,
): CollectedItems {
  const { W, H, rateText, dur } = ctx;
  const out: CollectedItems = {
    inputs: [],
    chains: [`color=c=black:s=${W}x${H}:r=${rateText}:d=${dur}[base]`],
    last: "base",
    overlays: [],
    lottie: {},
    audioSources: [],
    stretchJobs: [],
  };
  const walk: Walk = {
    ctx,
    assetFor: assetLookup(project, media),
    lottiePath: lottieLookup(project),
    audible: audibility(sequence),
    out,
    media,
    rate: sequence.rate,
    links: trackLinks({ id: "", kind: "caption", items: [] }),
    stretched,
    drawn: new Set(),
  };
  for (const track of sequence.tracks) {
    walk.links = trackLinks(track);
    for (const item of track.items)
      (COLLECTORS[item.kind] as Collect<TimelineItem["kind"]>)(walk, track, item);
  }
  return out;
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
      endFrame: Math.max(...overlays.map((o) => o.range.out.value)),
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
  const frame = options.frame ?? null;
  const base = frame ? ASPECT_PRESETS[frame.aspect] : sequence;
  const { width: W, height: H } = renderSize(base.width, base.height, quality);

  const lut = options.grade?.lutPath ?? null;
  const fit = frame ? { fit: frame.fit, ...(frame.focus ? { focus: frame.focus } : {}) } : {};
  const ctx = { W, H, rateText, quality, us, dur, lut, ...fit };
  const collected = collectItems(sequence, project, media, ctx, options.stretched ?? new Map());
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
    );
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
