// The agent's write tools: timeline commands, punch-in, motion presets, media import and undo.
import { join } from "node:path";
import { defineTool, type AgentTool } from "@ummea/agent";
import {
  DEFAULT_BUILD,
  PUNCH_IN,
  cameraBlurs,
  commandSchema,
  foldingMorphSteps,
  motionChoiceSchema,
  EXIT_DIRECTIONS,
  MOTION_PATTERN_NAMES,
  motionPatternCommands,
  motionPresetCommands,
  punchInCommands,
  resolveSequence,
  itemAssetId,
  type Command,
  type MediaInfo,
  type MorphFold,
  type PictureSizes,
  type Project,
  type ReadonlyStylePreset,
  type TimelineItem,
} from "@ummea/core";
import { z } from "zod";
import { failed, guarded, journaledTool } from "./agent-tools";
import { measureSounds, soundText, type MeasureSound } from "./clip-sound";
import { deviceCommands, deviceItemId, deviceNote } from "./device-edit";
import { probeMedia, toolsFor } from "./ffmpeg";
import { uprightSize } from "./media-cache";
import { importMedia } from "./projects";
import { patchStyle } from "./reference";
import { isSvg } from "./svg-import";
import {
  MEDIA_TOOL_TIMEOUT_MS,
  notFound,
  round2,
  uuid,
  type VideoToolsContext,
} from "./video-shared";

interface Deps {
  readonly load: () => { project: Project; revision: number };
  readonly styleOf: (project: Project) => ReadonlyStylePreset;
  readonly probe: (path: string) => Promise<MediaInfo>;
  readonly soundFor: (signal?: AbortSignal) => MeasureSound;
}

// Sizes of the footage among the items. One that can't be read is left out: it only makes the exit
// less exact.
async function sizesOf(
  assets: Project["assets"],
  { probe, log }: Pick<Deps, "probe"> & Pick<VideoToolsContext, "log">,
): Promise<PictureSizes> {
  const found = await Promise.all(
    assets.map(async ({ id, path }) => {
      try {
        const { video } = await probe(path);
        return video ? [[id, uprightSize(video)] as const] : [];
      } catch (error) {
        log(`motion_preset: size of asset ${id} unknown: ${(error as Error).message}`);
        return [];
      }
    }),
  );
  return new Map(found.flat());
}

// Style edits carry only what changes; the journal needs the whole value, because undo and redo replay it.
function withFullStyle(commands: Command[], project: Project): Command[] {
  let style: unknown = project.style;
  return commands.map((command) => {
    if (command.type !== "setProperty" || command.target !== "project" || command.key !== "style")
      return command;
    style =
      command.value === undefined
        ? undefined
        : patchStyle((style ?? {}) as Record<string, unknown>, command.value);
    return { ...command, value: style };
  });
}

// Files added by command are listened to like imported ones.
async function withSounds(
  commands: Command[],
  measure: MeasureSound,
  log: VideoToolsContext["log"],
) {
  const assets = commands.flatMap((c) => (c.type === "addAsset" ? [c.asset] : []));
  const sounds = await measureSounds(assets, measure, log);
  return commands.map((command): Command => {
    if (command.type !== "addAsset") return command;
    const { soundLufs: _given, ...asset } = command.asset;
    const lufs = sounds.get(asset.path);
    return { ...command, asset: lufs === undefined ? asset : { ...asset, soundLufs: lufs } };
  });
}

// What each file this edit added sounds like.
function addedSounds(before: Project, after: Project): string {
  const old = new Set(before.assets.map((a) => a.id));
  return after.assets
    .filter((a) => !old.has(a.id) && soundText(a))
    .map((a) => `Asset ${a.id} ${a.name}: ${soundText(a)}.`)
    .join("\n");
}

const MAX_NOTED_ITEMS = 5;

// Says when a morph this edit added or changed folds on screen, or was drawn with other matching to avoid it.
// alsoEdited: items changed by something other than the given commands.
function foldNote(
  commands: Command[],
  before: Project,
  after: Project,
  alsoEdited: string[] = [],
): string | undefined {
  const edited = new Set([
    ...alsoEdited,
    ...commands.flatMap((c) => {
      if (c.type === "addItem") return [c.item.id];
      if (c.type === "addTrack") return c.track.items.map((i) => i.id);
      return c.type === "setProperty" && c.target === "item" && c.key === "layers" ? [c.id] : [];
    }),
  ]);
  if (edited.size === 0) return undefined;
  const editedGraphics = (project: Project) =>
    project.sequences.flatMap(({ width, height, tracks }) =>
      tracks
        .flatMap((t): TimelineItem[] => t.items)
        .flatMap((item) =>
          item.kind === "graphics" && edited.has(item.id) ? [{ item, width, height }] : [],
        ),
    );
  const old = new Map(
    editedGraphics(before).map(({ item }) => [
      item.id,
      new Set(item.layers.map((l) => JSON.stringify(l))),
    ]),
  );
  const found = editedGraphics(after).map(({ item, width, height }) => ({
    id: item.id,
    folds: item.layers.flatMap((l) =>
      l.kind === "shape" && !old.get(item.id)?.has(JSON.stringify(l))
        ? foldingMorphSteps(l, width, height)
        : [],
    ),
  }));
  const listed = (drawn: MorphFold["drawn"]) => {
    const entries = found.flatMap(({ id, folds }) => {
      const steps = new Set(folds.flatMap((f) => (f.drawn === drawn ? [f.step] : [])));
      if (steps.size === 0) return [];
      return [`item ${id} step ${[...steps].sort((a, b) => a - b).join(", ")}`];
    });
    const more = entries.length - MAX_NOTED_ITEMS;
    return entries.slice(0, MAX_NOTED_ITEMS).join("; ") + (more > 0 ? `; ${more} more` : "");
  };
  const folded = listed("folded");
  const nearest = listed("nearest");
  const notes = [
    folded &&
      `Note: morph folds through itself on screen: ${folded}. Reorder corners or add an in-between form.`,
    nearest &&
      `Note: morph drawn with nearest points, so it no longer folds: ${nearest}. To keep "points", list corners in the same order around each form.`,
  ].filter(Boolean);
  return notes.length > 0 ? notes.join("\n") : undefined;
}

type Sequence = Project["sequences"][number];

// A depth without a camera, or a camera without a depth, does nothing on screen.
function sceneGap({ camera, tracks }: Sequence): string | undefined {
  const deep = tracks.some((t) =>
    t.items.some((i) => i.kind === "graphics" && i.depthPermille !== undefined && !i.follow),
  );
  const focused =
    camera?.focusPermille !== undefined ||
    !!camera?.keyframes?.some((k) => k.property === "focusPermille");
  if (deep && focused && !cameraBlurs(camera!))
    return "has a camera with a focusPermille but no blurPermille, so nothing goes soft. Set blurPermille in its camera";
  if (deep === (camera !== undefined)) return undefined;
  return deep
    ? "has items with depthPermille but no camera, so they draw flat. Set its camera"
    : "has a camera but no item with depthPermille, so nothing moves. Set depthPermille on the graphics items it should move";
}

// Said once, by the edit that leaves it so.
function sceneNote(before: Project, after: Project): string | undefined {
  const old = new Map(before.sequences.map((s) => [s.id, sceneGap(s)]));
  const notes = after.sequences.flatMap((s) => {
    const gap = sceneGap(s);
    return gap && gap !== old.get(s.id) ? [`Note: sequence ${s.id} ${gap}.`] : [];
  });
  return notes.length > 0 ? notes.join("\n") : undefined;
}

// Returned in the agent's tool order: import_media, edit_timeline, punch_in, motion_preset, undo.
export function createEditTools(ctx: VideoToolsContext, { load, styleOf, probe, soundFor }: Deps) {
  const target = { journal: ctx.journal, projectId: ctx.projectId, runId: ctx.runId };
  const editTimeline = journaledTool(target, {
    name: "edit_timeline",
    description:
      "Apply timeline commands in order as one undo step. Frames use the sequence rate. Ids are new UUIDs you choose.",
    parameters: z.object({
      commands: z.array(commandSchema).min(1).max(100).optional(),
      // Its fields are in the craft doc and its errors, as the tool list's size is a budget.
      device: z
        .unknown()
        .describe("phone or app window; fields in read_craft_doc motion-and-graphics")
        .optional(),
    }),
    // addAsset carries a file path, so it gets the same folder check as import_media.
    paths: ({ commands = [] }) =>
      commands.flatMap((c) => (c.type === "addAsset" ? [c.asset.path] : [])),
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
    toCommands: ({ commands, device }, project, signal) => {
      if (!commands && device === undefined)
        throw new Error("Nothing to do: give commands or device.");
      const drawing = commands?.find((c) => c.type === "addAsset" && isSvg(c.asset.path));
      if (drawing?.type === "addAsset")
        throw new Error(
          `${drawing.asset.path} is an SVG: use import_media, which gives its asset id.`,
        );
      const full = withFullStyle(commands ?? [], project);
      const made = device === undefined ? full : deviceCommands(full, device, project, styleOf);
      // Awaited only when it has to be, as journaledTool does.
      if (!commands?.some((c) => c.type === "addAsset")) return made;
      return Promise.resolve(made).then((all) => withSounds(all, soundFor(signal), ctx.log));
    },
    notes: ({ commands = [], device }, before, after) =>
      [
        foldNote(commands, before, after, device === undefined ? [] : [deviceItemId(device)]),
        sceneNote(before, after),
        addedSounds(before, after),
        device !== undefined && deviceNote(device, before, after, styleOf),
      ]
        .filter(Boolean)
        .join("\n"),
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
      easing: z.string().min(1).max(200).describe("as keyframe easing").optional(),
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
  const seconds = z.number().min(0).max(600).optional();
  const motionPreset = journaledTool(target, {
    name: "motion_preset",
    description:
      'Key motion on video, image, graphics or caption items as one undo step. entrance/exit: one itemId; unset uses the style preset, "none" skips (drawOn: stroked shapes; wipes: graphics). pattern: itemIds start staggered in order (drawBuild: strokes; wipe: graphics; morph: morphTo shapes; drift fills the item; remove it with setProperty drift, no value). Exit patterns leave and windUp (pulls back first) slide itemIds out as one, speeding up, last frame still in view: cut there.',
    parameters: z.object({
      sequenceId: uuid,
      itemId: uuid.optional(),
      itemIds: z.array(uuid).min(1).max(50).optional(),
      entrance: motionChoice,
      exit: motionChoice,
      pattern: z.enum(MOTION_PATTERN_NAMES).optional(),
      seconds: z.number().positive().max(600).describe("morph: per form").optional(),
      easing: z.string().min(1).max(200).optional(),
      gapSeconds: seconds.describe("max (1-overlap)*move length; fits items"),
      overlap: z.number().min(0).max(1).optional(),
      delaySeconds: seconds,
      scalePermille: z.int().min(1).max(10_000).describe("start size; drift: end size").optional(),
      turnDegrees: z.number().min(-3600).max(3600).optional(),
      shape: z.enum(["circle", "chevron", "rect"]).optional(),
      toward: z.enum(EXIT_DIRECTIONS).describe("leave, windUp; default left").optional(),
      stagger: z
        .int()
        .min(0)
        .max(1000)
        .describe("drawOn, drawBuild: next stroke starts once the last drew this permille")
        .optional(),
    }),
    toCommands: (args, project) => {
      const { sequenceId, itemId, itemIds, entrance, exit, pattern, stagger, ...rest } = args;
      const sequence = resolveSequence(project, sequenceId);
      if ((itemId === undefined) === (itemIds === undefined))
        throw new Error("Give exactly one of itemId or itemIds.");
      const ids = itemIds ?? [itemId!];
      for (const id of ids) {
        if (!sequence.tracks.some((t) => t.items.some((i) => i.id === id)))
          throw new Error(notFound("item", `${id} in sequence ${sequenceId}`));
      }
      if (pattern !== undefined) {
        if (entrance !== undefined || exit !== undefined)
          throw new Error(
            "Use pattern or entrance/exit, not both. Make a second call for the exit.",
          );
        const overrides = { ...rest, stagger };
        const made = (sizes?: PictureSizes) =>
          motionPatternCommands(sequence, ids, pattern, overrides, styleOf(project), sizes);
        const used = new Set(
          sequence.tracks.flatMap((t) =>
            t.items.flatMap((i) => (ids.includes(i.id) ? [itemAssetId(i)] : [])),
          ),
        );
        const footage = project.assets.filter((a) => used.has(a.id));
        const exits = pattern === "leave" || pattern === "windUp";
        if (!exits || footage.length === 0) return made();
        return sizesOf(footage, { probe, log: ctx.log }).then(made);
      }
      const extra = Object.entries(rest).find(([, v]) => v !== undefined);
      if (extra) throw new Error(`${extra[0]} needs a pattern. Set pattern or drop it.`);
      if (itemId === undefined) throw new Error("itemIds needs a pattern. Use itemId.");
      const choice = { entrance, exit, stagger };
      return motionPresetCommands(sequence, itemId, choice, styleOf(project));
    },
  });

  const importMediaTool = defineTool({
    name: "import_media",
    description:
      "Import media files (absolute paths) as assets in one undo step; one already imported is reused. An SVG becomes a picture; place_icon can place it as shapes.",
    parameters: z.object({
      paths: z.array(z.string().min(1)).min(1).max(50),
      baseRevision: z.number().optional(),
    }),
    effect: "write",
    tier: "auto",
    journaled: true,
    paths: ({ paths }) => paths,
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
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
          measureSound: soundFor(signal),
          actor: "agent",
          runId: ctx.runId,
          ...(baseRevision === undefined ? {} : { baseRevision }),
          mediaDir: join(ctx.projectFolder ?? join(ctx.appDataDir, "imported"), "media"),
          signal,
          log: ctx.log,
        });
        const seconds = (us?: number) => (us ? ` ${round2(us / 1e6)} s` : "");
        const sound = (a: Parameters<typeof soundText>[0]) => {
          const text = soundText(a);
          return text && `, ${text}`;
        };
        const lines = [
          `Added ${r.added.length}, reused ${r.reused.length}, failed ${r.failed.length}. Revision ${r.revision}.`,
          ...r.added.map(
            (a) =>
              `${a.id} ${a.name} ${a.media}${seconds(a.durationUs)}${a.width ? ` ${a.width}x${a.height}` : ""}${sound(a)}`,
          ),
          ...r.reused.map(
            (a) => `${a.id} ${a.name} ${a.media}${seconds(a.durationUs)} (reused)${sound(a)}`,
          ),
          ...r.failed.map((f) => `failed ${f.path}: ${f.reason}`),
          ...r.notes,
        ];
        const text = lines.join("\n");
        return r.added.length + r.reused.length === 0 ? failed(text) : text;
      }),
  });

  const undo = defineTool({
    name: "undo",
    description: "Undo your own last steps in this run, newest first; stops at others' steps.",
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
