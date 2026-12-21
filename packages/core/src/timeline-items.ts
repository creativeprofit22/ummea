import { z } from "zod";
import { captionLookOverrideSchema, PALETTE_COLOURS } from "./caption-style";
import { EASING_HELP } from "./motion";
import { liveParticleMax, PARTICLE_LIVE_MAX } from "./particles";
import { frameRangeSchema, nonNegativeInt, rationalTimeSchema } from "./time-schema";
import { TYPE_ROLES } from "./type-scale";

export const int = z.int();
export const AUDIO_TIME_RATIO_MIN = 0.1;
export const AUDIO_TIME_RATIO_MAX = 10;
export const ITEM_GAIN_DB_MIN = -96;
export const ITEM_GAIN_DB_MAX = 24;
export const name = z.string().trim().min(1).max(200);
// A regex, not a refine, so the palette names stay visible to the agent in the tool schema.
const colorSchema = z
  .string()
  .regex(
    new RegExp(`^(?:#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|${PALETTE_COLOURS.join("|")})$`),
    `Colour must be #rrggbb, #rrggbbaa or a palette name (${PALETTE_COLOURS.join(", ")})`,
  );

export const assetSourceSchema = z
  .object({
    provider: z.enum(["pexels", "pixabay"]),
    id: z.string().min(1).max(64),
    pageUrl: z.url().max(500),
    creator: z.string().max(200),
    licence: z.string().min(1).max(100),
  })
  .strict();

export const assetSchema = z
  .object({
    id: z.uuid(),
    name,
    path: z.string().min(1),
    media: z.enum(["video", "audio", "image", "lottie"]),
    // Probed source length; when set, transitions check the tail handle against it.
    durationUs: z.int().positive().optional(),
    // Where a stock download came from, for credit.
    source: assetSourceSchema.optional(),
  })
  .strict();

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
    // Size of the graphics item's mask about its centre; absent = full size, 0 = nothing shown.
    maskScalePermille: int.min(0).max(100_000).optional(),
    // How far each shape layer has turned into its morphTo; absent = 0, the start shape.
    morphPermille: int.min(0).max(1_000).optional(),
    // 3D turn of a graphics item's shape layers about their shared centre: Z, then X, then Y.
    // +Y turns the right edge away, +X the top edge away, +Z clockwise. Absent = 0, flat.
    rotationXMilliDegrees: int.min(-360_000_000).max(360_000_000).optional(),
    rotationYMilliDegrees: int.min(-360_000_000).max(360_000_000).optional(),
    rotationZMilliDegrees: int.min(-360_000_000).max(360_000_000).optional(),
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
  "maskScalePermille",
  "morphPermille",
  "rotationXMilliDegrees",
  "rotationYMilliDegrees",
  "rotationZMilliDegrees",
] as const satisfies readonly (keyof Transform)[];

// Keyed properties only graphics items have (their shape layers), with what each drives.
export const GRAPHICS_ONLY_PROPERTIES = {
  drawPermille: "shape draw-on",
  maskScalePermille: "shape mask",
  morphPermille: "shape morph",
  rotationXMilliDegrees: "3D turn",
  rotationYMilliDegrees: "3D turn",
  rotationZMilliDegrees: "3D turn",
} as const satisfies Partial<Record<(typeof TRANSFORM_PROPERTIES)[number], string>>;

export const isGraphicsOnly = (
  property: string,
): property is keyof typeof GRAPHICS_ONLY_PROPERTIES =>
  Object.hasOwn(GRAPHICS_ONLY_PROPERTIES, property);

// frame is an offset from the item start in sequence frames; easing eases into the next key.
const keyframeSchema = z
  .object({
    property: z.enum(TRANSFORM_PROPERTIES),
    frame: nonNegativeInt,
    value: int,
    easing: z.string().min(1).max(200).describe(EASING_HELP).optional(),
  })
  .strict();

const keyframesField = z.array(keyframeSchema).max(1000).optional();

const itemGainMilliDecibelsSchema = int.min(ITEM_GAIN_DB_MIN * 1000).max(ITEM_GAIN_DB_MAX * 1000);

const itemSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("asset"), assetId: z.uuid() }).strict(),
  z.object({ kind: z.literal("sequence"), sequenceId: z.uuid() }).strict(),
]);

const itemBase = { id: z.uuid(), range: frameRangeSchema };

const videoItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("video"),
    source: itemSourceSchema,
    sourceIn: rationalTimeSchema,
    transform: transformSchema,
    gainMilliDecibels: itemGainMilliDecibelsSchema,
    keyframes: keyframesField,
    // Built-in FFmpeg denoise on the item's sound (talking-head voice).
    voiceCleanup: z.boolean().optional(),
  })
  .strict();

const audioItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("audio"),
    source: itemSourceSchema,
    sourceIn: rationalTimeSchema,
    gainMilliDecibels: itemGainMilliDecibelsSchema,
    fades: z.object({ inFrames: nonNegativeInt, outFrames: nonNegativeInt }).strict().optional(),
    voiceCleanup: z.boolean().optional(),
    // Signalsmith Stretch: pitch and length change independently; bounds only keep the maths finite.
    pitchSemitones: z.number().min(-48).max(48).optional(),
    formant: z
      .object({ semitones: z.number().min(-48).max(48), compensate: z.boolean() })
      .strict()
      .optional(),
    // Played length / source length: 2 plays the source over twice as many frames.
    timeRatio: z.number().min(AUDIO_TIME_RATIO_MIN).max(AUDIO_TIME_RATIO_MAX).optional(),
  })
  .strict();

const imageItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("image"),
    assetId: z.uuid(),
    transform: transformSchema,
    keyframes: keyframesField,
  })
  .strict();

// Spoken word timing as frame offsets from the item start, for word highlighting.
const captionWordSchema = z
  .object({
    text: z.string().min(1).max(200),
    startFrame: nonNegativeInt,
    endFrame: int.positive(),
    // A keyword: drawn larger in the look's liftFill once spoken.
    lift: z.literal(true).optional(),
  })
  .strict()
  .refine((w) => w.endFrame > w.startFrame, { message: "Word endFrame must be after startFrame" });

const captionItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("caption"),
    text: z.string().min(1).max(10_000),
    language: z.string().min(2).max(35).optional(),
    keyframes: keyframesField,
    words: z.array(captionWordSchema).max(10_000).optional(),
    // Per-item overrides of the style preset's captionLook.
    look: captionLookOverrideSchema.optional(),
  })
  .strict();

const boxSchema = z
  .object({
    // Boxes may bleed past the frame edge; the canvas crops them.
    xPermille: int.min(-1_000).max(2_000),
    yPermille: int.min(-1_000).max(2_000),
    widthPermille: int.positive().max(3_000),
    heightPermille: int.positive().max(3_000),
  })
  .strict();

// Blur and offsets are permille of frame height, so draft and full renders match.
const layerShadowSchema = z
  .object({
    color: colorSchema,
    blurPermille: z.number().min(0).max(200),
    offsetXPermille: z.number().min(-500).max(500),
    offsetYPermille: z.number().min(-500).max(500),
  })
  .strict();
// Replaces a layer's flat fill. Scales are permille of frame height; colours ramp low to high.
const textureScale = z.number().min(1).max(1_000);
const textureAngle = z.number().min(-360).max(360).optional();
const fillTextureSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("noise"),
      seed: int.min(0).max(2_147_483_647),
      scalePermille: textureScale.describe("grain cell"),
      colors: z.array(colorSchema).min(2).max(4),
      angleDeg: textureAngle,
    })
    .strict(),
  z
    .object({
      kind: z.literal("halftone"),
      scalePermille: textureScale.describe("dot spacing"),
      dotPermille: int.min(50).max(1_000).describe("dot diameter share of spacing").optional(),
      angleDeg: textureAngle,
      colors: z.array(colorSchema).min(1).max(2).describe("[dots, paper]"),
    })
    .strict(),
  z
    .object({
      kind: z.literal("stripes"),
      scalePermille: textureScale.describe("one period"),
      angleDeg: textureAngle,
      colors: z.array(colorSchema).min(2).max(4),
    })
    .strict(),
  z
    .object({
      kind: z.literal("image"),
      assetId: z.uuid(),
      scalePermille: textureScale.describe("tile height"),
      angleDeg: textureAngle,
    })
    .strict(),
]);
// Tilt about the layer box centre, or a shape's bounding-box centre.
const layerRotationSchema = int.min(-360_000).max(360_000);

// Points are permille of frame width/height; lengths (radius, rx, ry) are permille of frame height.
const pointSchema = z.tuple([int.min(-500).max(1_500), int.min(-500).max(1_500)]);
const lengthSchema = z.number().positive().max(2_000);
const lineGeometry = z
  .object({ type: z.literal("line"), points: z.array(pointSchema).min(2).max(1_000) })
  .strict();
const polygonGeometry = z
  .object({ type: z.literal("polygon"), points: z.array(pointSchema).min(3).max(1_000) })
  .strict();
// Shape layers may give points a depth z (permille of frame height, + = away) for 3D turns.
const point3Schema = z.tuple([
  int.min(-500).max(1_500),
  int.min(-500).max(1_500),
  int.min(-1_500).max(1_500),
]);
const shapePointSchema = z.union([pointSchema, point3Schema]);
const line3Geometry = z
  .object({ type: z.literal("line"), points: z.array(shapePointSchema).min(2).max(1_000) })
  .strict();
const polygon3Geometry = z
  .object({ type: z.literal("polygon"), points: z.array(shapePointSchema).min(3).max(1_000) })
  .strict();
const regularPolygonGeometry = z
  .object({
    type: z.literal("regularPolygon"),
    centre: pointSchema,
    radius: lengthSchema,
    sides: int.min(3).max(64),
    rotationDeg: z.number().min(-360).max(360).optional(),
  })
  .strict();
const ellipseGeometry = z
  .object({ type: z.literal("ellipse"), centre: pointSchema, rx: lengthSchema, ry: lengthSchema })
  .strict();
const arcGeometry = z
  .object({
    type: z.literal("arc"),
    centre: pointSchema,
    radius: lengthSchema,
    startDeg: z.number().min(-720).max(720).describe("0 = 12 o'clock, clockwise"),
    endDeg: z.number().min(-720).max(720),
  })
  .strict();
export const shapeGeometrySchema = z.discriminatedUnion("type", [
  line3Geometry,
  polygon3Geometry,
  regularPolygonGeometry,
  ellipseGeometry,
  arcGeometry,
]);
// Shapes a shape layer can morph into: any geometry but an arc.
const morphGeometrySchema = z.discriminatedUnion("type", [
  lineGeometry,
  polygonGeometry,
  regularPolygonGeometry,
  ellipseGeometry,
]);
// Closed shapes only: a mask needs an inside.
const maskGeometrySchema = z.discriminatedUnion("type", [
  polygonGeometry,
  regularPolygonGeometry,
  ellipseGeometry,
]);

export const hasDepth = (g: z.infer<typeof shapeGeometrySchema>) =>
  (g.type === "line" || g.type === "polygon") && g.points.some((p) => p.length === 3);

// CSS fontStretch keywords.
const FONT_WIDTHS = [
  "ultra-condensed",
  "extra-condensed",
  "condensed",
  "semi-condensed",
  "normal",
  "semi-expanded",
  "expanded",
  "extra-expanded",
  "ultra-expanded",
] as const;

const graphicsLayerSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("text"),
      box: boxSchema,
      text: z.string().min(1).max(10_000),
      color: colorSchema,
      fontSizePermille: int.positive().max(1_000).optional(),
      // Size from the style's type scale (type-scale.ts) and font from the role, instead of permille.
      role: z.enum(TYPE_ROLES).optional(),
      step: int.min(-4).max(8).optional(),
      // Overrides the style's layout.align for this layer.
      align: z.enum(["left", "centre"]).optional(),
      weight: int.min(100).max(900).optional(),
      italic: z.boolean().optional(),
      width: z.enum(FONT_WIDTHS).optional(),
      // widthPermille: of the fitted font size, so it scales as the text shrinks to fit.
      outline: z
        .object({ color: colorSchema, widthPermille: z.number().positive().max(200) })
        .strict()
        .optional(),
      rotationMilliDegrees: layerRotationSchema.optional(),
      shadow: layerShadowSchema.optional(),
      texture: fillTextureSchema.optional(),
    })
    .strict()
    .refine((l) => l.fontSizePermille !== undefined || l.step !== undefined, {
      message: "text layer needs fontSizePermille or step",
    }),
  z
    .object({
      kind: z.literal("rect"),
      box: boxSchema,
      color: colorSchema,
      rotationMilliDegrees: layerRotationSchema.optional(),
      shadow: layerShadowSchema.optional(),
      texture: fillTextureSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("shape"),
      geometry: shapeGeometrySchema,
      stroke: colorSchema,
      strokeWidthPermille: z.number().positive().max(200),
      dashPermille: z
        .tuple([z.number().min(0).max(1_000), z.number().min(0).max(1_000)])
        .optional(),
      cap: z.enum(["butt", "round", "square"]).optional(),
      join: z.enum(["miter", "round", "bevel"]).optional(),
      fill: colorSchema.optional(),
      // Fills the shape even without fill; the stroke stays solid.
      texture: fillTextureSchema.optional(),
      rotationMilliDegrees: layerRotationSchema.optional(),
      // The shape this layer turns into as the item's morphPermille goes 0 to 1000.
      morphTo: morphGeometrySchema.optional(),
    })
    .strict()
    .refine((l) => l.morphTo === undefined || l.geometry.type !== "arc", {
      message: "an arc shape can't morph; use a line, polygon or ellipse",
    })
    .refine((l) => l.morphTo === undefined || !hasDepth(l.geometry), {
      message: "a shape with z points can't morph; drop z or morphTo",
    }),
  z
    .object({
      kind: z.literal("lottie"),
      assetId: z.uuid(),
      box: boxSchema,
      // Lottie frame shown at the item start.
      startFrame: nonNegativeInt.optional(),
      speedPermille: int.min(1).max(10_000).optional(),
      // Past the last frame: wrap when true, else hold the last frame.
      loop: z.boolean().optional(),
    })
    .strict(),
  // Seeded particles: the same seed and settings draw the same frame every time.
  z
    .object({
      kind: z.literal("particles"),
      seed: int.min(0).max(2_147_483_647),
      source: z.discriminatedUnion("type", [
        z.object({ type: z.literal("area"), box: boxSchema }).strict(),
        z.object({ type: z.literal("line"), from: pointSchema, to: pointSchema }).strict(),
      ]),
      ratePerSecond: z.number().min(1).max(2_000),
      lifetimeMs: int.min(50).max(10_000),
      // Each particle's life varies by up to this share either way.
      lifetimeSpreadPermille: int.min(0).max(900).optional(),
      speedPermille: z.number().min(0).max(5_000).describe("frame heights/1000 per second"),
      speedSpreadPermille: int.min(0).max(1_000).optional(),
      directionDeg: z.number().min(-360).max(360).describe("0 = right, clockwise"),
      spreadDeg: z.number().min(0).max(360),
      gravityPermille: z.number().min(-5_000).max(5_000).describe("per s², + = down").optional(),
      driftPermille: z.number().min(-5_000).max(5_000).describe("+ = right").optional(),
      sizePermille: z
        .tuple([z.number().min(0).max(200), z.number().min(0).max(200)])
        .describe("[at birth, at death]"),
      opacityPermille: z.array(int.min(0).max(1_000)).min(2).max(4).describe("spread over life"),
      colors: z.array(colorSchema).min(1).max(8),
      shape: z.enum(["dot", "streak", "shard"]),
    })
    .strict()
    .refine((l) => liveParticleMax(l) <= PARTICLE_LIVE_MAX, {
      message: `over ${PARTICLE_LIVE_MAX} live particles; lower ratePerSecond or lifetimeMs`,
    }),
]);

const graphicsItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("graphics"),
    transform: transformSchema,
    layers: z.array(graphicsLayerSchema),
    keyframes: keyframesField,
    // Clips every layer to this shape, scaled about its centre by transform.maskScalePermille.
    mask: maskGeometrySchema.optional(),
    // Shows only what lies outside the mask.
    maskInvert: z.boolean().optional(),
    // Export motion blur for this item: false draws it once at the frame time, true blurs it
    // even when the style preset doesn't; absent follows the preset.
    motionBlur: z.boolean().optional(),
    // Shape layers draw in turn: each starts once the previous has drawn this share; absent = all at once.
    drawStaggerPermille: int.min(0).max(1_000).optional(),
    // Eye distance for 3D-turned shapes, permille of frame height; absent = 2000.
    perspectivePermille: int.min(200).max(100_000).optional(),
  })
  .strict();

const midiNoteSchema = z
  .object({
    startTick: nonNegativeInt,
    durationTicks: int.positive(),
    pitch: int.min(0).max(127),
    velocity: int.min(1).max(127),
  })
  .strict();

const tempoPointSchema = z
  .object({ tick: nonNegativeInt, microsecondsPerQuarter: int.positive().max(60_000_000) })
  .strict();

const midiItemSchema = z
  .object({
    ...itemBase,
    kind: z.literal("midi"),
    ticksPerQuarter: int.positive().max(32_767),
    lengthTicks: int.positive(),
    tempoMap: z.array(tempoPointSchema).min(1),
    instrumentId: z.string().min(1).max(200),
    notes: z.array(midiNoteSchema),
    gainMilliDecibels: itemGainMilliDecibelsSchema,
  })
  .strict();

export const timelineItemSchema = z.discriminatedUnion("kind", [
  videoItemSchema,
  audioItemSchema,
  imageItemSchema,
  captionItemSchema,
  graphicsItemSchema,
  midiItemSchema,
]);

export type Asset = z.infer<typeof assetSchema>;
export type AssetSource = z.infer<typeof assetSourceSchema>;
export type Transform = z.infer<typeof transformSchema>;
export type Keyframe = z.infer<typeof keyframeSchema>;
export type TransformProperty = (typeof TRANSFORM_PROPERTIES)[number];
export type VideoItem = z.infer<typeof videoItemSchema>;
export type AudioItem = z.infer<typeof audioItemSchema>;
export type ImageItem = z.infer<typeof imageItemSchema>;
export type CaptionItem = z.infer<typeof captionItemSchema>;
export type CaptionWord = z.infer<typeof captionWordSchema>;
export type FillTexture = z.infer<typeof fillTextureSchema>;
export type GraphicsLayer = z.infer<typeof graphicsLayerSchema>;
export type GraphicsItem = z.infer<typeof graphicsItemSchema>;
export type MaskGeometry = z.infer<typeof maskGeometrySchema>;
export type MidiItem = z.infer<typeof midiItemSchema>;
export type TimelineItem = z.infer<typeof timelineItemSchema>;

type PlayableKind = "video" | "audio";

export const isPlayable = (
  item: TimelineItem,
): item is Extract<TimelineItem, { kind: PlayableKind }> =>
  item.kind === "video" || item.kind === "audio";

// Generic over the track type so timeline-transitions.ts needs no value import from timeline.ts.
export const hasTransitions = <T extends { kind: string }>(
  track: T,
): track is Extract<T, { kind: PlayableKind }> => track.kind === "video" || track.kind === "audio";

export const itemLength = (item: TimelineItem) => item.range.out.value - item.range.in.value;

// Source frames played over `frames` timeline frames (differs only for time-stretched audio).
export const sourceFrames = (item: TimelineItem, frames: number) =>
  item.kind === "audio" && item.timeRatio !== undefined
    ? Math.round(frames / item.timeRatio)
    : frames;

// The asset an item plays, or null for items without media and nested-sequence sources.
export function itemAssetId(item: TimelineItem): string | null {
  if (item.kind === "image") return item.assetId;
  if (isPlayable(item) && item.source.kind === "asset") return item.source.assetId;
  return null;
}
