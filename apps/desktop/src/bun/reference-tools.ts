// The reference tools: draft_look reads a style from a video, compare_reference checks the draft against one.
import { mkdirSync } from "node:fs";
import { basename } from "node:path";
import { defineTool, type AgentTool, type ToolImage } from "@ummea/agent";
import {
  BUNDLED_FONT_FAMILIES,
  DEFAULT_BUILD,
  sequenceEndFrame,
  type Project,
  type ReadonlyStylePreset,
} from "@ummea/core";
import { z } from "zod";
import { guarded } from "./agent-tools";
import { toolsFor } from "./ffmpeg";
import type { ImageBudget, ViewFramesDeps } from "./frame-tools";
import {
  readReference,
  readReferenceRange,
  type MediaAnalysis,
  type ReferenceOptions,
} from "./media-cache";
import type { MotionGuide } from "./read-tools";
import {
  diffStyle,
  lookDraft,
  measureElements,
  measureStill,
  mergeStyle,
  type RangeReading,
} from "./reference";
import { compareReference, formatCompare } from "./reference-compare";
import { diffElements, diffStrips } from "./reference-diff";
import {
  busiestStretch,
  elementsInRange,
  elementsSize,
  rangeElements,
  topElements,
  type Easing,
} from "./reference-elements";
import { EDITOR_EASING } from "./reference-moves";
import { compareInPlace, IN_PLACE_UNREAD, listInPlace } from "./reference-still-notes";
import {
  MEDIA_TOOL_TIMEOUT_MS,
  checkTimeWindow,
  fps,
  isPartError,
  jpegImage,
  partReason,
  pickAsset,
  round2,
  timeRange,
  uuid,
  type TimeWindow,
  type VideoToolsContext,
} from "./video-shared";

const MOTION_GUIDE_NOTE =
  "Before building: read_craft_doc motion-and-graphics covers moving things together (follow), paths, repeats and shapes with several forms.";

const editorEasing = <T extends { easing?: Easing }>(item: T) => ({
  ...item,
  ...(item.easing && { easing: EDITOR_EASING[item.easing] }),
});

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
  const { shots, total, leftOut, movesLeftOut } = range
    ? rangeElements(range.elements, range.startS, range.endS)
    : { ...topElements(measure.elements ?? []), movesLeftOut: 0 };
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
  if (movesLeftOut)
    notes.push(
      `No room for the moves of ${movesLeftOut} listed shapes; pass a shorter range to see them.`,
    );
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

type Draft = Awaited<ReturnType<ViewFramesDeps["draft"]>>;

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

// What changes in place, read alike in the reference and the draft over the draft's range.
async function compareStill(
  ctx: VideoToolsContext,
  signal: AbortSignal,
  input: {
    ffmpeg: string;
    path: string;
    draft: Draft;
    cutsS: number[];
    window: TimeWindow;
    info: MediaAnalysis;
  },
): Promise<string[]> {
  const { ffmpeg, path, draft, cutsS, window, info } = input;
  const started = performance.now();
  const rate = fps(draft.sequence);
  const options = {
    ...mediaOptions(ctx, signal),
    size: elementsSize(info.size?.width ?? 16, info.size?.height ?? 9),
    sourceRate: Math.min(rate, info.fps ?? rate),
    cutsS,
  };
  const [theirs, ours] = await Promise.all([
    measureStill(ffmpeg, path, window, {
      ...options,
      offsetS: window.startS,
      assumeBt709: info.assumeBt709,
    }),
    measureStill(ffmpeg, draft.path, window, { ...options, offsetS: 0 }),
  ]);
  ctx.log(`changes in place compared in ${Math.round(performance.now() - started)} ms`);
  const startFrame = draft.range?.inFrame ?? 0;
  const frameAt = (s: number) => startFrame + Math.round((s - window.startS) * rate);
  const outFrame = draft.range?.outFrame ?? 0;
  // The reference's length is rounded to 1 ms, so a frame past its end can measure a hair less.
  const cut = outFrame / rate - window.endS > 1 / rate - 0.001;
  const unread = cut
    ? [`frames ${frameAt(window.endS)}-${outFrame}: after the reference ends`]
    : [];
  return compareInPlace(theirs, ours, frameAt, unread);
}

export interface ReferenceToolsDeps extends ViewFramesDeps {
  readonly styleOf: (project: Project) => ReadonlyStylePreset;
  readonly motionGuide: MotionGuide;
}

export function createReferenceTools(
  ctx: VideoToolsContext,
  { analyse, draft, load, budget, styleOf, motionGuide }: ReferenceToolsDeps,
): { draftLook: AgentTool; compareRef: AgentTool } {
  const draftLook = defineTool({
    name: "draft_look",
    description:
      "Reference video (absolute path) to a style draft: changed preset fields, plus a contact sheet for type and caption choices. elements: true adds shots' shapes and camera moves (box or scale/x/y, timing, permille; degrees; count = grid dots; range = seconds: re-reads shapes closely there, fromS/toS cut to it, camera moves whole-film, plus each shape's separate moves (reach = % of its time at 20/50/80% of its distance; misfit = gap from the nearest easing) and inPlace: drift after landing, colour travel, background change, and notRead; faint = seen by a shadow or line, whose box and colour it gives; camera null = unmeasured; bounce is no keyframe easing). Apply: edit_timeline setProperty project key style.",
    parameters: z.object({
      path: z.string().min(1),
      elements: z.boolean().optional(),
      range: timeRange.optional(),
    }),
    effect: "read",
    tier: "auto",
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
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
        if (!close) notes.push(`not read: ${IN_PLACE_UNREAD}`);
        const fields = shapes && elementFields(measure, close, notes);
        if (shapes && !motionGuide.known) {
          notes.push(MOTION_GUIDE_NOTE);
          motionGuide.known = true;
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
          ...(close && listInPlace(close.still)),
        });
        return withImages(content, images);
      }),
  });

  const compareRef = defineTool({
    name: "compare_reference",
    description:
      "Compare the draft (or a frame range) with a reference video (asset id or absolute path), per shot: moving share, motion onset and peak, peak spread in frames (1 = hold then pop), worst frame, empty stretches. range also compares drift after landing, colour travel and background change. elements: true adds per-shape differences (missing, still, early/late, easing, travel) with strips, reference on top. Advice only.",
    parameters: z.object({
      reference: z.string().min(1),
      sequenceId: uuid.optional(),
      range: z.object({ inFrame: z.int().nonnegative(), outFrame: z.int().positive() }).optional(),
      elements: z.boolean().optional(),
    }),
    effect: "read",
    tier: "auto",
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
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
        const info = await analyse(path, [], signal);
        const still = window
          ? await compareStill(ctx, signal, {
              ffmpeg: tools.ffmpeg,
              path,
              draft: d,
              cutsS: measure.cutsS,
              window,
              info,
            })
          : [`Not read: ${IN_PLACE_UNREAD}.`];
        const content = [compareHeader(d, path), formatCompare(result, elements), ...still].join(
          "\n",
        );
        if (!elements) return content;
        const diff = await compareElements(ctx, budget, signal, {
          ffmpeg: tools.ffmpeg,
          path,
          draft: d,
          measure,
          window,
          viewable: isAssetId(reference),
          assumeBt709: info.assumeBt709,
        });
        return withImages([content, ...diff.lines].join("\n"), diff.images);
      }),
  });

  return { draftLook, compareRef };
}
