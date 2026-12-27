// The trace_shape tool (LOOK-19): one asset frame, a colour field in a region, traced outlines as
// polygon points, re-rendered with drawShape and scored against the source mask. With `range` it
// follows one object of the colour instead (follow-object.ts). Advice only.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { defineTool, type AgentTool } from "@ummea/agent";
import {
  DEFAULT_BUILD,
  captionColour,
  drawShape,
  maskScore,
  resolveSequence,
  sourceFilter,
  toPermillePoints,
  traceField,
  type Point,
  type Project,
  type ReadonlyStylePreset,
  type ShapeLayer,
} from "@ummea/core";
import { z } from "zod";
import { guarded } from "./agent-tools";
import { seekArgs, videoInput, type Region, type Runner } from "./analyse";
import type { createDraftRenderer } from "./draft-render";
import { runFfmpeg, toolsFor, type Log } from "./ffmpeg";
import {
  MAX_FOLLOW_FRAMES,
  checkFollowRange,
  followObject,
  type FollowSource,
} from "./follow-object";
import { clampRegion } from "./frame-tools";
import type { analyseMedia } from "./media-cache";
import { kmeansLab, rgbToLab, samplePixels, type Lab } from "./reference-colour";
import {
  MEDIA_TOOL_TIMEOUT_MS,
  fps,
  pickAsset,
  round2,
  seekTime,
  uuid,
  type VideoToolsContext,
} from "./video-shared";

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

type TraceOptions = {
  ffmpeg: string;
  path: string;
  size: { width: number; height: number };
  seconds: number | null;
  region: Region;
  colour: string;
  palette: Palette;
  tolerance?: number;
  // The source's MediaInfo.video.assumeBt709.
  assumeBt709?: boolean;
  tmpDir: string;
  run?: Runner;
  log?: Log;
  signal?: AbortSignal;
};
type Size = TraceOptions["size"];
type Loop = ReturnType<typeof traceField>[number];

function resolveColour(colour: string, palette: Palette) {
  const hex = captionColour(colour, palette);
  const rgb = hex && hexRgb(hex);
  if (!rgb)
    throw new Error(`Unknown colour ${colour}. Pass #rrggbb or a palette name from the style.`);
  return { hex: hex!, rgb };
}

function resolveRegion(region: Region, size: Size): Region {
  const clamped = clampRegion(region, size.width, size.height);
  if (clamped) return clamped;
  throw new Error(
    `region starts outside the frame (${size.width}x${size.height}). Pick x < ${size.width} and y < ${size.height}.`,
  );
}

async function readCropPixels(options: TraceOptions, region: Region): Promise<Uint8Array> {
  const { ffmpeg, path, seconds, tmpDir, signal, log } = options;
  const run = options.run ?? runFfmpeg;
  const { x, y, width: w, height: h } = region;
  mkdirSync(tmpDir, { recursive: true });
  const dir = mkdtempSync(join(tmpDir, "trace-"));
  let rgb: Uint8Array;
  try {
    const out = join(dir, "frame.rgb");
    const filter = sourceFilter(options.assumeBt709, `crop=${w}:${h}:${x}:${y},format=rgb24`);
    await run(
      ffmpeg,
      [
        ...seekArgs(seconds),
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
      .catch((error: NodeJS.ErrnoException) => {
        // FFmpeg writes no file past the end; anything else is a real read failure.
        if (error.code === "ENOENT") return new Uint8Array();
        throw error;
      });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (rgb.length !== w * h * 3)
    throw new Error(`No frame at ${round2(seconds ?? 0)} s. Pick a time inside the media.`);
  return rgb;
}

function pickLoops(loops: Loop[], colour: string, tolerance: number) {
  const big = loops.filter((l) => !l.hole && l.area >= MIN_AREA_PX);
  const outer = big.slice(0, MAX_SHAPES);
  if (outer.length === 0)
    throw new Error(
      `No ${colour} shape in the region. Try the exact colour (view_frames, zoomed) or a larger tolerance (now ${tolerance}).`,
    );
  const holes = loops.filter((l) => l.hole && -l.area >= MIN_AREA_PX).length;
  return { outer, holes, extra: big.length - outer.length };
}

function isSmall(points: readonly Point[]): boolean {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < SMALL_PX;
}

// Redraws the traced polygons onto a region-sized canvas; returns its pixels for scoring.
function redraw(outer: Loop[], hex: string, size: Size, region: Region, palette: Palette) {
  const { x, y, width: w, height: h } = region;
  const shapes: TraceResult["shapes"] = [];
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.translate(-x, -y);
  let small = 0;
  for (const loop of outer) {
    const points = toPermillePoints(loop.points, size, [x, y]);
    if (points.length < 3) continue;
    if (isSmall(loop.points)) small++;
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
  return { shapes, small, alpha: ctx.getImageData(0, 0, w, h).data };
}

function score(alpha: Uint8ClampedArray, field: Float32Array, n: number) {
  const test = new Uint8Array(n);
  const truth = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    test[i] = alpha[i * 4 + 3]! >= 128 ? 1 : 0;
    truth[i] = field[i]! < 0 ? 1 : 0;
  }
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const s = maskScore(truth, test);
  return { iou: r3(s.iou), recall: r3(s.recall), precision: r3(s.precision) };
}

export function traceNotes(holes: number, extra: number, small: number): string[] {
  const notes: string[] = [];
  if (holes)
    notes.push(
      `${holes} hole${holes > 1 ? "s" : ""} not traced: stack a second shape in the background colour.`,
    );
  if (extra > 0) notes.push(`${extra} smaller shapes left out (largest ${MAX_SHAPES} kept).`);
  if (small)
    notes.push(`${small} shape(s) under ${SMALL_PX} px: permille rounding costs some IoU there.`);
  return notes;
}

export async function traceShape(options: TraceOptions): Promise<TraceResult> {
  const { size, colour, palette } = options;
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const target = resolveColour(colour, palette);
  const region = resolveRegion(options.region, size);
  const rgb = await readCropPixels(options, region);
  const field = colourField(rgb, rgbToLab(...target.rgb), tolerance);
  const { width: w, height: h } = region;
  const { outer, holes, extra } = pickLoops(traceField(field, w, h), colour, tolerance);
  const { shapes, small, alpha } = redraw(outer, target.hex, size, region, palette);
  return { shapes, ...score(alpha, field, w * h), notes: traceNotes(holes, extra, small) };
}

export interface TraceShapeDeps {
  readonly analyse: (
    path: string,
    parts: Parameters<typeof analyseMedia>[1]["parts"],
    signal?: AbortSignal,
  ) => ReturnType<typeof analyseMedia>;
  readonly draft: ReturnType<typeof createDraftRenderer>;
  readonly load: () => { project: Project };
  readonly styleOf: (project: Project) => ReadonlyStylePreset;
}

type FrameSpan = { inFrame: number; outFrame: number };

export function createTraceShapeTool(
  ctx: VideoToolsContext,
  { analyse, draft, load, styleOf }: TraceShapeDeps,
): AgentTool {
  const noPicture = (name: string) =>
    new Error(`Asset ${name} has no picture. Pick an image or video.`);

  async function assetToFollow(project: Project, assetId: string, signal: AbortSignal) {
    const asset = pickAsset(project, assetId);
    if (asset.media === "image")
      throw new Error(`Asset ${asset.name} is a still image. Pass seconds 0 instead of range.`);
    const { size, fps: rate, assumeBt709 } = await analyse(asset.path, [], signal);
    if (!size || !rate) throw noPicture(asset.name);
    const { path, name } = asset;
    const timelineFps = fps(resolveSequence(project, undefined));
    return { path, name, size, fps: rate, assumeBt709, timelineFps } satisfies FollowSource;
  }

  // The draft is smaller than the sequence, so the region is scaled to its pixels.
  async function draftToFollow(range: FrameSpan, region: Region, signal: AbortSignal) {
    const frames = Array.from(
      { length: range.outFrame - range.inFrame },
      (_, i) => i + range.inFrame,
    );
    const d = (await draft.forFrames(undefined, signal, frames))[0]!;
    const fit = resolveRegion(region, d.sequence);
    const k = d.size.width / d.sequence.width;
    const scaled = { x: fit.x * k, y: fit.y * k, width: fit.width * k, height: fit.height * k };
    const source: FollowSource = {
      path: d.path,
      name: `draft r${d.revision}`,
      size: d.size,
      fps: fps(d.sequence),
      offset: d.range?.inFrame ?? 0,
    };
    return { source, region: scaled };
  }

  return defineTool({
    name: "trace_shape",
    description:
      "Measure a colour in a region (draft: sequence pixels; asset: its pixels). seconds: trace that asset frame into polygon points (permille) for shape layers, with IoU, recall, precision. range: follow one object on every frame: centre, size, and when it tops, lands, rests; without assetId, in the draft. colour: #rrggbb or palette name.",
    parameters: z.object({
      assetId: uuid.optional(),
      seconds: z.number().nonnegative().optional(),
      range: z
        .object({ inFrame: z.int().nonnegative(), outFrame: z.int().positive() })
        .optional()
        .describe(
          `Draft: timeline frames; asset: its frames. Out exclusive, max ${MAX_FOLLOW_FRAMES}`,
        ),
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
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
    execute: (args, { signal }) =>
      guarded(async () => {
        const { project } = load();
        const { range } = args;
        if ((range === undefined) === (args.seconds === undefined))
          throw new Error("Pass seconds (one frame) or range (follow), exactly one of them.");
        if (range) {
          checkFollowRange(range);
          const { hex, rgb } = resolveColour(args.colour, styleOf(project).colour.palette);
          const { source, region } = args.assetId
            ? {
                source: await assetToFollow(project, args.assetId, signal),
                region: args.region,
              }
            : await draftToFollow(range, args.region, signal);
          const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
          return followObject({
            ffmpeg,
            source,
            range,
            region: resolveRegion(region, source.size),
            colour: args.colour === hex ? hex : `${args.colour} (${hex})`,
            rgb,
            tolerance: args.tolerance ?? DEFAULT_TOLERANCE,
            tmpDir: ctx.cacheDir,
            run: ctx.run,
            log: ctx.log,
            signal,
          });
        }
        if (!args.assetId) throw new Error("seconds needs assetId. For the draft, pass range.");
        const asset = pickAsset(project, args.assetId);
        const { size, assumeBt709 } = await analyse(asset.path, [], signal);
        if (!size) throw noPicture(asset.name);
        const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
        const result = await traceShape({
          ffmpeg,
          path: asset.path,
          size,
          seconds: seekTime(asset, args.seconds!),
          region: args.region,
          colour: args.colour,
          palette: styleOf(project).colour.palette,
          ...(args.tolerance !== undefined ? { tolerance: args.tolerance } : {}),
          assumeBt709,
          tmpDir: ctx.cacheDir,
          ...(ctx.run ? { run: ctx.run } : {}),
          log: ctx.log,
          signal,
        });
        return JSON.stringify(result);
      }),
  });
}
