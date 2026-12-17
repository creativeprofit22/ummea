import { z } from "zod";
import { frameRangeSchema, nonNegativeInt, positiveInt, rationalTimeSchema } from "./time-schema";
import { assetSchema } from "./timeline-items";
import { timelineItemSchema, trackSchema, transitionSchema } from "./timeline";

const index = nonNegativeInt;

export const setTargetSchema = z.enum(["project", "sequence", "track", "item"]);
export type SetTarget = z.infer<typeof setTargetSchema>;

export const commandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("addAsset"), asset: assetSchema, index: index.optional() }).strict(),
  z.object({ type: z.literal("removeAsset"), assetId: z.uuid() }).strict(),
  z
    .object({ type: z.literal("addTrack"), sequenceId: z.uuid(), index, track: trackSchema })
    .strict(),
  z.object({ type: z.literal("removeTrack"), sequenceId: z.uuid(), trackId: z.uuid() }).strict(),
  z
    .object({
      type: z.literal("addItem"),
      sequenceId: z.uuid(),
      trackId: z.uuid(),
      index,
      item: timelineItemSchema,
    })
    .strict(),
  z.object({ type: z.literal("removeItem"), sequenceId: z.uuid(), itemId: z.uuid() }).strict(),
  z
    .object({
      type: z.literal("moveItem"),
      sequenceId: z.uuid(),
      itemId: z.uuid(),
      toTrackId: z.uuid(),
      toIndex: index,
      start: nonNegativeInt,
    })
    .strict(),
  z
    .object({
      type: z.literal("trimItem"),
      sequenceId: z.uuid(),
      itemId: z.uuid(),
      range: frameRangeSchema,
      sourceIn: rationalTimeSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("addTransition"),
      sequenceId: z.uuid(),
      trackId: z.uuid(),
      index: index.optional(),
      transition: transitionSchema,
    })
    .strict(),
  z
    .object({ type: z.literal("removeTransition"), sequenceId: z.uuid(), transitionId: z.uuid() })
    .strict(),
  z
    .object({
      type: z.literal("setProperty"),
      target: setTargetSchema,
      id: z.uuid(),
      key: z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/, "Property key must be a plain name"),
      value: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("splitItem"),
      sequenceId: z.uuid(),
      itemId: z.uuid(),
      frame: positiveInt.describe("Sequence frame to cut at, inside the item"),
      newItemId: z
        .uuid()
        .optional()
        .describe("Id for the right piece; omitted, it is derived from itemId and frame"),
    })
    .strict(),
  z
    .object({
      type: z.literal("rippleDelete"),
      sequenceId: z.uuid(),
      trackIds: z
        .array(z.uuid())
        .min(1)
        .refine((ids) => new Set(ids).size === ids.length, "trackIds must not repeat")
        .describe("Tracks to cut; later items on them move left, other tracks stay"),
      startFrame: nonNegativeInt.describe("First sequence frame removed"),
      endFrame: positiveInt.describe("First sequence frame kept (half-open range)"),
    })
    .strict()
    .refine((c) => c.endFrame > c.startFrame, {
      message: "endFrame must be after startFrame",
      path: ["endFrame"],
    }),
]);

export type Command = z.infer<typeof commandSchema>;
