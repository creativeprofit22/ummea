// Graphics-heavy export bench (RENDER-3): a 60 s 1920x1080 export of 95 graphics items in 20
// three-second scenes over a backdrop video, most keyframed (sliding titles, draw-on lines,
// orbiting dots, 3D-turning cubes and rings; every 4th scene an ember emitter at 200/s for 1.5 s,
// about 300 live particles; every 3rd scene a halftone plate and a smoky noise-filled title; every 5th lightning, a
// 120-shard glass break and gradient smoke, FX-5), with
// the style's motion blur on. --reference draws graphics on the
// plain path (every shown item redrawn, full-frame reads) for the baseline. Prints BENCH renderMs=.
// --textures renders the RENDER-8 texture and particle project instead (see below);
// .gg/bench/render-textures.json runs it on a copy of the code before the change and on this one.
// --panels tilted|flat|bent renders two seconds of cards turned in 3D, the same cards flat (SCENE-1), or turned
// and bent round a drum (BEND-1); .gg/bench/render-scene.json and render-bent.json race them. With --focus on|off the tilted cards stand at two depths under
// a camera, with or without its focus blur (SCENE-3); .gg/bench/render-focus.json races those; render-focus-bend.json races it, tilted and
// bent, against an older checkout (BEND-2). --glow
// renders a second of a sliding ring and a turning card, with and without their glow (GFX-25), and prints the
// difference as BENCH glowMs=. --form n renders n dots swirling from one word into another (FX-10);
// .gg/bench/render-form.json races the card against the CPU. With --soft the dots are soft streaks (FX-11);
// .gg/bench/render-soft.json races those against an older checkout's hard ones. Fixtures are built once, outside the timing.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  motionBlurFrom,
  settingsSchema,
  type OverlayItem,
  type Project,
} from "../packages/core/src/index";
import { chooseEncoder, toolsFor } from "../apps/desktop/src/bun/ffmpeg";
import { render } from "../apps/desktop/src/bun/render";
import { registerFonts } from "../apps/desktop/src/bun/render-fonts";
import { graphicsFrames } from "../apps/desktop/src/bun/render-graphics";
import { id, makeMusic, makeVideo, range, t, transform } from "./bench-fixtures";

const reference = process.argv.includes("--reference");
const ROOT = resolve(import.meta.dir, "..");
const toolsDir = join(ROOT, ".gg/tools");
const dir = join(ROOT, ".gg/tmp/render-graphics-bench");
const log = (line: string) => console.error(line);
const SECONDS = 60;
const FRAMES = SECONDS * 30;
const SCENES = 20;
const SCENE = FRAMES / SCENES;
const files = { video: join(dir, "video.mp4"), music: join(dir, "music.wav") };

async function fixtures(ffmpeg: string) {
  mkdirSync(dir, { recursive: true });
  await makeVideo(ffmpeg, files.video, "1920x1080", SECONDS, log);
  await makeMusic(ffmpeg, files.music, SECONDS, log);
}

const box = (x: number, y: number, w: number, h: number) => ({
  xPermille: x,
  yPermille: y,
  widthPermille: w,
  heightPermille: h,
});
type GraphicsItem = Extract<OverlayItem, { kind: "graphics" }>;
const COLOURS = ["#ff5a36", "#ffd400", "#36c5ff", "#9d7bff", "#3ddc84"];

// A wireframe cube (four faces cover all 12 edges) about (200, 250): x half 56 permille of width,
// y and z half 100 permille of height, so it is a true cube at 16:9.
const [cl, cr, ct, cb, cn, cf] = [144, 256, 150, 350, -100, 100];
const cubeFace = (points: [number, number, number][], stroke: string) => ({
  kind: "shape" as const,
  geometry: { type: "polygon" as const, points },
  stroke,
  strokeWidthPermille: 4,
  join: "round" as const,
});
const cubeLayers = (stroke: string) => [
  cubeFace(
    [
      [cl, ct, cn],
      [cr, ct, cn],
      [cr, cb, cn],
      [cl, cb, cn],
    ],
    stroke,
  ),
  cubeFace(
    [
      [cl, ct, cf],
      [cr, ct, cf],
      [cr, cb, cf],
      [cl, cb, cf],
    ],
    stroke,
  ),
  cubeFace(
    [
      [cl, ct, cn],
      [cl, ct, cf],
      [cl, cb, cf],
      [cl, cb, cn],
    ],
    stroke,
  ),
  cubeFace(
    [
      [cr, ct, cn],
      [cr, ct, cf],
      [cr, cb, cf],
      [cr, cb, cn],
    ],
    stroke,
  ),
];

// Per scene: a still plate, a title that slides and fades in then holds, a line that draws on,
// and on every other scene a dot orbiting the frame centre for the whole scene.
function scene(s: number): GraphicsItem[] {
  const at = s * SCENE;
  const colour = COLOURS[s % COLOURS.length]!;
  const n = 1000 + s * 10;
  const items: GraphicsItem[] = [
    {
      id: id(n),
      kind: "graphics",
      range: range(at, at + SCENE),
      transform,
      layers: [
        {
          kind: "rect",
          box: box(60, 560, 880, 300),
          color: "#101418cc",
          // Every 3rd scene: a halftone plate (FX-3).
          ...(s % 3 === 0
            ? {
                texture: {
                  kind: "halftone" as const,
                  scalePermille: 14,
                  angleDeg: 45,
                  colors: ["#ffffff30", "#101418cc"],
                },
              }
            : {}),
          shadow: { color: "#00000099", blurPermille: 20, offsetXPermille: 0, offsetYPermille: 8 },
        },
      ],
    },
    {
      id: id(n + 1),
      kind: "graphics",
      range: range(at, at + SCENE),
      transform,
      layers: [
        {
          kind: "text",
          box: box(100, 600, 800, 140),
          text: `Scene ${s + 1}: designed motion`,
          color: "#ffffff",
          fontSizePermille: 90,
          // Every 3rd scene: a smoky noise-filled title (FX-3).
          ...(s % 3 === 0
            ? {
                texture: {
                  kind: "noise" as const,
                  seed: s,
                  scalePermille: 4,
                  colors: ["#ffffff", "#ffd8a8", "#ffffff60"],
                },
              }
            : {}),
        },
      ],
      keyframes: [
        { property: "positionXPermille", frame: 0, value: -300, easing: "easeOut" },
        { property: "positionXPermille", frame: 15, value: 0 },
        { property: "opacityPermille", frame: 0, value: 0 },
        { property: "opacityPermille", frame: 12, value: 1_000 },
      ],
    },
    {
      id: id(n + 2),
      kind: "graphics",
      range: range(at, at + SCENE),
      transform,
      layers: [
        {
          kind: "shape",
          geometry: {
            type: "line",
            points: [
              [100, 780],
              [500, 780],
              [600, 720],
              [900, 720],
            ],
          },
          stroke: colour,
          strokeWidthPermille: 8,
          cap: "round",
        },
        // Odd scenes draw a second line after the first (GFX-6 stagger).
        ...(s % 2 === 1
          ? [
              {
                kind: "shape" as const,
                geometry: {
                  type: "line" as const,
                  points: [
                    [100, 820],
                    [900, 820],
                  ] as [number, number][],
                },
                stroke: colour,
                strokeWidthPermille: 8,
                cap: "round" as const,
              },
            ]
          : []),
      ],
      ...(s % 2 === 1 ? { drawStaggerPermille: 600 } : {}),
      keyframes: [
        { property: "drawPermille", frame: 5, value: 0, easing: "easeInOut" },
        { property: "drawPermille", frame: 30, value: 1_000 },
      ],
    },
  ];
  if (s % 2 === 0)
    items.push({
      id: id(n + 3),
      kind: "graphics",
      range: range(at, at + SCENE),
      transform,
      layers: [
        {
          kind: "shape",
          geometry: { type: "ellipse", centre: [800, 250], rx: 40, ry: 40 },
          // The same size square, so the bench covers the morph path.
          morphTo: {
            type: "polygon",
            points: [
              [778, 210],
              [822, 210],
              [822, 290],
              [778, 290],
            ],
          },
          stroke: "#ffffff",
          strokeWidthPermille: 4,
          fill: colour,
        },
      ],
      keyframes: [
        { property: "rotationMilliDegrees", frame: 0, value: 0, easing: "linear" },
        { property: "rotationMilliDegrees", frame: SCENE - 1, value: 360_000 },
        { property: "morphPermille", frame: 0, value: 0, easing: "easeInOut" },
        { property: "morphPermille", frame: SCENE - 1, value: 1_000 },
      ],
    });
  // Odd scenes (no orbiting dot) turn a wireframe cube about Y and tilt a ring about Y (GFX-8).
  if (s % 2 === 1)
    items.push(
      {
        id: id(n + 4),
        kind: "graphics",
        range: range(at, at + SCENE),
        transform,
        layers: cubeLayers("#ffffff"),
        keyframes: [
          { property: "rotationXMilliDegrees", frame: 0, value: -20_000 },
          { property: "rotationYMilliDegrees", frame: 0, value: 0, easing: "easeInOut" },
          { property: "rotationYMilliDegrees", frame: SCENE - 1, value: 90_000 },
        ],
      },
      {
        id: id(n + 5),
        kind: "graphics",
        range: range(at, at + SCENE),
        transform,
        layers: [
          {
            kind: "shape",
            geometry: { type: "ellipse", centre: [800, 250], rx: 120, ry: 120 },
            stroke: colour,
            strokeWidthPermille: 6,
          },
        ],
        keyframes: [
          { property: "rotationYMilliDegrees", frame: 0, value: 0, easing: "easeInOut" },
          { property: "rotationYMilliDegrees", frame: SCENE - 1, value: 70_000 },
        ],
      },
    );
  // Every 4th scene: embers streaming in from the left (FX-2), about 300 live particles.
  if (s % 4 === 0)
    items.push({
      id: id(n + 6),
      kind: "graphics",
      range: range(at, at + SCENE),
      transform,
      layers: [
        {
          kind: "particles",
          seed: s + 1,
          source: { type: "line", from: [-15, 400], to: [-15, 860] },
          ratePerSecond: 200,
          lifetimeMs: 1_500,
          speedPermille: 850,
          speedSpreadPermille: 550,
          directionDeg: -4,
          spreadDeg: 34,
          gravityPermille: -330,
          sizePermille: [6, 1.5],
          opacityPermille: [0, 1_000, 700, 0],
          colors: ["#ff7a1a", "#e8401c", "#ffb347", "#fff1c1"],
          shape: "streak",
        },
      ],
    });
  // Every 5th scene (FX-5): lightning bolts, a 120-shard glass break and rising smoke.
  if (s % 5 === 0)
    items.push({
      id: id(n + 7),
      kind: "graphics",
      range: range(at, at + SCENE),
      transform,
      layers: [
        {
          kind: "particles",
          seed: s + 2,
          source: {
            type: "area",
            box: { xPermille: 600, yPermille: 150, widthPermille: 250, heightPermille: 400 },
          },
          ratePerSecond: 120,
          lifetimeMs: 1_500,
          lifetimeSpreadPermille: 300,
          speedPermille: 250,
          speedSpreadPermille: 500,
          directionDeg: -90,
          spreadDeg: 120,
          gravityPermille: 900,
          sizePermille: [10, 6],
          opacityPermille: [1_000, 1_000, 0],
          colors: ["#cfe8ff66", "#8fb8e04d", "#ffffff40"],
          shape: "glass",
        },
        {
          kind: "particles",
          seed: s + 3,
          source: {
            type: "area",
            box: { xPermille: 150, yPermille: 820, widthPermille: 200, heightPermille: 40 },
          },
          ratePerSecond: 40,
          lifetimeMs: 2_500,
          lifetimeSpreadPermille: 250,
          speedPermille: 220,
          speedSpreadPermille: 400,
          directionDeg: -90,
          spreadDeg: 40,
          gravityPermille: -30,
          driftPermille: 25,
          sizePermille: [50, 280],
          opacityPermille: [0, 450, 250, 0],
          colors: ["#8a8a96", "#6e6e7a", "#b0b0ba"],
          shape: "smoke",
        },
        {
          kind: "particles",
          seed: s + 4,
          source: { type: "line", from: [350, 0], to: [650, 0] },
          ratePerSecond: 3,
          lifetimeMs: 300,
          speedPermille: 2_600,
          speedSpreadPermille: 200,
          directionDeg: 90,
          spreadDeg: 40,
          sizePermille: [5, 5],
          opacityPermille: [1_000, 1_000, 0],
          colors: ["#7fc8ff", "#b48cff"],
          shape: "lightning",
        },
      ],
    });
  return items;
}

const project: Project = {
  id: id(99),
  name: "Render graphics bench",
  assets: [
    { id: id(1), name: "video", path: files.video, media: "video" },
    { id: id(3), name: "music", path: files.music, media: "audio" },
  ],
  sequences: [
    {
      id: id(10),
      name: "Bench",
      rate: { numerator: 30, denominator: 1 },
      width: 1920,
      height: 1080,
      audioSampleRate: 48_000,
      tracks: [
        {
          id: id(20),
          kind: "video",
          items: [
            {
              id: id(30),
              kind: "video",
              range: range(0, FRAMES),
              source: { kind: "asset", assetId: id(1) },
              sourceIn: t(0),
              transform,
              gainMilliDecibels: 0,
            },
          ],
        },
        {
          id: id(21),
          kind: "audio",
          items: [
            {
              id: id(31),
              kind: "audio",
              range: range(0, FRAMES),
              source: { kind: "asset", assetId: id(3) },
              sourceIn: t(0),
              gainMilliDecibels: -6_000,
            },
          ],
        },
        {
          id: id(22),
          kind: "graphics",
          items: Array.from({ length: SCENES }, (_, s) => scene(s)).flat(),
        },
      ],
    },
  ],
  activeSequenceId: id(10),
};

// --textures (RENDER-8): a WEBTOON-like graphics-only project at --size (default 640x360), 10
// shots (15 s) or --shots n, each 45 frames or --shot-frames n.
// Per 1.5 s shot: 10 tilted, shadowed cards (halftone, stripes at varied angles, flat), a
// noise-textured ellipse, every item moved by a camera key (scale + position), and two particle
// layers (a 500/s streak burst, an 1800/s dust of dots).
const arg = (name: string) =>
  process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const TEX_SHOT = Number(arg("--shot-frames") ?? 45);
const texShots = Number(arg("--shots") ?? 10);
const [texW, texH] = (arg("--size") ?? "640x360").split("x").map(Number) as [number, number];
const camera = (s: number): GraphicsItem["keyframes"] => [
  { property: "scaleXPermille", frame: 0, value: 1_060, easing: "easeOut" },
  { property: "scaleXPermille", frame: TEX_SHOT - 1, value: 1_000 + (s % 3) * 40 },
  { property: "scaleYPermille", frame: 0, value: 1_060, easing: "easeOut" },
  { property: "scaleYPermille", frame: TEX_SHOT - 1, value: 1_000 + (s % 3) * 40 },
  { property: "positionXPermille", frame: 0, value: s % 2 ? -30 : 30 },
  { property: "positionXPermille", frame: TEX_SHOT - 1, value: s % 2 ? 20 : -20 },
  { property: "positionYPermille", frame: 0, value: -10 },
  { property: "positionYPermille", frame: TEX_SHOT - 1, value: 15 },
];
function textureShot(s: number): GraphicsItem[] {
  const at = s * TEX_SHOT;
  const n = 5000 + s * 20;
  const items: GraphicsItem[] = [
    {
      id: id(n),
      kind: "graphics",
      range: range(at, at + TEX_SHOT),
      transform,
      layers: [
        {
          kind: "shape",
          geometry: { type: "ellipse", centre: [500, 470], rx: 520, ry: 250 },
          stroke: "#7e528c",
          strokeWidthPermille: 2,
          fill: "#7e528c",
          texture: {
            kind: "noise",
            seed: 4 + s,
            scalePermille: 30,
            colors: ["#523290", "#7e528c", "#9a6aa8"],
          },
        },
      ],
      keyframes: camera(s),
    },
  ];
  for (let c = 0; c < 10; c++) {
    const kind = (s + c) % 3;
    const texture =
      kind === 0
        ? {
            kind: "halftone" as const,
            scalePermille: 10 + (c % 3) * 2,
            dotPermille: 450 + (c % 2) * 150,
            angleDeg: 45,
            colors: ["#1e4e4b", "#ccc5b2"],
          }
        : kind === 1
          ? {
              kind: "stripes" as const,
              scalePermille: 18,
              angleDeg: 30 + c * 15,
              colors: ["#7e528c", "#3c2470"],
            }
          : undefined;
    items.push({
      id: id(n + 1 + c),
      kind: "graphics",
      range: range(at, at + TEX_SHOT),
      transform,
      layers: [
        {
          kind: "rect",
          box: box(40 + (c % 5) * 190, 80 + Math.floor(c / 5) * 420, 170, 360),
          color: kind === 2 ? "#f078b0" : "#ccc5b2",
          rotationMilliDegrees: ((c * 7 + s * 3) % 13) * 1_000 - 6_000,
          ...(texture ? { texture } : {}),
          shadow: { color: "#00000060", blurPermille: 12, offsetXPermille: 4, offsetYPermille: 6 },
        },
      ],
      keyframes: camera(s),
    });
  }
  items.push(
    {
      id: id(n + 12),
      kind: "graphics",
      range: range(at, at + Math.min(12, TEX_SHOT)),
      transform,
      layers: [
        {
          kind: "particles",
          seed: s + 1,
          source: { type: "line", from: [0, 500], to: [1000, 500] },
          ratePerSecond: 500,
          lifetimeMs: 300,
          lifetimeSpreadPermille: 400,
          speedPermille: 1800,
          speedSpreadPermille: 600,
          directionDeg: 270,
          spreadDeg: 140,
          sizePermille: [24, 6],
          opacityPermille: [1_000, 700, 0],
          colors: ["#ffffff", "#9fdb39", "#2bc756"],
          shape: "streak",
        },
      ],
    },
    {
      id: id(n + 13),
      kind: "graphics",
      range: range(at, at + TEX_SHOT),
      transform,
      layers: [
        {
          kind: "particles",
          seed: s + 100,
          source: { type: "area", box: box(0, 0, 1000, 1000) },
          ratePerSecond: 1_800,
          lifetimeMs: 1_500,
          speedPermille: 40,
          speedSpreadPermille: 500,
          directionDeg: -90,
          spreadDeg: 360,
          sizePermille: [4, 2],
          opacityPermille: [0, 600, 0],
          colors: ["#ffffff", "#ffd8a8"],
          shape: "dot",
        },
      ],
    },
  );
  return items;
}

const textureProject: Project = {
  id: id(98),
  name: "Render textures bench",
  assets: [],
  sequences: [
    {
      id: id(11),
      name: "Textures",
      rate: { numerator: 30, denominator: 1 },
      width: texW,
      height: texH,
      audioSampleRate: 48_000,
      tracks: [
        {
          id: id(23),
          kind: "graphics",
          items: Array.from({ length: texShots }, (_, s) => textureShot(s)).flat(),
        },
      ],
    },
  ],
  activeSequenceId: id(11),
};
const textures = process.argv.includes("--textures");

// --shapes separate (GFX-18): a graphics-only 1920x1080 project of --shots n three-second shots, each
// 12 bars growing in turn with 12 labels, a 10x8 grid of dots fading in and a ring of 20 marks going
// round, every copy written out as its own item. .gg/bench/render-repeat.json runs it on a copy of the
// code before the change, against --shapes repeat on this one.
const shapes = arg("--shapes");
const BARS = [700, 550, 1_000, 620, 480, 830, 910, 400, 760, 590, 680, 870];
const barColour = (i: number) => (i === 2 ? "#ff5a36" : "#36c5ff");
const DOTS = ["#ffd400", "#9d7bff", "#3ddc84"];
const fadeIn = (from: number): NonNullable<GraphicsItem["keyframes"]> => [
  { property: "opacityPermille", frame: from, value: 0, easing: "easeOut" },
  { property: "opacityPermille", frame: from + 10, value: 1_000 },
];
const bar = (color: string): GraphicsItem["layers"] => [
  { kind: "rect", box: box(80, 200, 24, 300), color },
];
const label = (text: string): GraphicsItem["layers"] => [
  { kind: "text", box: box(67, 520, 50, 40), text, color: "#ffffff", fontSizePermille: 26 },
];
const dot = (fill: string): GraphicsItem["layers"] => [
  {
    kind: "shape",
    geometry: { type: "ellipse", centre: [560, 150], rx: 10, ry: 10 },
    stroke: fill,
    strokeWidthPermille: 1,
    fill,
  },
];
const mark = (color: string): GraphicsItem["layers"] => [
  { kind: "rect", box: box(495, 485, 10, 30), color, radiusPermille: 5 },
];
const ring: NonNullable<GraphicsItem["path"]> = {
  along: { type: "ellipse", centre: [760, 760], rx: 170, ry: 170 },
};
const lap: NonNullable<GraphicsItem["keyframes"]> = [
  { property: "pathPermille", frame: 0, value: 0, easing: "linear" },
  { property: "pathPermille", frame: 89, value: 500 },
];

function separateShot(s: number): GraphicsItem[] {
  let n = 9000 + s * 200;
  const item = (rest: Omit<GraphicsItem, "id" | "kind" | "range">): GraphicsItem => ({
    id: id(n++),
    kind: "graphics",
    range: range(s * 90, s * 90 + 90),
    ...rest,
  });
  return [
    ...BARS.map((size, i) =>
      item({
        transform: { ...transform, positionXPermille: i * 32, scaleYPermille: size },
        layers: bar(barColour(i)),
        keyframes: [
          { property: "scaleYPermille", frame: i * 3, value: size / 10, easing: "easeOut" },
          { property: "scaleYPermille", frame: i * 3 + 15, value: size },
        ],
      }),
    ),
    ...BARS.map((size, i) =>
      item({
        transform: { ...transform, positionXPermille: i * 32 },
        layers: label(String(size)),
        keyframes: fadeIn(i * 3),
      }),
    ),
    ...Array.from({ length: 80 }, (_, i) =>
      item({
        transform: {
          ...transform,
          positionXPermille: (i % 10) * 40,
          positionYPermille: Math.floor(i / 10) * 50,
        },
        layers: dot(DOTS[i % 3]!),
        keyframes: fadeIn(i),
      }),
    ),
    ...Array.from({ length: 20 }, (_, i) =>
      item({
        transform,
        layers: mark(DOTS[i % 3]!),
        path: { ...ring, face: true },
        keyframes: lap.map((k) => ({ ...k, value: k.value + i * 50 })),
      }),
    ),
  ];
}

// The same shot as four repeated items.
function repeatShot(s: number): GraphicsItem[] {
  let n = 9000 + s * 200;
  const item = (rest: Partial<GraphicsItem> & Pick<GraphicsItem, "layers">): GraphicsItem => ({
    id: id(n++),
    kind: "graphics",
    range: range(s * 90, s * 90 + 90),
    transform,
    ...rest,
  });
  const row = { count: BARS.length, step: [32, 0] as [number, number], delayFrames: 3 };
  return [
    item({
      layers: bar("each"),
      keyframes: [
        { property: "scaleYPermille", frame: 0, value: 100, easing: "easeOut" },
        { property: "scaleYPermille", frame: 15, value: 1_000 },
      ],
      repeat: {
        ...row,
        colors: BARS.map((_, i) => barColour(i)),
        sizes: BARS.map((v) => [1_000, v]),
      },
    }),
    item({
      layers: label("{each}"),
      keyframes: fadeIn(0),
      repeat: { ...row, texts: BARS.map(String) },
    }),
    item({
      layers: dot("each"),
      keyframes: fadeIn(0),
      repeat: { count: 80, step: [40, 50], columns: 10, delayFrames: 1, colors: DOTS },
    }),
    item({
      layers: mark("each"),
      path: { ...ring, face: true },
      keyframes: lap,
      repeat: { count: 20, colors: DOTS },
    }),
  ];
}

const shapesProject: Project = {
  id: id(97),
  name: "Render repeated shapes bench",
  assets: [],
  sequences: [
    {
      id: id(12),
      name: "Shapes",
      rate: { numerator: 30, denominator: 1 },
      width: 1920,
      height: 1080,
      audioSampleRate: 48_000,
      tracks: [
        {
          id: id(24),
          kind: "graphics",
          items: Array.from({ length: Number(arg("--shots") ?? 2) }, (_, s) =>
            shapes === "repeat" ? repeatShot(s) : separateShot(s),
          ).flat(),
        },
      ],
    },
  ],
  activeSequenceId: id(12),
};

// --panels tilted (SCENE-1): two seconds at 1920x1080 of two shadowed cards, each with text, a gradient
// picture and a drawn line, sliding and turning in 3D, one with a badge following it. --panels flat
// slides the same cards without the turn, --panels bent bends the turned ones (BEND-1). --focus on|off (SCENE-3): the tilted cards, or the bent
// ones with --panels bent (BEND-2), at two depths under a camera; on, its focus goes from the near one to the far one.
const focus = arg("--focus");
const panels = arg("--panels") ?? (focus && "tilted");
const CAMERA = {
  zPermille: 100,
  ...(focus === "on" && {
    blurPermille: 30,
    keyframes: [
      { property: "focusPermille" as const, frame: 0, value: -200, easing: "easeInOut" },
      { property: "focusPermille" as const, frame: 59, value: 800 },
    ],
  }),
};
function panelItems(): GraphicsItem[] {
  const card = (n: number, x: number, turn: number, depthPermille: number): GraphicsItem => ({
    ...(focus && { depthPermille }),
    ...(panels === "bent" && { bendPermille: 800 }),
    id: id(n),
    kind: "graphics",
    range: range(0, 60),
    transform,
    layers: [
      {
        kind: "rect",
        box: box(x, 200, 380, 600),
        color: "#ffffff",
        radiusPermille: 40,
        shadow: { color: "#00000066", blurPermille: 30, offsetXPermille: 0, offsetYPermille: 14 },
      },
      {
        kind: "text",
        box: box(x + 30, 240, 320, 80),
        text: "Hello, Lisa.",
        color: "#3b5bdb",
        fontSizePermille: 60,
      },
      {
        kind: "text",
        box: box(x + 30, 340, 320, 120),
        text: "The first email is the school newsletter for October.",
        color: "#222233",
        fontSizePermille: 24,
      },
      {
        kind: "rect",
        box: box(x + 30, 500, 320, 250),
        color: "#ff8a5b",
        radiusPermille: 24,
        texture: { kind: "linearGradient", colors: ["#ff8a5b", "#7b5cff"] },
      },
      {
        kind: "shape",
        geometry: {
          type: "line",
          points: [
            [x + 50, 700],
            [x + 150, 600],
            [x + 230, 640],
            [x + 330, 540],
          ],
        },
        stroke: "#ffffff",
        strokeWidthPermille: 6,
      },
    ],
    keyframes: [
      { property: "positionXPermille", frame: 0, value: -20, easing: "linear" },
      { property: "positionXPermille", frame: 59, value: 20 },
      ...(panels !== "flat"
        ? ([
            { property: "rotationXMilliDegrees", frame: 0, value: 8_000 },
            { property: "rotationYMilliDegrees", frame: 0, value: turn, easing: "easeInOut" },
            { property: "rotationYMilliDegrees", frame: 59, value: turn / 3 },
          ] as const)
        : []),
    ],
  });
  const badge: GraphicsItem = {
    id: id(8003),
    kind: "graphics",
    range: range(0, 60),
    transform,
    follow: { itemId: id(8001) },
    layers: [
      { kind: "rect", box: box(400, 170, 90, 60), color: "#e03150", radiusPermille: 30 },
      {
        kind: "text",
        box: box(400, 175, 90, 50),
        text: "New",
        color: "#ffffff",
        fontSizePermille: 30,
      },
    ],
  };
  return [card(8001, 80, 45_000, -200), card(8002, 540, -45_000, 800), badge];
}
const panelsProject: Project = {
  id: id(96),
  name: "Render tilted panels bench",
  assets: [],
  sequences: [
    {
      id: id(13),
      name: "Panels",
      rate: { numerator: 30, denominator: 1 },
      width: 1920,
      height: 1080,
      audioSampleRate: 48_000,
      ...(focus && { camera: CAMERA }),
      tracks: [{ id: id(25), kind: "graphics", items: panelItems() }],
    },
  ],
  activeSequenceId: id(13),
};

// --glow (GFX-25): speeds of ordinary motion, as what a glow costs depends on how far it moves in a frame.
const glowProject = (glows: boolean): Project => {
  const lit = glows ? { glow: { strengthPermille: 1_000, reachPermille: 130 } } : {};
  const words = (y: number, text: string, fontSizePermille: number) => ({
    kind: "text" as const,
    box: box(630, y, 240, 120),
    text,
    color: "#ffffff",
    fontSizePermille,
  });
  const over = (
    n: number,
    property: "positionXPermille" | "rotationYMilliDegrees",
    to: number,
    layers: GraphicsItem["layers"],
  ): GraphicsItem => ({
    id: id(n),
    kind: "graphics",
    range: range(0, 30),
    transform,
    layers,
    keyframes: [
      { property, frame: 0, value: -to, easing: "easeInOut" },
      { property, frame: 29, value: to },
    ],
  });
  const items = [
    over(8101, "rotationYMilliDegrees", 40_000, [
      {
        kind: "rect",
        box: box(600, 250, 300, 500),
        color: "#7b5cff",
        radiusPermille: 40,
        ...lit,
      },
      words(300, "Hello", 70),
      words(450, "It glows as it turns.", 34),
    ]),
    over(8102, "positionXPermille", 150, [
      {
        kind: "shape",
        geometry: { type: "ellipse", centre: [300, 500], rx: 180, ry: 180 },
        stroke: "#36c5ff",
        strokeWidthPermille: 14,
        ...lit,
      },
    ]),
  ];
  const [sequence] = panelsProject.sequences;
  return {
    ...panelsProject,
    name: "Render glow bench",
    sequences: [{ ...sequence!, tracks: [{ id: id(26), kind: "graphics", items }] }],
  };
};

// --form n (FX-10): 1.5 seconds at 1920x1080 of a word breaking up into n dots that swirl into another.
const swarm = arg("--form");
const formProject = (count: number): Project => {
  const word = (text: string, color: string) => ({
    kind: "text" as const,
    box: box(100, 350, 800, 300),
    text,
    color,
    fontSizePermille: 220,
    weight: 700,
    align: "centre" as const,
  });
  const to = {
    ...word("Velora", "#ff6a3d"),
    texture: { kind: "linearGradient" as const, colors: ["#ff6a3d", "#e0438f", "#5b5bf0"] },
  };
  const item: GraphicsItem = {
    id: id(8201),
    kind: "graphics",
    range: range(0, 45),
    transform,
    layers: [
      {
        kind: "particles",
        shape: "form",
        seed: 7,
        count,
        from: word("Brindle", "#ffffff"),
        to,
        ...(process.argv.includes("--soft") && { softnessPermille: 600 }),
      },
    ],
    keyframes: [
      { property: "formPermille", frame: 0, value: 0, easing: "linear" },
      { property: "formPermille", frame: 44, value: 1_000 },
    ],
  };
  const [sequence] = panelsProject.sequences;
  return {
    ...panelsProject,
    name: "Render form bench",
    sequences: [{ ...sequence!, tracks: [{ id: id(27), kind: "graphics", items: [item] }] }],
  };
};

// --hash prints a hash of every drawn frame instead of rendering, to check both scenes draw the same.
if (process.argv.includes("--hash")) {
  registerFonts(log);
  const [sequence] = shapesProject.sequences;
  const { frames } = graphicsFrames({
    items: sequence!.tracks[0]!.items as GraphicsItem[],
    endFrame: 90 * Number(arg("--shots") ?? 2),
    width: 1920,
    height: 1080,
    blur: motionBlurFrom(DEFAULT_STYLE_PRESET.motion),
    style: DEFAULT_STYLE_PRESET,
  });
  for await (const px of frames) console.log(Bun.hash(px).toString(16));
  process.exit(0);
}

const tools = await toolsFor(DEFAULT_BUILD, toolsDir);
await fixtures(tools.ffmpeg);
// The encoder probe runs once per launch; warm it so the bench times the render alone.
await chooseEncoder({ settings: settingsSchema.parse({}), toolsDir, log });
const timeOf = async (scenes: Project, name: string) => {
  const { ms } = await render(scenes, scenes.activeSequenceId!, {
    quality: "export",
    outPath: join(dir, `out${name}${reference ? "-reference" : ""}.mp4`),
    toolsDir,
    log,
    motionBlur: motionBlurFrom(DEFAULT_STYLE_PRESET.motion),
    style: DEFAULT_STYLE_PRESET,
    cacheDir: join(dir, "cache"),
    graphicsReference: reference,
  });
  return ms;
};
if (process.argv.includes("--glow")) {
  // Once first, so neither timing pays for opening the card.
  await timeOf(glowProject(true), "-glow");
  const without = await timeOf(glowProject(false), "-no-glow");
  const withGlow = await timeOf(glowProject(true), "-glow");
  log(`with glow ${withGlow} ms, without ${without} ms`);
  console.log(`BENCH glowMs=${withGlow - without}`);
  process.exit(0);
}
const [scenes, name] = swarm
  ? [formProject(Number(swarm)), `-form-${swarm}`]
  : panels
    ? [
        panelsProject,
        `${focus ? `-focus-${focus}` : ""}${focus && panels === "tilted" ? "" : `-panels-${panels}`}`,
      ]
    : shapes
      ? [shapesProject, `-shapes-${shapes}`]
      : textures
        ? [textureProject, `-textures-${texH}`]
        : [project, ""];
console.log(`BENCH renderMs=${await timeOf(scenes, name)}`);
