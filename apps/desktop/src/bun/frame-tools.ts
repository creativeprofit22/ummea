// The view_frames tool: frame grabs, region zoom and the per-run image budget.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { defineTool, type AgentTool, type ToolImage } from "@ummea/agent";
import {
  DEFAULT_BUILD,
  projectStyle,
  resolveSequence,
  sequenceEndFrame,
  sourceFilter,
  type Project,
} from "@ummea/core";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import { grabFrame, JPEG_COLOUR, seekArgs, SHEET_GRID, videoInput, type Region } from "./analyse";
import { checkFrames, type createDraftRenderer } from "./draft-render";
import { runFfmpeg, toolsFor } from "./ffmpeg";
import { rateText } from "./follow-object";
import type { analyseMedia } from "./media-cache";
import { render } from "./render";
import { DEFAULT_FONT, registerFonts } from "./render-fonts";
import {
  MEDIA_TOOL_TIMEOUT_MS,
  assetSource,
  checkTimeWindow,
  draftSource,
  fps,
  isPartError,
  jpegImage,
  partReason,
  pickAsset,
  round2,
  seekTime,
  timeRange,
  uuid,
  type TimeWindow,
  type VideoToolsContext,
} from "./video-shared";

const MAX_IMAGES_PER_CALL = 6;
const MAX_IMAGES_PER_RUN = 20;
const FRAME_EDGE = 768;
const FULL_EDGE = 1920;
const RANGE_CELLS = 30;
const RANGE_SHEET_EDGE = 1568;
const TIME_STRIP = 18;
const CELL_GAP = 2;

// One image budget per run, shared by the tools that return images, except render_draft's one sheet per draft.
export function createImageBudget(limit: number = MAX_IMAGES_PER_RUN) {
  let sent = 0;
  return {
    limit,
    left: () => limit - sent,
    // Reserve before awaiting so concurrent calls can't overspend; release what wasn't sent.
    reserve: (n: number) => {
      const take = Math.max(0, Math.min(n, limit - sent));
      sent += take;
      return take;
    },
    release: (n: number) => {
      sent -= n;
    },
  };
}
export type ImageBudget = ReturnType<typeof createImageBudget>;

// Up to one sheet of frame offsets, evenly spread, with the first and last always in.
export function sheetFrames(count: number): number[] {
  const n = Math.min(SHEET_GRID.cols * SHEET_GRID.rows, count);
  return Array.from({ length: n }, (_, i) => Math.round((i * (count - 1)) / Math.max(1, n - 1)));
}

// One JPEG grid of a draft at exact frame offsets (drafts have a constant frame rate). `large`
// fits up to four frames in the same space at twice the size.
export async function draftSheet(
  ctx: VideoToolsContext,
  path: string,
  offsets: readonly number[],
  signal: AbortSignal,
  large = false,
): Promise<ToolImage> {
  const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
  const { cols, rows } = large && offsets.length <= 4 ? { cols: 2, rows: 2 } : SHEET_GRID;
  const cell = `${Math.floor(1568 / cols)}:${Math.floor(1568 / rows)}`;
  const filter = [
    `select='${offsets.map((n) => `eq(n,${n})`).join("+")}'`,
    `scale=${cell}:force_original_aspect_ratio=decrease:force_divisible_by=2:${JPEG_COLOUR}`,
    `tile=${cols}x${Math.ceil(offsets.length / cols)}`,
  ].join(",");
  mkdirSync(ctx.cacheDir, { recursive: true });
  const dir = mkdtempSync(join(ctx.cacheDir, "sheet-"));
  try {
    const out = join(dir, "sheet.jpg");
    await (ctx.run ?? runFfmpeg)(
      ffmpeg,
      [...videoInput(path, filter), "-frames:v", "1", "-q:v", "4", "-y", out],
      { label: "draft sheet", signal, log: ctx.log },
    );
    if (!existsSync(out)) throw new Error("no frames in the draft");
    return await jpegImage(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The frames of a range on the source's steady clock: all of them, or every 2nd, 3rd... to fit one sheet.
export function rangeFrames({ startS, endS }: TimeWindow, rate: number) {
  const first = Math.round(startS * rate);
  const span = Math.max(1, Math.round(endS * rate) - first);
  const step = Math.ceil(span / RANGE_CELLS);
  return { first, step, count: Math.ceil(span / step) };
}

// Columns for `count` cells of this shape, and the largest cell that keeps the sheet inside its edge.
export function rangeGrid(count: number, width: number, height: number) {
  const shape = width / height;
  const lean = shape > 1.2 ? 0.8 : shape < 0.8 ? 2 : 1;
  const cols = Math.min(count, Math.ceil(Math.sqrt(count * lean)));
  const rows = Math.ceil(count / cols);
  const wide = Math.floor((RANGE_SHEET_EDGE - CELL_GAP * (cols - 1)) / cols);
  const high = Math.floor(RANGE_SHEET_EDGE / rows) - TIME_STRIP;
  const scale = Math.min(wide / width, high / height);
  return {
    cols,
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

// Raw RGB cells, one after another, onto one JPEG with each cell's time in a strip above it.
async function drawRangeSheet(
  rgb: Uint8Array,
  times: readonly string[],
  { cols, width, height }: ReturnType<typeof rangeGrid>,
): Promise<ToolImage> {
  const rows = Math.ceil(times.length / cols);
  const canvas = createCanvas(cols * (width + CELL_GAP) - CELL_GAP, rows * (height + TIME_STRIP));
  const g = canvas.getContext("2d");
  g.fillStyle = "#000000";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = "#ffffff";
  g.font = `600 14px "${DEFAULT_FONT}"`;
  g.textBaseline = "middle";
  const pixels = width * height;
  for (const [n, time] of times.entries()) {
    const x = (n % cols) * (width + CELL_GAP);
    const y = Math.floor(n / cols) * (height + TIME_STRIP);
    const image = g.createImageData(width, height);
    for (let p = 0, from = n * pixels * 3; p < pixels; p++, from += 3) {
      image.data[p * 4] = rgb[from]!;
      image.data[p * 4 + 1] = rgb[from + 1]!;
      image.data[p * 4 + 2] = rgb[from + 2]!;
      image.data[p * 4 + 3] = 255;
    }
    g.putImageData(image, x, y + TIME_STRIP);
    g.fillText(time, x + 3, y + TIME_STRIP / 2, Math.max(1, width - 6));
  }
  return { data: (await canvas.encode("jpeg", 88)).toString("base64"), mimeType: "image/jpeg" };
}

// Integer region inside a WxH frame, at least 2 px a side (grabFrame's minimum); null if it starts outside.
export function clampRegion(r: Region, width: number, height: number): Region | null {
  if (r.x >= width || r.y >= height) return null;
  const side = (at: number, size: number, max: number) => {
    const w = Math.max(Math.min(2, max), Math.floor(Math.min(size, max - Math.floor(at))));
    return { at: Math.min(Math.floor(at), max - w), size: w };
  };
  const h = side(r.x, r.width, width);
  const v = side(r.y, r.height, height);
  return { x: h.at, y: v.at, width: h.size, height: v.size };
}

const differs = (a: Region, b: Region) =>
  a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height;

function fitRegion(region: Region, width: number, height: number) {
  const fit = clampRegion(region, width, height);
  if (fit === null)
    throw new Error(
      `region starts outside the frame (${width}x${height}). Pick x < ${width} and y < ${height}.`,
    );
  return { fit, clamped: differs(fit, region) };
}

// One frame as the export draws it, motion blur included; region is in sequence pixels.
export async function exportFrame(
  ctx: Pick<VideoToolsContext, "toolsDir" | "cacheDir" | "log" | "style">,
  project: Project,
  frame: number,
  options: { sequenceId?: string | undefined; region?: Region | undefined; signal: AbortSignal },
): Promise<ToolImage> {
  const { region, signal } = options;
  const { toolsDir, cacheDir, log } = ctx;
  const sequence = resolveSequence(project, options.sequenceId);
  checkFrames(sequence, [frame]);
  const end = sequenceEndFrame(sequence);
  // Two frames, as FFmpeg can't read a frame back from a one-frame MP4.
  const from = Math.max(0, Math.min(frame, end - 2));
  mkdirSync(cacheDir, { recursive: true });
  const dir = mkdtempSync(join(cacheDir, "full-"));
  try {
    const video = join(dir, "frame.mp4");
    const out = join(dir, "frame.jpg");
    await render(project, sequence.id, {
      quality: "export",
      outPath: video,
      toolsDir,
      cacheDir,
      log,
      style: ctx.style ?? projectStyle(project),
      signal,
      range: { inFrame: from, outFrame: Math.min(end, from + 2) },
    });
    const { ffmpeg } = await toolsFor(DEFAULT_BUILD, toolsDir);
    const at = frame === from ? null : Math.floor(1000 / fps(sequence)) / 1000;
    const longEdge = Math.max(sequence.width, sequence.height);
    await grabFrame(ffmpeg, video, at, out, {
      maxEdge: region ? FULL_EDGE : Math.min(FULL_EDGE, longEdge),
      signal,
      log,
      ...(region ? { region } : {}),
    });
    if (!existsSync(out))
      throw new Error(
        `Frame ${frame} could not be read back${end === 1 ? " from a one-frame sequence" : ""}.`,
      );
    return await jpegImage(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface ViewFramesDeps {
  readonly analyse: (
    path: string,
    parts: Parameters<typeof analyseMedia>[1]["parts"],
    signal?: AbortSignal,
  ) => ReturnType<typeof analyseMedia>;
  readonly draft: ReturnType<typeof createDraftRenderer>;
  readonly load: () => { project: Project; revision: number };
  readonly budget: ImageBudget;
}

export function createViewFramesTool(
  ctx: VideoToolsContext,
  { analyse, draft, load, budget }: ViewFramesDeps,
): AgentTool {
  const imageLimit = budget.limit;

  async function grabAll(
    shots: readonly { path: string; tS: number | null }[],
    region: Region | undefined,
    signal: AbortSignal,
    assumeBt709?: boolean,
  ): Promise<ToolImage[]> {
    const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
    mkdirSync(ctx.cacheDir, { recursive: true });
    const dir = mkdtempSync(join(ctx.cacheDir, "frames-"));
    try {
      const images: ToolImage[] = [];
      for (const [n, { path, tS }] of shots.entries()) {
        const out = join(dir, `f${n}.jpg`);
        await grabFrame(ffmpeg, path, tS, out, {
          maxEdge: ctx.fullSizeFrames ? FULL_EDGE : FRAME_EDGE,
          assumeBt709,
          signal,
          log: ctx.log,
          ...(region ? { region } : {}),
          ...(ctx.run ? { run: ctx.run } : {}),
        });
        if (!existsSync(out))
          throw new Error(`No frame at ${round2(tS ?? 0)} s. Pick a time inside the media.`);
        images.push(await jpegImage(out));
      }
      return images;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const regionSchema = z.object({
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    width: z.number().positive(),
    height: z.number().positive(),
  });

  const frameSourceSchema = z.discriminatedUnion("kind", [
    draftSource.extend({
      frames: z.array(z.int().nonnegative()).min(1).max(MAX_IMAGES_PER_CALL),
    }),
    assetSource.extend({
      seconds: z.array(z.number().nonnegative()).min(1).max(MAX_IMAGES_PER_CALL),
    }),
    z.object({ kind: z.literal("sheet"), assetId: uuid, range: timeRange.optional() }),
  ]);
  type FrameSource = z.infer<typeof frameSourceSchema>;
  type SourceOf<K extends FrameSource["kind"]> = Extract<FrameSource, { kind: K }>;
  type View = { images: ToolImage[]; label: string; clamped: boolean };

  const requested = (source: FrameSource) =>
    source.kind === "sheet" ? 1 : (source.kind === "draft" ? source.frames : source.seconds).length;

  async function rangeSheet(
    asset: Project["assets"][number],
    range: TimeWindow,
    region: Region | undefined,
    signal: AbortSignal,
  ): Promise<View> {
    if (asset.media === "image")
      throw new Error(`Asset ${asset.name} is a still image. Use kind asset with seconds [0].`);
    const { size, fps: rate, durationS, assumeBt709 } = await analyse(asset.path, [], signal);
    if (!size || !rate) throw new Error(`Asset ${asset.name} has no picture. Pick a video.`);
    if (!durationS)
      throw new Error(`Asset ${asset.name} has no readable length. Use kind asset with seconds.`);
    checkTimeWindow(range, durationS);
    const fitted = region && fitRegion(region, size.width, size.height);
    const { x, y, width, height } = fitted?.fit ?? { x: 0, y: 0, ...size };
    const { first, step, count } = rangeFrames(range, rate);
    const cell = rangeGrid(count, width, height);
    const filter = sourceFilter(
      assumeBt709,
      [
        `fps=${rate.toFixed(6)}:start_time=0`,
        `select='not(mod(n,${step}))'`,
        `crop=${width}:${height}:${x}:${y}:exact=1`,
        `scale=${cell.width}:${cell.height}:flags=bicubic+accurate_rnd`,
        "format=rgb24",
      ].join(","),
    );
    const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
    mkdirSync(ctx.cacheDir, { recursive: true });
    const dir = mkdtempSync(join(ctx.cacheDir, "sheet-"));
    try {
      const out = join(dir, "cells.rgb");
      // Floored to the millisecond so the seek never lands past the first frame.
      const from = Math.floor((first / rate) * 1000 + 1e-6) / 1000;
      await (ctx.run ?? runFfmpeg)(
        ffmpeg,
        [
          ...seekArgs(from),
          ...videoInput(asset.path, filter),
          "-fps_mode",
          "passthrough",
          "-frames:v",
          String(count),
          "-f",
          "rawvideo",
          "-y",
          out,
        ],
        { label: "range sheet", signal, log: ctx.log },
      );
      const rgb = existsSync(out) ? readFileSync(out) : new Uint8Array();
      // Fewer than asked when the picture ends before the sound.
      const got = Math.floor(rgb.length / (cell.width * cell.height * 3));
      if (got === 0)
        throw new Error(`No frame at ${range.startS} s. Pick a range before the picture ends.`);
      // Floored, so passing a listed time back as seconds gives that same frame.
      const times = Array.from({ length: got }, (_, i) =>
        (Math.floor(((first + i * step) / rate) * 100 + 1e-6) / 100).toFixed(2),
      );
      registerFonts(ctx.log);
      const every =
        step === 1
          ? "every frame"
          : `1 frame in ${step} (${round2(step / rate)} s apart; a shorter range shows more)`;
      const frames = `source frames ${first}-${first + (got - 1) * step} at ${rateText(rate)} fps`;
      return {
        images: [await drawRangeSheet(rgb, times, cell)],
        label: `asset ${asset.name} sheet, ${every}, ${frames}, left to right, at s: ${times.join(" ")}`,
        clamped: !!fitted?.clamped,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async function sheetImages(
    source: SourceOf<"sheet">,
    region: Region | undefined,
    signal: AbortSignal,
  ): Promise<View> {
    const asset = pickAsset(load().project, source.assetId);
    if (source.range) return rangeSheet(asset, source.range, region, signal);
    const sheet = (await analyse(asset.path, ["contactSheet"], signal)).contactSheet;
    if (!sheet || isPartError(sheet))
      throw new Error(`No contact sheet (${partReason(sheet)}). Try seconds instead.`);
    return {
      images: [await jpegImage(sheet.path)],
      label: `contact sheet, ${SHEET_GRID.cols}x${SHEET_GRID.rows} frames evenly spaced`,
      clamped: false,
    };
  }

  async function fullSizeImages(
    source: SourceOf<"draft">,
    take: number,
    region: Region | undefined,
    signal: AbortSignal,
  ): Promise<View> {
    const { project, revision } = load();
    const wanted = source.frames.slice(0, take);
    const sequence = resolveSequence(project, source.sequenceId);
    checkFrames(sequence, wanted);
    const fitted = region && fitRegion(region, sequence.width, sequence.height);
    const images: ToolImage[] = [];
    for (const frame of wanted)
      images.push(
        await exportFrame(ctx, project, frame, {
          sequenceId: sequence.id,
          region: fitted?.fit,
          signal,
        }),
      );
    return {
      images,
      label: `draft r${revision} frames ${wanted.join(", ")}, full size`,
      clamped: !!fitted?.clamped,
    };
  }

  async function draftImages(
    source: SourceOf<"draft">,
    take: number,
    region: Region | undefined,
    signal: AbortSignal,
  ): Promise<View> {
    if (ctx.fullSizeFrames) return fullSizeImages(source, take, region, signal);
    const wanted = source.frames.slice(0, take);
    const drafts = await draft.forFrames(source.sequenceId, signal, wanted);
    const d = drafts[0]!;
    const { width: sw, height: sh } = d.sequence;
    const fitted = region && fitRegion(region, sw, sh);
    const fit = fitted?.fit;
    const scale = d.size.width / sw;
    const scaled =
      fit &&
      clampRegion(
        {
          x: fit.x * scale,
          y: fit.y * scale,
          width: fit.width * scale,
          height: fit.height * scale,
        },
        d.size.width,
        d.size.height,
      );
    const rate = fps(d.sequence);
    // Floor to the millisecond so the seek never lands past the frame's start.
    const shots = wanted.map((f, i) => {
      const { path, range } = drafts[i]!;
      return { path, tS: Math.floor(((f - (range?.inFrame ?? 0)) / rate) * 1000) / 1000 };
    });
    const spans = new Set(
      drafts.flatMap(({ range }) => (range ? [`${range.inFrame}-${range.outFrame}`] : [])),
    );
    const from = spans.size
      ? ` (range draft${spans.size > 1 ? "s" : ""} ${[...spans].join(", ")})`
      : "";
    return {
      images: await grabAll(shots, scaled ?? undefined, signal),
      label: `draft r${d.revision} frames ${wanted.join(", ")}${from}`,
      clamped: !!fitted?.clamped,
    };
  }

  async function assetImages(
    source: SourceOf<"asset">,
    take: number,
    region: Region | undefined,
    signal: AbortSignal,
  ): Promise<View> {
    const asset = pickAsset(load().project, source.assetId);
    const wanted = source.seconds.slice(0, take);
    let fit = region;
    let clamped = false;
    const { size, assumeBt709 } = await analyse(asset.path, [], signal);
    if (region && size) ({ fit, clamped } = fitRegion(region, size.width, size.height));
    return {
      images: await grabAll(
        wanted.map((s) => ({ path: asset.path, tS: seekTime(asset, s) })),
        fit,
        signal,
        assumeBt709,
      ),
      label: `asset ${asset.name} at ${wanted.map((s) => `${s} s`).join(", ")}`,
      clamped,
    };
  }

  return defineTool({
    name: "view_frames",
    description: `See the draft at timeline frames, an asset at seconds, or its contact sheet. A sheet with range (seconds) shows up to ${RANGE_CELLS} timed frames of that stretch in one image: every frame of about a second at 30 fps, half that at 60. region (draft: sequence pixels; asset: its pixels) zooms in. ${MAX_IMAGES_PER_CALL} per call, ${imageLimit} per run.`,
    parameters: z.object({
      source: frameSourceSchema,
      region: regionSchema.optional(),
    }),
    effect: "read",
    tier: "auto",
    timeoutMs: MEDIA_TOOL_TIMEOUT_MS,
    execute: ({ source, region }, { signal }) =>
      guarded(async () => {
        if (budget.left() <= 0)
          return failed(
            `Image budget used (${imageLimit} per run). ${
              source.kind === "draft"
                ? "render_draft still returns a sheet for a new draft or range."
                : "Use measure or read_transcript instead."
            }`,
          );
        const take = budget.reserve(requested(source));
        let refund = take;
        try {
          let view: View;
          switch (source.kind) {
            case "sheet":
              view = await sheetImages(source, region, signal);
              break;
            case "draft":
              view = await draftImages(source, take, region, signal);
              break;
            case "asset":
              view = await assetImages(source, take, region, signal);
              break;
          }
          const { images, label, clamped } = view;
          budget.release(take - images.length);
          refund = 0;
          const dropped = requested(source) > images.length;
          const left = `${budget.left()} images left this run`;
          const zoom =
            source.kind === "sheet" && !source.range
              ? " (region ignored: add range to zoom)"
              : ", zoomed";
          return {
            content: `${label}${region ? zoom : ""}${clamped ? " (region clamped to the frame)" : ""}. ${left}${dropped ? "; the rest were over budget" : ""}.`,
            images,
          };
        } finally {
          budget.release(refund);
        }
      }),
  });
}
