// The video agent's first tools (docs/research/agent.md "Tools"). They take exact frames, seconds
// and pixels, never judge taste, and return measurements with advice notes. Errors only for broken
// input or output: missing media, an invalid timeline, a failed render.
//
// Descriptions, results and errors follow uimaxxxing methodology/11-microcopy.md "Agent-facing
// text" (A1-A6): exact terms, limits once, errors name the fix, advice as notes.
import type { AgentTool } from "@ummea/agent";
import { DEFAULT_BUILD, projectStyle, type Project } from "@ummea/core";
import { beatRunnerFor } from "./beats";
import { soundMeasurer } from "./clip-sound";
import { createMakeCaptionsTool } from "./caption-tools";
import { createDraftRenderer } from "./draft-render";
import { createDraftTools } from "./draft-tools";
import { createEditTools } from "./edit-tools";
import { createExportTool } from "./export-tools";
import { probeMedia, toolsFor } from "./ffmpeg";
import { createImageBudget, createViewFramesTool } from "./frame-tools";
import { createGenTools } from "./gen-tools";
import { createPlaceIconTool } from "./icon-tools";
import { createLibraryTools } from "./library-tools";
import { analyseMedia } from "./media-cache";
import { createAnalyseMusicTool } from "./music-tools";
import { createReadTools, type MotionGuide } from "./read-tools";
import { createReferenceTools } from "./reference-tools";
import { createSoundGenTools } from "./sound-gen-tools";
import { createSoundTools } from "./sound-tools";
import { createStockTools } from "./stock-tools";
import { createTraceShapeTool } from "./trace-tools";
import { createReadTranscriptTool } from "./transcript-tools";
import type { VideoToolsContext } from "./video-shared";

export { notesFor } from "./draft-tools";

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

  const motionGuide: MotionGuide = { known: false };
  const budget = createImageBudget(ctx.maxImagesPerRun);
  const { readProject, readCraftDoc } = createReadTools(ctx, { load, styleOf, motionGuide });
  const { measure, renderDraft } = createDraftTools(ctx, { analyse, draft, load, styleOf });
  const { draftLook, compareRef } = createReferenceTools(ctx, {
    analyse,
    draft,
    load,
    budget,
    styleOf,
    motionGuide,
  });
  const probeFor = (signal?: AbortSignal) => async (path: string) =>
    probeMedia((await toolsFor(DEFAULT_BUILD, ctx.toolsDir)).ffprobe, path, {
      log: ctx.log,
      ...(signal ? { signal } : {}),
    });
  const soundFor = (signal?: AbortSignal) => soundMeasurer(ctx.toolsDir, ctx.log, signal);
  const edits = createEditTools(ctx, { load, styleOf, probe: probeFor(), soundFor });
  return [
    readProject,
    readCraftDoc,
    createReadTranscriptTool(ctx, { analyse, load }),
    createAnalyseMusicTool({ analyse, load }),
    measure,
    createViewFramesTool(ctx, { analyse, draft, load, budget }),
    draftLook,
    compareRef,
    createTraceShapeTool(ctx, { analyse, draft, load, styleOf }),
    edits.importMediaTool,
    ...createStockTools(ctx, { probeFor, soundFor }),
    ...createGenTools(ctx, { probeFor, soundFor }),
    edits.editTimeline,
    createPlaceIconTool(ctx),
    edits.punchIn,
    edits.motionPreset,
    createMakeCaptionsTool(ctx, { analyse, load, styleOf }),
    ...createLibraryTools(ctx, { probeFor, soundFor }),
    ...createSoundGenTools(ctx),
    ...createSoundTools(ctx, { analyse, load, styleOf }),
    edits.undo,
    renderDraft,
    createExportTool(ctx, { load, styleOf }),
  ];
}
