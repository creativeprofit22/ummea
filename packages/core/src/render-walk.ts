// Shared state and lookups for walking a sequence's tracks into a render plan (render-plan.ts).
import { inputPath, type MediaInfo } from "./media";
import type { OverlayItem } from "./draw";
import type { leaderAttacher } from "./follow";
import type { AudioSource } from "./render-audio";
import type { StretchParams } from "./stretch";
import type { VideoContext } from "./render-video";
import { rationalTimeToMicroseconds } from "./time";
import {
  itemAssetId,
  shortfall,
  sourceFrames,
  tailHandleFrames,
  transitionWindow,
} from "./timeline";
import type { Project, Sequence, TimelineItem, Track, Transition } from "./timeline";
import { hasTransitions } from "./timeline-items";

type RenderPlanErrorCode =
  | "nested_sequence_unsupported"
  | "midi_needs_stem"
  | "missing_media"
  | "empty_sequence"
  | "unknown_sequence"
  | "not_enough_handle"
  | "stretch_not_prepared"
  | "bad_range";

export class RenderPlanError extends Error {
  constructor(
    readonly code: RenderPlanErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RenderPlanError";
  }
}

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

export type ItemContext = Omit<VideoContext, "input" | "last" | "source"> & { dur: string };

// Sequence frames to render, out exclusive; null renders the whole sequence.
export type FrameRange = { inFrame: number; outFrame: number };

export type CollectedItems = {
  inputs: string[][];
  chains: string[];
  last: string;
  // Graphics and captions between footage layers, bottom first: each band is overlaid where the
  // chain stood (`below`) when its first item was met; `at` is the chain index it goes in at.
  bands: GraphicsBand[];
  lottie: Record<string, string>;
  // Image file path by asset id, for every image texture drawn.
  textures: Record<string, string>;
  audioSources: { trackId: string; source: AudioSource }[];
  stretchJobs: Omit<StretchJob, "sampleRate">[];
};

export type GraphicsBand = { items: OverlayItem[]; at: number; below: string };
// Placeholder chain label of band k until render-plan.ts names the overlay outputs.
export const bandLabel = (k: number) => `g#${k}`;

export type ItemOf<K extends TimelineItem["kind"]> = Extract<TimelineItem, { kind: K }>;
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

export type Walk = {
  ctx: ItemContext;
  assetFor: AssetFor;
  lottiePath: (assetId: string, itemId: string) => string;
  texturePath: (assetId: string, itemId: string) => string;
  audible: (t: Track) => boolean;
  out: CollectedItems;
  media: ReadonlyMap<string, MediaInfo>;
  rate: Sequence["rate"];
  links: Links;
  stretched: ReadonlyMap<string, string>;
  // Items already drawn as part of a transition chain.
  drawn: Set<string>;
  range: FrameRange | null;
  withLeader: ReturnType<typeof leaderAttacher>;
};

// Whether frames [from, to) show inside the range; no range means the whole timeline.
export const overlaps = (range: FrameRange | null | undefined, from: number, to: number) =>
  !range || (from < range.outFrame && to > range.inFrame);

export type Collect<K extends TimelineItem["kind"]> = (
  walk: Walk,
  track: Track,
  item: ItemOf<K>,
) => void;

const nestedError = (itemId: string) =>
  new RenderPlanError(
    "nested_sequence_unsupported",
    `item ${itemId} uses a nested sequence, which render does not support yet`,
  );

export const isHidden = (track: Track) => track.kind !== "audio" && !!track.hidden;

export function assetLookup(project: Project, media: ReadonlyMap<string, MediaInfo>): AssetFor {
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
export function audibility(sequence: Sequence): (t: Track) => boolean {
  const anySolo = sequence.tracks.some((t) => t.kind === "audio" && t.solo);
  return (t) => {
    if (t.kind === "audio") return !t.muted && (!anySolo || !!t.solo);
    return t.kind === "video" && !anySolo;
  };
}

// The asset a video, image or audio item plays; graphics, caption and midi never get here,
// so null means a nested sequence.
export function requireAssetId(item: ItemOf<"video" | "image" | "audio">): string {
  const assetId = itemAssetId(item);
  if (assetId === null) throw nestedError(item.id);
  return assetId;
}

// Paths of the Lottie files and texture images graphics layers draw.
export function assetPathLookup(
  project: Project,
  media: "lottie" | "image",
  label: string,
): Walk["lottiePath"] {
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  return (assetId, itemId) => {
    const asset = assets.get(assetId);
    if (asset?.media !== media)
      throw new RenderPlanError("missing_media", `item ${itemId}: no ${label} asset ${assetId}`);
    return inputPath(asset.path);
  };
}

export function trackLinks(track: Track): Links {
  const transitions = hasTransitions(track) ? track.transitions : [];
  return {
    items: new Map(track.items.map((item) => [item.id, item])),
    outgoing: new Map(transitions?.map((t) => [t.fromItemId, t])),
    incoming: new Map(transitions?.map((t) => [t.toItemId, t])),
  };
}

// Source after the out point that a transition reads, re-checked against the probed length.
export function tailFor(walk: Walk, item: TimelineItem, transition: Transition): number {
  const { tail } = transitionWindow(transition.durationFrames);
  const assetId = itemAssetId(item);
  const info = assetId === null ? undefined : walk.media.get(assetId);
  const have = tailHandleFrames(item, info?.durationUs, walk.rate);
  if (item.kind !== "image" && have !== null && have < tail)
    throw new RenderPlanError("not_enough_handle", shortfall(tail, have, "after", item.id));
  return tail;
}

export const sourceStartUs = (item: ItemOf<"video" | "audio">, head: number) =>
  rationalTimeToMicroseconds(
    { ...item.sourceIn, value: item.sourceIn.value - sourceFrames(item, head) },
    "nearestTiesAwayFromZero",
  );
