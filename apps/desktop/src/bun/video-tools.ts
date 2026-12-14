// The video agent's first tools (docs/research/agent.md "Tools"). They take exact frames, seconds
// and pixels, never judge taste, and return measurements with advice notes. Errors only for broken
// input or output: missing media, an invalid timeline, a failed render.
//
// Descriptions, results and errors follow uimaxxxing methodology/11-microcopy.md "Agent-facing
// text" (A1-A6): exact terms, limits once, errors name the fix, advice as notes.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { defineTool, type AgentTool, type ToolImage, type ToolReturn } from "@ummea/agent";
import {
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  MOTION_PRESET_NAMES,
  PUNCH_IN,
  commandSchema,
  framesToSeconds,
  motionPresetCommands,
  punchInCommands,
  sequenceEndFrame,
  type Project,
  type ReadonlyStylePreset,
  type Sequence,
} from "@ummea/core";
import { z } from "zod";
import captionsDoc from "../../../../docs/craft/captions.md" with { type: "text" };
import motionDoc from "../../../../docs/craft/motion-and-graphics.md" with { type: "text" };
import pacingDoc from "../../../../docs/craft/pacing-and-rhythm.md" with { type: "text" };
import shotDoc from "../../../../docs/craft/shot-design.md" with { type: "text" };
import soundDoc from "../../../../docs/craft/sound-and-music.md" with { type: "text" };
import storyDoc from "../../../../docs/craft/story-and-hooks.md" with { type: "text" };
import { failed, guarded, journaledTool } from "./agent-tools";
import { grabFrame, SHEET_GRID, type Region, type Runner } from "./analyse";
import { createDraftRenderer } from "./draft-render";
import { toolsFor, type Log } from "./ffmpeg";
import type { Journal } from "./journal";
import { analyseMedia, CACHE_FILES, type MediaAnalysis, type PartError } from "./media-cache";
import { ASSEMBLYAI_MICRO_USD_PER_HOUR } from "./transcribe";

const MAX_IMAGES_PER_CALL = 6;
const MAX_IMAGES_PER_RUN = 20;
const FRAME_EDGE = 768;
const MAX_TRANSCRIPT_WORDS = 400;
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
  "story-and-hooks": { text: storyDoc, preset: "pacing" },
  "pacing-and-rhythm": { text: pacingDoc, preset: "pacing" },
  "shot-design": { text: shotDoc, preset: null },
  "sound-and-music": { text: soundDoc, preset: "mix" },
  captions: { text: captionsDoc, preset: "caption" },
  "motion-and-graphics": { text: motionDoc, preset: "motion" },
} as const;
const craftNames = Object.keys(CRAFT_DOCS) as [keyof typeof CRAFT_DOCS, ...string[]];

const uuid = z.uuid();

const jpegImage = async (path: string): Promise<ToolImage> => ({
  data: Buffer.from(await Bun.file(path).bytes()).toString("base64"),
  mimeType: "image/jpeg",
});
const round2 = (n: number) => Math.round(n * 100) / 100;
const fps = (s: Sequence) => s.rate.numerator / s.rate.denominator;
const isPartError = (v: unknown): v is PartError =>
  typeof v === "object" && v !== null && "error" in v;
// The first line of the failure, short, so the agent can tell the user what broke.
const partReason = (p: PartError | undefined) => {
  if (!p) return "unknown";
  const line = p.message?.trim().split("\n")[0]?.slice(0, 200);
  return line ? `${p.error}: ${line}` : p.error;
};

const notFound = (what: string, id: string) => `No ${what} ${id}. Check the ids in read_project.`;

function pickSequence(project: Project, sequenceId: string | undefined): Sequence {
  const id = sequenceId ?? project.activeSequenceId ?? project.sequences[0]?.id;
  const sequence = project.sequences.find((s) => s.id === id);
  if (!sequence)
    throw new Error(
      sequenceId
        ? notFound("sequence", sequenceId)
        : "The project has no sequence yet. Add one with edit_timeline.",
    );
  return sequence;
}

function pickAsset(project: Project, assetId: string) {
  const asset = project.assets.find((a) => a.id === assetId);
  if (!asset) throw new Error(notFound("asset", assetId));
  if (!existsSync(asset.path))
    throw new Error(`Media for asset ${assetId} is missing at ${asset.path}. Tell the user.`);
  return asset;
}

// Integer region inside a WxH frame, at least 2 px a side (grabFrame's minimum); null if it starts outside.
export function clampRegion(r: Region, width: number, height: number): Region | null {
  if (r.x >= width || r.y >= height) return null;
  const side = (at: number, size: number, max: number) => {
    const w = Math.max(Math.min(2, max), Math.floor(Math.min(size, max - Math.floor(at))));
    return { at: Math.min(Math.floor(at), max - w), size: w };
  };
  const h = side(r.x, r.width, width);
  const v = side(r.y, r.height, height);
  return { x: h.at, y: v.at, width: h.size, height: v.size };
}

const differs = (a: Region, b: Region) =>
  a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height;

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
  const style = ctx.style ?? DEFAULT_STYLE_PRESET;
  const imageLimit = ctx.maxImagesPerRun ?? MAX_IMAGES_PER_RUN;
  let imagesSent = 0;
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
      log: ctx.log,
    });

  const draft = createDraftRenderer({
    load,
    pickSequence,
    appDataDir: ctx.appDataDir,
    projectId: ctx.projectId,
    toolsDir: ctx.toolsDir,
    log: ctx.log,
    style,
  });

  async function grabAll(
    source: string,
    times: readonly number[],
    region: Region | undefined,
    signal: AbortSignal,
  ): Promise<ToolImage[]> {
    const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
    mkdirSync(ctx.cacheDir, { recursive: true });
    const dir = mkdtempSync(join(ctx.cacheDir, "frames-"));
    try {
      const images: ToolImage[] = [];
      for (const [n, tS] of times.entries()) {
        const out = join(dir, `f${n}.jpg`);
        await grabFrame(ffmpeg, source, tS, out, {
          maxEdge: FRAME_EDGE,
          signal,
          log: ctx.log,
          ...(region ? { region } : {}),
          ...(ctx.run ? { run: ctx.run } : {}),
        });
        if (!existsSync(out))
          throw new Error(`No frame at ${round2(tS)} s. Pick a time inside the media.`);
        images.push(await jpegImage(out));
      }
      return images;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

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
        const sequence = project.sequences.length ? pickSequence(project, args.sequenceId) : null;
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
      const preset = doc.preset
        ? `\n\nStyle preset ${doc.preset}: ${JSON.stringify(style[doc.preset])}`
        : "";
      return `${doc.text.trim()}${preset}`;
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
    description: `Word timings (source seconds) for an asset, at most ${MAX_TRANSCRIPT_WORDS} words per call. Paid once per asset ($${(ASSEMBLYAI_MICRO_USD_PER_HOUR / 1_000_000).toFixed(2)} an hour of audio), then cached.`,
    parameters: z.object({
      assetId: uuid,
      fromS: z.number().nonnegative().default(0),
      toS: z.number().positive().optional(),
    }),
    effect: "read",
    tier: "budget",
    costMicroUsd: ({ assetId }) => transcriptCost(assetId),
    execute: (args, { signal }) =>
      guarded(async () => {
        const asset = pickAsset(load().project, args.assetId);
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
        return `${head}\n${lines.join("\n")}${more}`;
      }),
  });

  const draftSource = z.object({ kind: z.literal("draft"), sequenceId: uuid.optional() });
  const assetSource = z.object({ kind: z.literal("asset"), assetId: uuid });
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
        out.notes = notesFor(style, result, hard, result.durationS);
        return JSON.stringify(out);
      }),
  });

  const regionSchema = z.object({
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    width: z.number().positive(),
    height: z.number().positive(),
  });

  const outside = (width: number, height: number) =>
    failed(
      `region starts outside the frame (${width}x${height}). Pick x < ${width} and y < ${height}.`,
    );

  const frameSourceSchema = z.discriminatedUnion("kind", [
    draftSource.extend({
      frames: z.array(z.int().nonnegative()).min(1).max(MAX_IMAGES_PER_CALL),
    }),
    assetSource.extend({
      seconds: z.array(z.number().nonnegative()).min(1).max(MAX_IMAGES_PER_CALL),
    }),
    z.object({ kind: z.literal("sheet"), assetId: uuid }),
  ]);
  type FrameSource = z.infer<typeof frameSourceSchema>;
  type SourceOf<K extends FrameSource["kind"]> = Extract<FrameSource, { kind: K }>;
  type View = { images: ToolImage[]; label: string; clamped: boolean };

  const requested = (source: FrameSource) =>
    source.kind === "sheet" ? 1 : (source.kind === "draft" ? source.frames : source.seconds).length;

  async function sheetImages(
    source: SourceOf<"sheet">,
    signal: AbortSignal,
  ): Promise<View | ToolReturn> {
    const asset = pickAsset(load().project, source.assetId);
    const sheet = (await analyse(asset.path, ["contactSheet"], signal)).contactSheet;
    if (!sheet || isPartError(sheet))
      return failed(`No contact sheet (${partReason(sheet)}). Try seconds instead.`);
    return {
      images: [await jpegImage(sheet.path)],
      label: `contact sheet, ${SHEET_GRID.cols}x${SHEET_GRID.rows} frames evenly spaced`,
      clamped: false,
    };
  }

  async function draftImages(
    source: SourceOf<"draft">,
    take: number,
    region: Region | undefined,
    signal: AbortSignal,
  ): Promise<View | ToolReturn> {
    const wanted = source.frames.slice(0, take);
    const d = await draft(source.sequenceId, signal);
    const end = sequenceEndFrame(d.sequence);
    const past = wanted.find((f) => f >= end);
    if (past !== undefined)
      return failed(`Frame ${past} is past the end (${end} frames). Pick frames below ${end}.`);
    const { width: sw, height: sh } = d.sequence;
    const fit = region && clampRegion(region, sw, sh);
    if (fit === null) return outside(sw, sh);
    const scale = d.size.width / sw;
    const scaled =
      fit &&
      clampRegion(
        {
          x: fit.x * scale,
          y: fit.y * scale,
          width: fit.width * scale,
          height: fit.height * scale,
        },
        d.size.width,
        d.size.height,
      );
    const rate = fps(d.sequence);
    // Floor to the millisecond so the seek never lands past the frame's start.
    const times = wanted.map((f) => Math.floor((f / rate) * 1000) / 1000);
    return {
      images: await grabAll(d.path, times, scaled ?? undefined, signal),
      label: `draft r${d.revision} frames ${wanted.join(", ")}`,
      clamped: !!fit && differs(fit, region!),
    };
  }

  async function assetImages(
    source: SourceOf<"asset">,
    take: number,
    region: Region | undefined,
    signal: AbortSignal,
  ): Promise<View | ToolReturn> {
    const asset = pickAsset(load().project, source.assetId);
    const wanted = source.seconds.slice(0, take);
    let fit = region;
    let clamped = false;
    if (region) {
      const size = (await analyse(asset.path, [], signal)).size;
      if (size) {
        const c = clampRegion(region, size.width, size.height);
        if (c === null) return outside(size.width, size.height);
        clamped = differs(c, region);
        fit = c;
      }
    }
    return {
      images: await grabAll(asset.path, wanted, fit, signal),
      label: `asset ${asset.name} at ${wanted.map((s) => `${s} s`).join(", ")}`,
      clamped,
    };
  }

  const viewFrames = defineTool({
    name: "view_frames",
    description: `See images: the draft at timeline frames, an asset at seconds, or an asset contact sheet. region (draft: sequence pixels; asset: its pixels) zooms in. ${MAX_IMAGES_PER_CALL} per call, ${MAX_IMAGES_PER_RUN} per run.`,
    parameters: z.object({
      source: frameSourceSchema,
      region: regionSchema.optional(),
    }),
    effect: "read",
    tier: "auto",
    execute: ({ source, region }, { signal }) =>
      guarded(async () => {
        const left = imageLimit - imagesSent;
        if (left <= 0)
          return failed(
            `Image budget used (${imageLimit} per run). Use measure or read_transcript instead.`,
          );
        // Reserve before awaiting so concurrent calls can't overspend the budget.
        const take = Math.min(requested(source), left);
        imagesSent += take;
        let refund = take;
        try {
          let view: View | ToolReturn;
          switch (source.kind) {
            case "sheet":
              view = await sheetImages(source, signal);
              break;
            case "draft":
              view = await draftImages(source, take, region, signal);
              break;
            case "asset":
              view = await assetImages(source, take, region, signal);
              break;
          }
          if (typeof view === "string" || !("label" in view)) return view;
          const { images, label, clamped } = view;
          imagesSent -= take - images.length;
          refund = 0;
          const dropped = requested(source) > images.length;
          const budget = `${imageLimit - imagesSent} images left this run`;
          return {
            content: `${label}${region ? ", zoomed" : ""}${clamped ? " (region clamped to the frame)" : ""}. ${budget}${dropped ? "; the rest were over budget" : ""}.`,
            images,
          };
        } finally {
          imagesSent -= refund;
        }
      }),
  });

  const target = { journal: ctx.journal, projectId: ctx.projectId, runId: ctx.runId };
  const editTimeline = journaledTool(target, {
    name: "edit_timeline",
    description:
      "Apply timeline commands in order as one undo step. Frames are integers at the sequence rate. Ids are new UUIDs you choose.",
    parameters: z.object({ commands: z.array(commandSchema).min(1).max(100) }),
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
      easing: z.string().min(1).max(200).optional(),
    }),
    toCommands: ({ sequenceId, trackId, cutFrames, ...options }, project) => {
      const sequence = pickSequence(project, sequenceId);
      const commands = punchInCommands(sequence, trackId, cutFrames, options);
      if (commands.length > 0) return commands;
      throw new Error(
        `Nothing to zoom: zoomPermille must be above ${PUNCH_IN.minZoom}, and at least one zoomed segment (every other one between cuts) must last 0.1 s or more and cover a video or image item on the track.`,
      );
    },
  });

  const motionChoice = z.enum(["none", ...MOTION_PRESET_NAMES]).optional();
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
      const sequence = pickSequence(project, sequenceId);
      if (!sequence.tracks.some((t) => t.items.some((i) => i.id === itemId)))
        throw new Error(notFound("item", `${itemId} in sequence ${sequenceId}`));
      return motionPresetCommands(sequence, itemId, { entrance, exit }, style.motion);
    },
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
        return `Draft r${d.revision}: ${d.path}, ${d.size.width}x${d.size.height}, ${frames} frames (${round2(framesToSeconds(frames, d.sequence.rate))} s), ${took}.`;
      }),
  });

  return [
    readProject,
    readCraftDoc,
    readTranscript,
    measure,
    viewFrames,
    editTimeline,
    punchIn,
    motionPreset,
    undo,
    renderDraft,
  ];
}
