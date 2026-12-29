// Whether renders decode footage on the NVIDIA card: checked once per launch, off for good after a fault of the card's own.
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

// What FFmpeg's error blames, by input number; without a number the file isn't known.
function failedFiles(stderr: string, cardInputs: RenderPlan["cardInputs"]): string {
  const found = stderr.matchAll(/(?:\bvist#|\bin#|(?<!output )\bstream #)(\d+)/gi);
  const numbers = [...new Set([...found].map((m) => Number(m[1])))];
  const paths = (inputs: RenderPlan["cardInputs"]) =>
    [...new Set(inputs.map((i) => i.path))].join(", ");
  const named = cardInputs.filter((i) => numbers.includes(i.index));
  if (named.length) return paths(named);
  if (numbers.length) return `input ${numbers.join(", ")}, decoded in software`;
  return `file unknown, decoded on the card: ${paths(cardInputs)}`;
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
    `card decoding off until the next launch, rendered again in software: ${failedFiles(error.stderr, cardInputs)}: ${reason}`,
  );
}

// Finds out whether a failed render was the card's fault, from how software decoding then does.
export function cardSuspect(log: Log) {
  let suspect: { error: FfmpegError; cardInputs: RenderPlan["cardInputs"] } | null = null;
  const clear = (why: string) => {
    log(`card decoding stays on, software decoding failed too: ${why}`);
    suspect = null;
  };
  return {
    failed(error: FfmpegError, cardInputs: RenderPlan["cardInputs"]): void {
      suspect = { error, cardInputs };
      log("render with card decoding failed, rendering again in software");
    },
    // Input errors and cancelling say nothing about decoding, nor does an encoder failing after
    // the card gave decoder errors: the question stays open.
    softwareFailed({ failure, stderr, message }: FfmpegError): void {
      if (!suspect || (failure !== "exit" && failure !== "stalled")) return;
      const fault = decodeFault(stderr);
      if (fault || !decodeFault(suspect.error.stderr)) clear(fault ?? message);
    },
    softwareFinished(fault: string | null): void {
      if (!suspect) return;
      if (fault) return clear(`footage is damaged: ${fault}`);
      stopCardDecoding(suspect.error, suspect.cardInputs, log);
      suspect = null;
    },
  };
}

export function resetCardDecoding(): void {
  checks.clear();
  off = false;
}
