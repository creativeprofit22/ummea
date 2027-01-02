// Sound settings audio items and video clips share: keyed volume and place, tone and room.
import { z } from "zod";
import { int } from "./item-fields";
import { keyFields, MAX_KEYFRAMES } from "./item-transform";
import type { Sequence } from "./timeline";
import type { TimelineItem } from "./timeline-items";

export const ITEM_GAIN_DB_MIN = -96;
export const ITEM_GAIN_DB_MAX = 24;

export const itemGainMilliDecibelsSchema = int
  .min(ITEM_GAIN_DB_MIN * 1000)
  .max(ITEM_GAIN_DB_MAX * 1000);
const panSchema = int.min(-1000).max(1000);
const cutHz = int.min(20).max(20_000).optional();
const shelf = int.min(-24_000).max(24_000).optional();

// What each keyed sound property may hold. Keyed gain is added to the item's own; keyed pan replaces it.
export const soundKeyValues = {
  gainMilliDecibels: itemGainMilliDecibelsSchema,
  panPermille: panSchema,
};
export type SoundProperty = keyof typeof soundKeyValues;

const soundKeySchema = z
  .object({ property: z.enum(["gainMilliDecibels", "panPermille"]), ...keyFields })
  .strict();
const toneSchema = z
  .object({
    lowCutHz: cutHz,
    highCutHz: cutHz,
    bassMilliDecibels: shelf,
    trebleMilliDecibels: shelf,
  })
  .strict();
const roomSchema = z
  .object({ size: z.enum(["small", "medium", "large"]), amountPermille: int.min(0).max(1000) })
  .strict();

// Absent = the sound as it was before these existed.
export const soundFields = {
  soundKeys: z.array(soundKeySchema).max(MAX_KEYFRAMES).optional(),
  // -1000 left, 0 centre, 1000 right.
  panPermille: panSchema.optional(),
  tone: toneSchema.optional(),
  room: roomSchema.optional(),
};

export type SoundKey = z.infer<typeof soundKeySchema>;
export type Tone = z.infer<typeof toneSchema>;
export type Room = z.infer<typeof roomSchema>;

// For new edits only: a tone whose two cuts cross leaves almost nothing to hear.
export function toneMismatches(sequences: readonly Sequence[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const item of sequences.flatMap((s) => s.tracks.flatMap((t): TimelineItem[] => t.items))) {
    const { lowCutHz, highCutHz } = ("tone" in item && item.tone) || {};
    if (lowCutHz !== undefined && highCutHz !== undefined && lowCutHz >= highCutHz)
      found.set(
        `${item.id} tone`,
        `Item ${item.id}: lowCutHz ${lowCutHz} must be below highCutHz ${highCutHz}, or nothing is left to hear`,
      );
  }
  return found;
}
