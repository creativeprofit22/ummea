// The video agent's first tools (docs/research/agent.md "Tools"). They take exact frames, seconds
// and pixels, never judge taste, and return measurements with advice notes. Errors only for broken
// input or output: missing media, an invalid timeline, a failed render.
//
// Descriptions, results and errors follow uimaxxxing methodology/11-microcopy.md "Agent-facing
// text" (A1-A6): exact terms, limits once, errors name the fix, advice as notes.
import { mkdirSync } from "node:fs";
import { basename } from "node:path";
import { defineTool, type AgentTool, type ToolImage } from "@ummea/agent";
import {
  BUNDLED_FONT_FAMILIES,
  DEFAULT_BUILD,
  projectStyle,
  framesToSeconds,
  resolveSequence,
  sequenceEndFrame,
  type Project,
  type ReadonlyStylePreset,
} from "@ummea/core";
import { z } from "zod";
import artDoc from "../../../../docs/craft/art-direction.md" with { type: "text" };
import captionsDoc from "../../../../docs/craft/captions.md" with { type: "text" };
import motionDoc from "../../../../docs/craft/motion-and-graphics.md" with { type: "text" };
import relayDoc from "../../../../docs/craft/styles/relay.md" with { type: "text" };
import pacingDoc from "../../../../docs/craft/pacing-and-rhythm.md" with { type: "text" };
import shotDoc from "../../../../docs/craft/shot-design.md" with { type: "text" };
import soundDoc from "../../../../docs/craft/sound-and-music.md" with { type: "text" };
import storyDoc from "../../../../docs/craft/story-and-hooks.md" with { type: "text" };
import { guarded } from "./agent-tools";
import { shotCuts } from "./analyse";
import { beatRunnerFor } from "./beats";
import { createMakeCaptionsTool } from "./caption-tools";
import { createDraftRenderer } from "./draft-render";
import { createEditTools } from "./edit-tools";
import { createExportTool } from "./export-tools";
import { createGenTools } from "./gen-tools";
import {
  createImageBudget,
  createViewFramesTool,
  draftSheet,
  sheetFrames,
  type ImageBudget,
} from "./frame-tools";
import { exportBlursGraphics } from "./render";
import { createSoundTools } from "./sound-tools";
import { createStockTools } from "./stock-tools";
import { createTraceShapeTool } from "./trace-tools";
import { probeMedia, toolsFor } from "./ffmpeg";
import {
  analyseMedia,
  readReference,
  readReferenceRange,
  type MediaAnalysis,
  type ReferenceOptions,
} from "./media-cache";
import { diffStyle, lookDraft, measureElements, mergeStyle, type RangeReading } from "./reference";
import { compareReference, formatCompare } from "./reference-compare";
import { diffElements, diffStrips } from "./reference-diff";
import {
  busiestStretch,
  elementsInRange,
  rangeElements,
  topElements,
  type Easing,
} from "./reference-elements";
import { createAnalyseMusicTool } from "./music-tools";
import { createReadTranscriptTool } from "./transcript-tools";
import {
  assetSource,
  draftSource,
  fps,
  isPartError,
  jpegImage,
  partReason,
  pickAsset,
  round2,
  uuid,
  type VideoToolsContext,
} from "./video-shared";

const HISTORY_SHOWN = 10;

const MOTION_GUIDE_NOTE =
  "Before building: read_craft_doc motion-and-graphics covers moving things together (follow), paths, repeats and shapes with several forms.";

// Measured easing labels as keyframe descriptors. No curve or spring matches bounce, so it stays a label.
const EDITOR_EASING: Record<Easing, string> = {
  linear: "linear",
  "ease-in": "easeIn",
  "ease-out": "easeOut",
  "ease-in-out": "easeInOut",
  "back-out": "cubicBezier(0.34,1.56,0.64,1)",
  bounce: "bounce",
};
const editorEasing = <T extends { easing?: Easing }>(item: T) => ({
  ...item,
  ...(item.easing && { easing: EDITOR_EASING[item.easing] }),
});

const CRAFT_DOCS = {
  "art-direction": { text: artDoc, presets: ["colour", "type", "motionFeel"] },
  "style-relay": {
    text: relayDoc,
    presets: ["colour", "type", "motionFeel", "shape", "density"],
  },
  "story-and-hooks": { text: storyDoc, presets: ["pacing"] },
  "pacing-and-rhythm": { text: pacingDoc, presets: ["pacing"] },
  "shot-design": { text: shotDoc, presets: [] },
  "sound-and-music": { text: soundDoc, presets: ["mix"] },
  captions: { text: captionsDoc, presets: ["caption", "captionLook"] },
  "motion-and-graphics": {
    text: motionDoc,
    presets: ["motion", "motionFeel", "shape", "texture", "density", "grain"],
  },
} as const satisfies Record<
  string,
  { text: string; presets: readonly (keyof ReadonlyStylePreset)[] }
>;
const craftNames = Object.keys(CRAFT_DOCS) as [keyof typeof CRAFT_DOCS, ...string[]];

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

const REFERENCE_ERRORS: Record<string, string> = {
  no_video: "has no video stream. Pass a video file.",
  duration_unknown: "has no readable duration. Re-encode it or pass another file.",
};

async function referenceOptions(
  ctx: VideoToolsContext,
  signal: AbortSignal,
): Promise<ReferenceOptions> {
  return {
    tools: await toolsFor(DEFAULT_BUILD, ctx.toolsDir),
    cacheDir: ctx.cacheDir,
    signal,
    log: ctx.log,
    ...(ctx.run ? { run: ctx.run } : {}),
    ...(ctx.referenceDecode ? { decode: ctx.referenceDecode } : {}),
  };
}

async function readToolReference(
  ctx: VideoToolsContext,
  path: string,
  elements: boolean | undefined,
  signal: AbortSignal,
) {
  const options = await referenceOptions(ctx, signal);
  return readReference(path, { ...options, ...(elements && { elements }) }).catch(
    (error: Error) => {
      const fix = REFERENCE_ERRORS[error.message];
      throw fix ? new Error(`${path} ${fix}`) : error;
    },
  );
}

// The sheet as a tool image, or none with a note saying why.
async function sheetImages(
  sheet: MediaAnalysis["contactSheet"],
  budget: ImageBudget,
  notes: string[],
): Promise<ToolImage[]> {
  if (!sheet || isPartError(sheet)) {
    notes.push(`no contact sheet (${partReason(sheet)})`);
    return [];
  }
  if (budget.reserve(1) === 0) {
    notes.push("contact sheet skipped: image budget used");
    return [];
  }
  return [await jpegImage(sheet.path)];
}

// camera null = camera pass skipped (no vidstabdetect), not "no moves".
function elementFields(
  measure: Awaited<ReturnType<typeof readReference>>,
  // The range asked for, read closely.
  range: (TimeWindow & RangeReading) | undefined,
  notes: string[],
) {
  const { shots, total, leftOut } = range
    ? rangeElements(range.elements, range.startS, range.endS)
    : topElements(measure.elements ?? []);
  if (range?.reduced)
    notes.push(
      `Long range: shapes read at ${range.rate} frames a second; pass a shorter range for finer steps.`,
    );
  if (leftOut) {
    const next = range
      ? busiestStretch(range.elements, range.startS, range.endS)
      : busiestStretch(measure.elements ?? [], 0, measure.durationS);
    const advice = next
      ? `to list more, pass the busiest stretch next: range ${JSON.stringify(next)}.`
      : "the biggest that fit are listed.";
    notes.push(`${leftOut} of ${total} shapes left out; ${advice}`);
  }
  return {
    elements: shots.map((s) => ({
      ...s,
      elements: s.elements.map(editorEasing),
    })),
    camera: measure.camera?.map(editorEasing) ?? null,
  };
}

function withImages(content: string, images: ToolImage[]) {
  return images.length ? { content, images } : content;
}

const isAssetId = (reference: string) => uuid.safeParse(reference).success;

type Draft = Awaited<ReturnType<ReturnType<typeof createDraftRenderer>>>;
type TimeWindow = { startS: number; endS: number };

function checkTimeWindow({ startS, endS }: TimeWindow, durationS: number) {
  if (startS < 0 || endS > durationS || endS <= startS)
    throw new Error(
      `Range ${startS}-${endS} s is not valid. Pass startS before endS, both within 0-${durationS} s.`,
    );
}

// The reference seconds the draft's frame range covers; none for a whole-draft compare.
function rangeWindow({ range, sequence }: Draft, durationS: number): TimeWindow | undefined {
  const rate = fps(sequence);
  const startS = range ? range.inFrame / rate : 0;
  if (startS >= durationS)
    throw new Error(
      `Range starts at ${round2(startS)} s, after the reference ends (${durationS} s). Pass an earlier inFrame.`,
    );
  if (!range) return undefined;
  return { startS, endS: Math.min(range.outFrame / rate, durationS) };
}

function compareHeader({ revision, range }: Draft, path: string): string {
  const span = range ? ` frames ${range.inFrame}-${range.outFrame}` : "";
  return `Draft r${revision}${span} vs ${basename(path)}:`;
}

function mediaOptions(ctx: VideoToolsContext, signal: AbortSignal) {
  return {
    tmpDir: ctx.cacheDir,
    signal,
    log: ctx.log,
    ...(ctx.run ? { run: ctx.run } : {}),
  };
}

// Reserves image budget first and hands it back if drawing fails.
async function budgetedStrips(
  budget: ImageBudget,
  noted: Parameters<typeof diffStrips>[3],
  draw: (limit: number) => Promise<Buffer[]>,
) {
  const wanted = Math.min(4, noted.length);
  const take = budget.reserve(wanted);
  const strips = await draw(take).catch((error: unknown) => {
    budget.release(take);
    throw error;
  });
  return { strips, skipped: take < wanted };
}

// diffElements leaves faint shapes out, so say how many the agent still has to look at.
function faintLine(count: number, viewable: boolean): string {
  const [shapes, them] = count === 1 ? ["shape", "it"] : ["shapes", "them"];
  const check = viewable ? `check ${them} with view_frames` : "check frames";
  return `${count} faint reference ${shapes} (seen by a shadow or line) not compared; ${check}.`;
}

function elementLines(text: string, strips: number, skipped: boolean, faint?: string): string[] {
  const lines = ["", "Elements (advice only):", text || "no differences found"];
  if (strips)
    lines.push(
      `Images: the first ${strips} lines above, reference over draft at start, middle, end.`,
    );
  if (skipped) lines.push("some strips skipped: image budget used");
  if (faint) lines.push(faint);
  return lines;
}

async function compareElements(
  ctx: VideoToolsContext,
  budget: ImageBudget,
  signal: AbortSignal,
  input: {
    ffmpeg: string;
    path: string;
    draft: Draft;
    measure: Awaited<ReturnType<typeof readReference>>;
    window: TimeWindow | undefined;
    // view_frames can show the reference: it takes asset ids, not paths.
    viewable: boolean;
    // The reference's, as in MediaInfo.video.
    assumeBt709: boolean | undefined;
  },
) {
  const { ffmpeg, path, draft, measure, window, viewable, assumeBt709 } = input;
  const started = performance.now();
  const rate = fps(draft.sequence);
  const basis = measure.elementBasis!;
  const compared = window ?? {
    startS: 0,
    endS: Math.min(sequenceEndFrame(draft.sequence) / rate, measure.durationS),
  };
  const options = mediaOptions(ctx, signal);
  const ours = await measureElements(ffmpeg, draft.path, basis, compared, options);
  const diff = diffElements(measure.elements ?? [], ours, {
    fps: rate,
    rate: basis.rate,
    window: compared,
  });
  const { strips, skipped } = await budgetedStrips(budget, diff.noted, (limit) =>
    diffStrips(ffmpeg, path, draft.path, diff.noted, {
      ...options,
      window: compared,
      frame: basis,
      rate: basis.rate,
      limit,
      assumeBt709,
    }),
  );
  ctx.log(`element diff done in ${Math.round(performance.now() - started)} ms`);
  const images: ToolImage[] = strips.map((b) => ({
    data: b.toString("base64"),
    mimeType: "image/jpeg",
  }));
  const faint = elementsInRange(measure.elements ?? [], compared.startS, compared.endS)
    .flatMap((shot) => shot.elements)
    .filter((e) => e.faint).length;
  const note = faint ? faintLine(faint, viewable) : undefined;
  return { lines: elementLines(diff.text, strips.length, skipped, note), images };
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
          id: project.id,
          name: project.name,
          ...(project.look ? { look: project.look } : {}),
          ...(project.style ? { style: project.style } : {}),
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

  // The motion guide was opened or pointed at in this run.
  let motionGuideKnown = false;
  const readCraftDoc = defineTool({
    name: "read_craft_doc",
    description: "Load a craft doc of taste defaults (advice) and matching preset values.",
    parameters: z.object({ name: z.enum(craftNames) }),
    effect: "read",
    tier: "auto",
    execute: async ({ name }) => {
      const doc = CRAFT_DOCS[name as keyof typeof CRAFT_DOCS];
      const style = styleOf(load().project);
      const presets = doc.presets.map(
        (group) => `\n\nStyle preset ${group}: ${JSON.stringify(style[group])}`,
      );
      if (name === "motion-and-graphics") motionGuideKnown = true;
      return `${doc.text.trim()}${presets.join("")}`;
    },
  });

  const readTranscript = createReadTranscriptTool(ctx, { analyse, load });
  const analyseMusic = createAnalyseMusicTool({ analyse, load });
  const budget = createImageBudget(ctx.maxImagesPerRun);
  // Drafts whose sheet this run already has; a draft's path is unique to its revision and range.
  const sheetsShown = new Set<string>();
  const viewFrames = createViewFramesTool(ctx, { analyse, draft, load, budget });

  const draftLook = defineTool({
    name: "draft_look",
    description:
      "Reference video (absolute path) to a style draft: changed preset fields, plus a contact sheet for type and caption choices. elements: true adds shots' shapes and camera moves (box or scale/x/y, timing, permille; degrees; count = grid dots; range = seconds: re-reads shapes closely there, fromS/toS cut to it, camera moves whole-film; faint = seen by a shadow or line; its box and colour are that mark's, not the whole shape's; camera null = unmeasured; bounce is no keyframe easing). Apply: edit_timeline setProperty project key style.",
    parameters: z.object({
      path: z.string().min(1),
      elements: z.boolean().optional(),
      range: z.object({ startS: z.number(), endS: z.number() }).optional(),
    }),
    effect: "read",
    tier: "auto",
    paths: ({ path }) => [path],
    execute: ({ path, elements, range }, { signal }) =>
      guarded(async () => {
        const shapes = elements || range !== undefined;
        const [measure, sheetResult] = await Promise.all([
          readToolReference(ctx, path, shapes, signal),
          analyse(path, ["contactSheet"], signal),
        ]);
        if (range) checkTimeWindow(range, measure.durationS);
        // Before the sheet takes an image from the budget: this read can fail.
        const close = range && {
          ...range,
          ...(await readReferenceRange(
            path,
            range,
            measure.elementBasis!,
            await referenceOptions(ctx, signal),
          )),
        };
        const { project } = load();
        const { style, notes } = lookDraft(measure);
        const changed = diffStyle(style, styleOf(project));
        const images = await sheetImages(sheetResult.contactSheet, budget, notes);
        if (Object.keys(changed).length === 0) notes.push("the current preset already matches");
        const fields = shapes && elementFields(measure, close, notes);
        if (shapes && !motionGuideKnown) {
          notes.push(MOTION_GUIDE_NOTE);
          motionGuideKnown = true;
        }
        const content = JSON.stringify({
          projectId: project.id,
          shots: measure.shotsS.length,
          shotS: measure.shotS,
          energy: measure.energy.level,
          // The full value for key style: the project's saved style with this draft on top.
          draft: mergeStyle(project.style ?? {}, changed),
          fontsForTypeRoles: BUNDLED_FONT_FAMILIES,
          notes,
          ...fields,
        });
        return withImages(content, images);
      }),
  });
  const compareRef = defineTool({
    name: "compare_reference",
    description:
      "Compare the draft (or a frame range of it) with a reference video (asset id or absolute path), per reference shot: moving share, motion onset and peak, peak spread in frames (1 = hold then pop), worst frame, empty stretches. elements: true adds per-shape differences (missing, still, early/late, easing, travel) with strips, reference over draft. Advice notes only.",
    parameters: z.object({
      reference: z.string().min(1),
      sequenceId: uuid.optional(),
      range: z.object({ inFrame: z.int().nonnegative(), outFrame: z.int().positive() }).optional(),
      elements: z.boolean().optional(),
    }),
    effect: "read",
    tier: "auto",
    paths: ({ reference }) => (isAssetId(reference) ? [] : [reference]),
    execute: ({ reference, sequenceId, range, elements }, { signal }) =>
      guarded(async () => {
        const path = isAssetId(reference) ? pickAsset(load().project, reference).path : reference;
        const tools = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
        const [measure, d] = await Promise.all([
          readToolReference(ctx, path, elements, signal),
          draft(sequenceId, signal, { range }),
        ]);
        const window = rangeWindow(d, measure.durationS);
        mkdirSync(ctx.cacheDir, { recursive: true });
        const result = await compareReference(tools.ffmpeg, path, d.path, {
          cutsS: measure.cutsS,
          durationS: measure.durationS,
          clock: { fps: fps(d.sequence), startFrame: d.range?.inFrame ?? 0 },
          ...(window && { window }),
          ...mediaOptions(ctx, signal),
        });
        const content = `${compareHeader(d, path)}\n${formatCompare(result, elements)}`;
        if (!elements) return content;
        const diff = await compareElements(ctx, budget, signal, {
          ffmpeg: tools.ffmpeg,
          path,
          draft: d,
          measure,
          window,
          viewable: isAssetId(reference),
          assumeBt709: (await analyse(path, [], signal)).assumeBt709,
        });
        return withImages([content, ...diff.lines].join("\n"), diff.images);
      }),
  });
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
        const durationS = result.durationS;
        const shots = durationS === null ? [] : shotCuts(cuts, durationS);
        out.notes = notesFor(styleOf(load().project), result, shots, durationS);
        return JSON.stringify(out);
      }),
  });

  const edits = createEditTools(ctx, { load, styleOf });

  // The sheet is a bonus: without one the draft still comes back, with a note saying why.
  async function sheetOnce(
    path: string,
    { inFrame, outFrame }: { inFrame: number; outFrame: number },
    signal: AbortSignal,
  ): Promise<{ note: string; images?: ToolImage[] }> {
    if (sheetsShown.has(path)) return { note: "Sheet already sent for this draft." };
    // Marked before awaiting so concurrent calls send one sheet.
    sheetsShown.add(path);
    const offsets = sheetFrames(outFrame - inFrame);
    try {
      const images = [await draftSheet(ctx, path, offsets, signal)];
      const frames = offsets.map((n) => inFrame + n).join(", ");
      return { note: `Sheet, left to right, top to bottom: frames ${frames}.`, images };
    } catch (error) {
      sheetsShown.delete(path);
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return { note: `No sheet (${message.trim().split("\n")[0]!.slice(0, 200)}).` };
    }
  }

  const renderDraft = defineTool({
    name: "render_draft",
    description:
      "Render a draft MP4 of the active (or given) sequence at the current revision, loudness-normalised. Reused until the next edit. range (out exclusive) renders just those frames, fast. Returns a contact sheet once per draft, outside the image limit.",
    parameters: z.object({
      sequenceId: uuid.optional(),
      range: z.object({ inFrame: z.int().nonnegative(), outFrame: z.int().positive() }).optional(),
    }),
    effect: "read",
    tier: "auto",
    execute: ({ sequenceId, range }, { signal }) =>
      guarded(async () => {
        const d = await draft(sequenceId, signal, { range });
        const end = sequenceEndFrame(d.sequence);
        const r = d.range ?? { inFrame: 0, outFrame: end };
        const frames = r.outFrame - r.inFrame;
        const span = d.range ? `frames ${r.inFrame}-${r.outFrame} of ${end}` : `${frames} frames`;
        const took = d.ms === null ? "reused" : `rendered in ${d.ms} ms`;
        const notes = d.notes.length ? ` Notes: ${d.notes.join(" ")}` : "";
        const blur = exportBlursGraphics(d.sequence, styleOf(load().project))
          ? " Drafts show no motion blur; exports do."
          : "";
        const { note, images } = await sheetOnce(d.path, r, signal);
        return {
          content: `Draft r${d.revision}: ${d.path}, ${d.size.width}x${d.size.height}, ${span} (${round2(framesToSeconds(frames, d.sequence.rate))} s), ${took}.${notes}${blur} ${note}`,
          ...(images ? { images } : {}),
        };
      }),
  });

  const probeFor = (signal: AbortSignal) => async (path: string) =>
    probeMedia((await toolsFor(DEFAULT_BUILD, ctx.toolsDir)).ffprobe, path, {
      log: ctx.log,
      signal,
    });
  return [
    readProject,
    readCraftDoc,
    readTranscript,
    analyseMusic,
    measure,
    viewFrames,
    draftLook,
    compareRef,
    createTraceShapeTool(ctx, { analyse, load, styleOf }),
    edits.importMediaTool,
    ...createStockTools(ctx, { probeFor }),
    ...createGenTools(ctx, { probeFor }),
    edits.editTimeline,
    edits.punchIn,
    edits.motionPreset,
    createMakeCaptionsTool(ctx, { analyse, load, styleOf }),
    ...soundTools,
    edits.undo,
    renderDraft,
    createExportTool(ctx, { load, styleOf }),
  ];
}
