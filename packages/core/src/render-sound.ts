// Sound for a render plan: audio items, a video clip's own sound, crossfade handles and stretch jobs.
import type { MediaInfo } from "./media";
import type { AudioSource } from "./render-audio";
import type { StretchParams } from "./stretch";
import { sequenceUs } from "./time";
import { itemAssetId, sourceFrames, transitionWindow } from "./timeline";
import type { Sequence, TimelineItem, Track } from "./timeline";
import {
  RenderPlanError,
  requireAssetId,
  sourceStartUs,
  tailFor,
  type Collect,
  type ItemOf,
  type StretchJob,
  type Walk,
} from "./render-walk";

export const checkMidi: Collect<"midi"> = (walk, track, item) => {
  if (!walk.audible(track)) return;
  throw new RenderPlanError(
    "midi_needs_stem",
    `MIDI item ${item.id} needs a rendered audio stem before it can be mixed`,
  );
};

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

// Absent when the item sets none of it, so its chain stays as it always was.
function soundShape(item: ItemOf<"video" | "audio">, info: MediaInfo): Pick<AudioSource, "shape"> {
  const { soundKeys, panPermille, tone, room } = item;
  if (!soundKeys?.length && !panPermille && !tone && !room) return {};
  return {
    shape: {
      ...(soundKeys?.length ? { keys: soundKeys } : {}),
      ...(panPermille ? { pan: panPermille } : {}),
      ...(tone ? { tone } : {}),
      ...(room ? { room } : {}),
      ...(info.audio[0]?.mono ? { mono: true } : {}),
    },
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

export const collectAudio: Collect<"audio"> = (walk, track, item) => {
  if (!walk.audible(track)) return;
  const { path, info } = walk.assetFor(requireAssetId(item), "audio", item.id);
  const source: AudioSource = {
    path,
    range: item.range,
    gain: item.gainMilliDecibels,
    ...(item.fades ? { fades: item.fades } : {}),
    ...(item.voiceCleanup ? { cleanup: true } : {}),
    ...soundShape(item, info),
    ...soundLink(walk, track, item),
  };
  walk.out.audioSources.push({ trackId: track.id, source: stretchSource(walk, item, source) });
};

// A video item's own sound joins the mix when its track is audible and the file has audio.
export function collectClipAudio(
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
      ...soundShape(item, info),
      ...soundLink(walk, track, item),
    },
  });
}
