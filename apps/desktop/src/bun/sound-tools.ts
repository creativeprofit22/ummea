// place_sounds and score_tones: sound effects with their transient on a cue frame, tuned to the
// song's key and stretched to its bars, then re-measured; a miss is a note, never an error.
// Descriptions and notes follow uimaxxxing methodology/11-microcopy.md "Agent-facing text".
import { defineTool, type AgentTool, type ToolReturn } from "@ummea/agent";
import {
  AUDIO_TIME_RATIO_MAX,
  AUDIO_TIME_RATIO_MIN,
  ITEM_GAIN_DB_MAX,
  ITEM_GAIN_DB_MIN,
  SOUND_KINDS,
  SOUND_MAX_CUES,
  TONE_SCORE_MAX_NOTES,
  TONE_SCORE_MELODY_MAX_US,
  TONE_SCORE_TEXTURE_MIN_US,
  barsFit,
  beatGrid,
  chordAt,
  chordName,
  planToneScore,
  resolveSequence,
  type Project,
  type ReadonlyStylePreset,
  type Sequence,
  type SoundKind,
  type SoundPlacement,
} from "@ummea/core";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import type { ViewFramesDeps } from "./frame-tools";
import { createSoundLevels } from "./sound-levels";
import { createSoundMeasure } from "./sound-measure";
import {
  detuned,
  frameUsOf,
  unclearKey,
  unclearVoicing,
  withNotes,
  type SoundInfo,
} from "./sound-notes";
import { createSoundReaders } from "./sound-read";
import { createTuner } from "./sound-tuning";
import { MEDIA_TOOL_TIMEOUT_MS, uuid, type VideoToolsContext } from "./video-shared";

export {
  attackNote,
  barNote,
  keyNote,
  songAssetId,
  songKey,
  songPlayback,
  songTempo,
} from "./sound-notes";

const MAX_SCORE_SOUNDS = 16;
const SET_STEP_MAX = 12;
const PAD_MIN_US = TONE_SCORE_TEXTURE_MIN_US;
const secs = (us: number) => `${us / 1_000_000} s`;

type Deps = Pick<ViewFramesDeps, "analyse"> & {
  load: () => { project: Project; revision: number };
  styleOf: (project: Project) => ReadonlyStylePreset;
};

function audioTrack(sequence: Sequence, trackId: string) {
  const track = sequence.tracks.find((t) => t.id === trackId);
  if (!track || track.kind !== "audio")
    throw new Error(
      `No audio track ${trackId} in sequence ${sequence.id}. Add one with edit_timeline addTrack.`,
    );
  return track;
}

export function createSoundTools(
  ctx: VideoToolsContext,
  { analyse, load, styleOf }: Deps,
): AgentTool[] {
  const levelsFor = createSoundLevels(ctx, analyse);
  const { readSound, readSong, voiceWords } = createSoundReaders(ctx, analyse);
  const applyAndMeasure = createSoundMeasure(ctx);

  const tuneTo = z.enum(["chord", "key"]).default("chord");
  const soundSchema = z.object({
    assetId: uuid,
    frame: z.int().nonnegative(),
    kind: z.enum(SOUND_KINDS).optional(),
    semitones: z.number().min(-48).max(48).optional(),
    step: z.int().min(-SET_STEP_MAX).max(SET_STEP_MAX).optional(),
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
      timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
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
    `Place sound effects so each attack lands in its \`frame\`, as one undo step (max ${SOUND_MAX_CUES}). With musicItemId: tuned to the song's chord there (home notes where unclear, or tuneTo key), pads (>= ${secs(PAD_MIN_US)}) stretched to whole bars, snap to beats. gainDb unset: the style's effect level. Related notes from one sound: same assetId, step 0, 1, 2 rises, falling numbers fall. Misses come back as notes.`,
    z.object({
      sequenceId: uuid,
      trackId: uuid,
      musicItemId: uuid.optional(),
      tuneTo,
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
      const info = new Map<string, SoundInfo>();
      for (const { assetId } of args.sounds)
        if (!info.has(assetId)) info.set(assetId, await readSound(project, assetId, notes, signal));
      const grid = song
        ? args.snap === "downbeat"
          ? song.frames.downbeats
          : song.frames.beats
        : [];
      if (args.snap && grid.length === 0) notes.push("No beats inside the song item; frames kept.");
      const unset = args.sounds.filter((s) => s.gainDb === undefined).map((s) => s.assetId);
      const { mix } = styleOf(project);
      const levels = unset.length
        ? await levelsFor(project, sequence, args.trackId, mix, unset, notes, signal)
        : null;
      const tuner = createTuner(song, args.tuneTo, frameUsOf(sequence), notes);
      const snapped = args.sounds.map((s) => ({
        ...s,
        frame:
          args.snap && grid.length
            ? grid.reduce((a, b) => (Math.abs(b - s.frame) < Math.abs(a - s.frame) ? b : a))
            : s.frame,
      }));
      // In time order, as a set's later notes count from the earlier ones.
      snapped.sort((a, b) => a.frame - b.frame);
      const placements = snapped.map((s): SoundPlacement => {
        const sound = info.get(s.assetId)!;
        const { frame } = s;
        const kind: SoundKind = s.kind ?? (sound.durationUs >= PAD_MIN_US ? "pad" : "hit");
        const label = `f${frame} ${s.assetId}`;
        let timeRatio = 1;
        if (kind === "pad" || s.bars !== undefined) {
          if (song?.tempoBpm)
            timeRatio = barsFit(sound.durationUs, song.tempoBpm, s.bars).timeRatio;
          else if (s.bars !== undefined || song)
            notes.push(`${label}: no song tempo, length kept.`);
        }
        timeRatio = Math.min(AUDIO_TIME_RATIO_MAX, Math.max(AUDIO_TIME_RATIO_MIN, timeRatio));
        const { semitones, step } = s;
        const tuned = tuner.shift(sound, { frame, kind, timeRatio, label, semitones, step });
        return {
          assetId: s.assetId,
          kind,
          cueFrame: frame,
          transientUs: sound.transientUs,
          durationUs: sound.durationUs,
          ...tuned,
          timeRatio,
          ...(step === undefined ? {} : { set: s.assetId }),
          gainDb: s.gainDb ?? levels!.at(s.assetId, frame),
        };
      });
      tuner.finish(
        args.sounds.flatMap((s) => (s.step === undefined ? [] : [info.get(s.assetId)!])),
      );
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
        levels?.about,
      );
    },
  );

  const scoreTones = soundTool(
    "score_tones",
    `Place a tone score as one undo step: short tonal sounds (< ${secs(TONE_SCORE_MELODY_MAX_US)}) as melody notes on the song's beats, long ones (>= ${secs(TONE_SCORE_TEXTURE_MIN_US)}) as section textures, tuned to its chords (or tuneTo key), in the voice's pauses, off stressed words; under speech only on downbeats, 6 dB quieter.`,
    z.object({
      sequenceId: uuid,
      trackId: uuid,
      musicItemId: uuid,
      tuneTo,
      assetIds: z.array(uuid).min(1).max(MAX_SCORE_SOUNDS),
      voiceItemId: uuid.optional(),
      fromFrame: z.int().nonnegative().optional(),
      toFrame: z.int().positive().optional(),
      notesPerBar: z.int().min(1).max(4).optional(),
    }),
    async (args, { project, revision, sequence }, signal) => {
      const notes: string[] = [];
      const song = await readSong(project, sequence, args.musicItemId, signal);
      const chords = args.tuneTo === "chord" ? song.chords : [];
      if (!song.key && chords.length === 0)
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
        chordAt: (frame) => chordAt(chords, song.key, frame),
        sectionStartFrames: song.frames.sections,
        words,
        candidates: [...info.values()].map((s) => ({
          id: s.assetId,
          durationUs: s.durationUs,
          tone: s.tone,
        })),
        ...(args.notesPerBar ? { notesPerBar: args.notesPerBar } : {}),
      });
      const long = score.texturesWithoutKey;
      if (long > 0)
        notes.push(
          `${long} long sound${long === 1 ? "" : "s"} not placed: ${long === 1 ? "it needs" : "they need"} the song's key, which is unclear. Use place_sounds with semitones.`,
        );
      if (score.usableCandidates === 0)
        return withNotes(
          song.key
            ? `Nothing placed: no sound in assetIds is tonal with a clear key and under ${secs(TONE_SCORE_MELODY_MAX_US)} or at least ${secs(TONE_SCORE_TEXTURE_MIN_US)} long.`
            : `Nothing placed: ${unclearKey}, so only tonal sounds under ${secs(TONE_SCORE_MELODY_MAX_US)} can follow its chords${long > 0 ? "" : ", and assetIds has none with a clear key"}.`,
          notes,
        );
      const { onStress, underSpeech, noChord, overCap } = score.skipped;
      if (onStress + underSpeech + overCap > 0)
        notes.push(
          `Beats left empty: ${onStress} on stressed words, ${underSpeech} under speech, ${overCap} over the ${TONE_SCORE_MAX_NOTES}-note cap.`,
        );
      if (noChord > 0)
        notes.push(
          `${noChord} beat${noChord === 1 ? "" : "s"} left empty: no clear chord or key there.`,
        );
      const melody = score.notes.filter((n) => n.role === "melody");
      const unclear = melody.filter((n) => !chordAt(chords, song.key, n.frame)).length;
      if (args.tuneTo === "chord" && unclear > 0)
        notes.push(
          `Chord unclear at ${unclear} of ${melody.length} melody notes; the key's home notes are used there.`,
        );
      const voicingOf = (assetId: string) => info.get(assetId)?.tone?.voicing;
      for (const assetId of new Set(score.notes.map((n) => n.candidateId))) {
        const key = info.get(assetId)?.tone?.key;
        if (key && voicingOf(assetId) === "unclear") notes.push(unclearVoicing(assetId, key.mode));
      }
      if (melody.length > 0 && melody.every((n) => voicingOf(n.candidateId) !== "note"))
        notes.push(
          "Every melody sound is a chord, so the melody stays on one or two notes; add a one-note sound for more.",
        );
      const placements = score.notes.map((n): SoundPlacement => {
        const sound = info.get(n.candidateId)!;
        return {
          assetId: n.candidateId,
          kind: n.role === "texture" ? "pad" : "hit",
          cueFrame: n.frame,
          transientUs: sound.transientUs,
          durationUs: sound.durationUs,
          semitones: detuned(n.semitones, song.detune),
          ...(n.over ? { over: chordName(n.over) } : {}),
          ...(n.role === "texture" && song.tempoBpm
            ? { timeRatio: barsFit(sound.durationUs, song.tempoBpm).timeRatio }
            : {}),
          // Under speech it sits back.
          gainDb: n.underSpeech ? -6 : 0,
        };
      });
      if (placements.length === 0)
        return withNotes(
          `Nothing placed: no free beat${song.key ? "" : " with a clear chord"} in f${from}-f${Number.isFinite(to) ? to : "end"} (${song.frames.beats.length} beats in the song item).${song.key ? "" : ` ${unclearKey}.`}`,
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
  return [placeSounds, scoreTones];
}
