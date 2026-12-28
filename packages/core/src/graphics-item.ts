import { z } from "zod";
import { graphicsLayerSchema } from "./graphics-layer";
import { colorSchema, int, itemBase } from "./item-fields";
import { driftField, keyframesField, transformSchema } from "./item-transform";
import { maskGeometrySchema, shapeGeometrySchema } from "./shape-geometry";
import { nonNegativeInt } from "./time-schema";

// Draws the item as one more layer inside another item (follow.ts).
const followSchema = z
  .object({
    itemId: z.uuid().describe("video, image or graphics item to move with"),
    upright: z.boolean().optional().describe("take its point, not its size or angle"),
  })
  .strict();
export type Follow = z.infer<typeof followSchema>;

function pathLengthProblem(g: z.infer<typeof shapeGeometrySchema>): string | undefined {
  if (g.type === "arc" && g.startDeg === g.endDeg)
    return "The path has no length: startDeg and endDeg must differ";
  if ("points" in g && g.points.every(([x, y]) => x === g.points[0]![0] && y === g.points[0]![1]))
    return "The path has no length: give at least two different points";
  return undefined;
}

// Carries the item along a shape as pathPermille runs (path-travel.ts).
const pathSchema = z
  .object({
    along: shapeGeometrySchema.superRefine((g, ctx) => {
      const message = pathLengthProblem(g);
      if (message) ctx.addIssue({ code: "custom", message });
    }),
    smooth: z.boolean().optional().describe("curve through the points"),
    face: z.boolean().optional().describe("turn to its heading"),
  })
  .strict()
  .describe("key pathPermille: 0 start, 1000 end or one lap");
export type PathTravel = z.infer<typeof pathSchema>;

const REPEAT_MAX = 500;
const copyCount = ({ input }: { input?: unknown }) =>
  `repeat takes 2 to ${REPEAT_MAX} copies, got ${String(input)}`;
const perCopy = <T extends z.ZodType>(value: T) => z.array(value).min(1).max(REPEAT_MAX);
// Draws the item's layers many times over (repeat.ts).
const repeatSchema = z
  .object({
    count: int.min(2, { error: copyCount }).max(REPEAT_MAX, { error: copyCount }),
    step: z.tuple([int, int]).describe("x, y between copies").optional(),
    columns: int.positive().optional(),
    gapPermille: int.describe("along path; absent = even").optional(),
    delayFrames: nonNegativeInt.describe("each copy's keys start later").optional(),
    // Written by a split: frames already played before the cut.
    startFrame: nonNegativeInt.optional(),
    colors: perCopy(colorSchema).describe("layer color each").optional(),
    texts: perCopy(z.string().max(200)).describe("{each} in text").optional(),
    sizes: perCopy(z.tuple([int.positive(), int.positive()]))
      .describe("scale x, y permille")
      .optional(),
  })
  .strict()
  .describe("lists cycle");

const depthSchema = int.min(-1_000_000).max(1_000_000);
// No shape in the tool schemas, whose size is a budget, as for drift.
const depthField = (
  z.unknown().refine((v) => depthSchema.safeParse(v).success, {
    message: "Invalid depthPermille; use a whole number from -1000000 to 1000000",
  }) as z.ZodType<number>
).optional();

export const graphicsItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("graphics"),
    transform: transformSchema,
    layers: z.array(graphicsLayerSchema),
    keyframes: keyframesField,
    drift: driftField,
    // Clips every layer to this shape, scaled about its centre by transform.maskScalePermille.
    mask: maskGeometrySchema.optional(),
    // Shows only what lies outside the mask.
    maskInvert: z.boolean().optional(),
    // Clips in frame coordinates, before anything that moves the item.
    maskStill: z.boolean().describe("mask stays put as item moves").optional(),
    // Export motion blur for this item: false draws it once at the frame time, true blurs it
    // even when the style preset doesn't; absent follows the preset.
    motionBlur: z.boolean().optional(),
    // Shape layers draw in turn: each starts once the previous has drawn this share; absent = all at once.
    drawStaggerPermille: int.min(0).max(1_000).optional(),
    // Eye distance for the item's 3D turn, permille of frame height; absent = 2000. The topmost
    // turned leader's value wins for its followers.
    perspectivePermille: int.min(200).max(100_000).optional(),
    // Puts the item under the sequence's camera, this much of frame height behind the plane it looks at.
    depthPermille: depthField,
    follow: followSchema.optional(),
    path: pathSchema.optional(),
    repeat: repeatSchema.optional(),
  })
  .strict();

export type GraphicsItem = z.infer<typeof graphicsItemSchema>;
