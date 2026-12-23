// One fixture scene (heading, sub line, strokes, cards, an opening motion pattern) built from every
// look's groups, written as stills and a contact sheet per aspect to .gg/runs/style-2/.
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  applyCommands,
  DEFAULT_STYLE_PRESET,
  lookPreset,
  motionPatternCommands,
  NO_MOTION_BLUR,
  type Command,
  type Project,
  type ReadonlyStylePreset,
} from "../packages/core/src/index";
import { LOOK_NAMES } from "../packages/core/src/timeline";
import type { GraphicsItem, GraphicsLayer } from "../packages/core/src/timeline-items";
import { registerFonts } from "../apps/desktop/src/bun/render-fonts";
import { graphicsFrames } from "../apps/desktop/src/bun/render-graphics";

const out = join(resolve(import.meta.dir, ".."), ".gg/runs/style-2");
const log = (line: string) => console.log(line);
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const LENGTH = 120;
const box = (
  xPermille: number,
  yPermille: number,
  widthPermille: number,
  heightPermille: number,
) => ({
  xPermille: Math.round(xPermille),
  yPermille: Math.round(yPermille),
  widthPermille: Math.round(widthPermille),
  heightPermille: Math.round(heightPermille),
});

// The scene's layers, one group per item, taking every value from the style.
function scene(style: ReadonlyStylePreset, width: number, height: number): GraphicsLayer[][] {
  const { shape, texture, density, layout } = style;
  const tall = height > width;
  const align = layout.align;
  const fill: GraphicsLayer = {
    kind: "rect",
    box: box(0, 0, 1_000, 1_000),
    color: "bg",
    ...(texture.kind !== "none" &&
      ({
        texture:
          texture.kind === "halftone"
            ? {
                kind: "halftone",
                scalePermille: texture.scalePermille,
                colors: [...texture.colors],
                ...(texture.dotPermille !== undefined && { dotPermille: texture.dotPermille }),
              }
            : {
                kind: texture.kind,
                scalePermille: texture.scalePermille,
                angleDeg: texture.angleDeg,
                colors: [...texture.colors],
                ...(texture.kind === "noise" && { seed: 7 }),
              },
      } as object)),
  };
  const stroke = (y: number, x0: number, x1: number, colour: string): GraphicsLayer => ({
    kind: "shape",
    geometry: {
      type: "line",
      points: [
        [x0, y],
        [x1, y],
      ],
    },
    stroke: colour,
    strokeWidthPermille: shape.strokeWidthPermille,
    ...(shape.dashPermille && { dashPermille: [...shape.dashPermille] as [number, number] }),
  });
  const textWidth = Math.round(layout.maxTextWidth * 1000);
  const left = align === "centre" ? (1_000 - textWidth) / 2 : 70;
  const heading: GraphicsLayer = {
    kind: "text",
    box: box(left, 80, Math.min(textWidth, 1_000 - left - 40), tall ? 190 : 250),
    text: tall ? "Made to\nbe seen" : "Made to be seen",
    color: "ink",
    role: "display",
    step: 4,
    align,
  };
  const sub: GraphicsLayer = {
    kind: "text",
    box: box(left, tall ? 285 : 350, Math.min(textWidth, 1_000 - left - 40), 60),
    text: "One scene, built from the look's own parts",
    color: "sub",
    role: "text",
    step: 1,
    align,
  };
  const rule = stroke(
    tall ? 370 : 440,
    align === "centre" ? 420 : 70,
    align === "centre" ? 580 : 370,
    "accent",
  );
  const groups: GraphicsLayer[][] = [[fill], [heading], [sub, rule]];

  const cards = Math.max(1, Math.min(6, density.elementsPerShot - 1));
  const columns = tall ? Math.min(2, cards) : cards;
  const rows = Math.ceil(cards / columns);
  const area = tall ? { y: 420, h: 480 } : { y: 520, h: 370 };
  const gapX = 30;
  const gapY = 25;
  const cardW = Math.min(tall ? 420 : 340, (860 - gapX * (columns - 1)) / columns);
  const cardH = Math.min(tall ? 230 : 340, (area.h - gapY * (rows - 1)) / rows);
  const used = cardW * columns + gapX * (columns - 1);
  const x0 = align === "centre" ? (1_000 - used) / 2 : 70;
  for (let i = 0; i < cards; i++) {
    const x = x0 + (i % columns) * (cardW + gapX);
    const y = area.y + Math.floor(i / columns) * (cardH + gapY);
    const tilt = shape.tiltMilliDegrees * (i % 2 === 0 ? -1 : 1);
    const inner = box(x + cardW * 0.08, y + cardH * 0.1, cardW * 0.84, cardH * 0.4);
    groups.push([
      {
        kind: "rect",
        box: box(x, y, cardW, cardH),
        color: "surface",
        ...(shape.cornerRadiusPermille > 0 && { radiusPermille: shape.cornerRadiusPermille }),
        ...(tilt !== 0 && { rotationMilliDegrees: tilt }),
        ...(shape.shadow && { shadow: { ...shape.shadow } }),
      },
      {
        kind: "text",
        box: inner,
        text: String(i + 1).padStart(2, "0"),
        color: i % 2 === 0 ? "accent" : "accent2",
        role: "accent",
        step: 2,
        align: "left",
        ...(tilt !== 0 && { rotationMilliDegrees: tilt }),
      },
      {
        ...stroke(
          Math.round(y + cardH * 0.72),
          Math.round(x + cardW * 0.08),
          Math.round(x + cardW * 0.92),
          "ink",
        ),
        ...(tilt !== 0 && { rotationMilliDegrees: tilt }),
      } as GraphicsLayer,
    ]);
  }
  return groups;
}

// One item per group on its own track, opened with the look's pattern one after the other.
function project(style: ReadonlyStylePreset, width: number, height: number): Project {
  const groups = scene(style, width, height);
  const items = groups.map((layers, i): GraphicsItem => ({
    id: id(100 + i),
    kind: "graphics",
    range: { in: t(0), out: t(LENGTH) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1000,
      scaleYPermille: 1000,
      rotationMilliDegrees: 0,
      opacityPermille: 1000,
    },
    layers,
  }));
  const empty: Project = {
    id: id(1),
    name: "look stills",
    assets: [],
    sequences: [
      {
        id: id(2),
        name: "s",
        rate: { numerator: 30, denominator: 1 },
        width,
        height,
        audioSampleRate: 48_000,
        tracks: [],
      },
    ],
    activeSequenceId: id(2),
  };
  const built = applyCommands(
    empty,
    items.flatMap((item, i): Command[] => [
      {
        type: "addTrack",
        sequenceId: id(2),
        index: i,
        track: { id: id(200 + i), kind: "graphics", items: [] },
      },
      { type: "addItem", sequenceId: id(2), trackId: id(200 + i), index: 0, item },
    ]),
  ).project;
  // drawBuild only draws strokes, so it can't open a scene of text and cards.
  const open = style.motionFeel.open === "drawBuild" ? "build" : (style.motionFeel.open ?? "build");
  const moving = items.slice(1).map((i) => i.id);
  return applyCommands(built, motionPatternCommands(built.sequences[0]!, moving, open, {}, style))
    .project;
}

async function still(p: Project, style: ReadonlyStylePreset, frame: number, path: string) {
  const { width, height, tracks } = p.sequences[0]!;
  const items = tracks.flatMap((track) => track.items) as GraphicsItem[];
  const source = graphicsFrames({
    items,
    startFrame: frame,
    endFrame: frame + 1,
    width,
    height,
    style,
    blur: NO_MOTION_BLUR,
    fps: 30,
  });
  const { value } = await source.frames.next();
  if (!value) throw new Error(`no frame for ${path}`);
  const raw = `${path}.rgba`;
  await Bun.write(raw, value);
  magick(["-size", `${width}x${height}`, "-depth", "8", `rgba:${raw}`, path]);
  rmSync(raw);
}

function magick(args: string[]) {
  const run = Bun.spawnSync(["magick", ...args]);
  if (run.exitCode !== 0) throw new Error(`magick failed: ${run.stderr.toString()}`);
}

mkdirSync(out, { recursive: true });
registerFonts(log);
for (const [aspect, width, height] of [
  ["16x9", 1920, 1080],
  ["9x16", 1080, 1920],
] as const) {
  const paths: string[] = [];
  for (const name of ["default", ...LOOK_NAMES]) {
    const style = name === "default" ? DEFAULT_STYLE_PRESET : lookPreset(name);
    const path = join(out, `${name}-${aspect}.png`);
    await still(project(style, width, height), style, LENGTH - 1, path);
    paths.push(path);
  }
  const sheet = join(out, `sheet-${aspect}.png`);
  const cell = aspect === "16x9" ? "640x360" : "360x640";
  magick([
    "montage",
    "-label",
    "%t",
    "-pointsize",
    "20",
    ...paths,
    "-tile",
    aspect === "16x9" ? "3x" : "5x",
    "-geometry",
    `${cell}+10+10`,
    sheet,
  ]);
  log(sheet);
}
