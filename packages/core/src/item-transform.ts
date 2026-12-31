import { z } from "zod";
import { int } from "./item-fields";
import { EASING_HELP, parseEasing } from "./motion";
import { MORPH_FORMS_MAX } from "./shape-geometry";
import { nonNegativeInt } from "./time-schema";

export const transformSchema = z
  .object({
    positionXPermille: int.min(-1_000_000).max(1_000_000),
    positionYPermille: int.min(-1_000_000).max(1_000_000),
    scaleXPermille: int.positive().max(1_000_000),
    scaleYPermille: int.positive().max(1_000_000),
    rotationMilliDegrees: int.min(-360_000_000).max(360_000_000),
    opacityPermille: int.min(0).max(1_000),
    // Share of each shape stroke drawn (draw-on); absent = fully drawn. Only graphics items use it.
    drawPermille: int.min(0).max(1_000).optional(),
    // Where along each shape's outline the drawn part begins. A closed one wraps, 1000 = one lap; on an
    // open one the part slides on and off the ends, 1000 = its length. Absent = the outline's own start.
    drawStartPermille: int.min(-1_000_000).max(1_000_000).optional(),
    // Size of the graphics item's mask about its centre; absent = full size, 0 = nothing shown.
    maskScalePermille: int.min(0).max(100_000).optional(),
    // How far each shape layer has gone through its morphTo forms, 1000 per form; absent = 0, the
    // start shape.
    morphPermille: int
      .min(0)
      .max(MORPH_FORMS_MAX * 1_000)
      .optional(),
    // How far text layers' count has run from `from` to `to`; absent = 1000, the final value.
    countPermille: int.min(0).max(1_000).optional(),
    // 3D turn of a graphics item's layers (not particles) about their shared centre: Z, then X, then Y.
    // +Y turns the right edge away, +X the top edge away, +Z clockwise. Absent = 0, flat.
    rotationXMilliDegrees: int.min(-360_000_000).max(360_000_000).optional(),
    rotationYMilliDegrees: int.min(-360_000_000).max(360_000_000).optional(),
    rotationZMilliDegrees: int.min(-360_000_000).max(360_000_000).optional(),
    // How far along its path a graphics item is: 1000 = the end, or one lap. Absent = 0, the start.
    pathPermille: int.min(-1_000_000).max(1_000_000).optional(),
    // How far gradient textures' colours have moved along their angle, or outwards, strokeColors along
    // their outline, and a shadow's colors clockwise round the layer: 1000 = one loop through every
    // colour and back to the first. Absent = 0, as listed.
    flowPermille: int.min(-1_000_000).max(1_000_000).optional(),
    // Multiplies the strength of every glow the item's layers have; absent = 1000, as set.
    glowPermille: int.min(0).max(4_000).optional(),
    // How far text layers' letters have moved to the plain line; absent = 1000, there. A wave runs once
    // per 1000 and is plain at each.
    lettersPermille: int.min(0).max(100_000).optional(),
    // How far text layers' words have travelled along their onPath: 1000 = its length, or one lap.
    // Absent = 0.
    textPathPermille: int.min(-1_000_000).max(1_000_000).optional(),
    // How far a form's particles have flown from its `from` to its `to`; absent = 1000, there.
    formPermille: int.min(0).max(1_000).optional(),
  })
  .strict();

export const TRANSFORM_PROPERTIES = [
  "positionXPermille",
  "positionYPermille",
  "scaleXPermille",
  "scaleYPermille",
  "rotationMilliDegrees",
  "opacityPermille",
  "drawPermille",
  "drawStartPermille",
  "maskScalePermille",
  "morphPermille",
  "countPermille",
  "rotationXMilliDegrees",
  "rotationYMilliDegrees",
  "rotationZMilliDegrees",
  "pathPermille",
  "flowPermille",
  "glowPermille",
  "lettersPermille",
  "textPathPermille",
  "formPermille",
] as const satisfies readonly (keyof Transform)[];

// Keyed properties only graphics items have (their shape layers), with what each drives.
export const GRAPHICS_ONLY_PROPERTIES = {
  drawPermille: "shape draw-on",
  drawStartPermille: "shape draw-on",
  maskScalePermille: "shape mask",
  morphPermille: "shape morph",
  countPermille: "number count",
  rotationXMilliDegrees: "3D turn",
  rotationYMilliDegrees: "3D turn",
  rotationZMilliDegrees: "3D turn",
  pathPermille: "path travel",
  flowPermille: "gradient flow",
  glowPermille: "glow strength",
  lettersPermille: "moving letters",
  textPathPermille: "text along a path",
  formPermille: "particle form",
} as const satisfies Partial<Record<(typeof TRANSFORM_PROPERTIES)[number], string>>;

export const isGraphicsOnly = (
  property: string,
): property is keyof typeof GRAPHICS_ONLY_PROPERTIES =>
  Object.hasOwn(GRAPHICS_ONLY_PROPERTIES, property);

const moveSchema = z.enum(["in", "out", "both"]);
// Written by motion_preset only, so tool schemas carry no shape for it, as for drift.
const moveField = (
  z.unknown().refine((v) => moveSchema.safeParse(v).success, {
    message: "Invalid move; leave it out of keys you set",
  }) as z.ZodType<z.infer<typeof moveSchema>>
).optional();

// easing eases into the next key.
export const keyFields = {
  frame: nonNegativeInt,
  value: int,
  easing: z.string().min(1).max(200).describe(EASING_HELP).optional(),
};

// frame is an offset from the item start in sequence frames.
const keyframeSchema = z
  .object({
    property: z.enum(TRANSFORM_PROPERTIES),
    ...keyFields,
    // The entrance or exit this key belongs to ("both": the frame they share), so a new move replaces
    // exactly the old one. Absent on keys set by hand and in older saves.
    move: moveField,
  })
  .strict();

export const MAX_KEYFRAMES = 1_000;
export const keyframesField = z.array(keyframeSchema).max(MAX_KEYFRAMES).optional();

// A slow zoom and pan laid over the keyframes, never written into them: it ramps from startFrame to
// endFrame (item offsets; a split can put the start before 0) and then holds, exit included.
const driftSchema = z
  .object({
    startFrame: int,
    endFrame: int,
    easing: z
      .string()
      .max(200)
      .refine((e) => parseEasing(e) !== undefined, { message: "Unknown drift easing" }),
    scalePermille: int.positive().max(10_000),
    xPermille: int,
    yPermille: int,
    // The zoom's centre, from the frame centre.
    pivotXPermille: int,
    pivotYPermille: int,
  })
  .strict()
  .refine((d) => d.endFrame > d.startFrame, { message: "Drift endFrame must be after startFrame" });
// Written by motion_preset only, so tool schemas carry no shape for it (their size is a budget).
export const driftField = (
  z.unknown().refine((v) => driftSchema.safeParse(v).success, {
    message: "Invalid drift; apply it with motion_preset pattern drift",
  }) as z.ZodType<z.infer<typeof driftSchema>>
).optional();
export type Drift = z.infer<typeof driftSchema>;
export const shiftDrift = (d: Drift, frames: number): Drift => ({
  ...d,
  startFrame: d.startFrame + frames,
  endFrame: d.endFrame + frames,
});

export type Transform = z.infer<typeof transformSchema>;
export type Keyframe = z.infer<typeof keyframeSchema>;
export const isEntering = (k: Keyframe): boolean => k.move === "in" || k.move === "both";
export const isLeaving = (k: Keyframe): boolean => k.move === "out" || k.move === "both";
// A key without its mark: what is left of a move once the rest of it goes.
export function unmarked(k: Keyframe): Keyframe {
  const { move: _move, ...key } = k;
  return key;
}
export type TransformProperty = (typeof TRANSFORM_PROPERTIES)[number];
