import { z } from "zod";
import { cameraSchema } from "./scene-camera";
import { sequencePlanSchema } from "./sequence-plan";
import { checkSequence, findCycle, type Path, type ProjectCheckContext } from "./timeline-check";
import {
  assetSchema,
  hasTransitions,
  int,
  isGraphicsOnly,
  itemAssetId,
  name,
  sourceFrames,
  TRANSFORM_PROPERTIES,
  timelineItemSchema,
} from "./timeline-items";
import { transitionsField } from "./timeline-transitions";
import { frameRateSchema, nonNegativeInt } from "./time-schema";

export type {
  CaptionItem,
  CaptionWord,
  GraphicsItem,
  MaskGeometry,
  GraphicsLayer,
  ImageItem,
  Keyframe,
  TimelineItem,
  Transform,
  TransformProperty,
  VideoItem,
} from "./timeline-items";
export { isGraphicsOnly, itemAssetId, sourceFrames, TRANSFORM_PROPERTIES, timelineItemSchema };
export type { Transition } from "./timeline-transitions";
export {
  shortfall,
  tailHandleFrames,
  TRANSITION_KINDS,
  transitionSchema,
  transitionWindow,
} from "./timeline-transitions";

const trackGainMilliDecibelsSchema = int.min(-96_000).max(12_000);

// Array order is stacking (visual) and mix order; overlap is allowed on every track.
const trackBase = {
  id: z.uuid(),
  items: z.array(timelineItemSchema),
  label: z.string().max(200).optional(),
  locked: z.boolean().optional(),
};

const duckingSchema = z
  .object({
    sidechainTrackIds: z.array(z.uuid()).min(1),
    depthMilliDecibels: int.min(-96_000).max(0),
    attackMs: nonNegativeInt.max(10_000),
    releaseMs: nonNegativeInt.max(10_000),
  })
  .strict();

export const trackSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...trackBase,
      kind: z.literal("video"),
      hidden: z.boolean().optional(),
      transitions: transitionsField,
    })
    .strict(),
  z
    .object({
      ...trackBase,
      kind: z.literal("audio"),
      transitions: transitionsField,
      muted: z.boolean().optional(),
      solo: z.boolean().optional(),
      gainMilliDecibels: trackGainMilliDecibelsSchema.optional(),
      ducking: duckingSchema.optional(),
    })
    .strict(),
  z.object({ ...trackBase, kind: z.literal("caption"), hidden: z.boolean().optional() }).strict(),
  z.object({ ...trackBase, kind: z.literal("graphics"), hidden: z.boolean().optional() }).strict(),
]);

const evenDimension = int.positive().max(16_384).multipleOf(2);

const sequenceSchema = z
  .object({
    id: z.uuid(),
    name,
    rate: frameRateSchema,
    width: evenDimension,
    height: evenDimension,
    audioSampleRate: int.min(8_000).max(384_000),
    tracks: z.array(trackSchema),
    camera: cameraSchema.optional(),
    plan: sequencePlanSchema.optional(),
  })
  .strict();

// Data lives in looks/<name>.json (style-preset.ts); names live here so the project can validate them.
export const LOOK_NAMES = [
  "punch",
  "editorial",
  "tech",
  "warm",
  "playful",
  "gallery",
  "collage",
  "brutalist",
  "relay",
] as const;
export type LookName = (typeof LOOK_NAMES)[number];
export const unknownLookMessage = (name: unknown) =>
  `unknown look ${JSON.stringify(name)}; looks: ${LOOK_NAMES.join(", ")}`;
export const lookNameSchema = z.enum(LOOK_NAMES, { error: (iss) => unknownLookMessage(iss.input) });

export const projectSchema = z
  .object({
    id: z.uuid(),
    name,
    look: lookNameSchema.optional(),
    // Preset overrides over the look; shape only here, style-preset.ts validates the values.
    style: z.record(z.string(), z.unknown()).optional(),
    assets: z.array(assetSchema),
    sequences: z.array(sequenceSchema),
    activeSequenceId: z.uuid().nullable(),
  })
  .strict()
  .superRefine((project, ctx) => {
    const issue = (message: string, path: Path) => ctx.addIssue({ code: "custom", message, path });

    const seen = new Set<string>([project.id]);
    const claim = (id: string, path: Path) => {
      if (seen.has(id)) issue("Duplicate id", path);
      seen.add(id);
    };
    project.assets.forEach((asset, i) => claim(asset.id, ["assets", i, "id"]));
    project.sequences.forEach((sequence, i) => {
      claim(sequence.id, ["sequences", i, "id"]);
      sequence.tracks.forEach((track, j) => {
        claim(track.id, ["sequences", i, "tracks", j, "id"]);
        track.items.forEach((item, k) =>
          claim(item.id, ["sequences", i, "tracks", j, "items", k, "id"]),
        );
        if (hasTransitions(track))
          track.transitions?.forEach((tr, n) =>
            claim(tr.id, ["sequences", i, "tracks", j, "transitions", n, "id"]),
          );
      });
    });

    const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
    const sequenceIds = new Set(project.sequences.map((sequence) => sequence.id));
    const edges = new Set<string>();
    const checks: ProjectCheckContext = { assets, sequenceIds, edges, issue };
    project.sequences.forEach((sequence, i) => checkSequence(sequence, ["sequences", i], checks));
    const cyclic = findCycle(project.sequences, edges);
    if (cyclic >= 0) issue("Nested sequences form a cycle", ["sequences", cyclic]);

    if (project.activeSequenceId === null) {
      if (project.sequences.length > 0) issue("Active sequence is required", ["activeSequenceId"]);
    } else if (!sequenceIds.has(project.activeSequenceId)) {
      issue("Active sequence does not exist", ["activeSequenceId"]);
    }
  });

export type Track = z.infer<typeof trackSchema>;
export type Sequence = z.infer<typeof sequenceSchema>;
export type Project = z.infer<typeof projectSchema>;

export function resolveSequence(project: Project, sequenceId?: string): Sequence {
  const id = sequenceId ?? project.activeSequenceId;
  const sequence = project.sequences.find((s) => s.id === id);
  if (sequence) return sequence;
  throw new Error(
    sequenceId
      ? `No sequence ${sequenceId}. Check the ids in read_project.`
      : "The project has no sequence yet. Add one with edit_timeline.",
  );
}

// Where a sequence ends: the latest item out point across all tracks (0 when empty).
export function sequenceEndFrame(sequence: Sequence): number {
  return Math.max(0, ...sequence.tracks.flatMap((t) => t.items.map((i) => i.range.out.value)));
}
