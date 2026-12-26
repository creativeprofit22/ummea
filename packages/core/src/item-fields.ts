import { z } from "zod";
import { PALETTE_COLOURS } from "./caption-style";
import { frameRangeSchema } from "./time-schema";

export const int = z.int();
export const name = z.string().trim().min(1).max(200);
// A regex, not a refine, so the palette names stay visible to the agent in the tool schema.
const colourSchema = (names: readonly string[], also = "") =>
  z
    .string()
    .regex(
      new RegExp(`^(?:#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|${names.join("|")})$`),
      `Colour must be #rrggbb, #rrggbbaa or a palette name (${PALETTE_COLOURS.join(", ")})${also}`,
    );
export const colorSchema = colourSchema(PALETTE_COLOURS);
// Marks where a repeated item's layers take each copy's own colour and text.
export const EACH_COLOUR = "each";
export const EACH_PLACEHOLDER = "{each}";
export const layerColorSchema = colourSchema(
  [...PALETTE_COLOURS, EACH_COLOUR],
  `, or ${EACH_COLOUR} for repeat.colors`,
);

export const itemBase = { id: z.uuid(), range: frameRangeSchema };
