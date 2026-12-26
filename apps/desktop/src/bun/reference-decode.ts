// How the reference measure reads a video: sample rate, filters and FFmpeg arguments, on the CPU or the GPU.
import { inputPath, sourceFilter } from "@ummea/core";
import { FRAME_SIDE } from "./reference-motion";

const SCENE_THRESHOLD = 0.3;
const MAX_RATE = 4;
const MAX_FRAMES = 1200;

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
