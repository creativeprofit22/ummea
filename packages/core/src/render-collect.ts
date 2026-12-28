// Walks a sequence's tracks into FFmpeg inputs, video chains, overlays and audio sources.
import type { MediaInfo } from "./media";
import type { OverlayItem } from "./draw";
import { leaderAttacher } from "./follow";
import {
  itemInput,
  transitionChains,
  videoItemChains,
  type ChainMember,
  type VideoContext,
} from "./render-video";
import { transitionWindow } from "./timeline";
import type { Project, Sequence, TimelineItem, Track } from "./timeline";
import { checkMidi, collectAudio, collectClipAudio } from "./render-sound";
import {
  assetLookup,
  audibility,
  bandLabel,
  isHidden,
  assetPathLookup,
  overlaps,
  requireAssetId,
  sourceStartUs,
  tailFor,
  trackLinks,
  type CollectedItems,
  type FrameRange,
  type Collect,
  type ItemContext,
  type ItemOf,
  type Walk,
} from "./render-walk";

function collectOverlay(walk: Walk, track: Track, item: OverlayItem): void {
  if (isHidden(track) || !overlaps(walk.range, item.range.in.value, item.range.out.value)) return;
  const { out } = walk;
  const drawn = walk.withLeader(item);
  const band = out.bands.at(-1);
  // Items on tracks with no footage drawn between them share one band (one drawn layer).
  if (band && out.last === bandLabel(out.bands.length - 1)) band.items.push(drawn);
  else {
    out.bands.push({ items: [drawn], at: out.chains.length, below: out.last });
    out.last = bandLabel(out.bands.length - 1);
  }
  if (item.kind !== "graphics") return;
  for (const layer of item.layers)
    if (layer.kind === "lottie")
      walk.out.lottie[layer.assetId] = walk.lottiePath(layer.assetId, item.id);
    else if ("texture" in layer && layer.texture?.kind === "image") {
      const id = layer.texture.assetId;
      walk.out.textures[id] = walk.texturePath(id, item.id);
    }
}

function drawVisual(
  walk: Walk,
  item: ItemOf<"video" | "image">,
  path: string,
  sourceInUs: number,
  source: MediaInfo["video"],
): void {
  if (!overlaps(walk.range, item.range.in.value, item.range.out.value)) return;
  const { us } = walk.ctx;
  const startUs = us(item.range.in.value);
  const lenUs = us(item.range.out.value) - startUs;
  const input = itemInput(item.kind, path, sourceInUs, lenUs, source?.alphaDecoder);
  emit(
    walk.out,
    videoItemChains(item, walk.out.inputs.length, {
      ...videoCtx(walk, input),
      assumeBt709: source?.assumeBt709,
    }),
  );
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
    const { path, info } = walk.assetFor(requireAssetId(m), "video", m.id);
    const sourceInUs = m.kind === "video" ? sourceStartUs(m, head) : 0;
    const { alphaDecoder: decoder, assumeBt709 } = info.video ?? {};
    members.push({
      item: m,
      path,
      sourceInUs,
      head,
      tail,
      into: into ?? null,
      ...(decoder ? { decoder } : {}),
      ...(assumeBt709 ? { assumeBt709 } : {}),
    });
    walk.drawn.add(m.id);
    m = outOf ? links.items.get(outOf.toItemId) : undefined;
  }
  // Members are still checked above, so a range render fails exactly where the full one would.
  const last = members.at(-1)!.item;
  if (!overlaps(walk.range, first.range.in.value, last.range.out.value)) return;
  emit(walk.out, transitionChains(members, walk.out.inputs.length, videoCtx(walk, [])));
}

const linked = (walk: Walk, item: TimelineItem) =>
  walk.links.incoming.has(item.id) || walk.links.outgoing.has(item.id);

const collectVideo: Collect<"video"> = (walk, track, item) => {
  const { path, info } = walk.assetFor(requireAssetId(item), "video", item.id);
  collectClipAudio(walk, track, item, path, info);
  if (isHidden(track)) return;
  if (linked(walk, item)) drawChain(walk, item);
  else drawVisual(walk, item, path, sourceStartUs(item, 0), info.video);
};

const collectImage: Collect<"image"> = (walk, track, item) => {
  const { path, info } = walk.assetFor(requireAssetId(item), "video", item.id);
  if (isHidden(track)) return;
  if (linked(walk, item)) drawChain(walk, item);
  else drawVisual(walk, item, path, 0, info.video);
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
export function collectItems(
  sequence: Sequence,
  project: Project,
  media: ReadonlyMap<string, MediaInfo>,
  ctx: ItemContext,
  stretched: ReadonlyMap<string, string>,
  range: FrameRange | null = null,
): CollectedItems {
  const { W, H, rateText, dur } = ctx;
  const out: CollectedItems = {
    inputs: [],
    chains: [`color=c=black:s=${W}x${H}:r=${rateText}:d=${dur}[base]`],
    last: "base",
    bands: [],
    lottie: {},
    textures: {},
    audioSources: [],
    stretchJobs: [],
  };
  const walk: Walk = {
    ctx,
    assetFor: assetLookup(project, media),
    lottiePath: assetPathLookup(project, "lottie", "Lottie"),
    texturePath: assetPathLookup(project, "image", "texture image"),
    audible: audibility(sequence),
    out,
    media,
    rate: sequence.rate,
    links: trackLinks({ id: "", kind: "caption", items: [] }),
    stretched,
    drawn: new Set(),
    range,
    withLeader: leaderAttacher(
      sequence.tracks.flatMap((track) => track.items),
      sequence.camera,
    ),
  };
  for (const track of sequence.tracks) {
    walk.links = trackLinks(track);
    for (const item of track.items)
      (COLLECTORS[item.kind] as Collect<TimelineItem["kind"]>)(walk, track, item);
  }
  return out;
}
