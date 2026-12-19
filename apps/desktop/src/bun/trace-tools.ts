// The trace_shape tool (LOOK-19): one asset frame, a colour field in a region, traced outlines as
// polygon points, re-rendered with drawShape and scored against the source mask. Advice only.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { defineTool, type AgentTool } from "@ummea/agent";
import {
  DEFAULT_BUILD,
  captionColour,
  drawShape,
  maskScore,
  toPermillePoints,
  traceField,
  type Point,
  type Project,
  type ReadonlyStylePreset,
  type ShapeLayer,
} from "@ummea/core";
import { z } from "zod";
import { guarded } from "./agent-tools";
import { videoInput, type Region, type Runner } from "./analyse";
import { runFfmpeg, toolsFor, type Log } from "./ffmpeg";
import { clampRegion } from "./frame-tools";
import type { analyseMedia } from "./media-cache";
import { kmeansLab, rgbToLab, samplePixels, type Lab } from "./reference-colour";
import { pickAsset, round2, uuid, type VideoToolsContext } from "./video-shared";

const MAX_SHAPES = 4;
const MIN_AREA_PX = 16;
// Shapes narrower than this lose IoU to permille rounding (docs/research/reference-motion.md (c)).
const SMALL_PX = 40;
const DEFAULT_TOLERANCE = 30;

type Palette = ReadonlyStylePreset["colour"]["palette"];
export type TraceResult = {
  shapes: { geometry: { type: "polygon"; points: Point[] }; points: number }[];
  iou: number;
  recall: number;
  precision: number;
  notes: string[];
};

const hexRgb = (hex: string): [number, number, number] | null => {
  const m = hex.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const deltaE = (lab: Lab, L: number, a: number, b: number) =>
  Math.hypot(lab[0] - L, lab[1] - a, lab[2] - b);

// Signed field (R3): ΔE to the target minus ΔE to the nearest other region swatch; negative = shape.
function colourField(rgb: Uint8Array, target: Lab, tolerance: number): Float32Array {
  const others = kmeansLab(samplePixels(rgb))
    .map((s) => s.lab)
    .filter((lab) => deltaE(lab, ...target) > tolerance);
  const n = rgb.length / 3;
  const field = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [L, a, b] = rgbToLab(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!);
    const dT = deltaE(target, L, a, b);
    let dO = tolerance;
    if (others.length) {
      dO = Infinity;
      for (const o of others) dO = Math.min(dO, deltaE(o, L, a, b));
    }
    field[i] = dT - dO;
  }
  return field;
}

export async function traceShape(options: {
  ffmpeg: string;
  path: string;
  size: { width: number; height: number };
  seconds: number;
  region: Region;
  colour: string;
  palette: Palette;
  tolerance?: number;
  tmpDir: string;
  run?: Runner;
  log?: Log;
  signal?: AbortSignal;
}): Promise<TraceResult> {
  const { ffmpeg, path, size, seconds, colour, palette, tmpDir, signal, log } = options;
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const run = options.run ?? runFfmpeg;
  const hex = captionColour(colour, palette);
  const rgbTarget = hex && hexRgb(hex);
  if (!rgbTarget)
    throw new Error(`Unknown colour ${colour}. Pass #rrggbb or a palette name from the style.`);
  const region = clampRegion(options.region, size.width, size.height);
  if (!region)
    throw new Error(
      `region starts outside the frame (${size.width}x${size.height}). Pick x < ${size.width} and y < ${size.height}.`,
    );
  const { x, y, width: w, height: h } = region;
  mkdirSync(tmpDir, { recursive: true });
  const dir = mkdtempSync(join(tmpDir, "trace-"));
  let rgb: Uint8Array;
  try {
    const out = join(dir, "frame.rgb");
    const filter = `crop=${w}:${h}:${x}:${y},format=rgb24`;
    await run(
      ffmpeg,
      [
        "-ss",
        Math.max(0, seconds).toFixed(3),
        ...videoInput(path, filter),
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-y",
        out,
      ],
      { label: "trace frame", signal, log },
    );
    rgb = await Bun.file(out)
      .bytes()
      .catch(() => new Uint8Array());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (rgb.length !== w * h * 3)
    throw new Error(`No frame at ${round2(seconds)} s. Pick a time inside the media.`);

  const field = colourField(rgb, rgbToLab(...rgbTarget), tolerance);
  const loops = traceField(field, w, h);
  const outer = loops.filter((l) => !l.hole && l.area >= MIN_AREA_PX).slice(0, MAX_SHAPES);
  if (outer.length === 0)
    throw new Error(
      `No ${colour} shape in the region. Try the exact colour (view_frames, zoomed) or a larger tolerance (now ${tolerance}).`,
    );
  const holes = loops.filter((l) => l.hole && -l.area >= MIN_AREA_PX).length;
  const extra = loops.filter((l) => !l.hole && l.area >= MIN_AREA_PX).length - outer.length;

  const shapes: TraceResult["shapes"] = [];
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.translate(-x, -y);
  let small = 0;
  for (const loop of outer) {
    const points = toPermillePoints(loop.points, size, [x, y]);
    if (points.length < 3) continue;
    const xs = loop.points.map((p) => p[0]);
    const ys = loop.points.map((p) => p[1]);
    if (Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < SMALL_PX)
      small++;
    const geometry = { type: "polygon" as const, points };
    const layer: ShapeLayer = {
      kind: "shape",
      geometry,
      fill: hex,
      stroke: hex,
      strokeWidthPermille: 1,
    };
    drawShape(ctx, layer, size.width, size.height, 0, palette);
    shapes.push({ geometry, points: points.length });
  }
  const alpha = ctx.getImageData(0, 0, w, h).data;
  const test = new Uint8Array(w * h);
  const truth = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    test[i] = alpha[i * 4 + 3]! >= 128 ? 1 : 0;
    truth[i] = field[i]! < 0 ? 1 : 0;
  }
  const score = maskScore(truth, test);
  const notes: string[] = [];
  if (holes)
    notes.push(
      `${holes} hole${holes > 1 ? "s" : ""} not traced: stack a second shape in the background colour.`,
    );
  if (extra > 0) notes.push(`${extra} smaller shapes left out (largest ${MAX_SHAPES} kept).`);
  if (small)
    notes.push(`${small} shape(s) under ${SMALL_PX} px: permille rounding costs some IoU there.`);
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return {
    shapes,
    iou: r3(score.iou),
    recall: r3(score.recall),
    precision: r3(score.precision),
    notes,
  };
}

export interface TraceShapeDeps {
  readonly analyse: (
    path: string,
    parts: Parameters<typeof analyseMedia>[1]["parts"],
    signal?: AbortSignal,
  ) => ReturnType<typeof analyseMedia>;
  readonly load: () => { project: Project };
  readonly styleOf: (project: Project) => ReadonlyStylePreset;
}

export function createTraceShapeTool(
  ctx: VideoToolsContext,
  { analyse, load, styleOf }: TraceShapeDeps,
): AgentTool {
  return defineTool({
    name: "trace_shape",
    description:
      "Trace a colour in a region of an asset frame into polygon points (permille of the asset frame) for shape layers, with IoU, recall and precision of the redrawn shapes. colour: #rrggbb or palette name.",
    parameters: z.object({
      assetId: uuid,
      seconds: z.number().nonnegative(),
      region: z.object({
        x: z.number().nonnegative(),
        y: z.number().nonnegative(),
        width: z.number().positive(),
        height: z.number().positive(),
      }),
      colour: z.string().min(1).max(40),
      tolerance: z
        .number()
        .min(1)
        .max(100)
        .optional()
        .describe(`Lab ΔE, default ${DEFAULT_TOLERANCE}`),
    }),
    effect: "read",
    tier: "auto",
    execute: (args, { signal }) =>
      guarded(async () => {
        const { project } = load();
        const asset = pickAsset(project, args.assetId);
        const size = (await analyse(asset.path, [], signal)).size;
        if (!size) throw new Error(`Asset ${asset.name} has no picture. Pick an image or video.`);
        const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
        const result = await traceShape({
          ffmpeg,
          path: asset.path,
          size,
          seconds: args.seconds,
          region: args.region,
          colour: args.colour,
          palette: styleOf(project).colour.palette,
          ...(args.tolerance !== undefined ? { tolerance: args.tolerance } : {}),
          tmpDir: ctx.cacheDir,
          ...(ctx.run ? { run: ctx.run } : {}),
          log: ctx.log,
          signal,
        });
        return JSON.stringify(result);
      }),
  });
}
