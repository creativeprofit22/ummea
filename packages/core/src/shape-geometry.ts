import { z } from "zod";
import { int } from "./item-fields";

// Later forms one shape layer may list; each takes 1000 of morphPermille.
export const MORPH_FORMS_MAX = 20;

// Points are permille of frame width/height; lengths (radius, rx, ry) are permille of frame height.
// One shared range, so the tool schema sends it once.
const coordinate = z.number().min(-500).max(1_500);
export const pointSchema = z.tuple([coordinate, coordinate]);
// near: 0 = far, 1000 = near.
export const nearPointSchema = z.tuple([coordinate, coordinate, int.min(0).max(1_000)]);
const lengthSchema = z.number().positive().max(2_000);
// abort: too few points is the whole problem, so later checks add nothing.
const LINE_POINTS = { error: "A line needs at least 2 points", abort: true };
const POLYGON_POINTS = { error: "A polygon needs at least 3 points", abort: true };
const lineGeometry = z
  .object({ type: z.literal("line"), points: z.array(pointSchema).min(2, LINE_POINTS).max(1_000) })
  .strict();
const polygonGeometry = z
  .object({
    type: z.literal("polygon"),
    points: z.array(pointSchema).min(3, POLYGON_POINTS).max(1_000),
  })
  .strict();
// Shape layers may give points a depth z (permille of frame height, + = away) for 3D turns.
const point3Schema = z.tuple([coordinate, coordinate, int.min(-1_500).max(1_500)]);
const shapePointSchema = z.union([pointSchema, point3Schema]);
const line3Geometry = z
  .object({
    type: z.literal("line"),
    points: z.array(shapePointSchema).min(2, LINE_POINTS).max(1_000),
  })
  .strict();
const polygon3Geometry = z
  .object({
    type: z.literal("polygon"),
    points: z.array(shapePointSchema).min(3, POLYGON_POINTS).max(1_000),
    // Corner radius, permille of frame height, as a rect's.
    radiusPermille: z.number().min(0).max(2_000).optional(),
  })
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
  .strict()
  .describe("rx, ry: permille of frame height; equal = circle");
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
function pathLengthProblem(g: z.infer<typeof shapeGeometrySchema>): string | undefined {
  if (g.type === "arc" && g.startDeg === g.endDeg)
    return "The path has no length: startDeg and endDeg must differ";
  if ("points" in g && g.points.every(([x, y]) => x === g.points[0]![0] && y === g.points[0]![1]))
    return "The path has no length: give at least two different points";
  return undefined;
}
// A geometry that something can travel along.
export const pathGeometrySchema = shapeGeometrySchema.superRefine((g, ctx) => {
  const message = pathLengthProblem(g);
  if (message) ctx.addIssue({ code: "custom", message });
});
// Shapes a shape layer can morph into: any geometry but an arc.
const morphGeometrySchema = z.discriminatedUnion(
  "type",
  [lineGeometry, polygonGeometry, regularPolygonGeometry, ellipseGeometry],
  {
    error: ({ input }) =>
      (input as { type?: unknown } | undefined)?.type === "arc"
        ? "a shape can't morph into an arc; use a line, polygon or ellipse"
        : undefined,
  },
);
type MorphGeometry = z.infer<typeof morphGeometrySchema>;

const formCount = ({ input }: { input?: unknown }) =>
  `morphTo takes 1 to ${MORPH_FORMS_MAX} forms, got ${(input as unknown[]).length}`;
export const morphToSchema = z
  .union(
    [
      morphGeometrySchema,
      z
        .array(morphGeometrySchema)
        .min(1, { error: formCount })
        .max(MORPH_FORMS_MAX, { error: formCount }),
    ],
    {
      // A union alone says only "Invalid input": report what is wrong with the kind that was given.
      error: (issue) => {
        if (issue.code !== "invalid_union") return undefined;
        const first = issue.errors[Array.isArray(issue.input) ? 1 : 0]?.[0];
        if (!first) return undefined;
        const [form, ...rest] = first.path;
        const inList = typeof form === "number";
        const path = (inList ? rest : first.path).join(".");
        // A wrong type's message already lists the types it can be.
        const field = path === "type" ? "" : path;
        return `${inList ? `form ${form + 1} in morphTo: ` : ""}${field && `${field}: `}${first.message}`;
      },
    },
  )
  .describe("one shape or a list in order; 1000 morphPermille per form");

// The forms a layer turns into after its geometry, in order.
export const morphForms = (l: {
  morphTo?: MorphGeometry | MorphGeometry[] | undefined;
}): readonly MorphGeometry[] => (l.morphTo ? [l.morphTo].flat() : []);
// Closed shapes only: a mask needs an inside.
export const maskGeometrySchema = z.discriminatedUnion("type", [
  polygonGeometry,
  regularPolygonGeometry,
  ellipseGeometry,
]);

export const hasDepth = (g: z.infer<typeof shapeGeometrySchema>) =>
  (g.type === "line" || g.type === "polygon") && g.points.some((p) => p.length === 3);

export const roundsCorners = (g: z.infer<typeof shapeGeometrySchema>) =>
  g.type === "polygon" && !!g.radiusPermille;

export function morphMatchProblem(l: {
  geometry: z.infer<typeof shapeGeometrySchema>;
  morphTo?: MorphGeometry | MorphGeometry[] | undefined;
  morphMatch?: "points" | undefined;
}): string | undefined {
  if (l.morphMatch === undefined) return undefined;
  if (!l.morphTo) return "morphMatch needs morphTo";
  if (roundsCorners(l.geometry))
    return 'morphMatch "points" can\'t match rounded corners; drop morphMatch or radiusPermille';
  const listed = Array.isArray(l.morphTo);
  let from = l.geometry;
  for (const [i, to] of morphForms(l).entries()) {
    const step = `step ${i + 1} goes from`;
    if (!("points" in from && "points" in to) || from.type !== to.type) {
      const kinds = `${from.type} to ${to.type}`;
      return `morphMatch "points" needs line to line or polygon to polygon${listed ? `: ${step} ${kinds}` : `, not ${kinds}`}`;
    }
    const [a, b] = [from.points.length, to.points.length];
    if (a !== b)
      return `morphMatch "points" needs equal point counts: ${listed ? `${step} ${a} points to ${b}` : `geometry has ${a}, morphTo has ${b}`}`;
    from = to;
  }
  return undefined;
}

export type MaskGeometry = z.infer<typeof maskGeometrySchema>;
