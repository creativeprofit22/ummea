import { z } from "zod";
import { captionLookSchema, DEFAULT_CAPTION_LOOK } from "./caption-style";
import { EASING_HELP, parseEasing } from "./motion";
import { motionChoiceSchema } from "./motion-preset-data";
import { fontFamilySchema } from "./type-scale";
import { lookNameSchema, unknownLookMessage, type LookName } from "./timeline";
import { colorSchema, layerShadowSchema } from "./timeline-items";
import brutalist from "./looks/brutalist.json";
import collage from "./looks/collage.json";
import editorial from "./looks/editorial.json";
import gallery from "./looks/gallery.json";
import playful from "./looks/playful.json";
import punch from "./looks/punch.json";
import relay from "./looks/relay.json";
import tech from "./looks/tech.json";
import warm from "./looks/warm.json";

// Taste defaults, not rules: only broken input (wrong type, impossible range) is rejected.
const seconds = z.number().nonnegative();
const positiveSeconds = z.number().positive();
const frames = z.int().nonnegative();
const share = z.number().min(0).max(1);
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
  .refine(shotsInOrder, {
    message: "pacing needs shotMinS <= shotDefaultS <= shotMaxS",
  });

const captionSchema = z
  .object({
    readingSpeedVertical: charsPerSecond,
    readingSpeedWide: charsPerSecond,
    maxCharsPerLineVertical: z.int().positive(),
    maxCharsPerLineWide: z.int().positive(),
    maxWordsVertical: z.int().positive(),
    maxWordsWide: z.int().positive(),
    maxLinesVertical: z.int().min(1).max(2),
    maxLinesWide: z.int().min(1).max(2),
    minOnScreenS: positiveSeconds,
    // Short cues need only this per word (capped by minOnScreenS), so 1-3 word cues keep up with speech.
    minOnScreenPerWordVerticalS: positiveSeconds,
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
    // Sub-frame draws averaged per output frame; 1 turns motion blur off. "auto" gives each item 8, or up to
    // 64 the further it moves on screen in that frame (blur-moments.ts); changes inside its drawing
    // (a mask, draw-on, letters) don't count.
    // Frames where the dots of a form without softnessPermille fly use at least 24, unless this is 1.
    blurSamples: z.union([z.literal("auto"), z.int().min(1).max(64)], {
      error: 'expected "auto" or a whole number from 1 to 64',
    }),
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

const layoutSchema = z
  .object({
    // Shares of the frame height measured from the top.
    captionBand: z
      .object({ top: share, bottom: share })
      .strict()
      .refine((b) => b.top < b.bottom, { message: "captionBand needs top < bottom" }),
    align: z.enum(["left", "centre"]),
    maxTextWidth: z.number().positive().max(1),
  })
  .strict();

const easingSchema = z
  .string()
  .max(200)
  .refine((e) => parseEasing(e) !== undefined, { message: `Unknown easing; ${EASING_HELP}` });

// How things move; unset fields keep each motion pattern's own default (motion-vocabulary.ts).
const motionFeelSchema = z
  .object({
    moveSeconds: positiveSeconds.optional(),
    gapSeconds: seconds.optional(),
    overlap: share.optional(),
    // For every job without its own below; an exit plays it backwards.
    easing: easingSchema.optional(),
    arriveEasing: easingSchema.optional(),
    leaveEasing: easingSchema.optional(),
    travelEasing: easingSchema.optional(),
    // Share of a drift spent holding still at its end.
    holdShare: share.optional(),
    // The pattern a shot opens with, and how one shot changes into the next.
    open: z.enum(["snap", "drawBuild", "build", "settle"]).optional(),
    change: z.enum(["wipe", "morph", "cut"]).optional(),
  })
  .strict();

const JOB_EASINGS = [
  "arriveEasing",
  "leaveEasing",
  "travelEasing",
] as const satisfies readonly (keyof z.infer<typeof motionFeelSchema>)[];
export type JobEasing = (typeof JOB_EASINGS)[number];

export function withoutJobEasings<T extends object>(feel: T): Omit<T, JobEasing> {
  const rest: T & { [K in JobEasing]?: unknown } = { ...feel };
  for (const key of JOB_EASINGS) delete rest[key];
  return rest;
}

const dashLength = z.number().min(0).max(1_000);

// Written into layers at edit time; bounds match the layer fields in graphics-layer.ts.
const shapeStyleSchema = z
  .object({
    strokeWidthPermille: z.number().positive().max(200),
    cornerRadiusPermille: z.number().min(0).max(2_000),
    dashPermille: z.tuple([dashLength, dashLength]).nullable(),
    tiltMilliDegrees: z.int().min(-360_000).max(360_000),
    shadow: layerShadowSchema.nullable(),
  })
  .strict();

// The fill texture to give layers. No image kind: that needs a project asset.
const textureStyleSchema = z
  .object({
    kind: z.enum(["none", "noise", "halftone", "stripes"]),
    scalePermille: z.number().min(1).max(1_000),
    angleDeg: z.number().min(-360).max(360),
    colors: z.array(colorSchema).min(1).max(4),
    dotPermille: z.int().min(50).max(1_000).optional(),
  })
  .strict()
  .refine((t) => (t.kind !== "noise" && t.kind !== "stripes") || t.colors.length >= 2, {
    message: "noise and stripes textures need 2 to 4 colors",
  })
  .refine((t) => t.kind !== "halftone" || t.colors.length <= 2, {
    message: "a halftone texture takes 1 or 2 colors: [dots, paper]",
  });

const densitySchema = z.object({ elementsPerShot: z.int().positive().max(100) }).strict();

// Moving film grain over the whole frame (grain.ts); amount 0 is off.
const grainSchema = z
  .object({
    amount: share,
    // Grain cell as a share of the frame's short side.
    sizePermille: z.number().positive().max(1_000),
    seed: z.int(),
  })
  .strict();

export const stylePresetSchema = z
  .object({
    pacing: pacingSchema,
    caption: captionSchema,
    // How captions draw (caption-style.ts); items can override any field with their own look.
    captionLook: captionLookSchema,
    mix: mixSchema,
    motion: motionSchema,
    type: typeSchema,
    colour: colourSchema,
    layout: layoutSchema,
    motionFeel: motionFeelSchema,
    shape: shapeStyleSchema,
    texture: textureStyleSchema,
    density: densitySchema,
    grain: grainSchema,
  })
  .strict();

export type StylePreset = z.infer<typeof stylePresetSchema>;
export type TypeStyle = StylePreset["type"];
export type Palette = StylePreset["colour"]["palette"];
export type Grade = StylePreset["colour"]["grade"];
export type Layout = StylePreset["layout"];
export type GrainStyle = StylePreset["grain"];
type Nested = "type" | "colour" | "layout";
export type StylePresetOverrides = {
  [K in Exclude<keyof StylePreset, Nested>]?: Partial<StylePreset[K]>;
} & {
  type?: Partial<Omit<TypeStyle, "roles">> & { roles?: Partial<TypeStyle["roles"]> };
  colour?: { palette?: Partial<Palette>; grade?: Partial<Grade> };
  layout?: Partial<Omit<Layout, "captionBand">> & {
    captionBand?: Partial<Layout["captionBand"]>;
  };
};

export type ReadonlyStylePreset = {
  readonly [K in Exclude<keyof StylePreset, Nested>]: Readonly<StylePreset[K]>;
} & {
  readonly type: Readonly<Omit<TypeStyle, "roles">> & {
    readonly roles: Readonly<TypeStyle["roles"]>;
  };
  readonly colour: { readonly palette: Readonly<Palette>; readonly grade: Readonly<Grade> };
  readonly layout: Readonly<Omit<Layout, "captionBand">> & {
    readonly captionBand: Readonly<Layout["captionBand"]>;
  };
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
    maxWordsVertical: 4,
    maxWordsWide: 12,
    maxLinesVertical: 1,
    maxLinesWide: 2,
    minOnScreenS: 0.8,
    minOnScreenPerWordVerticalS: 0.25,
    maxOnScreenVerticalS: 3,
    maxOnScreenWideS: 6,
    minGapFrames: 2,
    cutClearanceFrames: 4,
  }),
  captionLook: DEFAULT_CAPTION_LOOK,
  mix: Object.freeze({
    integratedLufs: -16,
    truePeakDbtp: -1,
    duckUnderVoDb: 12,
    sfxHeadroomCalmDb: 14,
    sfxHeadroomExcitedDb: 6,
  }),
  motion: Object.freeze({
    blurSamples: "auto",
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
  // docs/craft has no numbers for these; they are ummea defaults clearing each platform's UI.
  layout: Object.freeze({
    captionBand: Object.freeze({ top: 0.7, bottom: 0.92 }),
    align: "left",
    maxTextWidth: 0.9,
  }),
  motionFeel: Object.freeze({}),
  shape: Object.freeze({
    strokeWidthPermille: 4,
    cornerRadiusPermille: 0,
    dashPermille: null,
    tiltMilliDegrees: 0,
    shadow: null,
  }),
  texture: Object.freeze({ kind: "none", scalePermille: 4, angleDeg: 0, colors: ["ink", "bg"] }),
  density: Object.freeze({ elementsPerShot: 3 }),
  grain: Object.freeze({ amount: 0, sizePermille: 1.5, seed: 1 }),
});

// Drops undefined entries so "not set" keeps the base value instead of failing the parse.
function defined<T extends object>(group: Partial<T> | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(group ?? {}).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

// Layers apply in order on top of base, e.g. [project, shot, item] over lookPreset(look).
export function resolveStylePreset(
  overrides: StylePresetOverrides | readonly StylePresetOverrides[] = {},
  base: ReadonlyStylePreset = DEFAULT_STYLE_PRESET,
): StylePreset {
  if (!Array.isArray(overrides)) return resolveLayer(overrides as StylePresetOverrides, base);
  let style: ReadonlyStylePreset = base;
  let set: PacingOverrides = {};
  for (const layer of overrides as readonly StylePresetOverrides[]) {
    set = { ...set, ...defined(layer.pacing) };
    style = resolveLayer(layer, style, mergePacing(base.pacing, set));
  }
  return resolveLayer({}, style);
}

// From the schema, not the defaults: optional keys have no default value.
function keyNames(schema: z.ZodObject): string {
  return Object.entries(schema.shape)
    .map(([key, field]) => (field instanceof z.ZodObject ? `${key} (${keyNames(field)})` : key))
    .join(", ");
}

// undefined keeps zod's own message.
const unknownKeyMessage: z.core.$ZodErrorMap = (issue) => {
  if (issue.code !== "unrecognized_keys" || !(issue.inst instanceof z.ZodObject)) return undefined;
  const keys = issue.keys.map((key) => [...(issue.path ?? []), key].join("."));
  return `unknown style preset key: ${keys.join(", ")} (expected ${keyNames(issue.inst)})`;
};

// A layer's single easing means every job, so it also replaces the job easings below it.
function mergeFeel(
  base: ReadonlyStylePreset["motionFeel"],
  overrides: StylePresetOverrides["motionFeel"],
): StylePreset["motionFeel"] {
  const below = overrides?.easing === undefined ? base : withoutJobEasings(base);
  return { ...below, ...defined(overrides) };
}

type PacingOverrides = Partial<StylePreset["pacing"]>;

function shotsInOrder(p: { shotMinS: number; shotDefaultS: number; shotMaxS: number }): boolean {
  return p.shotMinS <= p.shotDefaultS && p.shotDefaultS <= p.shotMaxS;
}

// Projects saved when every look shared the default pacing may set one shot length that clashes with
// the look's own; then the look's lengths give way, never the saved one.
function mergePacing(
  base: ReadonlyStylePreset["pacing"],
  overrides: PacingOverrides | undefined,
): StylePreset["pacing"] {
  const set = defined(overrides);
  const merged = { ...base, ...set };
  if (shotsInOrder(merged) || !shotsInOrder({ ...DEFAULT_STYLE_PRESET.pacing, ...set })) {
    return merged;
  }
  const lengths = [set.shotMinS, set.shotDefaultS, set.shotMaxS].filter((s) => s !== undefined);
  const shotMinS = set.shotMinS ?? Math.min(base.shotMinS, ...lengths);
  const shotMaxS = set.shotMaxS ?? Math.max(base.shotMaxS, ...lengths);
  const shotDefaultS =
    set.shotDefaultS ?? Math.min(Math.max(base.shotDefaultS, shotMinS), shotMaxS);
  return { ...merged, shotMinS, shotDefaultS, shotMaxS };
}

function resolveLayer(
  overrides: StylePresetOverrides,
  base: ReadonlyStylePreset,
  pacing = mergePacing(base.pacing, overrides.pacing),
): StylePreset {
  const unknown = Object.keys(overrides).filter((k) => !Object.hasOwn(DEFAULT_STYLE_PRESET, k));
  if (unknown.length > 0) {
    throw new Error(
      `unknown style preset group: ${unknown.join(", ")} (expected ${Object.keys(DEFAULT_STYLE_PRESET).join(", ")})`,
    );
  }
  const merged = {
    pacing,
    caption: { ...base.caption, ...defined(overrides.caption) },
    captionLook: { ...base.captionLook, ...defined(overrides.captionLook) },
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
    layout: {
      ...base.layout,
      ...defined(overrides.layout),
      captionBand: { ...base.layout.captionBand, ...defined(overrides.layout?.captionBand) },
    },
    motionFeel: mergeFeel(base.motionFeel, overrides.motionFeel),
    shape: { ...base.shape, ...defined(overrides.shape) },
    texture: { ...base.texture, ...defined(overrides.texture) },
    density: { ...base.density, ...defined(overrides.density) },
    grain: { ...base.grain, ...defined(overrides.grain) },
  };
  return stylePresetSchema.parse(merged, { error: unknownKeyMessage });
}

// JSON widens strings, so these are only typed as overrides; resolving runs the strict schema.
export const LOOKS: Readonly<Record<LookName, StylePresetOverrides>> = Object.freeze({
  punch,
  editorial,
  tech,
  warm,
  playful,
  gallery,
  collage,
  brutalist,
  relay,
} as Record<LookName, StylePresetOverrides>);

export function lookPreset(name: string): StylePreset {
  const parsed = lookNameSchema.safeParse(name);
  if (!parsed.success) throw new Error(unknownLookMessage(name));
  return resolveStylePreset(LOOKS[parsed.data]);
}

// The style a project renders with when nothing more specific is passed.
export function projectStyle(project: {
  look?: string | undefined;
  style?: Record<string, unknown> | undefined;
}): ReadonlyStylePreset {
  const base = project.look === undefined ? DEFAULT_STYLE_PRESET : lookPreset(project.look);
  return project.style === undefined
    ? base
    : resolveStylePreset([project.style as StylePresetOverrides], base);
}

// With `most`, an item that moves far in a frame gets more samples, up to that many.
export type MotionBlur = {
  samples: number;
  most?: number;
  shutter: number;
  start: "centred" | "frame";
};
const AUTO_SAMPLES = { samples: 8, most: 64 };

export const NO_MOTION_BLUR: MotionBlur = Object.freeze({
  samples: 1,
  shutter: 0.5,
  start: "centred",
});

export function motionBlurFrom(motion: Readonly<StylePreset["motion"]>): MotionBlur {
  const { blurSamples, blurShutter: shutter, blurStart: start } = motion;
  return {
    ...(blurSamples === "auto" ? AUTO_SAMPLES : { samples: blurSamples }),
    shutter,
    start,
  };
}
