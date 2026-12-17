// place_sounds and score_tones: sound effects with their transient on a cue frame, tuned to the
// song's key and stretched to its bars, then re-measured; a miss is a note, never an error.
// Descriptions and notes follow uimaxxxing methodology/11-microcopy.md "Agent-facing text".
import { existsSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { defineTool, type AgentTool, type ToolReturn } from "@ummea/agent";
import {
  AUDIO_TIME_RATIO_MAX,
  AUDIO_TIME_RATIO_MIN,
  DEFAULT_BUILD,
  ITEM_GAIN_DB_MAX,
  ITEM_GAIN_DB_MIN,
  MIN_KEY_CONFIDENCE,
  PITCH_CLASSES,
  SOUND_KINDS,
  SOUND_MAX_CUES,
  TONE_SCORE_MAX_NOTES,
  TONE_SCORE_MELODY_MAX_US,
  TONE_SCORE_TEXTURE_MIN_US,
  audioStretchJob,
  barUs,
  barsFit,
  beatGrid,
  chordTones,
  framesToSeconds,
  itemAssetId,
  itemFrameAt,
  layoutSounds,
  nearestShift,
  pitchIndex,
  planToneScore,
  resolveSequence,
  sequenceEndFrame,
  soundCommands,
  toneFitsKey,
  type KeyLike,
  type Project,
  type Sequence,
  type SoundCue,
  type SoundKind,
  type SoundPlacement,
  type TimelineItem,
  type ToneReading,
  type ToneScoreWord,
} from "@ummea/core";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import { analyseMusic } from "./audio-analysis";
import { elapsed, toolsFor } from "./ffmpeg";
import { CACHE_FILES } from "./media-cache";
import { prepareStretch } from "./render-stretch";
import type { ViewFramesDeps } from "./frame-tools";
import {
  isPartError,
  notFound,
  partReason,
  pickAsset,
  uuid,
  type VideoToolsContext,
} from "./video-shared";

const MAX_MEASURED = 16;
const MAX_SCORE_SOUNDS = 16;
const PAD_MIN_US = TONE_SCORE_TEXTURE_MIN_US;
const secs = (us: number) => `${us / 1_000_000} s`;

type Deps = Pick<ViewFramesDeps, "analyse"> & {
  load: () => { project: Project; revision: number };
};

type SoundInfo = {
  assetId: string;
  path: string;
  durationUs: number;
  transientUs: number;
  // False when the file start stands in for an attack the analysis didn't find.
  attack: boolean;
  tone: ToneReading | null;
};

type Song = {
  frames: { beats: number[]; downbeats: number[]; sections: number[] };
  key: KeyLike | null;
  tempoBpm: number | null;
};

const mod12 = (n: number) => ((n % 12) + 12) % 12;
const signedSt = (n: number) => `${n > 0 ? "+" : ""}${n} st`;
const sure = (tone: ToneReading | null) =>
  tone?.class === "tonal" && tone.key && tone.key.confidence >= MIN_KEY_CONFIDENCE
    ? tone.key
    : null;
const unclearKey = `No clear key measured for the song (confidence below ${MIN_KEY_CONFIDENCE})`;
const keyText = (key: KeyLike) => `${key.tonic} ${key.mode}`;
const frameUsOf = (sequence: Sequence) =>
  (1e6 * sequence.rate.denominator) / sequence.rate.numerator;
const cueLabel = (cue: SoundCue) => `f${cue.cueFrame} ${cue.assetId}`;

// A pad or stretched sound should play whole bars of the song; over a frame off is a note.
export function barNote(cue: SoundCue, song: Song | null, frameUs: number): string | null {
  if (!song?.tempoBpm || (cue.kind !== "pad" && cue.timeRatio === 1)) return null;
  const bar = barUs(song.tempoBpm);
  const bars = Math.round(cue.lengthFrames * frameUs) / bar;
  const off = Math.abs(bars - Math.round(bars)) * bar > frameUs;
  return off
    ? `${cueLabel(cue)}: plays ${bars.toFixed(2)} bars, not whole bars (trimmed or clipped).`
    : null;
}

// Only sounds whose attack was measured before processing are checked for it after.
export function attackNote(
  cue: SoundCue,
  sound: Pick<SoundInfo, "attack">,
  attackUs: number | undefined,
  expectUs: number,
  frameUs: number,
): string | null {
  if (!sound.attack) return null;
  if (attackUs === undefined) return `${cueLabel(cue)}: no attack measured after processing.`;
  if (!(Math.abs(attackUs - expectUs) > frameUs)) return null;
  return `${cueLabel(cue)}: attack measured ${Math.round((attackUs - expectUs) / 1000)} ms off the cue; move frame or pick a sharper sound.`;
}

export function keyNote(
  cue: SoundCue,
  sound: Pick<SoundInfo, "tone">,
  measured: ToneReading | null,
): string | null {
  const own = sure(sound.tone);
  if (!own || cue.semitones === 0) return null;
  const target = {
    tonic: PITCH_CLASSES[mod12(pitchIndex(own.tonic)! + cue.semitones)]!,
    mode: own.mode,
  };
  const fit = toneFitsKey(target, measured);
  // Noise or an unsure reading of a short, trimmed sound is not a miss.
  if (fit !== "wrong_key" && fit !== "wrong_mode") return null;
  const got = measured?.key ? keyText(measured.key) : (measured?.class ?? "silence");
  return `${cueLabel(cue)}: measured ${got} after the shift, wanted ${keyText(target)} (${fit}).`;
}

// The asset a song item plays; images and nested sequences are not songs.
export function songAssetId(item: TimelineItem): string | null {
  return item.kind === "audio" || item.kind === "video" ? itemAssetId(item) : null;
}

// How the item replays its song: whole-semitone pitch shift and time stretch.
export function songPlayback(item: TimelineItem): { shift: number; ratio: number } {
  if (item.kind !== "audio") return { shift: 0, ratio: 1 };
  return { shift: Math.round(item.pitchSemitones ?? 0), ratio: item.timeRatio ?? 1 };
}

// The song's key as heard after the item's shift, or null when the reading is unsure.
export function songKey(tone: ToneReading | null, shift: number): KeyLike | null {
  const read = sure(tone);
  if (!read) return null;
  return { tonic: PITCH_CLASSES[mod12(pitchIndex(read.tonic)! + shift)]!, mode: read.mode };
}

// Beat tracker tempo first, the tone reading's as fallback, scaled by the item's stretch.
export function songTempo(
  beatBpm: number | null,
  tone: ToneReading | null,
  ratio: number,
): number | null {
  const bpm = beatBpm ?? tone?.tempo?.bpm ?? null;
  return bpm === null ? null : bpm / ratio;
}

function findItem(sequence: Sequence, itemId: string): TimelineItem {
  for (const track of sequence.tracks) {
    const item = track.items.find((i) => i.id === itemId);
    if (item) return item;
  }
  throw new Error(notFound("item", `${itemId} in sequence ${sequence.id}`));
}

function audioTrack(sequence: Sequence, trackId: string) {
  const track = sequence.tracks.find((t) => t.id === trackId);
  if (!track || track.kind !== "audio")
    throw new Error(
      `No audio track ${trackId} in sequence ${sequence.id}. Add one with edit_timeline addTrack.`,
    );
  return track;
}

const withNotes = (text: string, notes: readonly string[]) =>
  notes.length ? `${text}\nNotes:\n${notes.join("\n")}` : text;

export function createSoundTools(ctx: VideoToolsContext, { analyse, load }: Deps): AgentTool[] {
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
    const { shift, ratio } = songPlayback(item);
    return {
      frames: {
        beats: mapped(beats.beats),
        downbeats: mapped(beats.downbeats),
        sections: played ? mapped(played.sectionsUs.map((us) => us / 1e6)) : [],
      },
      key: songKey(tone, shift),
      tempoBpm: songTempo(beats.tempoBpm, tone, ratio),
    };
  };

  // Applies the layout as one undo step, then prepares and measures each processed sound.
  const applyAndMeasure = async (
    label: string,
    // The revision the sequence was read at, so an edit made meanwhile fails as stale.
    baseRevision: number,
    sequence: Sequence,
    trackId: string,
    placements: SoundPlacement[],
    info: ReadonlyMap<string, SoundInfo>,
    song: Song | null,
    notes: string[],
    signal?: AbortSignal,
  ) => {
    const end = sequenceEndFrame(sequence);
    const cues = layoutSounds({
      placements,
      rate: sequence.rate,
      ...(end > 0 ? { endFrame: end } : {}),
    });
    if (cues.length === 0)
      return withNotes(
        `Nothing placed: every cue was at or past the sequence end (f${end}), a duplicate, or past its sound's attack.`,
        notes,
      );
    if (cues.length < placements.length)
      notes.push(
        `${placements.length - cues.length} cues dropped (past f${end}, or within a frame of another).`,
      );
    const commands = soundCommands(sequence, trackId, cues);
    const done = ctx.journal.apply(ctx.projectId, {
      baseRevision,
      commands,
      actor: "agent",
      runId: ctx.runId,
      label,
    });
    const items = commands.map((c) => (c.type === "addItem" ? c.item : null));
    await remeasure(sequence, cues, items, info, song, notes, signal);
    const rows = cues.map((c, i) => {
      const extra = [
        c.semitones !== 0 ? signedSt(c.semitones) : "",
        c.timeRatio !== 1 ? `x${c.timeRatio.toFixed(3)}` : "",
      ].filter(Boolean);
      return `f${c.cueFrame} ${c.assetId} item ${items[i]!.id} f${c.startFrame}-f${c.startFrame + c.lengthFrames}${extra.length ? ` ${extra.join(" ")}` : ""}`;
    });
    const head = `Placed ${cues.length} sounds as one undo step. Revision ${done.revision}. Rows: transient frame, asset, item, item frames.`;
    return withNotes(`${head}\n${rows.join("\n")}`, notes);
  };

  // Stretch and pitch one sound like the render, then check its attack and key.
  const measureCue = async (
    cue: SoundCue,
    item: TimelineItem,
    sound: SoundInfo,
    job: NonNullable<ReturnType<typeof audioStretchJob>>,
    sequence: Sequence,
    tools: Awaited<ReturnType<typeof toolsFor>>,
    notes: string[],
    signal?: AbortSignal,
  ) => {
    const frameUs = frameUsOf(sequence);
    const started = performance.now();
    try {
      const prepared = await prepareStretch(
        [{ ...job, sampleRate: sequence.audioSampleRate }],
        tools,
        {
          quality: "draft",
          outPath: "",
          toolsDir: ctx.toolsDir,
          log: ctx.log,
          cacheDir: ctx.cacheDir,
          ...(signal ? { signal } : {}),
        },
      );
      notes.push(...prepared.notes);
      const measured = await analyseMusic(tools.ffmpeg, prepared.stretched.get(item.id)!, {
        tmpDir: os.tmpdir(),
        log: ctx.log,
        ...(signal ? { signal } : {}),
        ...(ctx.run ? { run: ctx.run } : {}),
      });
      const expectUs = cue.transientAtUs - Math.round(cue.startFrame * frameUs);
      const found = [
        attackNote(cue, sound, measured.onsetsUs[0], expectUs, frameUs),
        keyNote(cue, sound, measured.tone),
      ];
      for (const note of found) if (note) notes.push(note);
    } catch (error) {
      signal?.throwIfAborted();
      notes.push(
        `${cueLabel(cue)}: re-measure failed (${(error as Error).message.split("\n")[0]}).`,
      );
    }
    ctx.log(`sound measure done in ${elapsed(started)} ms`);
  };

  const remeasure = async (
    sequence: Sequence,
    cues: readonly SoundCue[],
    items: readonly (TimelineItem | null)[],
    info: ReadonlyMap<string, SoundInfo>,
    song: Song | null,
    notes: string[],
    signal?: AbortSignal,
  ) => {
    const frameUs = frameUsOf(sequence);
    const seen = new Set<string>();
    let skipped = 0;
    const tools = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
    for (const [i, cue] of cues.entries()) {
      const item = items[i];
      const sound = info.get(cue.assetId)!;
      const bars = barNote(cue, song, frameUs);
      if (bars) notes.push(bars);
      if (item?.kind !== "audio") continue;
      const job = audioStretchJob(item, sound.path, sequence.rate);
      if (!job) continue;
      const combo = `${cue.assetId}|${item.sourceIn.value}|${cue.lengthFrames}|${cue.semitones}|${cue.timeRatio}`;
      if (seen.has(combo)) continue;
      if (seen.size >= MAX_MEASURED) {
        skipped++;
        continue;
      }
      seen.add(combo);
      await measureCue(cue, item, sound, job, sequence, tools, notes, signal);
    }
    if (skipped)
      notes.push(
        `Measured ${MAX_MEASURED} processed sounds; ${skipped} more were not re-measured.`,
      );
  };

  // Shift to the nearest chord tone of the song key; an explicit `semitones` wins.
  const tune = (
    sound: SoundInfo,
    key: KeyLike | null,
    semitones: number | undefined,
    label: string,
    notes: string[],
  ) => {
    const own = sure(sound.tone);
    if (semitones !== undefined) {
      if (key && own) {
        const pc = mod12(pitchIndex(own.tonic)! + semitones);
        const tones = chordTones(key);
        if (!tones.includes(pc))
          notes.push(
            `${label}: ${PITCH_CLASSES[pc]} is not a chord tone of ${keyText(key)} (${tones.map((t) => PITCH_CLASSES[t]).join(" ")}); ${signedSt(nearestShift(pitchIndex(own.tonic)!, tones).semitones)} would be.`,
          );
      }
      return semitones;
    }
    if (!key) return 0;
    if (!own) {
      notes.push(
        sound.tone?.class === "noise"
          ? `${label}: noise, not tuned.`
          : `${label}: no clear key, not tuned; pass semitones to tune it.`,
      );
      return 0;
    }
    return nearestShift(pitchIndex(own.tonic)!, chordTones(key)).semitones;
  };

  const soundSchema = z.object({
    assetId: uuid,
    frame: z.int().nonnegative(),
    kind: z.enum(SOUND_KINDS).optional(),
    semitones: z.number().min(-48).max(48).optional(),
    bars: z.int().min(1).max(64).optional(),
    gainDb: z.number().min(ITEM_GAIN_DB_MIN).max(ITEM_GAIN_DB_MAX).optional(),
  });

  // Both journaled sound tools read the project once, so the edit applies against that revision.
  const soundTool = <P extends z.ZodType<{ sequenceId: string; trackId: string }>>(
    name: string,
    description: string,
    parameters: P,
    body: (
      args: z.output<P>,
      read: { project: Project; revision: number; sequence: Sequence },
      signal: AbortSignal,
    ) => Promise<ToolReturn>,
  ) =>
    defineTool({
      name,
      description,
      parameters,
      effect: "write",
      tier: "auto",
      journaled: true,
      execute: (args, { signal }) =>
        guarded(async () => {
          const { project, revision } = load();
          const sequence = resolveSequence(project, args.sequenceId);
          audioTrack(sequence, args.trackId);
          return body(args, { project, revision, sequence }, signal);
        }),
    });

  const placeSounds = soundTool(
    "place_sounds",
    `Place sound effects so each attack lands in its \`frame\`, as one undo step (max ${SOUND_MAX_CUES}). With musicItemId: tuned to the song key, pads (>= ${secs(PAD_MIN_US)}) stretched to whole bars, snap to beats. Re-measured; misses come back as notes.`,
    z.object({
      sequenceId: uuid,
      trackId: uuid,
      musicItemId: uuid.optional(),
      snap: z.enum(["beat", "downbeat"]).optional(),
      sounds: z.array(soundSchema).min(1).max(SOUND_MAX_CUES),
    }),
    async (args, { project, revision, sequence }, signal) => {
      if (args.snap && !args.musicItemId)
        return failed("snap needs musicItemId: pass the song's item.");
      const notes: string[] = [];
      const song = args.musicItemId
        ? await readSong(project, sequence, args.musicItemId, signal)
        : null;
      if (song && !song.key)
        notes.push(`${unclearKey}; sounds not tuned. Pass semitones to tune them.`);
      const info = new Map<string, SoundInfo>();
      for (const { assetId } of args.sounds)
        if (!info.has(assetId)) info.set(assetId, await readSound(project, assetId, notes, signal));
      const grid = song
        ? args.snap === "downbeat"
          ? song.frames.downbeats
          : song.frames.beats
        : [];
      if (args.snap && grid.length === 0) notes.push("No beats inside the song item; frames kept.");
      const placements = args.sounds.map((s): SoundPlacement => {
        const sound = info.get(s.assetId)!;
        let frame = s.frame;
        if (args.snap && grid.length)
          frame = grid.reduce((a, b) => (Math.abs(b - s.frame) < Math.abs(a - s.frame) ? b : a));
        const kind: SoundKind = s.kind ?? (sound.durationUs >= PAD_MIN_US ? "pad" : "hit");
        const label = `f${frame} ${s.assetId}`;
        const semitones = tune(sound, song?.key ?? null, s.semitones, label, notes);
        let timeRatio = 1;
        if (kind === "pad" || s.bars !== undefined) {
          if (song?.tempoBpm)
            timeRatio = barsFit(sound.durationUs, song.tempoBpm, s.bars).timeRatio;
          else if (s.bars !== undefined || song)
            notes.push(`${label}: no song tempo, length kept.`);
        }
        return {
          assetId: s.assetId,
          kind,
          cueFrame: frame,
          transientUs: sound.transientUs,
          durationUs: sound.durationUs,
          semitones,
          timeRatio: Math.min(AUDIO_TIME_RATIO_MAX, Math.max(AUDIO_TIME_RATIO_MIN, timeRatio)),
          ...(s.gainDb !== undefined ? { gainDb: s.gainDb } : {}),
        };
      });
      return applyAndMeasure(
        "place_sounds",
        revision,
        sequence,
        args.trackId,
        placements,
        info,
        song,
        notes,
        signal,
      );
    },
  );

  const scoreTones = soundTool(
    "score_tones",
    `Plan and place a tone score as one undo step: short tonal sounds (< ${secs(TONE_SCORE_MELODY_MAX_US)}) as melody notes on the song's beats, long ones (>= ${secs(TONE_SCORE_TEXTURE_MIN_US)}) as section textures, tuned to its key, in the voice's pauses and off stressed words.`,
    z.object({
      sequenceId: uuid,
      trackId: uuid,
      musicItemId: uuid,
      assetIds: z.array(uuid).min(1).max(MAX_SCORE_SOUNDS),
      voiceItemId: uuid.optional(),
      fromFrame: z.int().nonnegative().optional(),
      toFrame: z.int().positive().optional(),
      notesPerBar: z.int().min(1).max(4).optional(),
    }),
    async (args, { project, revision, sequence }, signal) => {
      const notes: string[] = [];
      const song = await readSong(project, sequence, args.musicItemId, signal);
      if (!song.key)
        return `Nothing placed: ${unclearKey} (item ${args.musicItemId}). Use place_sounds with semitones.`;
      const info = new Map<string, SoundInfo>();
      for (const assetId of new Set(args.assetIds))
        info.set(assetId, await readSound(project, assetId, notes, signal));
      const words = args.voiceItemId
        ? await voiceWords(project, sequence, args.voiceItemId, notes, signal)
        : [];
      const from = args.fromFrame ?? 0;
      const to = args.toFrame ?? Number.POSITIVE_INFINITY;
      const inWindow = (f: number) => f >= from && f < to;
      const frameUs = (f: number) => Math.round(f * frameUsOf(sequence));
      const grid = beatGrid(
        song.frames.beats.filter(inWindow),
        song.frames.downbeats.filter(inWindow),
        frameUs,
      );
      const score = planToneScore({
        grid,
        key: song.key,
        sectionStartFrames: song.frames.sections,
        words,
        candidates: [...info.values()].map((s) => ({
          id: s.assetId,
          durationUs: s.durationUs,
          tone: s.tone && {
            class: s.tone.class,
            key: s.tone.key && { tonic: s.tone.key.tonic, confidence: s.tone.key.confidence },
          },
        })),
        ...(args.notesPerBar ? { notesPerBar: args.notesPerBar } : {}),
      });
      if (score.usableCandidates === 0)
        return withNotes(
          `Nothing placed: no sound in assetIds is tonal with a clear key and under ${secs(TONE_SCORE_MELODY_MAX_US)} or at least ${secs(TONE_SCORE_TEXTURE_MIN_US)} long.`,
          notes,
        );
      const { onStress, underSpeech, overCap } = score.skipped;
      if (onStress + underSpeech + overCap > 0)
        notes.push(
          `Beats left empty: ${onStress} on stressed words, ${underSpeech} under speech, ${overCap} over the ${TONE_SCORE_MAX_NOTES}-note cap.`,
        );
      const placements = score.notes.map((n): SoundPlacement => {
        const sound = info.get(n.candidateId)!;
        return {
          assetId: n.candidateId,
          kind: n.role === "texture" ? "pad" : "hit",
          cueFrame: n.frame,
          transientUs: sound.transientUs,
          durationUs: sound.durationUs,
          semitones: n.semitones,
          ...(n.role === "texture" && song.tempoBpm
            ? { timeRatio: barsFit(sound.durationUs, song.tempoBpm).timeRatio }
            : {}),
          // Under speech it sits back.
          gainDb: n.underSpeech ? -6 : 0,
        };
      });
      if (placements.length === 0)
        return withNotes(
          `Nothing placed: no free beat in f${from}-f${Number.isFinite(to) ? to : "end"} (${song.frames.beats.length} beats in the song item).`,
          notes,
        );
      return applyAndMeasure(
        "score_tones",
        revision,
        sequence,
        args.trackId,
        placements,
        info,
        song,
        notes,
        signal,
      );
    },
  );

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

  return [placeSounds, scoreTones];
}
