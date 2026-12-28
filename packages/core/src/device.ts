// A generic phone or app window with real thickness, built from ordinary layers of one graphics item:
// its side wall goes back in depth, and flat layers at depth 0 make the front, which hides the far wall.
import { z } from "zod";
import { cornerPoints, inset, roundedOutline, type Rect } from "./device-outline";
import { boxInFrame, inFrame, onScreen, type Frame, type Screen } from "./device-screen";
import {
  BEZEL_PROFILE,
  BUTTON_PROFILE,
  CAMERA_GLINTS,
  CAMERA_PROFILE,
  PHONE_SHAPE,
  RIM_PROFILE,
} from "./device-shape";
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
  texture?: { kind: "linearGradient"; colors: string[]; angleDeg: number; still: true };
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
// Body gradients are still, so flowPermille moves only the user's own.
const gradient = (color: string, angleDeg: number, ...steps: number[]): Fill => ({
  color,
  texture: {
    kind: "linearGradient",
    colors: steps.map((by) => lit(color, by)),
    angleDeg,
    still: true,
  },
});

// Thickness and lines, as shares of the body's height.
const PHONE_THICKNESS = 0.05;
const WINDOW = { thickness: 0.014, radius: 0.028, edge: 0.0022, aspect: 1.6 };
const WINDOW_COLOR = "#f4f5f7";
// The seams between wall pieces are closed by a stroke this wide, in the piece's own colour.
const SEAM = 0.8;
// A button is only a few times wider than that, so its own are thinner.
const NUB_SEAM = 0.3;
// The steps of the measured profiles that show at normal size: where each starts, and where it is read.
const RIM_STEPS = [
  [0, 0],
  [0.11, 0.11],
  [0.25, 0.32],
  [0.39, 0.54],
  [0.75, 0.82],
  [0.89, 1],
] as const;
const BEZEL_STEPS = [
  [0.05, 0.1],
  [0.4, 0.55],
  [0.9, 1],
] as const;
const BUTTON_STEPS = [
  [0, 0],
  [0.22, 0.42],
  [0.6, 0.75],
] as const;
// From the edge in, as shares of the radius.
const LENS_STEPS = [
  [1, 1],
  [0.94, 0.8],
  [0.6, 0.5],
  [0.45, 0.3],
] as const;
// The rim is lit from above, as the side wall is.
const RIM_LIGHT = [1.08, 1, 0.9];
// How much the rest of a button dims, so its highlight, about a pixel wide, still shows.
const NUB_DIM = 0.75;
// The eye of an item that never turns, in permille of the frame's height (panel.ts).
const EYE = 2_000;

// Light from the upper left: how bright a side facing (x, y) is.
const facing = (x: number, y: number) =>
  0.6 + 0.5 * Math.max(0, -0.45 * x - 0.9 * y) - 0.14 * Math.max(0, y);

// A profile's value at a place, blended between the points either side.
function level(profile: readonly (readonly [number, number])[], at: number): number {
  const i = Math.max(
    1,
    profile.findIndex(([place]) => place >= at),
  );
  const [[a, from], [b, to]] = [profile[i - 1]!, profile[i]!];
  return from + ((to - from) * (at - a)) / (b - a);
}

// A metal profile's value, dimmed unless it is the highlight.
const shade = (profile: Parameters<typeof level>[0], at: number, dim: number) => {
  const by = level(profile, at);
  return by > 1.2 ? by : by * dim;
};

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
    if (i % 2) side.texture = { kind: "linearGradient", colors, angleDeg: 90, still: true };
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
  // Light metal has little room above its own colour, so the rest dims for the highlight to show.
  const dim = 1 - 0.5 * Math.max(0, brightness(color) - 0.5);
  const nubs = buttons.flatMap(({ side, top, length, depth: out }) => {
    const way = side === "left" ? -1 : 1;
    // Set back in depth it looks smaller, so it stands out that much more to show as measured.
    const grow = 1 + near / EYE;
    const [foot, base, reach] = [(way * body.w) / 2, ((way * body.w) / 2) * grow, out * h * grow];
    // Its outline shrunk by a share of how far it stands out, its corners as round as that is deep.
    const outline = (by: number): Pair[] => {
      const r = reach * (1 - by);
      const y = body.y + top * h + reach * by;
      const box = { x: base - r, y, w: 2 * r, h: length * h - 2 * reach * by };
      const round = (side === "left" ? [3, 0] : [1, 2]).flatMap((i) => cornerPoints(box, r, i, 4));
      return [[foot, round[0]![1]], ...round, [foot, round.at(-1)![1]]];
    };
    const outer = solid(frame, outline(0), near, far, sheen(color, facing(way, 0) * 1.3));
    // A dark line sets it off from the wall it stands on.
    outer.stroke = lit(color, 0.42);
    outer.strokeWidthPermille = NUB_SEAM;
    const faces = BUTTON_STEPS.map(([start, at]) => {
      const by = shade(BUTTON_PROFILE, at, dim * NUB_DIM);
      const face = solid(frame, outline(start), near, near, lit(color, by));
      if (!start) face.stroke = outer.stroke;
      face.strokeWidthPermille = NUB_SEAM;
      return face;
    });
    return [outer, ...faces];
  });
  // A disc on the lens, sized and moved by shares of its radius.
  const lens = (share: number, fill: Fill, right = 0, down = 0) => {
    const r = (camera.diameter * h) / 2;
    const [x, y] = [right * r, body.y + camera.top * h + r + down * r];
    const box = { x: x - r * share, y: y - r * share, w: 2 * r * share, h: 2 * r * share };
    return rect(frame, box, r * share, fill);
  };
  const lensColor = (at: number) =>
    hex(
      [0, 1, 2].map((i) =>
        level(
          CAMERA_PROFILE.map(([p, c]) => [p, c[i]!]),
          at,
        ),
      ) as Rgb,
    );
  return {
    below: [
      shadowed(frame, body, radius, lit(color, 0.3)),
      ...wall(frame, body, radius, depth, color, 5),
      ring(frame, body, radius, Math.round(depth * 0.12), lit(color, 1.7), 1),
      ring(frame, body, radius, Math.round(depth * 0.94), lit(color, 1.3), 1),
      ...nubs,
      ...RIM_STEPS.map(([start, at]) => {
        const by = shade(RIM_PROFILE, at, dim);
        return front(start, 0, gradient(color, 90, ...RIM_LIGHT.map((light) => by * light)));
      }),
      ...BEZEL_STEPS.map(([start, at]) => {
        const grey = level(BEZEL_PROFILE, at);
        return front(1, start, { color: hex([grey, grey, grey]) });
      }),
      rect(frame, screen, screen.radius, {
        color: "#0a0b0d",
        texture: {
          kind: "linearGradient",
          colors: ["#1b1c20", "#0b0c0f", "#08090c"],
          angleDeg: 65,
          still: true,
        },
      }),
    ],
    screen,
    above: [
      ...LENS_STEPS.map(([share, at]) => lens(share, { color: lensColor(at) })),
      ...CAMERA_GLINTS.map(({ offset: [right, up], size, color: glint }) =>
        lens(size, { color: hex([...glint]) }, right, -up),
      ),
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
