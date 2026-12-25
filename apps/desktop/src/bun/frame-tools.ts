// The view_frames tool: frame grabs, region zoom and the per-run image budget.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { defineTool, type AgentTool, type ToolImage } from "@ummea/agent";
import { DEFAULT_BUILD, sequenceEndFrame, type Project } from "@ummea/core";
import { z } from "zod";
import { failed, guarded } from "./agent-tools";
import { grabFrame, JPEG_COLOUR, SHEET_GRID, videoInput, type Region } from "./analyse";
import type { createDraftRenderer } from "./draft-render";
import { runFfmpeg, toolsFor } from "./ffmpeg";
import type { analyseMedia } from "./media-cache";
import {
  assetSource,
  draftSource,
  fps,
  isPartError,
  jpegImage,
  partReason,
  pickAsset,
  round2,
  seekTime,
  uuid,
  type VideoToolsContext,
} from "./video-shared";

const MAX_IMAGES_PER_CALL = 6;
const MAX_IMAGES_PER_RUN = 20;
const FRAME_EDGE = 768;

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

// One JPEG grid of a draft at exact frame offsets (drafts have a constant frame rate).
export async function draftSheet(
  ctx: VideoToolsContext,
  path: string,
  offsets: readonly number[],
  signal: AbortSignal,
): Promise<ToolImage> {
  const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
  const { cols, rows } = SHEET_GRID;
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

export interface ViewFramesDeps {
  readonly analyse: (
    path: string,
    parts: Parameters<typeof analyseMedia>[1]["parts"],
    signal?: AbortSignal,
  ) => ReturnType<typeof analyseMedia>;
  readonly draft: ReturnType<typeof createDraftRenderer>;
  readonly load: () => { project: Project };
  readonly budget: ImageBudget;
}

export function createViewFramesTool(
  ctx: VideoToolsContext,
  { analyse, draft, load, budget }: ViewFramesDeps,
): AgentTool {
  const imageLimit = budget.limit;

  async function grabAll(
    source: string,
    times: readonly (number | null)[],
    region: Region | undefined,
    signal: AbortSignal,
    assumeBt709?: boolean,
  ): Promise<ToolImage[]> {
    const { ffmpeg } = await toolsFor(DEFAULT_BUILD, ctx.toolsDir);
    mkdirSync(ctx.cacheDir, { recursive: true });
    const dir = mkdtempSync(join(ctx.cacheDir, "frames-"));
    try {
      const images: ToolImage[] = [];
      for (const [n, tS] of times.entries()) {
        const out = join(dir, `f${n}.jpg`);
        await grabFrame(ffmpeg, source, tS, out, {
          maxEdge: FRAME_EDGE,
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
    z.object({ kind: z.literal("sheet"), assetId: uuid }),
  ]);
  type FrameSource = z.infer<typeof frameSourceSchema>;
  type SourceOf<K extends FrameSource["kind"]> = Extract<FrameSource, { kind: K }>;
  type View = { images: ToolImage[]; label: string; clamped: boolean };

  const requested = (source: FrameSource) =>
    source.kind === "sheet" ? 1 : (source.kind === "draft" ? source.frames : source.seconds).length;

  async function sheetImages(source: SourceOf<"sheet">, signal: AbortSignal): Promise<View> {
    const asset = pickAsset(load().project, source.assetId);
    const sheet = (await analyse(asset.path, ["contactSheet"], signal)).contactSheet;
    if (!sheet || isPartError(sheet))
      throw new Error(`No contact sheet (${partReason(sheet)}). Try seconds instead.`);
    return {
      images: [await jpegImage(sheet.path)],
      label: `contact sheet, ${SHEET_GRID.cols}x${SHEET_GRID.rows} frames evenly spaced`,
      clamped: false,
    };
  }

  async function draftImages(
    source: SourceOf<"draft">,
    take: number,
    region: Region | undefined,
    signal: AbortSignal,
  ): Promise<View> {
    const wanted = source.frames.slice(0, take);
    const d = await draft(source.sequenceId, signal, { frames: wanted });
    const end = sequenceEndFrame(d.sequence);
    const past = wanted.find((f) => f >= end);
    if (past !== undefined)
      throw new Error(`Frame ${past} is past the end (${end} frames). Pick frames below ${end}.`);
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
    const start = d.range?.inFrame ?? 0;
    const times = wanted.map((f) => Math.floor(((f - start) / rate) * 1000) / 1000);
    const from = d.range ? ` (range draft ${d.range.inFrame}-${d.range.outFrame})` : "";
    return {
      images: await grabAll(d.path, times, scaled ?? undefined, signal),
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
        asset.path,
        wanted.map((s) => seekTime(asset, s)),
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
    description: `See images: the draft at timeline frames, an asset at seconds, or an asset contact sheet. region (draft: sequence pixels; asset: its pixels) zooms in. ${MAX_IMAGES_PER_CALL} per call, ${imageLimit} per run.`,
    parameters: z.object({
      source: frameSourceSchema,
      region: regionSchema.optional(),
    }),
    effect: "read",
    tier: "auto",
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
              view = await sheetImages(source, signal);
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
            source.kind === "sheet" ? " (region ignored: use seconds to zoom)" : ", zoomed";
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
