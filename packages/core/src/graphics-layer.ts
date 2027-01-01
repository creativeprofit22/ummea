import { z } from "zod";
import { colorSchema, EACH_PLACEHOLDER, int, layerColorSchema } from "./item-fields";
import { EASING_HELP, easingSpec } from "./motion";
import { GLASS_SHARDS_MAX, liveParticleMax, PARTICLE_LIVE_MAX, SMOKE_LIVE_MAX } from "./particles";
import {
  hasDepth,
  morphForms,
  morphMatchProblem,
  morphToSchema,
  nearPointSchema,
  pathGeometrySchema,
  pointSchema,
  roundsCorners,
  shapeGeometrySchema,
} from "./shape-geometry";
import { COUNT_PLACEHOLDER } from "./text-count";
import { bendProblem, findLetter } from "./text-parts";
import { nonNegativeInt } from "./time-schema";
import { TYPE_ROLES } from "./type-scale";

const boxSchema = z
  .object({
    // Boxes may bleed past the frame edge; the canvas crops them.
    xPermille: z.number().min(-1_000).max(2_000),
    yPermille: z.number().min(-1_000).max(2_000),
    widthPermille: z.number().positive().max(3_000),
    heightPermille: z.number().positive().max(3_000),
  })
  .strict();

// Blur and offsets are permille of frame height, so draft and full renders match.
const shadowSchema = (color: typeof colorSchema) =>
  z
    .object({
      color,
      blurPermille: z.number().min(0).max(200),
      offsetXPermille: z.number().min(-500).max(500),
      offsetYPermille: z.number().min(-500).max(500),
    })
    .strict();
export const layerShadowSchema = shadowSchema(colorSchema);
// Light the layer gives off in its own colours. hotPermille whitens the layer's brightest parts.
const glowSchema = z
  .object({
    strengthPermille: int.min(0).max(4_000).describe("1000 = natural; key glowPermille"),
    reachPermille: z.number().min(10).max(500).describe("of frame height"),
    hotPermille: int.min(0).max(1_000).describe("white centre").optional(),
  })
  .strict();
// Fades that meet are scaled to fit, so the line always reaches full strength somewhere.
const strokeFadeSchema = z
  .object({
    startPermille: int.min(0).max(1_000).optional(),
    endPermille: int.min(0).max(1_000).optional(),
    only: z.enum(["width", "brightness"]).optional(),
  })
  .strict()
  .describe("ends taper and dim out; share of drawn part");
// Replaces a layer's flat fill. Scales are permille of frame height; colours ramp low to high.
const textureScale = z.number().min(1).max(1_000);
const textureAngle = z.number().min(-360).max(360).optional();
const textureRamp = z.array(layerColorSchema).min(2).max(4);
const itemShadowSchema = shadowSchema(layerColorSchema).extend({
  // Replace color, which stays required. The first is at the top, the rest follow clockwise.
  colors: textureRamp.describe("a halo, replaces color; key flowPermille").optional(),
});
const fillTextureSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("noise"),
      seed: int.min(0).max(2_147_483_647),
      scalePermille: textureScale.describe("grain cell"),
      colors: textureRamp,
      angleDeg: textureAngle,
    })
    .strict(),
  z
    .object({
      kind: z.literal("halftone"),
      scalePermille: textureScale.describe("dot spacing"),
      dotPermille: int.min(50).max(1_000).describe("dot size, share of spacing").optional(),
      angleDeg: textureAngle,
      colors: z.array(layerColorSchema).min(1).max(2).describe("[dots, paper]"),
    })
    .strict(),
  z
    .object({
      kind: z.literal("stripes"),
      scalePermille: textureScale.describe("one period"),
      angleDeg: textureAngle,
      colors: textureRamp,
    })
    .strict(),
  z
    .object({
      kind: z.literal("image"),
      assetId: z.uuid(),
      scalePermille: textureScale.describe("tile height").optional(),
      fit: z.literal("cover").describe("once, fills the layer").optional(),
      angleDeg: textureAngle,
    })
    .strict()
    .refine((t) => t.fit !== undefined || t.scalePermille !== undefined, {
      message: "An image fill needs scalePermille (tiled) or fit",
    }),
  z
    .object({
      // Radial: first colour at the centre, last from the layer's nearest edge outwards.
      kind: z.enum(["linearGradient", "radialGradient"]),
      colors: textureRamp,
      angleDeg: textureAngle.describe(
        "linear: 0 = right, 90 = down; key flowPermille, 1000 per loop",
      ),
      still: z.literal(true).describe("ignores flowPermille").optional(),
    })
    .strict()
    .refine((t) => t.kind !== "radialGradient" || t.angleDeg === undefined, {
      path: ["angleDeg"],
      message: "A radialGradient has no angle; leave out angleDeg",
    }),
]);
// Tilt about the layer box centre, or a shape's bounding-box centre.
const layerRotationSchema = int.min(-360_000).max(360_000);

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

// Moves a text layer's letters or words, each in turn, while the item's lettersPermille is not at rest.
const lettersSchema = z
  .object({
    move: z.enum(["rise", "wave", "scatter", "stretch"]),
    by: z.enum(["letter", "word"]).optional(),
    stagger: int
      .min(0)
      .max(1_000)
      .describe("as drawStaggerPermille; default 300, wave 150, scatter 120")
      .optional(),
    amount: int.min(0).max(4_000).describe("1000 = natural").optional(),
    easing: z.string().min(1).max(200).describe("of each part").optional(),
    seed: int.min(0).max(2_147_483_647).describe("scatter").optional(),
    letter: z
      .string()
      .min(1)
      .max(100)
      .describe('stretch: the letter, or text ending in it ("mo")')
      .optional(),
  })
  .strict()
  .refine((l) => l.easing === undefined || easingSpec(l.easing) !== undefined, {
    path: ["easing"],
    message: `Unknown easing: use one of ${EASING_HELP}`,
  })
  .superRefine((l, ctx) => {
    const drop = (field: "by" | "easing" | "seed" | "letter", why: string) => {
      if (l[field] !== undefined)
        ctx.addIssue({ code: "custom", path: [field], message: `${why}; leave out ${field}` });
    };
    if (l.move === "wave") drop("easing", "A wave has its own easing");
    if (l.move !== "scatter") drop("seed", "Only scatter is random");
    if (l.move !== "stretch") drop("letter", "Only stretch picks a letter");
    else {
      drop("by", "stretch always works on one letter");
      if (l.letter === undefined)
        ctx.addIssue({
          code: "custom",
          path: ["letter"],
          message: "stretch needs letter, the one to pull out",
        });
    }
  })
  .describe("key lettersPermille 0 to 1000 = the plain line; wave: 1000 per wave");
export type TextLetters = z.infer<typeof lettersSchema>;

// Sets a text layer's letters along a shape (text-on-path.ts).
const onPathSchema = z
  .object({
    along: pathGeometrySchema,
    smooth: z.boolean().optional(),
    reverse: z.boolean().describe("run it backwards").optional(),
    side: z.literal("under").describe("hang below it").optional(),
    startPermille: int.min(-1_000_000).max(1_000_000).describe("shift along it").optional(),
    // Permille of frame height, as every length.
    gapPermille: z.number().min(-1_000).max(1_000).describe("space off it").optional(),
  })
  .strict()
  .describe("instead of box: one line along a shape; key textPathPermille, 1000 = its length");
export type TextOnPath = z.infer<typeof onPathSchema>;

const textLayerSchema = z
  .object({
    kind: z.literal("text"),
    box: boxSchema.optional(),
    onPath: onPathSchema.optional(),
    text: z.string().min(1).max(10_000),
    color: layerColorSchema,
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
      .object({ color: layerColorSchema, widthPermille: z.number().positive().max(200) })
      .strict()
      .optional(),
    // A smaller unit right after the last line, on its baseline; sizePermille: of the fitted size.
    suffix: z
      .object({ text: z.string().min(1).max(40), sizePermille: int.positive().max(1_000) })
      .strict()
      .optional(),
    // The bounds keep whole steps of the last decimal exact in a double.
    count: z
      .object({
        from: z.number().min(-1e12).max(1e12),
        to: z.number().min(-1e12).max(1e12),
        decimals: int.min(0).max(3).optional(),
      })
      .strict()
      .describe("{count} in text; key countPermille")
      .optional(),
    letters: lettersSchema.optional(),
    rotationMilliDegrees: layerRotationSchema.optional(),
    shadow: itemShadowSchema.optional(),
    texture: fillTextureSchema.optional(),
    glow: glowSchema.optional(),
  })
  .strict()
  .refine((l) => l.fontSizePermille !== undefined || l.step !== undefined, {
    message: "text layer needs fontSizePermille or step",
  })
  .refine((l) => l.count === undefined || l.text.includes(COUNT_PLACEHOLDER), {
    message: `count needs ${COUNT_PLACEHOLDER} in the layer's text, where the number goes`,
  })
  .refine((l) => l.letters === undefined || l.count === undefined, {
    path: ["letters"],
    message: "A counting layer can't move its letters; put the number in its own layer",
  })
  .refine((l) => (l.box === undefined) !== (l.onPath === undefined), {
    message: "text layer needs exactly one of box and onPath",
  })
  .refine((l) => l.onPath === undefined || l.count === undefined, {
    path: ["onPath"],
    message: "A counting layer can't follow a path; put the number in its own layer with a box",
  })
  .superRefine(({ onPath, text, suffix }, ctx) => {
    if (!onPath) return;
    // A copy's own text is checked with its repeat.
    const line = text.includes(EACH_PLACEHOLDER) ? undefined : bendProblem(text);
    if (line) ctx.addIssue({ code: "custom", path: ["text"], message: line });
    const unit = suffix && bendProblem(suffix.text);
    if (unit) ctx.addIssue({ code: "custom", path: ["suffix", "text"], message: unit });
  })
  .superRefine(({ letters, text }, ctx) => {
    const letter = letters?.letter;
    // A copy's own text is only known when it is drawn.
    if (letter === undefined || text.includes(EACH_PLACEHOLDER)) return;
    if (findLetter(text, letter, false)) return;
    const message = text.includes(letter)
      ? `"${letter}" ends in a letter joined to its neighbour; pick another letter`
      : `"${letter}" is not in the layer's text; use a letter that is`;
    ctx.addIssue({ code: "custom", path: ["letters", "letter"], message });
  });

const rectLayerSchema = z
  .object({
    kind: z.literal("rect"),
    box: boxSchema,
    color: layerColorSchema,
    // Corner radius, permille of frame height.
    radiusPermille: z.number().min(0).max(2_000).optional(),
    rotationMilliDegrees: layerRotationSchema.optional(),
    shadow: itemShadowSchema.optional(),
    texture: fillTextureSchema.optional(),
    glow: glowSchema.optional(),
  })
  .strict();

const shapeLayerSchema = z
  .object({
    kind: z.literal("shape"),
    geometry: shapeGeometrySchema,
    stroke: layerColorSchema,
    // Replace stroke, which still draws where no painter is injected. A closed outline blends back to
    // the first colour; an open one runs first to last.
    strokeColors: textureRamp.describe("along the outline; key flowPermille").optional(),
    strokeWidthPermille: z.number().positive().max(200),
    strokeFade: strokeFadeSchema.optional(),
    // The line keeps its width however much its item is scaled.
    strokeFixed: z.boolean().optional(),
    dashPermille: z.tuple([z.number().min(0).max(1_000), z.number().min(0).max(1_000)]).optional(),
    cap: z.enum(["butt", "round", "square"]).optional(),
    join: z.enum(["miter", "round", "bevel"]).optional(),
    fill: layerColorSchema.optional(),
    // Fills the shape even without fill; the stroke never takes it.
    texture: fillTextureSchema.optional(),
    rotationMilliDegrees: layerRotationSchema.optional(),
    // Covers geometry and every morphTo form.
    smooth: z
      .boolean()
      .describe("curve through the points, z too; repeated point = sharp corner")
      .optional(),
    morphTo: morphToSchema.optional(),
    // Absent: outlines are matched by length along them.
    morphMatch: z.literal("points").describe("point 1 to point 1, 2 to 2…").optional(),
    // One shadow for fill and stroke together. One of a single color is left out if the item or its
    // leader turns in 3D or is under the camera, or any of its shapes has z points.
    shadow: itemShadowSchema.describe("3D turn, camera or z: needs colors").optional(),
    glow: glowSchema.optional(),
  })
  .strict()
  .refine((l) => l.morphTo === undefined || l.geometry.type !== "arc", {
    message: "an arc shape can't morph; use a line, polygon or ellipse",
  })
  .refine((l) => l.morphTo === undefined || !hasDepth(l.geometry), {
    message: "a shape with z points can't morph; drop z or morphTo",
  })
  .refine((l) => !l.smooth || [l.geometry, ...morphForms(l)].some((g) => "points" in g), {
    path: ["smooth"],
    message: "smooth needs a line or polygon in the layer; other shapes are already exact",
  })
  .refine((l) => !l.smooth || !roundsCorners(l.geometry), {
    path: ["smooth"],
    message: "smooth already curves the corners; drop smooth or radiusPermille",
  })
  .superRefine((l, ctx) => {
    const message = morphMatchProblem(l);
    if (message) ctx.addIssue({ code: "custom", path: ["morphMatch"], message });
  });

const lottieLayerSchema = z
  .object({
    kind: z.literal("lottie"),
    assetId: z.uuid(),
    box: boxSchema,
    // Lottie frame shown at the item start.
    startFrame: nonNegativeInt.optional(),
    speedPermille: int.min(1).max(10_000).optional(),
    // Past the last frame: wrap when true, else hold the last frame.
    loop: z.boolean().optional(),
    glow: glowSchema.optional(),
  })
  .strict();

// The share of a particle's radius that fades out. With it, or as a leaf, it is drawn as one soft streak
// over the shutter's travel (grain-streak.ts).
const softnessSchema = int
  .min(0)
  .max(1_000)
  .describe("soft edge, share of radius; streaks along its travel");
const SOFT_SHAPES: readonly string[] = ["dot", "leaf"];
const streamPathSchema = z
  .object({
    points: z.array(nearPointSchema).min(2).max(200),
    closed: z.boolean().optional(),
  })
  .strict()
  .describe(
    "smooth curve of [x, y, near 0 to 1000], run once per life; replaces source, speed, direction, gravity, drift",
  );
export type StreamPath = z.infer<typeof streamPathSchema>;
// What a stream without a path can't do without.
const SOURCED = ["source", "speedPermille", "directionDeg", "spreadDeg"] as const;
const PACED = "lifetimeMs sets how long a grain takes along it";
const LED = "the path's points say where grains go";
const PATH_REFUSED = {
  source: "grains are born on the path itself",
  speedPermille: PACED,
  speedSpreadPermille: `${PACED}, and lifetimeSpreadPermille varies it`,
  directionDeg: LED,
  spreadDeg: "spreadPermille sets how wide the stream is",
  gravityPermille: LED,
  driftPermille: LED,
} as const;
// The closing point may be listed again, as in any closed curve.
const pathProblem = ({ points, closed }: StreamPath): string | undefined => {
  const places = new Set(points.map(([x, y]) => `${x},${y}`)).size;
  if (places < 2) return "the path has no length; give it points at different places";
  if (closed && places < 3)
    return "a closed path needs at least 3 points at different places; add one or leave out closed";
  return undefined;
};
const pathSpreadSchema = z.number().min(0).max(1_000).describe("path: half width");
const pathShowSchema = z
  .enum(["far", "near"])
  .describe(
    "path: only grains under near 450, or the rest; one copy of the layer below an item and one above it",
  );
type Refuse = (path: PropertyKey[], message: string) => void;
type OnPath = { path?: StreamPath | undefined; sizePermille?: readonly number[] | undefined };
// What a stream and a form alike can't do with a path, or without one.
function checkPath<L extends OnPath>(l: L, needPath: readonly (keyof L)[], refuse: Refuse): void {
  if (!l.path) {
    for (const field of needPath)
      if (l[field] !== undefined)
        refuse(
          [field],
          `${String(field)} only works with a path; add path, or leave out ${String(field)}`,
        );
    return;
  }
  const problem = pathProblem(l.path);
  if (problem) refuse(["path"], problem);
  const none = l.sizePermille?.indexOf(0) ?? -1;
  if (none >= 0)
    refuse(
      ["sizePermille", none],
      "beside a path sizes go [far, near] and grow by multiplying, so neither can be 0; use 1 or more",
    );
}
// Seeded particles: the same seed and settings draw the same frame every time.
const streamLayerSchema = z
  .object({
    kind: z.literal("particles"),
    seed: int.min(0).max(2_147_483_647),
    source: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("area"), box: boxSchema }).strict(),
        z.object({ type: z.literal("line"), from: pointSchema, to: pointSchema }).strict(),
      ])
      .optional(),
    path: streamPathSchema.optional(),
    // Of frame height. The stream thins out towards it, and a few grains stray past.
    spreadPermille: pathSpreadSchema.optional(),
    show: pathShowSchema.optional(),
    ratePerSecond: z.number().min(1).max(2_000),
    lifetimeMs: int.min(50).max(10_000),
    // Each particle's life varies by up to this share either way.
    lifetimeSpreadPermille: int.min(0).max(900).optional(),
    emitMs: int.min(1).max(3_600_000).describe("no new ones after this").optional(),
    speedPermille: z
      .number()
      .min(0)
      .max(5_000)
      .describe("frame heights/1000 per second")
      .optional(),
    speedSpreadPermille: int.min(0).max(1_000).optional(),
    directionDeg: z.number().min(-360).max(360).describe("0 = right, clockwise").optional(),
    spreadDeg: z.number().min(0).max(360).optional(),
    gravityPermille: z.number().min(-5_000).max(5_000).describe("per s², + = down").optional(),
    driftPermille: z.number().min(-5_000).max(5_000).describe("+ = right").optional(),
    sizePermille: z
      .tuple([z.number().min(0).max(200), z.number().min(0).max(200)])
      .describe("[at birth, at death]; path: [far, near]"),
    opacityPermille: z.array(int.min(0).max(1_000)).min(2).max(4).describe("spread over life"),
    colors: z.array(layerColorSchema).min(1).max(8),
    shape: z
      .enum(["dot", "leaf", "streak", "shard", "lightning", "glass", "smoke"])
      .describe(
        "leaf: turns and tumbles; lightning: bolt per particle; glass: area shatters into ~rate shards at start",
      ),
    softnessPermille: softnessSchema.optional(),
    glow: glowSchema.optional(),
  })
  .strict()
  .refine((l) => liveParticleMax(l) <= PARTICLE_LIVE_MAX, {
    message: `over ${PARTICLE_LIVE_MAX} live particles; lower ratePerSecond or lifetimeMs`,
  })
  .refine((l) => l.shape !== "glass" || l.source?.type !== "line", {
    message: "glass shatters an area; use an area source",
  })
  .refine((l) => l.shape !== "glass" || l.ratePerSecond <= GLASS_SHARDS_MAX, {
    message: `glass takes at most ${GLASS_SHARDS_MAX} shards; lower ratePerSecond`,
  })
  .refine((l) => l.shape !== "smoke" || liveParticleMax(l) <= SMOKE_LIVE_MAX, {
    message: `smoke holds at most ${SMOKE_LIVE_MAX} live puffs; lower ratePerSecond or lifetimeMs`,
  })
  .refine((l) => l.softnessPermille === undefined || SOFT_SHAPES.includes(l.shape), {
    path: ["softnessPermille"],
    message: "softnessPermille only works on dot and leaf; use one of those, or leave it out",
  })
  .refine((l) => l.shape !== "glass" || l.emitMs === undefined, {
    path: ["emitMs"],
    message: "glass shards all start at once; leave out emitMs",
  })
  .superRefine((l, ctx) => {
    const refuse: Refuse = (path, message) => ctx.addIssue({ code: "custom", path, message });
    if (!l.path) {
      const missing = SOURCED.filter((field) => l[field] === undefined);
      if (missing.length)
        refuse([missing[0]!], `a stream needs ${missing.join(", ")}, or a path to follow`);
      checkPath(l, ["spreadPermille", "show"], refuse);
      return;
    }
    for (const [field, why] of Object.entries(PATH_REFUSED))
      if (l[field as keyof typeof PATH_REFUSED] !== undefined)
        refuse([field], `${field} does nothing beside a path: ${why}; leave out ${field}`);
    if (!SOFT_SHAPES.includes(l.shape))
      refuse(["shape"], "only dot and leaf follow a path; use one of those, or leave out path");
    checkPath(l, [], refuse);
  });

const FORM_REFUSED = {
  glow: "put glow on the particles layer",
  letters: "leave out letters",
  count: "write the final number in text and leave out count",
  morphTo: "use the shape it ends as and leave out morphTo",
} as const;
// Where a swarm starts or ends: a real layer, which it swaps with exactly, or a loose spread of dots.
const formEndSchema = z.discriminatedUnion("kind", [
  textLayerSchema,
  rectLayerSchema,
  shapeLayerSchema,
  z.object({ kind: z.literal("area"), box: boxSchema }).strict(),
  z.object({ kind: z.literal("line"), from: pointSchema, to: pointSchema }).strict(),
]);
// Seeded dots that fly from one place to another as the item's formPermille goes from 0 to 1000.
const formLayerSchema = z
  .object(
    {
      kind: z.literal("particles"),
      shape: z.literal("form").describe("dots gather into a word, shape or logo; key formPermille"),
      seed: int.min(0).max(2_147_483_647),
      from: formEndSchema,
      to: formEndSchema.describe(
        "real layer shown at 1000; logo: rect with a see-through image fill",
      ),
      count: int
        .min(1)
        .max(PARTICLE_LIVE_MAX, { error: `over ${PARTICLE_LIVE_MAX} particles; lower count` })
        .optional(),
      swirlPermille: int.min(0).max(3_000).describe("0 = straight, 1000 = natural").optional(),
      path: streamPathSchema
        .describe(
          "smooth curve of [x, y, near 0 to 1000] the dots sweep along, its second half past all of to; replaces swirl",
        )
        .optional(),
      spreadPermille: pathSpreadSchema.optional(),
      sizePermille: z
        .tuple([z.number().min(0).max(200), z.number().min(0).max(200)])
        .describe("path: [far, near]")
        .optional(),
      show: pathShowSchema.optional(),
      lingerPermille: int
        .min(0)
        .max(500)
        .describe(
          "path: last share of formPermille, when stray grains by the finished layer thin out",
        )
        .optional(),
      softnessPermille: softnessSchema.optional(),
      colors: z
        .array(layerColorSchema)
        .min(1)
        .max(8)
        .describe("in flight; absent = the layers' own")
        .optional(),
      glow: glowSchema.optional(),
    },
    {
      error: (issue) => {
        return issue.code === "unrecognized_keys" && issue.keys.includes("emitMs")
          ? 'emitMs works on streams only, not on a form; leave it out, or use shape "dot" or "leaf"'
          : undefined;
      },
    },
  )
  .strict()
  .superRefine((l, ctx) => {
    const refuse: Refuse = (path, message) => ctx.addIssue({ code: "custom", path, message });
    checkPath(l, ["spreadPermille", "sizePermille", "show", "lingerPermille"], refuse);
    if (l.path && l.swirlPermille !== undefined)
      refuse(
        ["swirlPermille"],
        "swirlPermille does nothing beside a path: the path's points say where grains go; leave out swirlPermille",
      );
    if (l.path && l.lingerPermille && (l.to.kind === "area" || l.to.kind === "line"))
      refuse(
        ["lingerPermille"],
        "lingerPermille needs a real layer for its grains to cling to; make to a text, shape or rect, or leave out lingerPermille",
      );
    const ends = [l.from, l.to];
    if (ends.every((e) => e.kind === "area" || e.kind === "line"))
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: "form needs a text, shape or rect as from or to",
      });
    ends.forEach((end, n) => {
      const path = n === 0 ? "from" : "to";
      for (const [field, fix] of Object.entries(FORM_REFUSED))
        if ((end as Record<string, unknown>)[field] !== undefined)
          ctx.addIssue({
            code: "custom",
            path: [path, field],
            message: `${field} does nothing in a form's ${path}; ${fix}`,
          });
      if (end.kind === "text" && end.text.includes(EACH_PLACEHOLDER))
        ctx.addIssue({
          code: "custom",
          path: [path, "text"],
          message: `${EACH_PLACEHOLDER} does nothing in a form's ${path}; write the text out`,
        });
    });
  });

export const graphicsLayerSchema = z.discriminatedUnion("kind", [
  textLayerSchema,
  rectLayerSchema,
  shapeLayerSchema,
  lottieLayerSchema,
  z.discriminatedUnion("shape", [streamLayerSchema, formLayerSchema]),
]);

export type FillTexture = z.infer<typeof fillTextureSchema>;
export type GraphicsLayer = z.infer<typeof graphicsLayerSchema>;
