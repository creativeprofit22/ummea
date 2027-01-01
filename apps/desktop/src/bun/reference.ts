// Measures a reference video (docs/research/look.md "Reading a reference video into a preset draft"):
// shot lengths, six colour swatches, grade hints and motion energy, from one FFmpeg decode plus TS maths.
// The maths lives in reference-colour.ts, reference-motion.ts and reference-look.ts; FFmpeg arguments and the
// extra passes in reference-decode.ts, reference-elements-pass.ts, reference-edges-pass.ts and reference-range.ts.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Runner } from "./analyse";
import { FfmpegError, runFfmpeg, type Log } from "./ffmpeg";
import { cameraMoves, fitSimilarity, parseTrf, type ShotCamera } from "./reference-camera";
import { readMatchedCuts } from "./reference-cuts";
import { CUDA_FRAMES, referenceArgs, sampleRate, type Decode } from "./reference-decode";
import { edgeWindows, type FastEdges } from "./reference-edges";
import { EDGE_RATE, measureEdges } from "./reference-edges-pass";
import {
  elementsSize,
  type ShotElements,
  type SurfaceReading,
  withoutFaint,
} from "./reference-elements";
import {
  cameraRate,
  cameraSize,
  elementsRate,
  flatShots,
  runElements,
  trackElements,
} from "./reference-elements-pass";
import {
  accentSwatches,
  gradeHints,
  kmeansLab,
  round,
  samplePixels,
  type GradeHints,
  type Swatch,
} from "./reference-colour";
import { motionTiming, type MotionTiming } from "./reference-look";
import {
  beatSpacing,
  findBeats,
  findGradual,
  mergeCuts,
  motionEnergy,
  parseMetadataCuts,
  shotLengths,
  shotStats,
  type Energy,
  type ShotStats,
} from "./reference-motion";
import type { ElementBasis } from "./reference-range";

export {
  accentSwatches,
  byAccentRank,
  kmeansLab,
  rgbToLab,
  samplePixels,
  type GradeHints,
  type Lab,
  type Pixels,
  type Swatch,
} from "./reference-colour";
export {
  CUDA_FRAMES,
  cutFramesFilter,
  cutFramesOutput,
  framesFilter,
  referenceArgs,
  sampleRate,
  type CudaFrames,
  type Decode,
} from "./reference-decode";
export { diffStyle, draftPalette, lookDraft, mergeStyle, patchStyle } from "./reference-look";
export {
  beatSpacing,
  findBeats,
  findGradual,
  mergeCuts,
  motionEnergy,
  motionSteps,
  parseMetadataCuts,
  shotLengths,
  shotStats,
  type Energy,
  type ShotStats,
} from "./reference-motion";
export {
  measureElements,
  measureRange,
  measureStill,
  type ElementBasis,
  type RangeReading,
} from "./reference-range";

// Part of the reference cache name: bump when the filter, sampling or any maths changes here, in a reference-*.ts
// file imported above, or in the files those are built from (such as reference-shading.ts).
export const REFERENCE_VERSION = 21;
// A cuda run with no progress for this long is treated as failed and retried on the CPU.
const CUDA_STALL_MS = 15_000;

export type ReferenceMeasure = {
  durationS: number;
  cutsS: number[];
  shotsS: number[];
  shotS: ShotStats;
  // Moments inside a shot where something new starts moving; spacing is time since the shot start or last beat.
  beatsS: number[];
  beatS: ShotStats;
  swatches: Swatch[];
  // 0-2 small vivid colours far from every swatch, by share.
  accents: Swatch[];
  grade: GradeHints;
  energy: Energy;
  // Only when asked for (MeasureOptions.elements); shots with no elements are left out.
  elements?: ShotElements[];
  // With elements: what they were tracked with, so a draft can be measured the same way.
  elementBasis?: ElementBasis;
  // With elements: stroke width, grain and motion timing of the flat shots, where measurable.
  surface?: SurfaceReading;
  timing?: MotionTiming;
  // With elements and a source frame rate: whether fast moves are sharp or motion-blurred, in any shot.
  fastEdges?: FastEdges;
  // With elements: whole-frame moves of footage and textured shots; flat and still shots are left out.
  camera?: ShotCamera[];
};

// One cuda failure sends every later reference to the CPU for the rest of the launch.
let cudaFailed = false;

export const referenceDecode = (platform: string = process.platform): Decode =>
  platform === "win32" && !cudaFailed ? "cuda" : "cpu";

export function resetReferenceDecode() {
  cudaFailed = false;
}

type MeasureOptions = {
  durationS: number;
  // Upright source size; when set, the measure also lists each shot's flat-colour elements and camera moves.
  elements?: { width: number; height: number };
  // The source's frame rate; the sharp-or-blurred reading (with elements) needs it.
  sourceRate?: number;
  tmpDir: string;
  run?: Runner;
  signal?: AbortSignal;
  log?: Log;
  // The path to try first; cuda falls back to cpu once on failure.
  decode?: Decode;
  // The source's MediaInfo.video.assumeBt709.
  assumeBt709?: boolean;
};

export async function measureReference(
  ffmpeg: string,
  source: string,
  options: MeasureOptions,
): Promise<{ measure: ReferenceMeasure; decode: Decode }> {
  const first = options.decode ?? referenceDecode();
  if (first === "cpu")
    return { measure: await measureOnce(ffmpeg, source, options, "cpu"), decode: "cpu" };
  try {
    return { measure: await measureOnce(ffmpeg, source, options, "cuda"), decode: "cuda" };
  } catch (error) {
    if (!(error instanceof FfmpegError) || error.code !== "failed") throw error;
    cudaFailed = true;
    options.log?.(`reference cuda decode failed, retrying on cpu: ${error.message}`);
    return { measure: await measureOnce(ffmpeg, source, options, "cpu"), decode: "cpu" };
  }
}

async function measureOnce(
  ffmpeg: string,
  source: string,
  options: MeasureOptions,
  decode: Decode,
): Promise<ReferenceMeasure> {
  const { durationS, tmpDir, run = runFfmpeg, signal, log, assumeBt709, sourceRate } = options;
  const work = mkdtempSync(join(tmpDir, "reference-"));
  try {
    const frames = join(work, "frames.rgb");
    const elementFrames = join(work, "elements.rgb");
    const trf = join(work, "camera.trf");
    const size = options.elements && elementsSize(options.elements.width, options.elements.height);
    const camSize = options.elements && cameraSize(options.elements.width, options.elements.height);
    let stderr = "";
    const gpu = decode === "cuda";
    // Both decodes finish before anything throws, so the work folder is never removed under a running FFmpeg.
    const [main, side] = await Promise.allSettled([
      run(ffmpeg, referenceArgs(source, durationS, frames, decode, CUDA_FRAMES, assumeBt709), {
        label: "reference",
        logLevel: "info",
        onStderr: (text) => (stderr += text),
        // Progress events re-arm the stall timer, so this catches a hung GPU, not a long clip.
        ...(gpu && { stallMs: CUDA_STALL_MS, onProgress: () => {} }),
        signal,
        log,
      }),
      size &&
        camSize &&
        runElements(
          ffmpeg,
          source,
          durationS,
          elementFrames,
          size,
          trf,
          camSize,
          run,
          signal,
          log,
          assumeBt709,
        ),
    ]);
    if (main.status === "rejected") throw main.reason;
    if (side.status === "rejected") {
      const error = side.reason as Error;
      // Not a decode-path failure: a plain error so it never sends later references to the CPU.
      throw error instanceof FfmpegError && error.code === "failed"
        ? new Error(error.message)
        : error;
    }
    const cam = side.value;
    const rgb = new Uint8Array(readFileSync(frames));
    const rate = sampleRate(durationS);
    const matched = await readMatchedCuts(frames, durationS, log, signal);
    const hard = mergeCuts([...parseMetadataCuts(stderr), ...matched], durationS);
    const cutsS = mergeCuts([...hard, ...findGradual(rgb, rate, hard)], durationS);
    const shotsS = shotLengths(cutsS, round(durationS, 3));
    const beatsS = findBeats(rgb, rate, cutsS);
    const pixels = samplePixels(rgb);
    const swatches = kmeansLab(pixels);
    const accents = accentSwatches(pixels, swatches);
    const flat = size ? flatShots(rgb, rate, cutsS, [...swatches, ...accents]) : [];
    const isFlat = (shot: number) => flat[shot] === true;
    const tracked =
      size &&
      trackElements(elementFrames, size, durationS, cutsS, swatches, accents, { faint: isFlat });
    const fastEdges =
      options.elements &&
      size &&
      tracked &&
      sourceRate &&
      (await measureEdges(ffmpeg, source, {
        windows: edgeWindows(tracked.tracks, { rate: elementsRate(durationS), cutsS, durationS }),
        size: options.elements,
        rate: Math.min(EDGE_RATE, sourceRate),
        colours: [...swatches, ...accents],
        assumeBt709,
        work,
        run,
        signal,
        log,
      }));
    return {
      durationS: round(durationS, 3),
      cutsS,
      shotsS,
      shotS: shotStats(shotsS),
      beatsS,
      beatS: shotStats(beatSpacing(beatsS, cutsS)),
      swatches,
      accents,
      grade: gradeHints(pixels),
      energy: motionEnergy(rgb, rate, cutsS),
      ...(size &&
        tracked && {
          elements: tracked.elements,
          surface: tracked.surface(isFlat),
          timing: motionTiming(withoutFaint(tracked.elements).filter((s) => isFlat(s.shot))),
          ...(fastEdges && { fastEdges }),
          elementBasis: { swatches, accents, cutsS, ...size, rate: elementsRate(durationS) },
        }),
      ...(camSize &&
        typeof cam === "string" && {
          camera: cameraMoves({
            steps: parseTrf(cam)
              .slice(1)
              .map((fields) => fitSimilarity(fields, camSize.width / 2, camSize.height / 2)),
            rate: cameraRate(durationS),
            ...camSize,
            cutsS,
            durationS: round(durationS, 3),
            flat,
          }),
        }),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
