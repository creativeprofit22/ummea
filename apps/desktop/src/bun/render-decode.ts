// Whether renders decode footage on the NVIDIA card: checked once per launch, off for good after a fault.
import type { DecodeMode, RenderPlan, Sequence } from "@ummea/core";
import { elapsed, type FfmpegError, type Log, runFfmpeg } from "./ffmpeg";
import type { Tools } from "./toolchain";

const checks = new Map<string, Promise<boolean>>();
let off = false;

// Makes one picture on the card, shrinks it there and copies it back, as a render does.
const CHECK_ARGS = [
  "-init_hw_device",
  "cuda",
  "-f",
  "lavfi",
  "-i",
  "nullsrc=s=256x256:d=0.04",
  "-vf",
  "format=nv12,hwupload_cuda,scale_cuda=128:128,hwdownload,format=nv12",
  "-f",
  "null",
  "-",
];

async function check(ffmpeg: string, log: Log): Promise<boolean> {
  const started = performance.now();
  try {
    await runFfmpeg(ffmpeg, CHECK_ARGS, { label: "card decode check", stallMs: 10_000 });
    log(`footage decodes on the graphics card, checked in ${elapsed(started)} ms`);
    return true;
  } catch (error) {
    log(`footage decodes in software: ${(error as Error).message}`);
    return false;
  }
}

const hasFootage = (sequence: Sequence): boolean =>
  sequence.tracks.some((t) => t.items.some((i) => i.kind === "video"));

// What a render of this sequence would use now. FFmpeg is looked up only when the answer needs it.
export async function decodeMode(
  sequence: Sequence,
  tools: () => Promise<Tools>,
  log: Log,
): Promise<DecodeMode> {
  if (off || process.env.UMMEA_GPU === "off" || !hasFootage(sequence)) return "software";
  const { ffmpeg } = await tools();
  let ready = checks.get(ffmpeg);
  if (!ready) checks.set(ffmpeg, (ready = check(ffmpeg, log)));
  return (await ready) && !off ? "card" : "software";
}

// FFmpeg can finish with exit 0 after its decoder failed, leaving wrong frames in the file.
export const decodeFault = (stderr: string): string | null =>
  stderr
    .split(/\r?\n/)
    .find((line) => /\b(h264|hevc|cuda|cuvid|nvdec|hwdownload)\b|CUDA_ERROR/i.test(line))
    ?.trim() ?? null;

// The card-decoded file FFmpeg's error names by input number, else all of them.
function failedFiles(stderr: string, cardInputs: RenderPlan["cardInputs"]): string {
  const numbers = [...stderr.matchAll(/(?:vist#|in#|stream #)(\d+)/g)].map((m) => Number(m[1]));
  const named = cardInputs.filter((i) => numbers.includes(i.index));
  const files = (named.length ? named : cardInputs).map((i) => i.path);
  return [...new Set(files)].join(", ");
}

// For the rest of the launch, never back on.
export function stopCardDecoding(
  error: FfmpegError,
  cardInputs: RenderPlan["cardInputs"],
  log: Log,
): void {
  off = true;
  const reason = decodeFault(error.stderr) ?? error.message;
  log(
    `card decoding off until the next launch, rendering again in software: ${failedFiles(error.stderr, cardInputs)}: ${reason}`,
  );
}

export function resetCardDecoding(): void {
  checks.clear();
  off = false;
}
