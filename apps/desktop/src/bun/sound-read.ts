// Reads a sound effect, a song and a voice from the analysis cache for the sound tools.
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  framesToSeconds,
  itemFrameAt,
  type Project,
  type Sequence,
  type ToneScoreWord,
} from "@ummea/core";
import type { ViewFramesDeps } from "./frame-tools";
import { CACHE_FILES } from "./media-cache";
import {
  findItem,
  songAssetId,
  songChords,
  songKey,
  songPlayback,
  songTempo,
  type Song,
  type SoundInfo,
} from "./sound-notes";
import { isPartError, partReason, pickAsset, type VideoToolsContext } from "./video-shared";

export function createSoundReaders(ctx: VideoToolsContext, analyse: ViewFramesDeps["analyse"]) {
  const readSound = async (
    project: Project,
    assetId: string,
    notes: string[],
    signal?: AbortSignal,
  ): Promise<SoundInfo> => {
    const asset = pickAsset(project, assetId);
    const result = await analyse(asset.path, ["music"], signal);
    signal?.throwIfAborted();
    if (result.durationS === null)
      throw new Error(`Asset ${assetId} has no readable length. Tell the user.`);
    const durationUs = Math.round(result.durationS * 1e6);
    const music = result.music;
    if (!music || isPartError(music)) {
      notes.push(
        `Asset ${assetId}: analysis failed (${partReason(music && isPartError(music) ? music : undefined)}); placed from its file start, not tuned.`,
      );
      return { assetId, path: asset.path, durationUs, transientUs: 0, attack: false, tone: null };
    }
    const first = music.onsetsUs[0];
    if (first === undefined)
      notes.push(`Asset ${assetId}: no attack found; its file start is the transient.`);
    const attack = first !== undefined && first < durationUs;
    const transientUs = attack ? first : 0;
    return { assetId, path: asset.path, durationUs, transientUs, attack, tone: music.tone };
  };

  const readSong = async (
    project: Project,
    sequence: Sequence,
    itemId: string,
    signal?: AbortSignal,
  ): Promise<Song> => {
    const item = findItem(sequence, itemId);
    const assetId = songAssetId(item);
    if (!assetId)
      throw new Error(`Item ${itemId} plays no asset. Pass the audio or video item of the song.`);
    const asset = pickAsset(project, assetId);
    const result = await analyse(asset.path, ["beats", "music"], signal);
    signal?.throwIfAborted();
    const { beats, music } = result;
    if (!beats || isPartError(beats))
      throw new Error(
        `Beat detection failed (${partReason(beats)}). Tell the user; place by frame without musicItemId.`,
      );
    const frameAt = itemFrameAt(item, sequence.rate);
    const mapped = (list: readonly number[]) =>
      list.map(frameAt).filter((f): f is number => f !== null);
    const played = music && !isPartError(music) ? music : null;
    const tone = played?.tone ?? null;
    const { shift, detune, ratio } = songPlayback(item);
    const key = songKey(tone, shift);
    const chords = songChords(played?.chords ?? [], item, sequence.rate, beats.beats, shift);
    return {
      frames: {
        beats: mapped(beats.beats),
        downbeats: mapped(beats.downbeats),
        sections: played ? mapped(played.sectionsUs.map((us) => us / 1e6)) : [],
      },
      key,
      chords,
      detune: key || chords.length ? detune : 0,
      tempoBpm: songTempo(beats.tempoBpm, tone, ratio),
    };
  };

  // Voice words in timeline microseconds, from a cached transcript only (never paid here).
  const voiceWords = async (
    project: Project,
    sequence: Sequence,
    itemId: string,
    notes: string[],
    signal?: AbortSignal,
  ): Promise<ToneScoreWord[]> => {
    const item = findItem(sequence, itemId);
    const assetId = songAssetId(item);
    // The `in` check only narrows the type for sourceIn; songAssetId already ruled out other kinds.
    if (!assetId || !("sourceIn" in item))
      throw new Error(`Item ${itemId} plays no asset. Pass the voice's audio or video item.`);
    const asset = pickAsset(project, assetId);
    const probed = await analyse(asset.path, [], signal);
    if (!existsSync(join(ctx.cacheDir, probed.digest, CACHE_FILES.transcript))) {
      notes.push(
        `No transcript cached for asset ${assetId}; call read_transcript on it, then score_tones again to keep notes off the voice.`,
      );
      return [];
    }
    const transcript = (await analyse(asset.path, ["transcript"], signal)).transcript;
    if (!transcript || isPartError(transcript)) {
      notes.push(
        `Transcript for asset ${assetId} unreadable (${partReason(transcript && isPartError(transcript) ? transcript : undefined)}); placed without the voice.`,
      );
      return [];
    }
    const seconds = (f: number) => framesToSeconds(f, sequence.rate);
    const ratio = item.kind === "audio" ? (item.timeRatio ?? 1) : 1;
    const inS = seconds(item.range.in.value);
    const outS = seconds(item.range.out.value);
    const srcS = seconds(item.sourceIn.value);
    const at = (ms: number) => inS + (ms / 1000 - srcS) * ratio;
    return transcript.words
      .map((w) => ({
        text: w.text,
        startUs: Math.round(at(w.startMs) * 1e6),
        endUs: Math.round(at(w.endMs) * 1e6),
      }))
      .filter((w) => w.endUs > inS * 1e6 && w.startUs < outS * 1e6);
  };

  return { readSound, readSong, voiceWords };
}
