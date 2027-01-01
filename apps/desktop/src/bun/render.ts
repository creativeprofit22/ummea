// Renders a sequence to MP4 in one FFmpeg pass: sources composited in the filter graph, graphics
// drawn at output size (tilted, softened and motion-blurred ones on the graphics card) and piped in through stdin, audio loudness-normalised in two passes.
import { rmSync } from "node:fs";
import os from "node:os";
import {
  compileRenderPlan,
  DEFAULT_BUILD,
  fitsNvenc,
  itemAssetId,
  leaderAttacher,
  motionBlurFrom,
  NO_MOTION_BLUR,
  planSize,
  projectStyle,
  RenderPlanError,
  withoutFocus,
  type DecodeMode,
  type Encoder,
  type EncoderCandidate,
  type MediaInfo,
  type OverlayItem,
  type Project,
  type RenderPlan,
  type ReadonlyStylePreset,
  type Sequence,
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
} from "./ffmpeg";
import { type Card, CPU, labelOf, onCard } from "./gpu";
import { cardSuspect, decodeFault, decodeMode } from "./render-decode";
import { registerFonts } from "./render-fonts";
import { gradeLut } from "./render-grade";
import { grainFile } from "./render-grain";
import { graphicsFrames, stackedFrames } from "./render-graphics";
import { usesCard } from "./render-graphics-card";
import { movesUnstreaked, moving, withoutHeld } from "./render-graphics-items";
import { type Calibration, measure } from "./render-measure";
import { ms, type RenderOptions, STALL_MS } from "./render-shared";
import { prepareStretch } from "./render-stretch";
import type { Tools } from "./toolchain";

const MAX_RENDERS = 1;

type RenderResult = {
  ms: number;
  width: number;
  height: number;
  encoder: Encoder;
  build: EncoderCandidate["build"];
  graphicsDraws: number;
  // CPU, or labelOf the card that such graphics were drawn on.
  drawnBy: string;
  // What the finished file was made with: "card" allows card decoding, even if no clip suited it.
  decode: DecodeMode;
  // Advice only (ducking that missed its depth); never a failure.
  notes: string[];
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

function usedAssetIds(project: Project, sequenceId: string): string[] {
  const tracks = project.sequences.find((s) => s.id === sequenceId)?.tracks ?? [];
  const ids = tracks.flatMap((t) => t.items.map(itemAssetId));
  return [...new Set(ids.filter((id) => id !== null))];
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
      if (!asset)
        throw new RenderPlanError(
          "missing_media",
          `asset ${id} is used on the timeline but missing from the project`,
        );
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

type BlurOptions = Pick<RenderOptions, "motionBlur" | "exportBlur" | "quality">;

const blursAsExport = (options: BlurOptions) =>
  options.quality === "export" || options.exportBlur === true;

// Only exports and exportBlur drafts read style.motion; other drafts skip blur, which is why motion
// is in NOT_IN_DRAFTS.
export function motionBlurFor(options: BlurOptions, style: ReadonlyStylePreset) {
  return (
    options.motionBlur ?? (blursAsExport(options) ? motionBlurFrom(style.motion) : NO_MOTION_BLUR)
  );
}

// An export whose preset turns blur off still blurs items that opt in, at the default "auto" sample
// count, with every other item drawn sharp. An explicit options.motionBlur always wins.
export function graphicsBlurFor(
  options: BlurOptions,
  style: ReadonlyStylePreset,
  items: readonly OverlayItem[],
) {
  const blur = motionBlurFor(options, style);
  const optIn =
    blursAsExport(options) &&
    options.motionBlur === undefined &&
    blur.samples <= 1 &&
    items.some((i) => i.kind === "graphics" && i.motionBlur === true);
  return optIn
    ? {
        blur: motionBlurFrom({ ...style.motion, blurSamples: "auto" }),
        blurByDefault: false,
      }
    : { blur, blurByDefault: true };
}

// What a draft of this size encodes with now: the proven NVENC, else libx264. Reads the choice
// exports share, so a failure in either moves both to libx264.
export async function draftEncoder(
  size: { width: number; height: number },
  { toolsDir, log }: Pick<RenderOptions, "toolsDir" | "log">,
): Promise<EncoderCandidate> {
  if (process.env.UMMEA_GPU !== "off" && fitsNvenc(size)) {
    const { encoder, build } = await chooseEncoder({ settings: encoderSettings(), toolsDir, log });
    if (encoder === "h264_nvenc") return { encoder, build };
  }
  return { encoder: "libx264", build: DEFAULT_BUILD };
}

// Drafts streak soft particles as their export will, so both show the same.
export function streakFor(
  options: BlurOptions,
  style: ReadonlyStylePreset,
  items: readonly OverlayItem[],
) {
  return graphicsBlurFor({ ...options, quality: "export" }, style, items);
}

// Whether anything of these kinds moves while the shutter is open, so its frames are averaged.
function blursInMotion(
  sequence: Sequence,
  options: BlurOptions,
  style: ReadonlyStylePreset,
  kinds: readonly OverlayItem["kind"][],
  moves = moving,
): boolean {
  const withLeader = leaderAttacher(
    sequence.tracks.flatMap((t) => t.items),
    // Focus is held through the shutter, so changing it never blurs.
    sequence.camera && withoutFocus(sequence.camera),
  );
  const items = sequence.tracks
    .filter((t) => t.kind !== "audio" && !t.hidden)
    .flatMap((t) => t.items)
    .filter((i) => i.kind === "graphics" || i.kind === "caption");
  const { blur, blurByDefault } = graphicsBlurFor(options, style, items);
  const blurred = (i: OverlayItem) =>
    (i.kind === "graphics" ? i.motionBlur : undefined) ?? blurByDefault;
  return (
    blur.samples > 1 &&
    items.some((i) => kinds.includes(i.kind) && blurred(i) && moves(withoutHeld(withLeader(i))))
  );
}

// Whether an export would blur a moving graphic that a draft shows sharp. Soft particles streak in both.
export const exportBlursGraphics = (sequence: Sequence, style: ReadonlyStylePreset): boolean =>
  blursInMotion(sequence, { quality: "export" }, style, ["graphics"], movesUnstreaked);

// Whether any of its frames are put together on the graphics card. For a draft without
// exportBlur it is usesCard alone. Names the draft.
export const rendersOnCard = (
  sequence: Sequence,
  options: BlurOptions,
  style: ReadonlyStylePreset,
): boolean =>
  usesCard(sequence) || blursInMotion(sequence, options, style, ["graphics", "caption"]);

async function encodeOnce(
  plan: RenderPlan,
  { measured, keyGainsDb }: Calibration,
  tools: Tools,
  options: RenderOptions,
  style: ReadonlyStylePreset,
  card: Card | null,
) {
  const threads = Math.max(1, Math.floor(os.availableParallelism() / 2));
  const g = plan.graphics;
  const blur = g && graphicsBlurFor(options, style, g.items);
  const streak = g && streakFor(options, style, g.items);
  const source =
    g && blur && streak
      ? stackedFrames(
          g.layers.map((items, k) =>
            graphicsFrames({
              ...blur,
              streak,
              items,
              light: g.lights[k],
              startFrame: g.startFrame,
              endFrame: g.endFrame,
              width: plan.width,
              height: plan.height,
              signal: options.signal,
              style,
              lottie: g.lottie,
              textures: g.textures,
              fps: g.fps,
              reference: options.graphicsReference ?? false,
              card,
            }),
          ),
        )
      : null;
  let stderr = "";
  await runFfmpeg(tools.ffmpeg, plan.args({ measured, threads, keyGainsDb }), {
    label: `render ${options.quality}`,
    log: options.log,
    signal: options.signal,
    belowNormal: true,
    stallMs: STALL_MS,
    ...(source ? { input: source.frames } : {}),
    ...(options.onSpawn ? { onSpawn: options.onSpawn } : {}),
    onStderr: (text) => (stderr = (stderr + text).slice(0, 16_384)),
  });
  const fault = decodeFault(stderr);
  // Software decoder errors are accepted: damaged footage still gives a video.
  if (fault && plan.cardInputs.length > 0)
    throw new FfmpegError("failed", `card decoding failed: ${fault}`, stderr, "decode");
  if (source) {
    const s = source.stats();
    const f = (n: number) => Math.round(n);
    options.log(
      `render graphics: ${s.draws} draws, ${s.itemDraws} item draws, draw ${f(s.drawMs)} ms, read ${f(s.readMs)} ms, blend ${f(s.blendMs)} ms`,
    );
  }
  return { plan, draws: source?.draws() ?? 0, fault };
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
    const style = options.style ?? projectStyle(project);
    const grade = gradeLut(style.colour.grade, options.cacheDir, log);
    const sequence = project.sequences.find((s) => s.id === sequenceId);
    // An unknown sequence is left for compileRenderPlan to report.
    const size = sequence && planSize(sequence, options.frame ?? null, quality);
    const choose = async () => {
      if (quality === "export")
        return chooseEncoder({ settings: encoderSettings(), toolsDir: options.toolsDir, log });
      const choice = await draftEncoder(size ?? { width: 0, height: 0 }, options);
      return { ...choice, tools: await toolsFor(choice.build, options.toolsDir) };
    };
    let { encoder, build, tools }: EncoderCandidate & { tools: Tools } = await choose();
    const media = await probeAll(project, sequenceId, tools.ffprobe, options);
    const grain = size && grainFile(style.grain, size, options.cacheDir, log);
    // Reassigned below, so the lookup must read the tools chosen here.
    const chosen = tools;
    let decode =
      options.decode ??
      (sequence ? await decodeMode(sequence, async () => chosen, log) : "software");
    const planWith = (enc: Encoder, stretched?: ReadonlyMap<string, string>) =>
      compileRenderPlan({
        project,
        sequenceId,
        media,
        quality,
        encoder: enc,
        outPath: options.outPath,
        loudness: style.mix,
        grade,
        grain: grain ?? null,
        palette: style.colour.palette,
        decode,
        ...(stretched ? { stretched } : {}),
        ...(options.frame ? { frame: options.frame } : {}),
        ...(options.range ? { range: options.range } : {}),
      });
    // Measured outside the fallback: a failed audio pass says nothing about the video encoder.
    const draft = planWith(encoder);
    // Stretched sound is cached under DEFAULT_BUILD's name, so that build always decodes it.
    const stretchTools = draft.stretchJobs.length
      ? await toolsFor(DEFAULT_BUILD, options.toolsDir)
      : tools;
    const { stretched, notes } = await prepareStretch(draft.stretchJobs, stretchTools, options);
    const plan = stretched.size ? planWith(encoder, stretched) : draft;
    const calibration = await measure(plan, tools, options, style);
    let current = plan;
    const suspect = cardSuspect(log);
    // Why the chosen encoder was dropped for this render, until libx264 shows it was at fault.
    let encoderFailure: string | null = null;
    const encode = async (card: Card | null) => {
      const drawnBy = card ? labelOf(card) : CPU;
      // Software decoding is tried first, with the same encoder: only a failure that remains can be
      // the encoder's. Each pass takes away one of the two, so this ends.
      for (;;) {
        try {
          const made = await encodeOnce(current, calibration, tools, options, style, card);
          suspect.softwareFinished(made.fault);
          if (encoderFailure) await demoteEncoder(encoderFailure);
          return { ...made, drawnBy };
        } catch (error) {
          if (!(error instanceof FfmpegError)) throw error;
          const { failure } = error;
          if (current.cardInputs.length > 0 && failure && failure !== "input") {
            suspect.failed(error, current.cardInputs);
            decode = "software";
          } else {
            suspect.softwareFailed(error);
            if (failure !== "exit" || encoder === "libx264") throw error;
            encoderFailure = `${encoder} render failed: ${error.message}`;
            log(`${encoder} render failed, rendering again with libx264`);
            tools = await toolsFor(DEFAULT_BUILD, options.toolsDir);
            encoder = "libx264";
            build = DEFAULT_BUILD;
          }
          rmSync(options.outPath, { force: true });
          current = planWith(encoder, stretched);
        }
      }
    };
    const result =
      sequence && !options.graphicsReference && rendersOnCard(sequence, options, style)
        ? await onCard({ log, card: encode, cpu: () => encode(null) })
        : await encode(null);
    const out = {
      ms: ms(started),
      width: result.plan.width,
      height: result.plan.height,
      encoder,
      build,
      graphicsDraws: result.draws,
      drawnBy: result.drawnBy,
      decode,
      notes: [...notes, ...calibration.notes],
    };
    log(
      `render ${quality} done in ${out.ms} ms, ${out.width}x${out.height}, encoder ${encoder}, ${out.graphicsDraws} graphics draws${out.drawnBy === CPU ? "" : ` on ${out.drawnBy}`}`,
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
