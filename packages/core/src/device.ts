// A generic phone or app window with real thickness, built from ordinary layers of one graphics item:
// its side wall goes back in depth, and flat layers at depth 0 make the front, which hides the far wall.
import { z } from "zod";
import { cornerPoints, inset, roundedOutline, type Rect } from "./device-outline";
import { boxInFrame, inFrame, onScreen, type Frame, type Screen } from "./device-screen";
import { PHONE_SHAPE } from "./device-shape";
import { graphicsLayerSchema } from "./graphics-layer";
import { int } from "./item-fields";
import type { GraphicsLayer } from "./timeline";
import type { TypeScale } from "./type-scale";

const DEVICE_KINDS = ["phone", "window"] as const;
const place = int.min(-1_000_000).max(1_000_000).optional();
const turn = int.min(-360_000_000).max(360_000_000).optional();

// Where one goes and what it shows; edit_timeline turns it into ordinary commands, so it is never saved.
export const deviceSchema = z
  .object({
    kind: z.enum(DEVICE_KINDS, "Use phone or window"),
    itemId: z.uuid("Give a new UUID to place one, or the id of the graphics item to redraw"),
    trackId: z.uuid().optional(),
    startFrame: int.min(0).optional(),
    endFrame: int.min(1).optional(),
    assetId: z.uuid().optional(),
    layers: z.array(graphicsLayerSchema).max(200).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, "Use #rrggbb")
      .optional(),
    heightPermille: z.number().min(50).max(2_000).optional(),
    aspect: z.number().min(0.2).max(5).optional(),
    xPermille: place,
    yPermille: place,
    rotationXMilliDegrees: turn,
    rotationYMilliDegrees: turn,
    depthPermille: place,
  })
  .strict()
  .refine((d) => d.assetId === undefined || d.layers === undefined, {
    path: ["layers"],
    message: "Give assetId or layers, not both",
  })
  .refine((d) => d.kind === "window" || d.aspect === undefined, {
    path: ["aspect"],
    message: "A phone has its own; drop it, or use kind window",
  });
export type Device = z.infer<typeof deviceSchema>;

type Look = Pick<Device, "kind" | "assetId" | "layers" | "color" | "heightPermille" | "aspect">;
type Pair = [number, number];
type Rgb = [number, number, number];
type Fill = {
  color: string;
  texture?: { kind: "linearGradient"; colors: string[]; angleDeg: number };
};

const rgb = (color: string) =>
  [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16)) as Rgb;
const hex = (c: Rgb) =>
  `#${c
    .map((n) =>
      Math.round(Math.min(255, Math.max(0, n)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
// 1 leaves the colour, below darkens it, above lifts it towards white, so black metal still catches light.
const lit = (color: string, by: number) =>
  hex(rgb(color).map((n) => (by <= 1 ? n * by : n + (255 - n) * (by - 1) * 0.6)) as Rgb);
// Metal and plastic sides: as lit, with a little sheen that keeps dark ones off a dark ground.
const sheen = (color: string, by: number) =>
  hex(rgb(lit(color, by)).map((n) => n + 40 * Math.max(0, by - 0.3)) as Rgb);
const brightness = (color: string) => {
  const [r, g, b] = rgb(color);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};
const gradient = (color: string, angleDeg: number, ...steps: number[]): Fill => ({
  color,
  texture: { kind: "linearGradient", colors: steps.map((by) => lit(color, by)), angleDeg },
});

// Thickness and lines, as shares of the body's height.
const PHONE_THICKNESS = 0.05;
const WINDOW = { thickness: 0.014, radius: 0.028, edge: 0.0022, aspect: 1.6 };
const WINDOW_COLOR = "#f4f5f7";
// The seams between wall pieces are closed by a stroke this wide, in the piece's own colour.
const SEAM = 0.8;
// The eye of an item that never turns, in permille of the frame's height (panel.ts).
const EYE = 2_000;

// Light from the upper left: how bright a side facing (x, y) is.
const facing = (x: number, y: number) =>
  0.6 + 0.5 * Math.max(0, -0.45 * x - 0.9 * y) - 0.14 * Math.max(0, y);

function deviceParts(look: Look, frame: Frame): Parts {
  const wide = (1000 * frame.width) / frame.height;
  const aspect = look.kind === "phone" ? 1 / PHONE_SHAPE.aspect : (look.aspect ?? WINDOW.aspect);
  const room = look.kind === "phone" ? 820 : 700;
  const h = look.heightPermille ?? Math.min(room, (0.86 * wide) / aspect);
  const w = h * aspect;
  // Shape points reach half a frame past its edges.
  if (w > 1.9 * wide)
    throw new Error(
      `device.heightPermille: ${Math.round(h)} makes it ${(w / wide).toFixed(1)} frames wide; use ${Math.floor((1.9 * wide) / aspect)} or less.`,
    );
  const body: Rect = { x: -w / 2, y: -h / 2, w, h };
  return look.kind === "phone" ? phone(body, look, frame) : appWindow(body, look, frame);
}

export const deviceScreen = (look: Look, frame: Frame): Screen => deviceParts(look, frame).screen;

export function deviceLayers(look: Look, frame: Frame, type: TypeScale): GraphicsLayer[] {
  const parts = deviceParts(look, frame);
  const content = (): GraphicsLayer[] => {
    if (look.assetId)
      return [
        rect(frame, parts.screen, parts.screen.radius, {
          color: "#000000",
          texture: { kind: "image", assetId: look.assetId, fit: "cover" },
        }),
      ];
    return onScreen(look.layers ?? [], parts.screen, frame, type);
  };
  return [...parts.below, ...content(), ...parts.above];
}

const rect = (
  frame: Frame,
  box: Rect,
  radius: number,
  fill: Fill | { color: string; texture: { kind: "image"; assetId: string; fit: "cover" } },
): GraphicsLayer => ({
  kind: "rect",
  box: boxInFrame(frame, box),
  radiusPermille: Math.round(Math.max(0, radius) * 1000) / 1000,
  ...fill,
});

// A strip from one depth to another behind the points given, or the outline they make at one depth.
function solid(
  frame: Frame,
  front: readonly Pair[],
  from: number,
  to: number,
  color: string,
): Extract<GraphicsLayer, { kind: "shape" }> {
  const at = (z: number) =>
    front.map(([x, y]) => [...inFrame(frame, x, y), z] as [number, number, number]);
  return {
    kind: "shape",
    geometry: {
      type: "polygon",
      points: from === to ? at(from) : [...at(from), ...at(to).reverse()],
    },
    stroke: color,
    strokeWidthPermille: SEAM,
    join: "round",
    fill: color,
  };
}

// The side wall round a body, from depth 0 back to `depth`, each piece as bright as the way it faces.
function wall(
  frame: Frame,
  body: Rect,
  radius: number,
  depth: number,
  color: string,
  cornerPieces: number,
): GraphicsLayer[] {
  const box = inset(body, SEAM / 2);
  const r = Math.max(0, radius - SEAM / 2);
  // Degrees clockwise from facing left.
  const shade = (turned: number) => {
    const a = (turned / 180) * Math.PI;
    return sheen(color, facing(-Math.cos(a), -Math.sin(a)));
  };
  const corners = [0, 1, 2, 3].flatMap((i) =>
    Array.from({ length: cornerPieces }, (_, k) => {
      const [from, to] = [k / cornerPieces, (k + 1) / cornerPieces];
      const points = cornerPoints(box, r, i, 2, from, to);
      return solid(frame, points, 0, depth, shade(90 * (i + (from + to) / 2)));
    }),
  );
  const sides = [0, 1, 2, 3].map((i) => {
    const ends = [cornerPoints(box, r, i, 1)[1]!, cornerPoints(box, r, i + 1, 1)[0]!];
    const side = solid(frame, ends, 0, depth, shade(90 * (i + 1)));
    // The long sides pass from the shade of the corner above to that of the corner below.
    const colors = (i === 1 ? [78, 90, 102] : [102, 90, 78]).map((a) => shade(90 * i + a));
    if (i % 2) side.texture = { kind: "linearGradient", colors, angleDeg: 90 };
    return side;
  });
  // Corners last, so they cover the ends of the sides' strokes, which can't take the gradient.
  return [...sides, ...corners];
}

// A line round the wall at one depth.
const ring = (
  frame: Frame,
  body: Rect,
  radius: number,
  z: number,
  stroke: string,
  wide: number,
) => ({
  kind: "shape" as const,
  geometry: {
    type: "polygon" as const,
    points: roundedOutline(inset(body, wide / 2), Math.max(0, radius - wide / 2), 6).map(
      ([x, y]) => [...inFrame(frame, x, y), z] as [number, number, number],
    ),
  },
  stroke,
  strokeWidthPermille: wide,
  join: "round" as const,
});

// Only there to cast the soft shadow, so it stays clear of the front's own edge.
const shadowed = (frame: Frame, body: Rect, radius: number, color: string): GraphicsLayer => ({
  kind: "rect",
  box: boxInFrame(frame, inset(body, 1.5)),
  radiusPermille: Math.round(Math.max(0, radius - 1.5) * 1000) / 1000,
  color,
  shadow: {
    color: "#00000059",
    blurPermille: Math.min(200, body.h * 0.07),
    offsetXPermille: 0,
    offsetYPermille: Math.round(body.h * 0.03),
  },
});

type Parts = { below: GraphicsLayer[]; screen: Screen; above: GraphicsLayer[] };

function phone(body: Rect, look: Look, frame: Frame): Parts {
  const { cornerRadius, rim, bezel, screen: s, camera, buttons } = PHONE_SHAPE;
  const color = look.color ?? PHONE_SHAPE.color;
  const { h } = body;
  const radius = cornerRadius * h;
  const depth = Math.round(PHONE_THICKNESS * h);
  // The body shrunk by a share of the rim, then of the bezel, each as wide as its own side is.
  const front = (ofRim: number, ofBezel: number, fill: Fill) => {
    const by = (side: keyof typeof rim) => (ofRim * rim[side] + ofBezel * bezel[side]) * h;
    const box = {
      x: body.x + by("left"),
      y: body.y + by("top"),
      w: body.w - by("left") - by("right"),
      h: h - by("top") - by("bottom"),
    };
    return rect(frame, box, radius - (by("left") + by("right")) / 2, fill);
  };
  const screen: Screen = {
    x: body.x + s.x * h,
    y: body.y + s.y * h,
    w: s.width * h,
    h: s.height * h,
    radius:
      Math.round(
        radius * 1000 - ((rim.left + rim.right + bezel.left + bezel.right) / 2) * h * 1000,
      ) / 1000,
  };
  const [near, far] = [Math.round(depth * 0.3), Math.round(depth * 0.7)];
  const nubs = buttons.flatMap(({ side, top, length, depth: out }) => {
    const way = side === "left" ? -1 : 1;
    // Set back in depth it looks smaller, so it stands out that much more to show as measured.
    const edge = way * (body.w / 2);
    const tip = way * (body.w / 2 + out * h) * (1 + near / EYE);
    const y = body.y + top * h;
    const end = y + length * h;
    const outer = solid(
      frame,
      [
        [tip, y],
        [tip, end],
      ],
      near,
      far,
      sheen(color, facing(way, 0) * 1.3),
    );
    // A dark line sets it off from the wall it stands on.
    outer.stroke = lit(color, 0.42);
    const face = solid(
      frame,
      [
        [edge, y],
        [tip, y],
        [tip, end],
        [edge, end],
      ],
      near,
      near,
      lit(color, 0.86),
    );
    return [outer, face];
  });
  const lens = (share: number, fill: Fill) => {
    const d = camera.diameter * h * share;
    const y = body.y + (camera.top + camera.diameter / 2) * h - d / 2;
    return rect(frame, { x: -d / 2, y, w: d, h: d }, d / 2, fill);
  };
  return {
    below: [
      shadowed(frame, body, radius, lit(color, 0.3)),
      ...wall(frame, body, radius, depth, color, 5),
      ring(frame, body, radius, Math.round(depth * 0.12), lit(color, 1.7), 1),
      ring(frame, body, radius, Math.round(depth * 0.94), lit(color, 1.3), 1),
      ...nubs,
      front(0, 0, gradient(color, 90, 0.72, 0.6, 0.5)),
      front(0.16, 0, gradient(color, 70, 1.75, 1.3, 1.15, 1.5)),
      front(0.4, 0, gradient(color, 90, 0.96, 0.8, 0.78, 0.9)),
      front(0.8, 0, { color: lit(color, 0.22) }),
      front(1, 0, { color: "#0c0c0e" }),
      front(1, 0.9, { color: "#020203" }),
      rect(frame, screen, screen.radius, {
        color: "#0a0b0d",
        texture: {
          kind: "linearGradient",
          colors: ["#1b1c20", "#0b0c0f", "#08090c"],
          angleDeg: 65,
        },
      }),
    ],
    screen,
    above: [
      lens(1, { color: "#060607" }),
      lens(0.62, { color: "#15171b" }),
      lens(0.44, { color: "#0a141d" }),
    ],
  };
}

function appWindow(body: Rect, look: Look, frame: Frame): Parts {
  const color = look.color ?? WINDOW_COLOR;
  const light = brightness(color) > 0.5;
  const { h } = body;
  const radius = WINDOW.radius * Math.min(h, body.w);
  const edge = Math.max(1, WINDOW.edge * h);
  const depth = Math.max(4, Math.round(WINDOW.thickness * h));
  const side = lit(color, light ? 0.92 : 1.12);
  const screen: Screen = {
    ...inset(body, edge),
    radius: Math.round(Math.max(0, radius - edge) * 1000) / 1000,
  };
  return {
    below: [
      shadowed(frame, body, radius, lit(color, 0.5)),
      ...wall(frame, body, radius, depth, side, 2),
      rect(
        frame,
        body,
        radius,
        light ? gradient(color, 90, 0.87, 0.78) : gradient(color, 90, 1.5, 1.22),
      ),
      rect(frame, screen, screen.radius, { color }),
    ],
    screen,
    above: [],
  };
}
