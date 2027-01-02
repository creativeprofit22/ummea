// The level place_sounds gives an effect when none is asked for: the style's distance under the loudest
// other sound in the sequence, whatever that is: a voice, a song or a clip's own sound.
import {
  audibility,
  DEFAULT_BUILD,
  effectGainDb,
  effectHeadroomDb,
  itemAssetId,
  type Project,
  type ReadonlyStylePreset,
  sampleKeyframes,
  type Sequence,
  type TimelineItem,
} from "@ummea/core";
import { paddedLoudness, SILENT_CLIP_LUFS } from "./clip-sound";
import { toolsFor } from "./ffmpeg";
import type { ViewFramesDeps } from "./frame-tools";
import { isPartError, pickAsset, round2, type VideoToolsContext } from "./video-shared";

type Asset = Project["assets"][number];

// The most an item's volume keys add while it plays, in milli-dB; 0 without any.
function loudestKeyedGain(item: TimelineItem): number {
  const keys = ("soundKeys" in item && item.soundKeys) || [];
  const gains = keys.filter((key) => key.property === "gainMilliDecibels");
  const first = gains[0];
  if (!first) return 0;
  // Values hold outside the keys; between them every frame counts, as a spring overshoots its keys.
  const end = item.range.out.value - item.range.in.value - 1;
  const to = Math.min(gains.at(-1)!.frame, end);
  let loudest = -Infinity;
  for (let frame = Math.min(first.frame, end); frame <= to; frame++)
    loudest = Math.max(loudest, sampleKeyframes(gains, "gainMilliDecibels", frame)!);
  return loudest;
}

export function createSoundLevels(ctx: VideoToolsContext, analyse: ViewFramesDeps["analyse"]) {
  // Null when nothing can be heard or it can't be read.
  const lufsOf = async (asset: Asset, signal?: AbortSignal): Promise<number | null> => {
    if (asset.soundLufs !== undefined) return asset.soundLufs;
    const { loudness } = await analyse(asset.path, ["loudness"], signal);
    signal?.throwIfAborted();
    if (!loudness || isPartError(loudness)) return null;
    if (loudness.integratedLufs !== null) return loudness.integratedLufs;
    const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
    const options = { log: ctx.log, ...(signal ? { signal } : {}) };
    return paddedLoudness(ffmpeg, asset.path, options);
  };

  // The loudest sound on the other tracks as it plays, its item, keyed and track levels included.
  const loudestOther = async (
    project: Project,
    sequence: Sequence,
    trackId: string,
    signal?: AbortSignal,
  ): Promise<number | null> => {
    const audible = audibility(sequence);
    const gains = new Map<string, number>();
    for (const track of sequence.tracks) {
      if (track.id === trackId || !audible(track)) continue;
      const trackGain = track.kind === "audio" ? (track.gainMilliDecibels ?? 0) : 0;
      for (const item of track.items) {
        const assetId = itemAssetId(item);
        if (!assetId || !("gainMilliDecibels" in item)) continue;
        const gain = (item.gainMilliDecibels + loudestKeyedGain(item) + trackGain) / 1000;
        gains.set(assetId, Math.max(gain, gains.get(assetId) ?? -Infinity));
      }
    }
    let loudest: number | null = null;
    for (const [assetId, gain] of gains) {
      const own = await lufsOf(pickAsset(project, assetId), signal);
      // One turned down to nothing (-96 dB) is no reference.
      if (own !== null && own + gain > SILENT_CLIP_LUFS)
        loudest = Math.max(loudest ?? -Infinity, own + gain);
    }
    return loudest;
  };

  // Gain for each asset at a frame, and a line that says what it was measured against.
  return async (
    project: Project,
    sequence: Sequence,
    trackId: string,
    mix: ReadonlyStylePreset["mix"],
    assetIds: readonly string[],
    notes: string[],
    signal?: AbortSignal,
  ) => {
    const other = await loudestOther(project, sequence, trackId, signal);
    const reference = other ?? mix.integratedLufs;
    const own = new Map<string, number | null>();
    for (const assetId of new Set(assetIds)) {
      const lufs = await lufsOf(pickAsset(project, assetId), signal);
      own.set(assetId, lufs);
      if (lufs === null) notes.push(`Asset ${assetId}: loudness unknown, so its level is 0 dB.`);
    }
    const against = other === null ? "the style's target" : "the loudest other sound";
    const range = `${mix.sfxHeadroomCalmDb} (calm) to ${mix.sfxHeadroomExcitedDb} dB (excited, by the plan's energy)`;
    return {
      about: `Levels without gainDb: ${range} under ${against}, ${round2(reference)} LUFS.`,
      at: (assetId: string, frame: number) => {
        const lufs = own.get(assetId) ?? null;
        if (lufs === null) return 0;
        return effectGainDb(reference, effectHeadroomDb(mix, sequence.plan, frame), lufs);
      },
    };
  };
}
