// The video agent's first tools (docs/research/agent.md "Tools"). They take exact frames, seconds
// and pixels, never judge taste, and return measurements with advice notes. Errors only for broken
// input or output: missing media, an invalid timeline, a failed render.
//
// Descriptions, results and errors follow uimaxxxing methodology/11-microcopy.md "Agent-facing
// text" (A1-A6): exact terms, limits once, errors name the fix, advice as notes.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineTool, type AgentTool, type ToolImage } from "@ummea/agent";
import {
  DEFAULT_BUILD,
  projectStyle,
  EASING_HELP,
  PUNCH_IN,
  commandSchema,
  cutCandidates,
  detectFillerRanges,
  findCandidates,
  framesToSeconds,
  itemAssetId,
  itemFrameAt,
  motionChoiceSchema,
  motionPresetCommands,
  planSpeechSnap,
  punchInCommands,
  resolveSequence,
  sequenceEndFrame,
  summarizeFillers,
  toSpeechWords,
  type Project,
  type ReadonlyStylePreset,
  type Sequence,
  type TranscriptWord,
} from "@ummea/core";
import { z } from "zod";
import captionsDoc from "../../../../docs/craft/captions.md" with { type: "text" };
import motionDoc from "../../../../docs/craft/motion-and-graphics.md" with { type: "text" };
import pacingDoc from "../../../../docs/craft/pacing-and-rhythm.md" with { type: "text" };
import shotDoc from "../../../../docs/craft/shot-design.md" with { type: "text" };
import soundDoc from "../../../../docs/craft/sound-and-music.md" with { type: "text" };
import storyDoc from "../../../../docs/craft/story-and-hooks.md" with { type: "text" };
import { failed, guarded, journaledTool } from "./agent-tools";
import type { Runner } from "./analyse";
import { beatRunnerFor } from "./beats";
import { createDraftRenderer } from "./draft-render";
import { createViewFramesTool } from "./frame-tools";
import { createSoundTools } from "./sound-tools";
import { probeMedia, toolsFor, type Log } from "./ffmpeg";
import type { Journal } from "./journal";
import { analyseMedia, CACHE_FILES, type MediaAnalysis, type PartError } from "./media-cache";
import { importMedia } from "./projects";
import { ASSEMBLYAI_MICRO_USD_PER_HOUR } from "./transcribe";

const MAX_TRANSCRIPT_WORDS = 400;
const MAX_CANDIDATES = 200;
const MAX_SNAP_FRAMES = 100;
const MAX_BEATS = 200;
const HISTORY_SHOWN = 10;

export interface VideoToolsContext {
  readonly journal: Journal;
  readonly projectId: string;
  readonly runId: string;
  readonly appDataDir: string;
  readonly toolsDir: string;
  readonly cacheDir: string;
  readonly getKey: () => Promise<string | null>;
  readonly fetch?: typeof globalThis.fetch;
  readonly log: Log;
  readonly style?: ReadonlyStylePreset;
  readonly maxImagesPerRun?: number;
  // Test seam: replaces FFmpeg for frame grabs and analysis.
  readonly run?: Runner;
}

const CRAFT_DOCS = {
  "story-and-hooks": { text: storyDoc, presets: ["pacing"] },
  "pacing-and-rhythm": { text: pacingDoc, presets: ["pacing"] },
  "shot-design": { text: shotDoc, presets: [] },
  "sound-and-music": { text: soundDoc, presets: ["mix"] },
  captions: { text: captionsDoc, presets: ["caption", "captionLook"] },
  "motion-and-graphics": { text: motionDoc, presets: ["motion"] },
} as const satisfies Record<
  string,
  { text: string; presets: readonly (keyof ReadonlyStylePreset)[] }
>;
const craftNames = Object.keys(CRAFT_DOCS) as [keyof typeof CRAFT_DOCS, ...string[]];

export const uuid = z.uuid();
export const draftSource = z.object({ kind: z.literal("draft"), sequenceId: uuid.optional() });
export const assetSource = z.object({ kind: z.literal("asset"), assetId: uuid });

export const jpegImage = async (path: string): Promise<ToolImage> => ({
  data: Buffer.from(await Bun.file(path).bytes()).toString("base64"),
  mimeType: "image/jpeg",
});
export const round2 = (n: number) => Math.round(n * 100) / 100;
export const fps = (s: Sequence) => s.rate.numerator / s.rate.denominator;
export const isPartError = (v: unknown): v is PartError =>
  typeof v === "object" && v !== null && "error" in v;
// The first line of the failure, short, so the agent can tell the user what broke.
export const partReason = (p: PartError | undefined) => {
  if (!p) return "unknown";
  const line = p.message?.trim().split("\n")[0]?.slice(0, 200);
  return line ? `${p.error}: ${line}` : p.error;
};

type Beats = Exclude<MediaAnalysis["beats"], PartError | undefined>;
type BeatLabel = (s: number) => string | null;

// Source seconds, or the sequence frame when the item shows that moment.
export function beatLabel(
  placed: { item: Parameters<typeof itemFrameAt>[0]; sequence: Sequence } | null,
): BeatLabel {
  if (!placed) return (s) => s.toFixed(2);
  const frameAt = itemFrameAt(placed.item, placed.sequence.rate);
  return (s) => {
    const frame = frameAt(s);
    return frame === null ? null : `f${frame}`;
  };
}

export function beatRows(beats: Beats, fromS: number, toS: number | undefined, at: BeatLabel) {
  const down = new Set(beats.downbeats);
  const to = toS ?? Number.POSITIVE_INFINITY;
  return beats.beats.flatMap((s) => {
    const label = s >= fromS && s < to ? at(s) : null;
    return label === null ? [] : [{ s, row: down.has(s) ? `${label} *` : label }];
  });
}

export function musicKey(music: MediaAnalysis["music"]): string {
  if (isPartError(music)) return `key unknown (${partReason(music)})`;
  const key = music?.tone?.key;
  return key ? `key ${key.tonic} ${key.mode} (${key.confidence})` : "key unknown";
}

export function musicSummary(beats: Beats, music: MediaAnalysis["music"], at: BeatLabel): string {
  const ok = music && !isPartError(music) ? music : null;
  const tempo = beats.tempoBpm ?? ok?.tone?.tempo?.bpm ?? "unknown";
  const sections = (ok?.sectionsUs ?? []).map((us) => at(us / 1e6)).filter((v) => v !== null);
  return `Tempo ${tempo} BPM, ${beats.beats.length} beats, ${beats.downbeats.length} downbeats, ${musicKey(music)}; sections ${sections.join(", ") || "none"}.`;
}

const notFound = (what: string, id: string) => `No ${what} ${id}. Check the ids in read_project.`;

export function pickAsset(project: Project, assetId: string) {
  const asset = project.assets.find((a) => a.id === assetId);
  if (!asset) throw new Error(notFound("asset", assetId));
  if (!existsSync(asset.path))
    throw new Error(`Media for asset ${assetId} is missing at ${asset.path}. Tell the user.`);
  return asset;
}

export { clampRegion } from "./frame-tools";

export function notesFor(
  style: ReadonlyStylePreset,
  result: MediaAnalysis,
  cutsS: number[],
  durationS: number | null,
): string[] {
  const notes: string[] = [];
  const target = style.mix.integratedLufs;
  const loudness = result.loudness;
  if (loudness && !isPartError(loudness)) {
    const lufs = loudness.integratedLufs;
    if (lufs !== null && Math.abs(lufs - target) > 1)
      notes.push(`Loudness ${lufs} LUFS; the preset target is ${target} LUFS.`);
    const peak = loudness.truePeakDbfs;
    if (peak !== null && peak > style.mix.truePeakDbtp)
      notes.push(`Peak ${peak} dBFS is over the preset ${style.mix.truePeakDbtp} dBTP.`);
  }
  if (durationS !== null && cutsS.length > 0) {
    const bounds = [0, ...cutsS, durationS];
    const shots = bounds.slice(1).map((end, i) => end - bounds[i]!);
    const long = shots.filter((s) => s > style.pacing.shotMaxS).length;
    const short = shots.filter((s) => s < style.pacing.shotMinS).length;
    const mean = round2(durationS / shots.length);
    notes.push(
      `Mean shot ${mean} s (preset ${style.pacing.shotMinS}-${style.pacing.shotMaxS} s, default ${style.pacing.shotDefaultS} s).`,
    );
    if (long)
      notes.push(
        `${long} shots run past ${style.pacing.shotMaxS} s; fine if the hold is the point.`,
      );
    if (short) notes.push(`${short} shots are under ${style.pacing.shotMinS} s; fine for a burst.`);
  }
  return notes;
}

export function createVideoTools(ctx: VideoToolsContext): AgentTool[] {
  // An explicit style wins; otherwise the project's look (or the default).
  const styleOf = (project: Project) => ctx.style ?? projectStyle(project);
  const load = () => ctx.journal.load(ctx.projectId);
  const analyse = async (
    path: string,
    parts: Parameters<typeof analyseMedia>[1]["parts"],
    signal?: AbortSignal,
  ) =>
    analyseMedia(path, {
      parts,
      ...(signal ? { signal } : {}),
      tools: await toolsFor(DEFAULT_BUILD, ctx.toolsDir),
      cacheDir: ctx.cacheDir,
      getKey: ctx.getKey,
      ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
      ...(ctx.run ? { run: ctx.run } : {}),
      beatRunner: () => beatRunnerFor(ctx.toolsDir),
      log: ctx.log,
    });

  const draft = createDraftRenderer({
    load,
    appDataDir: ctx.appDataDir,
    projectId: ctx.projectId,
    toolsDir: ctx.toolsDir,
    cacheDir: ctx.cacheDir,
    log: ctx.log,
    style: ctx.style,
  });

  const readProject = defineTool({
    name: "read_project",
    description: `Read the project: revision, assets, sequences, tracks, items (paged, optionally only those in a frame window) and the last ${HISTORY_SHOWN} edits by anyone. Pass revision as baseRevision to edits so stale ones fail.`,
    parameters: z.object({
      sequenceId: uuid.optional(),
      fromFrame: z.int().nonnegative().optional(),
      toFrame: z.int().positive().optional(),
      offset: z.int().nonnegative().default(0),
      limit: z.int().min(1).max(200).default(50),
    }),
    effect: "read",
    tier: "auto",
    execute: (args) =>
      guarded(async () => {
        const { project, revision } = load();
        const sequence = project.sequences.length
          ? resolveSequence(project, args.sequenceId)
          : null;
        const from = args.fromFrame ?? 0;
        const to = args.toFrame ?? Number.POSITIVE_INFINITY;
        const items = (sequence?.tracks ?? []).flatMap((track) =>
          track.items
            .filter((i) => i.range.out.value > from && i.range.in.value < to)
            .map((item) => ({ trackId: track.id, ...item })),
        );
        const page = items.slice(args.offset, args.offset + args.limit);
        const next = args.offset + page.length;
        const history = ctx.journal
          .history(ctx.projectId)
          .slice(-HISTORY_SHOWN)
          .map((e) => ({
            seq: e.seq,
            by: e.actor === "user" ? "user" : e.runId === ctx.runId ? "you" : "agent",
            label: e.label,
            ...(e.undone ? { undone: true } : {}),
          }));
        return JSON.stringify({
          revision,
          name: project.name,
          activeSequenceId: project.activeSequenceId,
          assets: project.assets,
          sequences: project.sequences.map(({ tracks, ...s }) => ({
            ...s,
            endFrame: sequenceEndFrame({ ...s, tracks }),
            tracks: tracks.map(({ items: trackItems, ...t }) => ({
              ...t,
              itemCount: trackItems.length,
            })),
          })),
          ...(sequence ? { itemsOf: sequence.id, items: page, itemsTotal: items.length } : {}),
          ...(next < items.length ? { nextOffset: next } : {}),
          history,
        });
      }),
  });

  const readCraftDoc = defineTool({
    name: "read_craft_doc",
    description:
      "Load a craft doc of taste defaults (advice, not rules) with the matching style preset values.",
    parameters: z.object({ name: z.enum(craftNames) }),
    effect: "read",
    tier: "auto",
    execute: async ({ name }) => {
      const doc = CRAFT_DOCS[name as keyof typeof CRAFT_DOCS];
      const style = styleOf(load().project);
      const presets = doc.presets.map(
        (group) => `\n\nStyle preset ${group}: ${JSON.stringify(style[group])}`,
      );
      return `${doc.text.trim()}${presets.join("")}`;
    },
  });

  const transcriptCost = async (assetId: string) => {
    const asset = load().project.assets.find((a) => a.id === assetId);
    // An unknown asset costs nothing; execute then says what is wrong.
    if (!asset || !existsSync(asset.path)) return 0;
    const probed = await analyse(asset.path, []);
    if (existsSync(join(ctx.cacheDir, probed.digest, CACHE_FILES.transcript))) return 0;
    if (probed.durationS === null) return Number.NaN;
    return Math.ceil((probed.durationS / 3600) * ASSEMBLYAI_MICRO_USD_PER_HOUR);
  };

  const readTranscript = defineTool({
    name: "read_transcript",
    description: `Word timings (source seconds) for an asset, at most ${MAX_TRANSCRIPT_WORDS} words per call. Paid once per asset ($${(ASSEMBLYAI_MICRO_USD_PER_HOUR / 1_000_000).toFixed(2)} an hour of audio), then cached. candidates: filler/retake/pause cuts; itemId gives frames.`,
    parameters: z.object({
      assetId: uuid,
      fromS: z.number().nonnegative().default(0),
      toS: z.number().positive().optional(),
      // Own uuid, element-level refine, length checked in execute: each keeps $defs out of the schema.
      itemId: z.uuid().optional(),
      candidates: z.boolean().optional(),
      snapFrames: z
        .array(z.number().refine((n) => Number.isInteger(n) && n >= 0, "Use whole frames >= 0"))
        .optional(),
    }),
    effect: "read",
    tier: "budget",
    costMicroUsd: ({ assetId }) => transcriptCost(assetId),
    execute: (args, { signal }) =>
      guarded(async () => {
        const asset = pickAsset(load().project, args.assetId);
        if (args.snapFrames && !args.itemId)
          return failed("snapFrames needs itemId: pass the item placing this asset.");
        if ((args.snapFrames?.length ?? 0) > MAX_SNAP_FRAMES)
          return failed(`snapFrames takes at most ${MAX_SNAP_FRAMES} frames; split the call.`);
        const placed = args.itemId ? placedItem(args.assetId, args.itemId) : null;
        const result = await analyse(asset.path, ["transcript"], signal);
        const transcript = result.transcript;
        if (!transcript || isPartError(transcript))
          return failed(
            `Transcript failed (${partReason(transcript)}). Tell the user; other tools still work.`,
          );
        const to = args.toS ?? Number.POSITIVE_INFINITY;
        const inRange = transcript.words.filter(
          (w) => w.endMs / 1000 > args.fromS && w.startMs / 1000 < to,
        );
        const words = inRange.slice(0, MAX_TRANSCRIPT_WORDS);
        const lines = words.map(
          (w) =>
            `${(w.startMs / 1000).toFixed(2)}-${(w.endMs / 1000).toFixed(2)}${w.speaker ? ` ${w.speaker}` : ""} ${w.text}`,
        );
        const more =
          inRange.length > words.length
            ? `\nMore words: call again with fromS ${(words.at(-1)!.endMs / 1000).toFixed(2)}.`
            : "";
        const head = `Language ${transcript.languageCode ?? "unknown"}, ${inRange.length} words in range.`;
        const extra = cutAdvice(transcript.words, args, to, placed);
        return `${head}\n${lines.join("\n")}${more}${extra}`;
      }),
  });

  // Placement of the transcript's asset on a sequence, for candidates and snapping in its frames.
  const placedItem = (assetId: string, itemId: string) => {
    for (const sequence of load().project.sequences) {
      for (const track of sequence.tracks) {
        const item = track.items.find((i) => i.id === itemId);
        if (!item) continue;
        if ((item.kind !== "video" && item.kind !== "audio") || itemAssetId(item) !== assetId)
          throw new Error(
            `Item ${itemId} does not show asset ${assetId}. Pass a video or audio item placing it.`,
          );
        return { sequence, item };
      }
    }
    throw new Error(notFound("item", itemId));
  };

  const cutAdvice = (
    words: readonly TranscriptWord[],
    args: { fromS: number; candidates?: boolean; snapFrames?: number[] },
    toS: number,
    placed: ReturnType<typeof placedItem> | null,
  ) => {
    if (!args.candidates && !args.snapFrames) return "";
    const out: string[] = [];
    if (args.candidates) {
      const inWindow = (startS: number) => startS >= args.fromS && startS < toS;
      let rows: string[];
      if (placed) {
        const { sequence, item } = placed;
        const rate = sequence.rate;
        const range = {
          in: item.range.in.value,
          out: item.range.out.value,
          sourceIn: item.sourceIn.value,
        };
        const shift = (range.in - range.sourceIn) / (rate.numerator / rate.denominator);
        rows = cutCandidates(words, { rate, item: range })
          .filter((c) => inWindow(framesToSeconds(c.startFrame, rate) - shift))
          .map((c) => `${c.kind} f${c.startFrame}-f${c.endFrame}${c.text ? ` "${c.text}"` : ""}`);
        out.push(
          `Candidates (advice; nothing is cut), sequence ${sequence.id} frames as rippleDelete startFrame-endFrame:`,
        );
      } else {
        rows = findCandidates(words)
          .filter((c) => inWindow(c.startUs / 1e6))
          .map(
            (c) =>
              `${c.kind} ${(c.startUs / 1e6).toFixed(2)}-${(c.endUs / 1e6).toFixed(2)}s${c.text ? ` "${c.text}"` : ""}`,
          );
        out.push("Candidates (advice; nothing is cut), source seconds; pass itemId for frames:");
      }
      out.push(...(rows.length ? rows.slice(0, MAX_CANDIDATES) : ["none in range"]));
      if (rows.length > MAX_CANDIDATES)
        out.push(`${rows.length - MAX_CANDIDATES} more: narrow fromS/toS.`);
      const stats = summarizeFillers(detectFillerRanges(toSpeechWords(words)));
      out.push(
        stats.count === 0
          ? "Fillers in the asset: none."
          : `Fillers in the asset: ${stats.count}, ${(stats.totalUs / 1e6).toFixed(1)} s; ${stats.topFillers.map((f) => `${f.text} ${f.count}`).join(", ")}.`,
      );
    }
    if (args.snapFrames && placed) {
      const { sequence, item } = placed;
      const shift = item.range.in.value - item.sourceIn.value;
      const cuts = args.snapFrames.map((frame) => ({
        id: `f${frame}`,
        frame: frame - shift,
        minFrame: item.range.in.value - shift,
        maxFrame: item.range.out.value - shift,
      }));
      const plan = planSpeechSnap(cuts, toSpeechWords(words), sequence.rate);
      out.push("Snapped (sequence frames):");
      for (const cut of cuts) {
        const move = plan.moves.find((m) => m.cutId === cut.id);
        const left = plan.left.find((l) => l.cutId === cut.id);
        out.push(
          move
            ? `${cut.id} → f${move.toFrame + shift} ${move.target}`
            : `${cut.id} stays (${left?.note ?? "unchanged"})`,
        );
      }
    }
    return `\n${out.join("\n")}`;
  };

  const analyseMusic = defineTool({
    name: "analyse_music",
    description: `Beats (* downbeat), tempo, key and sections of an asset's audio, ${MAX_BEATS} beats a call, cached. itemId gives sequence frames.`,
    parameters: z.object({
      assetId: uuid,
      itemId: z.uuid().optional(),
      fromS: z.number().nonnegative().default(0),
      toS: z.number().positive().optional(),
      limit: z.int().min(1).max(MAX_BEATS).default(MAX_BEATS),
    }),
    effect: "read",
    tier: "auto",
    execute: (args, { signal }) =>
      guarded(async () => {
        const asset = pickAsset(load().project, args.assetId);
        const placed = args.itemId ? placedItem(args.assetId, args.itemId) : null;
        const result = await analyse(asset.path, ["beats", "music"], signal);
        const { beats, music } = result;
        if (!beats || isPartError(beats))
          return failed(
            `Beat detection failed (${partReason(beats)}). Tell the user; other tools still work.`,
          );
        const at = beatLabel(placed);
        const rows = beatRows(beats, args.fromS, args.toS, at);
        const page = rows.slice(0, args.limit);
        const unit = placed ? `sequence ${placed.sequence.id} frames` : "source seconds";
        const head = `${musicSummary(beats, music, at)} ${rows.length} beats in range, ${unit}:`;
        const next = rows[page.length];
        const more = next ? `\nMore: call again with fromS ${next.s.toFixed(2)}.` : "";
        return `${head}\n${page.map((r) => r.row).join("\n") || "none"}${more}`;
      }),
  });

  const viewFrames = createViewFramesTool(ctx, { analyse, draft, load });
  const soundTools = createSoundTools(ctx, { analyse, load });

  const sourceSchema = z.discriminatedUnion("kind", [draftSource, assetSource]);

  const measure = defineTool({
    name: "measure",
    description:
      "Measure the draft (rendered first if needed) or an asset: loudness, silences and scene cuts, with advice notes against the style preset.",
    parameters: z.object({ source: sourceSchema }),
    effect: "read",
    tier: "auto",
    execute: ({ source }, { signal }) =>
      guarded(async () => {
        let path: string;
        let rate: number | null = null;
        if (source.kind === "draft") {
          const d = await draft(source.sequenceId, signal);
          path = d.path;
          rate = fps(d.sequence);
        } else {
          path = pickAsset(load().project, source.assetId).path;
        }
        const result = await analyse(path, ["loudness", "silences", "sceneCuts"], signal);
        const at = (t: number) => (rate === null ? `${t}s` : `${t}s/f${Math.round(t * rate)}`);
        const out: Record<string, unknown> = { durationS: result.durationS };
        const { loudness, silences, sceneCuts } = result;
        out.loudness = isPartError(loudness)
          ? partReason(loudness)
          : loudness && {
              integratedLufs: loudness.integratedLufs,
              lraLu: loudness.lraLu,
              truePeakDbfs: loudness.truePeakDbfs,
            };
        out.silences = isPartError(silences)
          ? partReason(silences)
          : (silences ?? []).map((s) => `${at(s.startS)}-${at(s.endS)}`);
        const cuts = sceneCuts && !isPartError(sceneCuts) ? sceneCuts : [];
        out.cuts = isPartError(sceneCuts)
          ? partReason(sceneCuts)
          : cuts.map((c) => `${at(c.t)} ${c.kind}`);
        const hard = cuts.filter((c) => c.kind === "hard").map((c) => c.t);
        out.notes = notesFor(styleOf(load().project), result, hard, result.durationS);
        return JSON.stringify(out);
      }),
  });

  const target = { journal: ctx.journal, projectId: ctx.projectId, runId: ctx.runId };
  const editTimeline = journaledTool(target, {
    name: "edit_timeline",
    description:
      "Apply timeline commands in order as one undo step. Frames are integers at the sequence rate. Ids are new UUIDs you choose.",
    parameters: z.object({ commands: z.array(commandSchema).min(1).max(100) }),
    // addAsset carries a file path, so it gets the same folder check as import_media.
    paths: ({ commands }) => commands.flatMap((c) => (c.type === "addAsset" ? [c.asset.path] : [])),
    toCommands: ({ commands }) => commands,
  });

  const punchIn = journaledTool(target, {
    name: "punch_in",
    description: `Zoom every other segment between jump cuts on a track, as one undo step. zoomPermille ${PUNCH_IN.minZoom}-${PUNCH_IN.maxZoom} (default ${PUNCH_IN.defaultZoom}); rampFrames 0 = hard punch.`,
    parameters: z.object({
      sequenceId: uuid,
      trackId: uuid,
      // Plain numbers keep the schema small; punchInCommands rounds, clamps and drops stray frames.
      cutFrames: z.array(z.number()).min(1).max(500),
      zoomPermille: z.number().optional(),
      rampFrames: z.int().min(0).max(600).optional(),
      easing: z.string().min(1).max(200).describe(EASING_HELP).optional(),
    }),
    toCommands: ({ sequenceId, trackId, cutFrames, ...options }, project) => {
      const sequence = resolveSequence(project, sequenceId);
      const commands = punchInCommands(sequence, trackId, cutFrames, options);
      if (commands.length > 0) return commands;
      throw new Error(
        `Nothing to zoom: zoomPermille must be above ${PUNCH_IN.minZoom}, and at least one zoomed segment (every other one between cuts) must last ${PUNCH_IN.minSegmentS} s or more and cover a video or image item on the track.`,
      );
    },
  });

  const motionChoice = motionChoiceSchema.optional();
  const motionPreset = journaledTool(target, {
    name: "motion_preset",
    description:
      'Key a named entrance and/or exit on a video, image, graphics or caption item, sized to its box, as one undo step. Video and image items keep full opacity (fades apply to graphics and captions only). Unset uses the style preset; "none" skips one.',
    parameters: z.object({
      sequenceId: uuid,
      itemId: uuid,
      entrance: motionChoice,
      exit: motionChoice,
    }),
    toCommands: ({ sequenceId, itemId, entrance, exit }, project) => {
      const sequence = resolveSequence(project, sequenceId);
      if (!sequence.tracks.some((t) => t.items.some((i) => i.id === itemId)))
        throw new Error(notFound("item", `${itemId} in sequence ${sequenceId}`));
      return motionPresetCommands(sequence, itemId, { entrance, exit }, styleOf(project));
    },
  });

  const importMediaTool = defineTool({
    name: "import_media",
    description:
      "Add media files (absolute paths) to the project as assets in one undo step; a file already imported is reused.",
    parameters: z.object({
      paths: z.array(z.string().min(1)).min(1).max(50),
      baseRevision: z.number().optional(),
    }),
    effect: "write",
    tier: "auto",
    journaled: true,
    paths: ({ paths }) => paths,
    execute: ({ paths, baseRevision }, { signal }) =>
      guarded(async () => {
        const r = await importMedia({
          journal: ctx.journal,
          projectId: ctx.projectId,
          paths,
          probe: async (path) =>
            probeMedia((await toolsFor(DEFAULT_BUILD, ctx.toolsDir)).ffprobe, path, {
              log: ctx.log,
              signal,
            }),
          actor: "agent",
          runId: ctx.runId,
          ...(baseRevision === undefined ? {} : { baseRevision }),
          log: ctx.log,
        });
        const seconds = (us?: number) => (us ? ` ${round2(us / 1e6)} s` : "");
        const lines = [
          `Added ${r.added.length}, reused ${r.reused.length}, failed ${r.failed.length}. Revision ${r.revision}.`,
          ...r.added.map(
            (a) =>
              `${a.id} ${a.name} ${a.media}${seconds(a.durationUs)}${a.width ? ` ${a.width}x${a.height}` : ""}`,
          ),
          ...r.reused.map((a) => `${a.id} ${a.name} ${a.media}${seconds(a.durationUs)} (reused)`),
          ...r.failed.map((f) => `failed ${f.path}: ${f.reason}`),
        ];
        const text = lines.join("\n");
        return r.added.length + r.reused.length === 0 ? failed(text) : text;
      }),
  });

  const undo = defineTool({
    name: "undo",
    description:
      "Undo your own last steps in this run, newest first. Stops at a step that isn't yours, so the user's edits stay.",
    parameters: z.object({ steps: z.int().min(1).max(20).default(1) }),
    effect: "write",
    tier: "auto",
    journaled: true,
    execute: ({ steps }) =>
      guarded(async () => {
        let undone = 0;
        let stop = "";
        // Sync journal calls, so no other edit can land between the check and the undo.
        while (undone < steps) {
          const newest = ctx.journal
            .history(ctx.projectId)
            .filter((e) => !e.undone)
            .at(-1);
          if (!newest) {
            stop = " Nothing older to undo.";
            break;
          }
          if (newest.actor !== "agent" || newest.runId !== ctx.runId) {
            stop = ` Stopped at "${newest.label}" by the ${newest.actor === "user" ? "user" : "another run"}.`;
            break;
          }
          ctx.journal.undo(ctx.projectId, load().revision);
          undone++;
        }
        return `Undid ${undone} step${undone === 1 ? "" : "s"}. Revision ${load().revision}.${stop}`;
      }),
  });

  const renderDraft = defineTool({
    name: "render_draft",
    description:
      "Render a draft MP4 of the active (or given) sequence at the current revision, loudness-normalised. Reused until the next edit.",
    parameters: z.object({ sequenceId: uuid.optional() }),
    effect: "read",
    tier: "auto",
    execute: ({ sequenceId }, { signal }) =>
      guarded(async () => {
        const d = await draft(sequenceId, signal);
        const frames = sequenceEndFrame(d.sequence);
        const took = d.ms === null ? "reused" : `rendered in ${d.ms} ms`;
        const notes = d.notes.length ? ` Notes: ${d.notes.join(" ")}` : "";
        return `Draft r${d.revision}: ${d.path}, ${d.size.width}x${d.size.height}, ${frames} frames (${round2(framesToSeconds(frames, d.sequence.rate))} s), ${took}.${notes}`;
      }),
  });

  return [
    readProject,
    readCraftDoc,
    readTranscript,
    analyseMusic,
    measure,
    viewFrames,
    importMediaTool,
    editTimeline,
    punchIn,
    motionPreset,
    ...soundTools,
    undo,
    renderDraft,
  ];
}
