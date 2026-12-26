// Measures a reference video (docs/research/look.md "Reading a reference video into a preset draft"):
// shot lengths, six colour swatches, grade hints and motion energy, from one FFmpeg decode plus TS maths.
// The maths lives in reference-colour.ts, reference-motion.ts and reference-look.ts; this file runs FFmpeg.
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { filterPath, inputPath, sourceFilter } from "@ummea/core";
import type { Runner } from "./analyse";
import { FfmpegError, runFfmpeg, type Log } from "./ffmpeg";
import { cameraMoves, fitSimilarity, parseTrf, type ShotCamera } from "./reference-camera";
import {
  EDGE_SIDE,
  edgeVerdict,
  edgeWindows,
  readEdges,
  type EdgeReading,
  type EdgeWindow,
  type FastEdges,
} from "./reference-edges";
import {
  createElementTracker,
  elementsSize,
  type ShotElements,
  type SurfaceReading,
  withoutFaint,
} from "./reference-elements";
import {
  accentSwatches,
  gradeHints,
  kmeansLab,
  rgbToLab,
  round,
  samplePixels,
  type GradeHints,
  type Swatch,
} from "./reference-colour";
import type { Track } from "./reference-tracks";
import { draftPalette, motionTiming, type MotionTiming } from "./reference-look";
import {
  beatSpacing,
  FRAME_BYTES,
  FRAME_SIDE,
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
export { diffStyle, draftPalette, lookDraft, mergeStyle, patchStyle } from "./reference-look";
export {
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

// Part of the reference cache name: bump when the filter, sampling or any maths here or in reference-colour.ts,
// reference-motion.ts, reference-camera.ts, reference-edges.ts, reference-elements.ts or the files it is built
// from (such as reference-shading.ts) changes.
export const REFERENCE_VERSION = 19;
const SCENE_THRESHOLD = 0.3;
const MAX_RATE = 4;
const MAX_FRAMES = 1200;
// A cuda run with no progress for this long is treated as failed and retried on the CPU.
const CUDA_STALL_MS = 15_000;

export type ElementBasis = {
  swatches: Swatch[];
  accents: Swatch[];
  cutsS: number[];
  // Frame size and rate of the elements decode.
  width: number;
  height: number;
  rate: number;
};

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

export const sampleRate = (durationS: number) =>
  Math.min(MAX_RATE, MAX_FRAMES / Math.max(durationS, 0.001));

export type Decode = "cpu" | "cuda";

// Which frames the cuda path measures. "shrink" (default): shrink to 320 wide on the GPU before both branches;
// fastest, but beats and swatches can differ a little from cpu. "exact": the measure branch downloads full
// frames at the sample rate, so it matches cpu byte for byte at about cpu wall time (render.md, LOOK-14 cuda).
export type CudaFrames = "shrink" | "exact";
export const CUDA_FRAMES: CudaFrames = "shrink";

// The small-frame branch shared with the measure tool's video pass (analyse.ts), so both find the same boundaries.
export const framesFilter = (
  durationS: number,
  { afterFps = "", assumeBt709 }: { afterFps?: string; assumeBt709?: boolean } = {},
) =>
  `fps=${sampleRate(durationS).toFixed(6)},${afterFps}` +
  sourceFilter(assumeBt709, `scale=${FRAME_SIDE}:${FRAME_SIDE}:flags=area,format=rgb24`);

// One decode, two outputs: scene cuts logged on stderr, small RGB frames written to `frames`.
// cuda decodes with NVDEC; cudaFrames picks where the GPU shrink goes (see CUDA_FRAMES).
export function referenceArgs(
  source: string,
  durationS: number,
  frames: string,
  decode: Decode = "cpu",
  cudaFrames: CudaFrames = CUDA_FRAMES,
  assumeBt709?: boolean,
): string[] {
  const gpu = decode === "cuda";
  const exact = gpu && cudaFrames === "exact";
  const download = "hwdownload,format=nv12,";
  const shrink = `scale_cuda=320:-2,${download}`;
  const filter =
    `[0:V:0]${gpu && !exact ? shrink : ""}split=2[a][b];[a]${exact ? shrink : ""}` +
    // Frame 0 always passes so a clip with no cuts still feeds the null output; mergeCuts drops it.
    `scale=160:-2,select='gt(scene\\,${SCENE_THRESHOLD})+eq(n\\,0)',metadata=print[c];` +
    `[b]${framesFilter(durationS, { afterFps: exact ? download : "", assumeBt709 })}[d]`;
  return [
    ...(gpu ? ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"] : []),
    "-i",
    inputPath(source),
    "-filter_complex",
    filter,
    "-map",
    "[c]",
    "-f",
    "null",
    "-",
    "-map",
    "[d]",
    "-f",
    "rawvideo",
    "-y",
    frames,
  ];
}

// One cuda failure sends every later reference to the CPU for the rest of the launch.
let cudaFailed = false;

export const referenceDecode = (platform: string = process.platform): Decode =>
  platform === "win32" && !cudaFailed ? "cuda" : "cpu";

export function resetReferenceDecode() {
  cudaFailed = false;
}

// The elements pass (LOOK-17) reads at most this many frames per second, and this many in all.
const ELEMENT_RATE = 15;
const ELEMENT_FRAMES = 900;
const elementsRate = (durationS: number) =>
  Math.min(ELEMENT_RATE, ELEMENT_FRAMES / Math.max(durationS, 0.001));

// The elements pass decodes on the CPU on every path, so cpu and cuda runs give the same elements.
// With `camera`, the same decode also feeds the camera pass (one decode is faster than two, render.md LOOK-18).
function elementsArgs(
  source: string,
  durationS: number,
  frames: string,
  size: { width: number; height: number },
  camera?: CameraPass,
  rate = elementsRate(durationS),
  assumeBt709?: boolean,
): string[] {
  const filter = sourceFilter(
    assumeBt709,
    `fps=${rate.toFixed(6)},scale=${size.width}:${size.height}:flags=area,format=rgb24`,
  );
  const out = ["-f", "rawvideo", "-y", frames];
  if (!camera) return ["-i", inputPath(source), "-vf", filter, ...out];
  const graph = `[0:V:0]split=2[a][b];[a]${filter}[e];[b]${cameraFilter(durationS, camera)}[c]`;
  const tail = ["-map", "[c]", "-f", "null", "-", "-map", "[e]", ...out];
  return ["-i", inputPath(source), "-an", "-filter_complex", graph, ...tail];
}

// The camera pass (LOOK-18) reads at most this many frames per second, about this many in all, this wide.
// vidstab vectors are whole pixels, so a lower rate lets slow drift add up past 1 px a step.
const CAMERA_RATE = 6;
const CAMERA_FRAMES = 360;
const CAMERA_SIDE = 640;
const cameraRate = (durationS: number) =>
  Math.min(CAMERA_RATE, CAMERA_FRAMES / Math.max(durationS, 0.001));
const cameraSize = (width: number, height: number) => elementsSize(width, height, CAMERA_SIDE);

type CameraPass = {
  result: string;
  size: { width: number; height: number };
  // Older vid.stab (1.1.0) has no fileformat option and writes text anyway.
  fileformat: boolean;
};

// vidstabdetect's motion fields, written as text to `result`.
function cameraFilter(durationS: number, { result, size, fileformat }: CameraPass): string {
  const detect = `vidstabdetect=result=${filterPath(result)}${fileformat ? ":fileformat=1" : ""}:shakiness=10:accuracy=15`;
  return `fps=${cameraRate(durationS).toFixed(6)},scale=${size.width}:${size.height}:flags=area,${detect}`;
}

// A shot is flat graphics when this share of its sampled pixels sits within this ΔE76 of a swatch or accent.
const FLAT_SHARE = 0.85;
const FLAT_DE = 10;
// Every this-many pixels of each small frame is tested.
const FLAT_STRIDE = 4;

function flatShots(rgb: Uint8Array, rate: number, cutsS: number[], colours: Swatch[]) {
  const frames = Math.floor(rgb.length / FRAME_BYTES);
  const near = new Float64Array(cutsS.length + 1);
  const seen = new Float64Array(cutsS.length + 1);
  const de2 = FLAT_DE ** 2;
  for (let f = 0; f < frames; f++) {
    const shot = cutsS.filter((c) => c <= f / rate + 0.0005).length;
    for (let p = 0; p < FRAME_SIDE * FRAME_SIDE; p += FLAT_STRIDE) {
      const i = f * FRAME_BYTES + p * 3;
      const [L, a, b] = rgbToLab(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!);
      seen[shot]!++;
      if (
        colours.some((c) => (L - c.lab[0]) ** 2 + (a - c.lab[1]) ** 2 + (b - c.lab[2]) ** 2 <= de2)
      )
        near[shot]!++;
    }
  }
  return [...seen].map((n, k) => n > 0 && near[k]! / n >= FLAT_SHARE);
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
    const hard = mergeCuts(parseMetadataCuts(stderr), durationS);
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

const EDGE_RATE = 60;

// Reads each window again at the source's rate and says whether its fast edges are sharp or blurred.
async function measureEdges(
  ffmpeg: string,
  source: string,
  options: {
    windows: EdgeWindow[];
    // Upright source size.
    size: { width: number; height: number };
    rate: number;
    colours: Swatch[];
    assumeBt709?: boolean;
    work: string;
    run: Runner;
    signal?: AbortSignal;
    log?: Log;
  },
): Promise<FastEdges> {
  const { windows, rate, colours, assumeBt709, work, run, signal, log } = options;
  const { width, height } = options.size;
  const started = performance.now();
  const size = elementsSize(width, height, Math.min(EDGE_SIDE, Math.max(width, height)));
  const path = join(work, "edges.rgb");
  const filter = sourceFilter(
    assumeBt709,
    `fps=${rate.toFixed(6)}:start_time=0,scale=${size.width}:${size.height}:flags=area,format=rgb24`,
  );
  const read: EdgeReading[][] = [];
  for (const { startS, endS } of windows) {
    // Whole frames inside the window; the slack covers times rounded to 3 dp.
    const first = Math.ceil((startS - 0.0005) * rate);
    const count = Math.ceil((endS - 0.0005) * rate) - first;
    if (count < 3) continue;
    const seek = (Math.floor((first * 1000) / rate + 1e-6) / 1000).toFixed(3);
    const out = ["-frames:v", String(count), "-f", "rawvideo", "-y", path];
    try {
      await run(ffmpeg, ["-ss", seek, "-i", inputPath(source), "-an", "-vf", filter, ...out], {
        label: "reference edges",
        signal,
        log,
      });
    } catch (error) {
      // Not a decode-path failure: a plain error so it never sends later references to the CPU.
      throw error instanceof FfmpegError && error.code === "failed"
        ? new Error(error.message)
        : error;
    }
    const rgb = new Uint8Array(readFileSync(path));
    const bytes = size.width * size.height * 3;
    const frames = Array.from({ length: Math.floor(rgb.length / bytes) }, (_, i) =>
      rgb.subarray(i * bytes, (i + 1) * bytes),
    );
    read.push(readEdges(frames, size, colours));
  }
  const edges = edgeVerdict(read);
  log?.(
    `reference edges ${edges.verdict}: ${edges.moves} moves in ${read.length} windows, ` +
      `${Math.round(performance.now() - started)} ms`,
  );
  return edges;
}

// The elements decode with the camera pass on it. Returns the vidstab result text, or null (logged) when this
// FFmpeg can't give it; then elements are decoded alone, so they still return.
async function runElements(
  ffmpeg: string,
  source: string,
  durationS: number,
  frames: string,
  size: { width: number; height: number },
  result: string,
  camSize: { width: number; height: number },
  run: Runner,
  signal: AbortSignal | undefined,
  log: Log | undefined,
  assumeBt709: boolean | undefined,
): Promise<string | null> {
  const attempt = (camera?: CameraPass) =>
    run(
      ffmpeg,
      elementsArgs(source, durationS, frames, size, camera, elementsRate(durationS), assumeBt709),
      { label: "reference elements", signal, log },
    );
  const skip = (reason: string) => {
    log?.(`reference camera skipped: ${reason}`);
    return null;
  };
  const stderrOf = (error: unknown) =>
    error instanceof FfmpegError && error.code === "failed" ? error.stderr : "";
  const camera = { result, size: camSize, fileformat: true };
  try {
    await attempt(camera).catch((error: unknown) => {
      if (!/fileformat/i.test(stderrOf(error))) throw error;
      return attempt({ ...camera, fileformat: false });
    });
  } catch (error) {
    if (!/no such filter/i.test(stderrOf(error))) throw error;
    await attempt();
    return skip("no vidstabdetect in this FFmpeg");
  }
  const text = readFileSync(result, "latin1");
  return text.startsWith("VID.STAB") ? text : skip("vidstab result is not text");
}

// Elements of a draft that covers `window` of the reference, tracked with the reference's colours, cuts,
// frame size and rate. Times and shot numbers come back in the reference's.
export async function measureElements(
  ffmpeg: string,
  source: string,
  basis: ElementBasis,
  window: { startS: number; endS: number },
  options: { tmpDir: string; run?: Runner; signal?: AbortSignal; log?: Log },
): Promise<ShotElements[]> {
  const { tmpDir, run = runFfmpeg, signal, log } = options;
  const { startS, endS } = window;
  const durationS = endS - startS;
  const { width, height, rate, swatches, accents } = basis;
  const size = { width, height };
  const cutsS = basis.cutsS
    .filter((c) => c > startS + 0.0005 && c < endS)
    .map((c) => round(c - startS, 3));
  const firstShot = basis.cutsS.filter((c) => c <= startS + 0.0005).length;
  const work = mkdtempSync(join(tmpDir, "elements-"));
  try {
    const frames = join(work, "elements.rgb");
    const args = elementsArgs(source, durationS, frames, size, undefined, rate);
    await run(ffmpeg, ["-t", durationS.toFixed(3), ...args], {
      label: "draft elements",
      signal,
      log,
    });
    const { elements } = trackElements(frames, size, durationS, cutsS, swatches, accents, {
      rate,
    });
    return onReferenceClock(elements, firstShot, (t) => round(t + startS, 3));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Shapes read from a window of the reference, with every time passed through `at` and shots numbered as in it.
const onReferenceClock = (
  shots: ShotElements[],
  firstShot: number,
  at: (t: number) => number,
): ShotElements[] =>
  shots.map((s) => ({
    shot: s.shot + firstShot,
    startS: at(s.startS),
    endS: at(s.endS),
    elements: s.elements.map((e) => ({
      ...e,
      atS: at(e.atS),
      fromS: at(e.fromS),
      toS: at(e.toS),
      keys: e.keys.map((k) => ({ ...k, t: at(k.t) })),
      ...(e.motions && {
        motions: e.motions.map((m) => ({ ...m, fromS: at(m.fromS), toS: at(m.toS) })),
      }),
    })),
  }));

const RANGE_RATE = 30;

// `reduced`: the window was too long to read at the source's rate (RANGE_RATE at most).
export type RangeReading = { elements: ShotElements[]; rate: number; reduced: boolean };

// Reads `window` of the reference again, closely: every frame up to RANGE_RATE a second, ELEMENT_FRAMES in all,
// with the whole film's colours, cuts and frame size. All times are the reference's and lie in the window.
export async function measureRange(
  ffmpeg: string,
  source: string,
  basis: ElementBasis,
  window: { startS: number; endS: number },
  options: {
    sourceRate: number;
    assumeBt709?: boolean;
    tmpDir: string;
    run?: Runner;
    signal?: AbortSignal;
    log?: Log;
  },
): Promise<RangeReading> {
  const { sourceRate, assumeBt709, tmpDir, run = runFfmpeg, signal, log } = options;
  const { startS, endS } = window;
  const { width, height, swatches, accents } = basis;
  const size = { width, height };
  const full = Math.min(RANGE_RATE, sourceRate);
  const rate = Math.min(full, ELEMENT_FRAMES / (endS - startS));
  // The first source frame in the window; the slack covers times rounded to 3 dp.
  const firstS = Math.ceil(startS * sourceRate - 0.0005 * sourceRate) / sourceRate;
  const count = Math.min(ELEMENT_FRAMES, Math.floor((endS - firstS) * rate + 0.0005 * rate) + 1);
  const none = () =>
    new Error(
      `No video frame between ${startS} and ${endS} s. Pass a longer range, at least ${round(2 / sourceRate, 3)} s, before the last frame.`,
    );
  if (count < 1) throw none();
  const cutsS = basis.cutsS
    .filter((c) => c > firstS + 0.0005 && c <= endS)
    // Not rounded again, so a frame on a cut stays on the right side of it.
    .map((c) => c - firstS);
  const firstShot = basis.cutsS.filter((c) => c <= firstS + 0.0005).length;
  const work = mkdtempSync(join(tmpDir, "range-"));
  try {
    const frames = join(work, "elements.rgb");
    const small = join(work, "frames.rgb");
    const scaled = (w: number, h: number) => `scale=${w}:${h}:flags=area,format=rgb24`;
    const read = sourceFilter(assumeBt709, `fps=${rate.toFixed(6)}:start_time=0,split=2[a][b]`);
    const graph = `[0:V:0]${read};[a]${scaled(width, height)}[e];[b]${scaled(FRAME_SIDE, FRAME_SIDE)}[s]`;
    const out = (label: string, path: string) =>
      ["-map", label, "-frames:v", String(count), "-f", "rawvideo", "-y"].concat(path);
    await run(
      ffmpeg,
      [
        "-ss",
        (Math.floor(firstS * 1000 + 1e-6) / 1000).toFixed(3),
        "-i",
        inputPath(source),
        "-an",
        "-filter_complex",
        graph,
        ...out("[e]", frames),
        ...out("[s]", small),
      ],
      { label: "reference range", signal, log },
    );
    const rgb = new Uint8Array(readFileSync(small));
    if (rgb.length < FRAME_BYTES) throw none();
    const flat = flatShots(rgb, rate, cutsS, [...swatches, ...accents]);
    const { elements } = trackElements(frames, size, endS - firstS, cutsS, swatches, accents, {
      rate,
      faint: (shot) => flat[shot] === true,
      close: true,
    });
    const at = (t: number) => Math.min(endS, Math.max(startS, round(t + firstS, 3)));
    return {
      elements: onReferenceClock(elements, firstShot, at),
      rate: round(rate, 2),
      reduced: rate < full,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Streams the elements frames from disk one at a time, so a long clip never sits in memory whole.
function trackElements(
  path: string,
  size: { width: number; height: number },
  durationS: number,
  cutsS: number[],
  swatches: Swatch[],
  accents: Swatch[],
  // `faint`: shots to also search for shapes that match their background.
  options: { rate?: number; faint?: (shot: number) => boolean; close?: boolean },
): {
  elements: ShotElements[];
  tracks: Track[];
  surface: (keep: (shot: number) => boolean) => SurfaceReading;
} {
  const { rate = elementsRate(durationS), faint, close } = options;
  const roles = new Map<string, string>();
  for (const [role, hex] of Object.entries(draftPalette(swatches, accents)))
    if (!roles.has(hex)) roles.set(hex, role);
  const tracker = createElementTracker({
    ...size,
    rate,
    durationS: round(durationS, 3),
    cutsS,
    ...(faint && { faint }),
    close,
    colours: [...swatches, ...accents].map((s) => ({
      hex: s.hex,
      lab: s.lab,
      ...(roles.has(s.hex) && { role: roles.get(s.hex) }),
    })),
  });
  const frame = new Uint8Array(tracker.frameBytes);
  const fd = openSync(path, "r");
  try {
    for (let at = 0; readSync(fd, frame, 0, frame.length, at) === frame.length; at += frame.length)
      tracker.push(frame);
  } finally {
    closeSync(fd);
  }
  return { elements: tracker.finish(), tracks: tracker.tracks(), surface: tracker.surface };
}
