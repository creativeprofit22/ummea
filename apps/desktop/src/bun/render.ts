// Renders a sequence to MP4 in one FFmpeg pass: sources composited in the filter graph, graphics
// drawn by CPU Skia at output size and piped in through stdin, audio loudness-normalised in two passes.
import { existsSync, rmSync } from "node:fs";
import os from "node:os";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import {
  compileRenderPlan,
  drawGraphicsFrame,
  parseLoudnorm,
  settingsSchema,
  transformAt,
  type Encoder,
  type LoudnessTarget,
  type MediaInfo,
  type OverlayItem,
  type Progress,
  type Project,
  type RenderPlan,
  type RenderQuality,
  type Settings,
} from "@ummea/core";
import {
  FfmpegError,
  chooseEncoder,
  demoteEncoder,
  probeMedia,
  runFfmpeg,
  toolsFor,
  type Log,
} from "./ffmpeg";
import type { Tools } from "./toolchain";

export const MAX_RENDERS = 1;
const STALL_MS = 60_000;
const CACHE_BYTES = 256 * 1024 * 1024;
const MEASURE_TAIL = 65_536;

export type RenderOptions = {
  quality: RenderQuality;
  outPath: string;
  toolsDir: string;
  log: Log;
  loudness?: LoudnessTarget;
  settings?: Settings;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
  stallMs?: number;
  onSpawn?: (pid: number) => void;
};

export type RenderResult = {
  ms: number;
  width: number;
  height: number;
  encoder: Encoder;
  graphicsDraws: number;
};

// ---- one render at a time ----
let active = 0;
const waiting: (() => void)[] = [];

async function acquire(log: Log, signal?: AbortSignal): Promise<void> {
  if (active < MAX_RENDERS) {
    active++;
    return;
  }
  log(`render queued behind ${active + waiting.length}`);
  await new Promise<void>((resolve, reject) => {
    const go = () => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    };
    const cancel = () => {
      waiting.splice(waiting.indexOf(go), 1);
      reject(new FfmpegError("cancelled", "render cancelled while queued"));
    };
    waiting.push(go);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

function release(): void {
  const next = waiting.shift();
  if (next) next();
  else active--;
}

let fontsReady = false;
function registerFonts(log: Log): void {
  if (fontsReady) return;
  fontsReady = true;
  const arial = "C:\\Windows\\Fonts\\arial.ttf";
  if (existsSync(arial) && !GlobalFonts.registerFromPath(arial, "Arial"))
    log(`render font failed to load: ${arial}`);
}

export type FrameSource = { frames: AsyncGenerator<Uint8Array>; draws: () => number };

// Pull-based: a frame is drawn only when FFmpeg takes the previous one. Frames showing the same
// items at the same keyframed values reuse one buffer, so a still title is drawn once, not once
// per frame, and a fade redraws only while it moves.
export function graphicsFrames(
  items: readonly OverlayItem[],
  endFrame: number,
  width: number,
  height: number,
  signal?: AbortSignal,
): FrameSource {
  let draws = 0;
  async function* frames() {
    const ctx = createCanvas(width, height).getContext("2d");
    const empty = new Uint8Array(width * height * 4);
    const cache = new Map<string, Uint8Array>();
    for (let frame = 0; frame < endFrame; frame++) {
      if (signal?.aborted) return;
      const shown = items.filter((i) => i.range.in.value <= frame && frame < i.range.out.value);
      if (shown.length === 0) {
        yield empty;
        continue;
      }
      const key = shown
        .map((i) =>
          i.keyframes?.length ? `${i.id}@${Object.values(transformAt(i, frame)).join(":")}` : i.id,
        )
        .join(",");
      let pixels = cache.get(key);
      if (!pixels) {
        drawGraphicsFrame(ctx, shown, width, height, "Arial", frame);
        draws++;
        // getImageData gives straight alpha; canvas.data() is premultiplied, which FFmpeg's
        // rgba input would darken twice.
        const data = ctx.getImageData(0, 0, width, height).data;
        pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if ((cache.size + 1) * pixels.length > CACHE_BYTES)
          cache.delete(cache.keys().next().value!);
        cache.set(key, pixels);
      }
      yield pixels;
    }
  }
  return { frames: frames(), draws: () => draws };
}

function usedAssetIds(project: Project, sequenceId: string): string[] {
  const ids = new Set<string>();
  for (const track of project.sequences.find((s) => s.id === sequenceId)?.tracks ?? [])
    for (const item of track.items) {
      if ((item.kind === "video" || item.kind === "audio") && item.source.kind === "asset")
        ids.add(item.source.assetId);
      if (item.kind === "image") ids.add(item.assetId);
    }
  return [...ids];
}

async function probeAll(
  project: Project,
  sequenceId: string,
  ffprobe: string,
  options: RenderOptions,
): Promise<Map<string, MediaInfo>> {
  const byPath = new Map<string, Promise<MediaInfo>>();
  const media = new Map<string, MediaInfo>();
  await Promise.all(
    usedAssetIds(project, sequenceId).map(async (id) => {
      const asset = project.assets.find((a) => a.id === id);
      if (!asset) return;
      let info = byPath.get(asset.path);
      if (!info) {
        info = probeMedia(ffprobe, asset.path, { log: options.log, signal: options.signal });
        byPath.set(asset.path, info);
      }
      media.set(id, await info);
    }),
  );
  return media;
}

const ms = (started: number) => Math.round(performance.now() - started);

async function measure(plan: RenderPlan, tools: Tools, options: RenderOptions) {
  const args = plan.measureArgs();
  if (!args) return null;
  let tail = "";
  await runFfmpeg(tools.ffmpeg, args, {
    label: "loudness measure",
    log: options.log,
    signal: options.signal,
    belowNormal: true,
    logLevel: "info",
    stallMs: options.stallMs ?? STALL_MS,
    onStderr: (text) => (tail = (tail + text).slice(-MEASURE_TAIL)),
  });
  const measured = parseLoudnorm(tail);
  options.log(
    measured
      ? `loudness measured I=${measured.inputI} LUFS TP=${measured.inputTp} dBTP`
      : "loudness measure found silence; single-pass loudnorm",
  );
  return measured;
}

const planFor = (
  project: Project,
  sequenceId: string,
  media: Map<string, MediaInfo>,
  encoder: Encoder,
  options: RenderOptions,
) =>
  compileRenderPlan({
    project,
    sequenceId,
    media,
    quality: options.quality,
    encoder,
    outPath: options.outPath,
    ...(options.loudness ? { loudness: options.loudness } : {}),
  });

async function encodeOnce(
  plan: RenderPlan,
  measured: Awaited<ReturnType<typeof measure>>,
  tools: Tools,
  options: RenderOptions,
) {
  const threads = Math.max(1, Math.floor(os.availableParallelism() / 2));
  const g = plan.graphics;
  const source = g
    ? graphicsFrames(g.items, g.endFrame, plan.width, plan.height, options.signal)
    : null;
  await runFfmpeg(tools.ffmpeg, plan.args({ measured, threads }), {
    label: `render ${options.quality}`,
    log: options.log,
    signal: options.signal,
    belowNormal: true,
    stallMs: options.stallMs ?? STALL_MS,
    ...(source ? { input: source.frames } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    ...(options.onSpawn ? { onSpawn: options.onSpawn } : {}),
  });
  return { plan, draws: source?.draws() ?? 0 };
}

export async function render(
  project: Project,
  sequenceId: string,
  options: RenderOptions,
): Promise<RenderResult> {
  const { log, quality } = options;
  await acquire(log, options.signal);
  const started = performance.now();
  try {
    registerFonts(log);
    let encoder: Encoder = "libx264";
    let tools = await toolsFor("8.1.2", options.toolsDir);
    if (quality === "export") {
      const choice = await chooseEncoder({
        settings: options.settings ?? settingsSchema.parse({}),
        toolsDir: options.toolsDir,
        log,
      });
      encoder = choice.encoder;
      tools = choice.tools;
    }
    const media = await probeAll(project, sequenceId, tools.ffprobe, options);
    // Measured outside the fallback: a failed audio pass says nothing about the video encoder.
    const measured = await measure(
      planFor(project, sequenceId, media, encoder, options),
      tools,
      options,
    );
    let result;
    try {
      const plan = planFor(project, sequenceId, media, encoder, options);
      result = await encodeOnce(plan, measured, tools, options);
    } catch (error) {
      if (!(error instanceof FfmpegError) || error.code !== "failed" || encoder === "libx264")
        throw error;
      rmSync(options.outPath, { force: true });
      const fallback = await demoteEncoder(`${encoder} render failed: ${error.message}`);
      encoder = fallback.encoder;
      const plan = planFor(project, sequenceId, media, encoder, options);
      result = await encodeOnce(plan, measured, fallback.tools, options);
    }
    const out = {
      ms: ms(started),
      width: result.plan.width,
      height: result.plan.height,
      encoder,
      graphicsDraws: result.draws,
    };
    log(
      `render ${quality} done in ${out.ms} ms, ${out.width}x${out.height}, encoder ${encoder}, ${out.graphicsDraws} graphics draws`,
    );
    return out;
  } catch (error) {
    // FFmpeg -y creates the output at start; a failed or cancelled render leaves no partial file.
    rmSync(options.outPath, { force: true });
    log(`render ${quality} failed after ${ms(started)} ms: ${(error as Error).message}`);
    throw error;
  } finally {
    release();
  }
}
