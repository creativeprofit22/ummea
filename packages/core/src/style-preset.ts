import { z } from "zod";
import { MOTION_PRESET_NAMES } from "./motion-presets";

// Taste defaults, not rules: only broken input (wrong type, impossible range) is rejected.
const seconds = z.number().nonnegative();
const positiveSeconds = z.number().positive();
const frames = z.int().nonnegative();
const charsPerSecond = z.number().positive();

const pacingSchema = z
  .object({
    shotMinS: positiveSeconds,
    shotDefaultS: positiveSeconds,
    shotMaxS: positiveSeconds,
    beatToleranceFrames: frames,
    hookFirstMotionS: seconds,
    hookFirstWordS: seconds,
    hookFirstCutS: seconds,
  })
  .strict()
  .refine((p) => p.shotMinS <= p.shotDefaultS && p.shotDefaultS <= p.shotMaxS, {
    message: "pacing needs shotMinS <= shotDefaultS <= shotMaxS",
  });

const captionSchema = z
  .object({
    readingSpeedVertical: charsPerSecond,
    readingSpeedWide: charsPerSecond,
    maxCharsPerLineVertical: z.int().positive(),
    maxCharsPerLineWide: z.int().positive(),
    minOnScreenS: positiveSeconds,
    maxOnScreenVerticalS: positiveSeconds,
    maxOnScreenWideS: positiveSeconds,
    minGapFrames: frames,
    cutClearanceFrames: frames,
  })
  .strict()
  .refine((c) => c.minOnScreenS <= c.maxOnScreenVerticalS && c.minOnScreenS <= c.maxOnScreenWideS, {
    message: "caption minOnScreenS must not exceed the max on-screen times",
  });

const mixSchema = z
  .object({
    integratedLufs: z.number().max(0),
    truePeakDbtp: z.number().max(0),
    duckUnderVoDb: z.number().nonnegative(),
    sfxHeadroomCalmDb: z.number().nonnegative(),
    sfxHeadroomExcitedDb: z.number().nonnegative(),
  })
  .strict();

const motionSchema = z
  .object({
    ease: z.enum(["linear", "ease-in", "ease-out", "ease-in-out"]),
    pushInPercent: z.number().nonnegative(),
    holdOnTwos: z.boolean(),
    // Sub-frame draws averaged per output frame; 1 turns motion blur off.
    blurSamples: z.int().min(1).max(64),
    // Fraction of a frame the shutter stays open: 0.5 is a 180 degree shutter.
    blurShutter: z.number().positive().max(1),
    // "frame" opens the shutter at the frame, so a hit landing on it has no in-air samples.
    blurStart: z.enum(["centred", "frame"]),
    // Default entrance/exit for animated items (motion-presets.ts); items can pick another.
    entrance: z.enum(["none", ...MOTION_PRESET_NAMES]),
    exit: z.enum(["none", ...MOTION_PRESET_NAMES]),
  })
  .strict();

export const stylePresetSchema = z
  .object({
    pacing: pacingSchema,
    caption: captionSchema,
    mix: mixSchema,
    motion: motionSchema,
  })
  .strict();

export type StylePreset = z.infer<typeof stylePresetSchema>;
export type StylePresetOverrides = { [K in keyof StylePreset]?: Partial<StylePreset[K]> };

export type ReadonlyStylePreset = { readonly [K in keyof StylePreset]: Readonly<StylePreset[K]> };

// Frozen at runtime; change values through resolveStylePreset instead.
export const DEFAULT_STYLE_PRESET: ReadonlyStylePreset = Object.freeze({
  pacing: Object.freeze({
    shotMinS: 1,
    shotDefaultS: 3,
    shotMaxS: 7,
    beatToleranceFrames: 1,
    hookFirstMotionS: 0.5,
    hookFirstWordS: 1,
    hookFirstCutS: 3,
  }),
  caption: Object.freeze({
    readingSpeedVertical: 25,
    readingSpeedWide: 17,
    maxCharsPerLineVertical: 18,
    maxCharsPerLineWide: 42,
    minOnScreenS: 0.8,
    maxOnScreenVerticalS: 3,
    maxOnScreenWideS: 6,
    minGapFrames: 2,
    cutClearanceFrames: 4,
  }),
  mix: Object.freeze({
    integratedLufs: -16,
    truePeakDbtp: -1,
    duckUnderVoDb: 12,
    sfxHeadroomCalmDb: 14,
    sfxHeadroomExcitedDb: 6,
  }),
  motion: Object.freeze({
    ease: "ease-in-out",
    pushInPercent: 5,
    holdOnTwos: false,
    blurSamples: 8,
    blurShutter: 0.5,
    blurStart: "centred",
    entrance: "pop",
    exit: "none",
  }),
});

// Drops undefined entries so "not set" keeps the base value instead of failing the parse.
function defined<T extends object>(group: Partial<T> | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(group ?? {}).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

export function resolveStylePreset(
  overrides: StylePresetOverrides = {},
  base: ReadonlyStylePreset = DEFAULT_STYLE_PRESET,
): StylePreset {
  const unknown = Object.keys(overrides).filter((k) => !Object.hasOwn(DEFAULT_STYLE_PRESET, k));
  if (unknown.length > 0) {
    throw new Error(
      `unknown style preset group: ${unknown.join(", ")} (expected pacing, caption, mix or motion)`,
    );
  }
  return stylePresetSchema.parse({
    pacing: { ...base.pacing, ...defined(overrides.pacing) },
    caption: { ...base.caption, ...defined(overrides.caption) },
    mix: { ...base.mix, ...defined(overrides.mix) },
    motion: { ...base.motion, ...defined(overrides.motion) },
  });
}

export type MotionBlur = { samples: number; shutter: number; start: "centred" | "frame" };

export const NO_MOTION_BLUR: MotionBlur = Object.freeze({
  samples: 1,
  shutter: 0.5,
  start: "centred",
});

export function motionBlurFrom(motion: Readonly<StylePreset["motion"]>): MotionBlur {
  return { samples: motion.blurSamples, shutter: motion.blurShutter, start: motion.blurStart };
}
