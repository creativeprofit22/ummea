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
  traceAreas,
  type Point,
  type Project,
  type ReadonlyStylePreset,
  type ShapeLayer,
  type TracedArea,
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

// Half-clear edge pixels are left out, so they never count as another colour.
function solidPixels(rgba: Uint8Array): Uint8Array {
  const rgb = new Uint8Array((rgba.length / 4) * 3);
  let at = 0;
  for (let p = 0; p < rgba.length; p += 4) {
    if (rgba[p + 3] !== 255) continue;
    rgb[at++] = rgba[p]!;
    rgb[at++] = rgba[p + 1]!;
    rgb[at++] = rgba[p + 2]!;
  }
  return rgb.subarray(0, at);
}

// Signed field (R3): ΔE to the target minus ΔE to the nearest other region swatch; negative = shape.
// See-through pixels are outside, whatever their hidden colour.
function colourField(rgba: Uint8Array, target: Lab, tolerance: number): Float32Array {
  const others = kmeansLab(samplePixels(solidPixels(rgba)))
    .map((s) => s.lab)
    .filter((lab) => deltaE(lab, ...target) > tolerance);
  // As far outside as the target colour is inside, so a soft edge crosses zero at half alpha.
  const clear = others.length
    ? Math.min(...others.map((lab) => deltaE(lab, ...target)))
    : tolerance;
  const n = rgba.length / 4;
  const field = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [L, a, b] = rgbToLab(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
    const dT = deltaE(target, L, a, b);
    let dO = tolerance;
    if (others.length) {
      dO = Infinity;
      for (const o of others) dO = Math.min(dO, deltaE(o, L, a, b));
    }
    const alpha = rgba[i * 4 + 3]! / 255;
    field[i] = alpha * (dT - dO) + (1 - alpha) * clear;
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
  // How far a point may be dropped from the curve; core's own when absent.
  curvePx?: number;
  // The source's MediaInfo.video.assumeBt709.
  assumeBt709?: boolean;
  tmpDir: string;
  run?: Runner;
  log?: Log;
  signal?: AbortSignal;
};
type Size = TraceOptions["size"];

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

// Colour goes through rgb24 first: straight to rgba shifts 10-bit and NV12 video by a few levels.
const RGBA_FILTER =
  "split[c][a];[c]format=rgb24,format=rgba[c];[a]format=rgba,alphaextract[a];[c][a]alphamerge,format=rgba";

async function readCropPixels(options: TraceOptions, region: Region): Promise<Uint8Array> {
  const { ffmpeg, path, seconds, tmpDir, signal, log } = options;
  const run = options.run ?? runFfmpeg;
  const { x, y, width: w, height: h } = region;
  mkdirSync(tmpDir, { recursive: true });
  const dir = mkdtempSync(join(tmpDir, "trace-"));
  let rgba: Uint8Array;
  try {
    const out = join(dir, "frame.rgba");
    const filter = sourceFilter(options.assumeBt709, `crop=${w}:${h}:${x}:${y},${RGBA_FILTER}`);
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
    rgba = await Bun.file(out)
      .bytes()
      .catch((error: NodeJS.ErrnoException) => {
        // FFmpeg writes no file past the end; anything else is a real read failure.
        if (error.code === "ENOENT") return new Uint8Array();
        throw error;
      });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (rgba.length !== w * h * 4)
    throw new Error(`No frame at ${round2(seconds ?? 0)} s. Pick a time inside the media.`);
  return rgba;
}

function pickAreas(field: Float32Array, region: Region, options: TraceOptions, tolerance: number) {
  const found = traceAreas(field, region.width, region.height, {
    minArea: MIN_AREA_PX,
    most: MAX_SHAPES,
    ...(options.curvePx === undefined ? {} : { tolerancePx: options.curvePx }),
  });
  if (found.areas.length > 0) return found;
  throw new Error(
    `No ${options.colour} shape in the region. Try the exact colour (view_frames, zoomed) or a larger tolerance (now ${tolerance}). Pixels under half opaque count as outside.`,
  );
}

// Redraws the traced polygons onto a region-sized canvas; returns its pixels for scoring.
function redraw(areas: TracedArea[], hex: string, size: Size, region: Region, palette: Palette) {
  const { x, y, width: w, height: h } = region;
  const shapes: TraceResult["shapes"] = [];
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.translate(-x, -y);
  for (const area of areas) {
    const points = toPermillePoints(area.points, size, [x, y]);
    if (points.length < 3) continue;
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
  return { shapes, alpha: ctx.getImageData(0, 0, w, h).data };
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

export function traceNotes(holes: number, extra: number): string[] {
  const notes: string[] = [];
  if (holes)
    notes.push(
      `${holes} hole${holes > 1 ? "s" : ""} kept see-through: use fill with stroke #00000000, as a visible line shows the cut to each hole.`,
    );
  if (extra > 0) notes.push(`${extra} smaller shapes left out (largest ${MAX_SHAPES} kept).`);
  return notes;
}

export async function traceShape(options: TraceOptions): Promise<TraceResult> {
  const { size, colour, palette } = options;
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const target = resolveColour(colour, palette);
  const region = resolveRegion(options.region, size);
  const rgba = await readCropPixels(options, region);
  const field = colourField(rgba, rgbToLab(...target.rgb), tolerance);
  const { width: w, height: h } = region;
  const { areas, extra } = pickAreas(field, region, options, tolerance);
  const { shapes, alpha } = redraw(areas, target.hex, size, region, palette);
  const holes = areas.reduce((sum, area) => sum + area.holes, 0);
  return { shapes, ...score(alpha, field, w * h), notes: traceNotes(holes, extra) };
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
      "Measure a colour in a region (draft: sequence pixels; asset: its pixels). seconds: trace that asset frame into polygon points (permille) for shape layers, holes kept, with IoU, recall, precision. range: follow one object on every frame: centre, size, and when it tops, lands, rests; without assetId, in the draft. colour: #rrggbb or palette name.",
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
