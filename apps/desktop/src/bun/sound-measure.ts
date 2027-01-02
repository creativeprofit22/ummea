// Applies sound placements as one undo step, then re-measures each processed sound like the render.
import os from "node:os";
import {
  DEFAULT_BUILD,
  audioStretchJob,
  layoutSounds,
  sequenceEndFrame,
  soundCommands,
  type Sequence,
  type SoundCue,
  type SoundPlacement,
  type TimelineItem,
} from "@ummea/core";
import { analyseMusic } from "./audio-analysis";
import { elapsed, toolsFor } from "./ffmpeg";
import { prepareStretch } from "./render-stretch";
import {
  aimedShift,
  attackNote,
  barNote,
  cueLabel,
  frameUsOf,
  keyNote,
  signedSt,
  withNotes,
  type Song,
  type SoundInfo,
} from "./sound-notes";
import type { VideoToolsContext } from "./video-shared";

const MAX_MEASURED = 16;

export function createSoundMeasure(ctx: VideoToolsContext) {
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
    // Said after the head, e.g. how levels were chosen.
    about = "",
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
        c.over ? `over ${c.over}` : "",
        c.timeRatio !== 1 ? `x${c.timeRatio.toFixed(3)}` : "",
        c.gainDb !== 0 ? `${c.gainDb} dB` : "",
      ].filter(Boolean);
      return `f${c.cueFrame} ${c.assetId} item ${items[i]!.id} f${c.startFrame}-f${c.startFrame + c.lengthFrames}${extra.length ? ` ${extra.join(" ")}` : ""}`;
    });
    const head = `Placed ${cues.length} sounds as one undo step. Revision ${done.revision}. Rows: transient frame, asset, item, item frames.`;
    return withNotes([head, about, ...rows].filter(Boolean).join("\n"), notes);
  };

  // Stretch and pitch one sound like the render, then check its attack and key.
  const measureCue = async (
    cue: SoundCue,
    item: TimelineItem,
    sound: SoundInfo,
    job: NonNullable<ReturnType<typeof audioStretchJob>>,
    sequence: Sequence,
    detune: number,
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
        detune: aimedShift(cue.semitones, detune).detune,
        log: ctx.log,
        ...(signal ? { signal } : {}),
        ...(ctx.run ? { run: ctx.run } : {}),
      });
      const expectUs = cue.transientAtUs - Math.round(cue.startFrame * frameUs);
      const found = [
        attackNote(cue, sound, measured.onsetsUs[0], expectUs, frameUs),
        keyNote(cue, sound, measured.tone, detune),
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
      await measureCue(cue, item, sound, job, sequence, song?.detune ?? 0, tools, notes, signal);
    }
    if (skipped)
      notes.push(
        `Measured ${MAX_MEASURED} processed sounds; ${skipped} more were not re-measured.`,
      );
  };

  return applyAndMeasure;
}
