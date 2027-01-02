// The read tools: read_project (state and recent edits) and read_craft_doc (taste defaults).
import { defineTool, type AgentTool } from "@ummea/agent";
import {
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
import readingDoc from "../../../../docs/craft/reading-a-video.md" with { type: "text" };
import shotDoc from "../../../../docs/craft/shot-design.md" with { type: "text" };
import soundDoc from "../../../../docs/craft/sound-and-music.md" with { type: "text" };
import storyDoc from "../../../../docs/craft/story-and-hooks.md" with { type: "text" };
import { guarded } from "./agent-tools";
import { soundText } from "./clip-sound";
import type { Snapshot } from "./journal";
import { uuid, type VideoToolsContext } from "./video-shared";

const HISTORY_SHOWN = 10;

const CRAFT_DOCS = {
  "art-direction": { text: artDoc, presets: ["colour", "type", "motionFeel"] },
  "style-relay": {
    text: relayDoc,
    presets: ["colour", "type", "motionFeel", "shape", "density"],
  },
  "story-and-hooks": { text: storyDoc, presets: ["pacing"] },
  "pacing-and-rhythm": { text: pacingDoc, presets: ["pacing"] },
  "reading-a-video": { text: readingDoc, presets: [] },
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

// Whether the motion guide was opened or pointed at in this run; draft_look reads and sets it too.
export type MotionGuide = { known: boolean };

export interface ReadToolsDeps {
  readonly load: () => Snapshot;
  readonly styleOf: (project: Project) => ReadonlyStylePreset;
  readonly motionGuide: MotionGuide;
}

export function createReadTools(
  ctx: VideoToolsContext,
  { load, styleOf, motionGuide }: ReadToolsDeps,
): { readProject: AgentTool; readCraftDoc: AgentTool } {
  const readProject = defineTool({
    name: "read_project",
    description: `Read the project: revision, assets, sequences, tracks, items (paged; optional frame window) and the last ${HISTORY_SHOWN} edits. Pass revision as baseRevision to edits so stale ones fail.`,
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
          assets: project.assets.map(({ soundLufs, ...asset }) =>
            soundLufs === undefined
              ? asset
              : { ...asset, sound: soundText({ media: asset.media, soundLufs }) },
          ),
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
      if (name === "motion-and-graphics") motionGuide.known = true;
      return `${doc.text.trim()}${presets.join("")}`;
    },
  });

  return { readProject, readCraftDoc };
}
