import { z } from "zod";
import { motionChoiceSchema } from "./motion-presets";
import { fontFamilySchema } from "./type-scale";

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
    // Sub-frame draws averaged per output frame; 1 turns motion blur off.
    blurSamples: z.int().min(1).max(64),
    // Fraction of a frame the shutter stays open: 0.5 is a 180 degree shutter.
    blurShutter: z.number().positive().max(1),
    // "frame" opens the shutter at the frame, so a hit landing on it has no in-air samples.
    blurStart: z.enum(["centred", "frame"]),
    // Default entrance/exit for animated items (motion-presets.ts); items can pick another.
    entrance: motionChoiceSchema,
    exit: motionChoiceSchema,
  })
  .strict();

const typeRolesSchema = z
  .object({
    display: fontFamilySchema,
    text: fontFamilySchema,
    accent: fontFamilySchema,
    mono: fontFamilySchema,
  })
  .strict();

// Sizes are shares of the frame's short side: base × ratio^step (type-scale.ts).
const typeSchema = z
  .object({
    roles: typeRolesSchema,
    baseVertical: z.number().positive(),
    baseWide: z.number().positive(),
    ratio: z.number().positive(),
    displayLineHeight: z.number().positive(),
    displayTrackingPercent: z.number(),
    smallTrackingPercent: z.number(),
  })
  .strict();

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, {
  error: (iss) => `not a colour: ${JSON.stringify(iss.input)} (expected #rrggbb)`,
});

const paletteSchema = z
  .object({ bg: hex, surface: hex, ink: hex, sub: hex, accent: hex, accent2: hex })
  .strict();

// Only impossible values are rejected; extreme grades are a creative choice and just clamp (lut.ts).
const gradeSchema = z
  .object({
    exposure: z.number(), // stops
    // -1 is flat (contrast) or grey (saturation); below that the maths inverts.
    contrast: z.number().min(-1),
    saturation: z.number().min(-1),
    temperature: z.number(),
    tint: z.number(),
    shadows: z.number(),
    highlights: z.number(),
    cubePath: z.string().min(1).optional(),
    cubeIntensity: z.number().min(0).max(1),
    // Graphics and captions keep exact palette colours unless this is set.
    gradeGraphics: z.boolean(),
  })
  .strict();

const colourSchema = z.object({ palette: paletteSchema, grade: gradeSchema }).strict();

export const stylePresetSchema = z
  .object({
    pacing: pacingSchema,
    caption: captionSchema,
    mix: mixSchema,
    motion: motionSchema,
    type: typeSchema,
    colour: colourSchema,
  })
  .strict();

export type StylePreset = z.infer<typeof stylePresetSchema>;
export type TypeStyle = StylePreset["type"];
export type Palette = StylePreset["colour"]["palette"];
export type Grade = StylePreset["colour"]["grade"];
type Nested = "type" | "colour";
export type StylePresetOverrides = {
  [K in Exclude<keyof StylePreset, Nested>]?: Partial<StylePreset[K]>;
} & {
  type?: Partial<Omit<TypeStyle, "roles">> & { roles?: Partial<TypeStyle["roles"]> };
  colour?: { palette?: Partial<Palette>; grade?: Partial<Grade> };
};

export type ReadonlyStylePreset = {
  readonly [K in Exclude<keyof StylePreset, Nested>]: Readonly<StylePreset[K]>;
} & {
  readonly type: Readonly<Omit<TypeStyle, "roles">> & {
    readonly roles: Readonly<TypeStyle["roles"]>;
  };
  readonly colour: { readonly palette: Readonly<Palette>; readonly grade: Readonly<Grade> };
};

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
    blurSamples: 8,
    blurShutter: 0.5,
    blurStart: "centred",
    entrance: "pop",
    exit: "none",
  }),
  type: Object.freeze({
    roles: Object.freeze({
      display: "Inter",
      text: "Inter",
      accent: "JetBrains Mono",
      mono: "JetBrains Mono",
    }),
    baseVertical: 0.04,
    baseWide: 0.03,
    ratio: 1.5,
    displayLineHeight: 0.95,
    displayTrackingPercent: -2,
    smallTrackingPercent: 4,
  }),
  colour: Object.freeze({
    palette: Object.freeze({
      bg: "#0b0b0c",
      surface: "#1a1a1d",
      ink: "#f5f5f2",
      sub: "#a1a1a6",
      accent: "#ff5a36",
      accent2: "#3d7bff",
    }),
    // Neutral: gradeToCube gives an identity LUT.
    grade: Object.freeze({
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      shadows: 0,
      highlights: 0,
      cubeIntensity: 1,
      gradeGraphics: false,
    }),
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
      `unknown style preset group: ${unknown.join(", ")} (expected ${Object.keys(DEFAULT_STYLE_PRESET).join(", ")})`,
    );
  }
  return stylePresetSchema.parse({
    pacing: { ...base.pacing, ...defined(overrides.pacing) },
    caption: { ...base.caption, ...defined(overrides.caption) },
    mix: { ...base.mix, ...defined(overrides.mix) },
    motion: { ...base.motion, ...defined(overrides.motion) },
    type: {
      ...base.type,
      ...defined(overrides.type),
      // One level deeper, so overriding one role keeps the others.
      roles: { ...base.type.roles, ...defined(overrides.type?.roles) },
    },
    colour: {
      // Spread first so unknown colour keys reach the strict schema instead of vanishing.
      ...defined(overrides.colour),
      palette: { ...base.colour.palette, ...defined(overrides.colour?.palette) },
      grade: { ...base.colour.grade, ...defined(overrides.colour?.grade) },
    },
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
