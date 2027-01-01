// How a sequence should feel, part by part, kept for later runs. Nothing drawn or heard reads it.
import { z } from "zod";
import { PITCH_CLASSES } from "./audio-analysis/key";
import { nonNegativeInt, positiveInt } from "./time-schema";

const planPartSchema = z
  .object({
    startFrame: nonNegativeInt,
    endFrame: positiveInt,
    energy: z.number().min(0).max(1),
    mood: z.number().min(-1).max(1),
    tension: z.number().min(0).max(1),
    note: z.string().max(200).optional(),
  })
  .strict()
  .refine((part) => part.endFrame > part.startFrame, {
    message: "A plan part must end after it starts",
  });

export const sequencePlanSchema = z
  .object({
    leads: z.enum(["voice", "song", "picture"]),
    key: z
      .object({ tonic: z.enum(PITCH_CLASSES), mode: z.enum(["major", "minor"]) })
      .strict()
      .optional(),
    tempoBpm: z.number().min(20).max(400).optional(),
    // Empty once cuts have removed every part.
    parts: z
      .array(planPartSchema)
      .max(100)
      .refine((parts) => parts.every((p, i) => i === 0 || p.startFrame >= parts[i - 1]!.endFrame), {
        message: "Plan parts must be in order and not overlap",
      }),
  })
  .strict();
export type SequencePlan = z.infer<typeof sequencePlanSchema>;

// The parts with the frames [start, end) taken out.
export function cutPlanParts(
  parts: SequencePlan["parts"],
  start: number,
  end: number,
): SequencePlan["parts"] {
  const moved = (frame: number) => (frame < end ? Math.min(frame, start) : frame - (end - start));
  return parts
    .map((p) => ({ ...p, startFrame: moved(p.startFrame), endFrame: moved(p.endFrame) }))
    .filter((p) => p.endFrame > p.startFrame);
}
