// The agent's write tools: timeline commands, punch-in, motion presets, media import and undo.
import { defineTool, type AgentTool } from "@ummea/agent";
import {
  DEFAULT_BUILD,
  EASING_HELP,
  PUNCH_IN,
  commandSchema,
  motionChoiceSchema,
  motionPresetCommands,
  punchInCommands,
  resolveSequence,
  type Project,
  type ReadonlyStylePreset,
} from "@ummea/core";
import { z } from "zod";
import { failed, guarded, journaledTool } from "./agent-tools";
import { probeMedia, toolsFor } from "./ffmpeg";
import { importMedia } from "./projects";
import { notFound, round2, uuid, type VideoToolsContext } from "./video-shared";

interface Deps {
  readonly load: () => { project: Project; revision: number };
  readonly styleOf: (project: Project) => ReadonlyStylePreset;
}

// Returned in the agent's tool order: import_media, edit_timeline, punch_in, motion_preset, undo.
export function createEditTools(ctx: VideoToolsContext, { load, styleOf }: Deps) {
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
      'Key a named entrance and/or exit on a video, image, graphics or caption item, sized to its box, as one undo step. Video and image items keep full opacity (fades apply to graphics and captions only). Unset uses the style preset; "none" skips one (drawOn: graphics items with stroked shapes; circleWipe, chevronWipe: graphics items, set a mask).',
    parameters: z.object({
      sequenceId: uuid,
      itemId: uuid,
      entrance: motionChoice,
      exit: motionChoice,
      stagger: z
        .int()
        .min(0)
        .max(1000)
        .describe("drawOn: next stroke starts once the last drew this permille")
        .optional(),
    }),
    toCommands: ({ sequenceId, itemId, entrance, exit, stagger }, project) => {
      const sequence = resolveSequence(project, sequenceId);
      if (!sequence.tracks.some((t) => t.items.some((i) => i.id === itemId)))
        throw new Error(notFound("item", `${itemId} in sequence ${sequenceId}`));
      const choice = { entrance, exit, stagger };
      return motionPresetCommands(sequence, itemId, choice, styleOf(project));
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

  return { importMediaTool, editTimeline, punchIn, motionPreset, undo } satisfies Record<
    string,
    AgentTool
  >;
}
