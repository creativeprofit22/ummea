// Renders a sequence to MP4 in one FFmpeg pass: sources composited in the filter graph, graphics
// drawn by CPU Skia at output size and piped in through stdin, audio loudness-normalised in two passes.
import { existsSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import {
  compileRenderPlan,
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  drawGraphicsFrame,
  motionBlurFrom,
  NO_MOTION_BLUR,
  parseLoudnorm,
  transformAt,
  type Encoder,
  type LoudnessMeasured,
  type MediaInfo,
  type MotionBlur,
  type OverlayItem,
  type Progress,
  type Project,
  type RenderPlan,
  type ReadonlyStylePreset,
  type RenderQuality,
} from "@ummea/core";
import {
  FfmpegError,
  chooseEncoder,
  demoteEncoder,
  encoderSettings,
  probeMedia,
  runFfmpeg,
  toolsFor,
  type Log,
  type RunOptions,
} from "./ffmpeg";
import type { Tools } from "./toolchain";

const MAX_RENDERS = 1;
const STALL_MS = 60_000;
const CACHE_BYTES = 256 * 1024 * 1024;
const MEASURE_TAIL = 65_536;

export type RenderOptions = {
  quality: RenderQuality;
  outPath: string;
  toolsDir: string;
  log: Log;
  // Loudness and export blur come from it; unset uses the default preset.
  style?: ReadonlyStylePreset;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
  onSpawn?: (pid: number) => void;
  // Unset: drafts get none, exports get the style's blur.
  motionBlur?: MotionBlur;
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

// Shipped with the app (assets/fonts, OFL), so text renders the same on every machine.
export const FONT_FAMILY = "Liberation Sans";
const FONT_FILE = "LiberationSans-Regular.ttf";
// Bundled build copies it next to the main script; dev and tests read it from assets.
const FONT_PATHS = [
  join(import.meta.dir, "fonts", FONT_FILE),
  join(import.meta.dir, "../../assets/fonts", FONT_FILE),
];

let fontsReady = false;
function registerFonts(log: Log): void {
  if (fontsReady) return;
  const path = FONT_PATHS.find((p) => existsSync(p));
  if (!path || !GlobalFonts.registerFromPath(path, FONT_FAMILY))
    throw new Error(`render font failed to load: ${path ?? FONT_PATHS.join(" or ")}`);
  fontsReady = true;
  log(`render font loaded: ${path}`);
}

type FrameSource = { frames: AsyncGenerator<Uint8Array>; draws: () => number };

// Sub-frame offsets in frames, fixed per sample (diffusion-studio-2 @9186df4 encoder.mjs:41-57,
// blobbies runtime.mjs:72-78): centred straddles the frame; "frame" opens at it, so hits land clean.
function blurOffsets(blur: MotionBlur): number[] {
  const n = blur.samples;
  return Array.from({ length: n }, (_, s) =>
    blur.start === "frame" ? (blur.shutter * (s + 0.5)) / n : blur.shutter * ((s + 0.5) / n - 0.5),
  );
}

const keyOf = (shown: readonly OverlayItem[], frame: number) =>
  shown
    .map((i) =>
      i.keyframes?.length ? `${i.id}@${Object.values(transformAt(i, frame)).join(":")}` : i.id,
    )
    .join(",");

// Pull-based: a frame is drawn only when FFmpeg takes the previous one. Frames showing the same
// items at the same keyframed values reuse one buffer, so a still title is drawn once, not once
// per frame, and a fade redraws only while it moves. With motion blur, only frames whose keyed
// values change inside the shutter are sub-sampled; which items show is still the output frame's.
export function graphicsFrames(
  items: readonly OverlayItem[],
  endFrame: number,
  width: number,
  height: number,
  signal?: AbortSignal,
  blur: MotionBlur = NO_MOTION_BLUR,
): FrameSource {
  let draws = 0;
  const offsets = blur.samples > 1 ? blurOffsets(blur) : [];
  async function* frames() {
    const ctx = createCanvas(width, height).getContext("2d");
    const empty = new Uint8Array(width * height * 4);
    const cache = new Map<string, Uint8Array>();
    let accA: Uint32Array | null = null;
    let accC: Uint32Array | null = null;
    // getImageData gives straight alpha; canvas.data() is premultiplied, which FFmpeg's rgba
    // input would darken twice.
    const draw = (shown: readonly OverlayItem[], at: number) => {
      drawGraphicsFrame(ctx, shown, width, height, FONT_FAMILY, at);
      draws++;
      const data = ctx.getImageData(0, 0, width, height).data;
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    };
    const remember = (key: string, pixels: Uint8Array) => {
      if ((cache.size + 1) * pixels.length > CACHE_BYTES) cache.delete(cache.keys().next().value!);
      cache.set(key, pixels);
    };
    // Premultiplied integer average, so transparent samples add no dark fringe and identical
    // samples return the exact input pixels.
    const average = (shown: readonly OverlayItem[], frame: number, subKeys: string[]) => {
      accA ??= new Uint32Array(width * height);
      accC ??= new Uint32Array(width * height * 3);
      accA.fill(0);
      accC.fill(0);
      for (let s = 0; s < subKeys.length;) {
        let weight = 1;
        while (subKeys[s + weight] === subKeys[s]) weight++;
        const px = draw(shown, frame + offsets[s]!);
        for (let p = 0, c = 0; p < px.length; p += 4, c += 3) {
          const a = px[p + 3]! * weight;
          if (a === 0) continue;
          accA[p >> 2]! += a;
          accC[c]! += px[p]! * a;
          accC[c + 1]! += px[p + 1]! * a;
          accC[c + 2]! += px[p + 2]! * a;
        }
        s += weight;
      }
      const n = subKeys.length;
      const out = new Uint8Array(width * height * 4);
      for (let p = 0, c = 0; p < out.length; p += 4, c += 3) {
        const a = accA[p >> 2]!;
        if (a === 0) continue;
        out[p] = Math.round(accC[c]! / a);
        out[p + 1] = Math.round(accC[c + 1]! / a);
        out[p + 2] = Math.round(accC[c + 2]! / a);
        out[p + 3] = Math.round(a / n);
      }
      return out;
    };
    for (let frame = 0; frame < endFrame; frame++) {
      if (signal?.aborted) return;
      const shown = items.filter((i) => i.range.in.value <= frame && frame < i.range.out.value);
      if (shown.length === 0) {
        yield empty;
        continue;
      }
      let key = keyOf(shown, frame);
      let at = frame;
      let subKeys: string[] | null = null;
      if (offsets.length > 0 && shown.some((i) => i.keyframes?.length)) {
        const keys = offsets.map((o) => keyOf(shown, frame + o));
        if (keys.every((k) => k === keys[0])) {
          // Still across the shutter: one plain draw, sharing the cache with unblurred frames.
          key = keys[0]!;
          at = frame + offsets[0]!;
        } else subKeys = keys;
      }
      const cacheKey = subKeys ? subKeys.join("|") : key;
      let pixels = cache.get(cacheKey);
      if (!pixels) {
        pixels = subKeys ? average(shown, frame, subKeys) : draw(shown, at);
        remember(cacheKey, pixels);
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

// Runs a loudnorm print_format=json pass and parses its result; null when silent or unparseable.
export async function measureLoudness(
  ffmpeg: string,
  args: string[],
  options: Omit<RunOptions, "logLevel" | "onStderr">,
): Promise<LoudnessMeasured | null> {
  let tail = "";
  await runFfmpeg(ffmpeg, args, {
    ...options,
    logLevel: "info",
    onStderr: (text) => (tail = (tail + text).slice(-MEASURE_TAIL)),
  });
  return parseLoudnorm(tail);
}

async function measure(plan: RenderPlan, tools: Tools, options: RenderOptions) {
  const args = plan.measureArgs();
  if (!args) return null;
  const measured = await measureLoudness(tools.ffmpeg, args, {
    label: "loudness measure",
    log: options.log,
    signal: options.signal,
    belowNormal: true,
    stallMs: STALL_MS,
  });
  options.log(
    measured
      ? `loudness measured I=${measured.inputI} LUFS TP=${measured.inputTp} dBTP`
      : "no loudnorm result; single-pass loudnorm",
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
    loudness: (options.style ?? DEFAULT_STYLE_PRESET).mix,
  });

async function encodeOnce(
  plan: RenderPlan,
  measured: Awaited<ReturnType<typeof measure>>,
  tools: Tools,
  options: RenderOptions,
) {
  const threads = Math.max(1, Math.floor(os.availableParallelism() / 2));
  const g = plan.graphics;
  const blur =
    options.motionBlur ??
    (options.quality === "export"
      ? motionBlurFrom((options.style ?? DEFAULT_STYLE_PRESET).motion)
      : NO_MOTION_BLUR);
  const source = g
    ? graphicsFrames(g.items, g.endFrame, plan.width, plan.height, options.signal, blur)
    : null;
  await runFfmpeg(tools.ffmpeg, plan.args({ measured, threads }), {
    label: `render ${options.quality}`,
    log: options.log,
    signal: options.signal,
    belowNormal: true,
    stallMs: STALL_MS,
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
    let tools = await toolsFor(DEFAULT_BUILD, options.toolsDir);
    if (quality === "export") {
      const choice = await chooseEncoder({
        settings: encoderSettings(),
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
