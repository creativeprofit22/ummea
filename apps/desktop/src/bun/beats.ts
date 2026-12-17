// Beats, downbeats and tempo from Beat This! (tools/beat-detect): FFmpeg writes a 22.05 kHz mono
// 16-bit WAV, then the pinned runner prints one JSON object (see tools/beat-detect/src/cli.rs).
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inputPath } from "@ummea/core";
import { z } from "zod";
import type { Runner } from "./analyse";
import { elapsed, failureReason, runFfmpeg, type Log } from "./ffmpeg";
import { resolveBeatRunner, type BeatRunner } from "./toolchain";

export type Beats = {
  beats: number[];
  downbeats: number[];
  // Beats per minute from the median beat interval; null under two beats.
  tempoBpm: number | null;
  device: "cuda" | "cpu";
};

type BeatErrorCode = "bad_input" | "runtime_failed" | "failed" | "cancelled";
export class BeatError extends Error {
  constructor(
    readonly code: BeatErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BeatError";
  }
}

type BeatOptions = {
  tmpDir: string;
  device?: "auto" | "cuda" | "cpu";
  run?: Runner;
  signal?: AbortSignal;
  log?: Log;
  // Test seam: argv that replaces the runner executable (e.g. bun + a fake script).
  launch?: string[];
};

const BEAT_SAMPLE_RATE = 22_050;
// Beats cover the first hour; the runner rejects longer WAVs (MAX_SECONDS in tools/beat-detect/src/wav.rs).
const BEAT_MAX_SECONDS = 3600;

// Mirrors DetectOutput in tools/beat-detect/src/cli.rs; a bad shape must not reach the media cache.
const detectOutput = z.object({
  beats: z.array(z.number()),
  downbeats: z.array(z.number()),
  device: z.enum(["cuda", "cpu"]),
  cudaError: z.string().nullable(),
  timing: z.object({ melMs: z.number(), inferenceMs: z.number() }).optional(),
});

function parseOutput(stdout: string): z.infer<typeof detectOutput> {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new BeatError("failed", `beat runner output invalid: not JSON: ${stdout.slice(0, 200)}`);
  }
  const parsed = detectOutput.safeParse(json);
  if (!parsed.success) {
    throw new BeatError("failed", `beat runner output invalid: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export function tempoOf(beats: readonly number[]): number | null {
  if (beats.length < 2) return null;
  const gaps = beats
    .slice(1)
    .map((t, i) => t - beats[i]!)
    .sort((a, b) => a - b);
  const mid = gaps.length >> 1;
  const median = gaps.length % 2 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
  return median > 0 ? Math.round(600 / median) / 10 : null;
}

const runners = new Map<string, Promise<BeatRunner>>();
export function beatRunnerFor(toolsDir: string): Promise<BeatRunner> {
  let runner = runners.get(toolsDir);
  if (!runner) {
    runner = resolveBeatRunner(toolsDir);
    runner.catch(() => runners.delete(toolsDir));
    runners.set(toolsDir, runner);
  }
  return runner;
}

export async function detectBeats(
  runner: BeatRunner,
  ffmpeg: string,
  source: string,
  options: BeatOptions,
): Promise<Beats> {
  const started = performance.now();
  const { run = runFfmpeg, signal, log } = options;
  const dir = mkdtempSync(join(options.tmpDir, "beats-"));
  try {
    const wav = join(dir, "beats.wav");
    await run(
      ffmpeg,
      [
        "-i",
        inputPath(source),
        "-t",
        String(BEAT_MAX_SECONDS),
        "-map",
        "0:a:0",
        "-ac",
        "1",
        "-ar",
        String(BEAT_SAMPLE_RATE),
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        "-y",
        wav,
      ],
      { label: "beats audio", signal, log },
    );
    signal?.throwIfAborted();
    const cuda = runner.cuda ? ["--cuda", runner.cuda] : [];
    const args = ["detect", "--models", runner.models, ...cuda];
    args.push("--device", options.device ?? "auto", wav);
    const proc = Bun.spawn([...(options.launch ?? [runner.exe]), ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const kill = () => proc.kill();
    signal?.addEventListener("abort", kill, { once: true });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]).finally(() => signal?.removeEventListener("abort", kill));
    if (signal?.aborted) {
      log?.(`beats cancelled after ${elapsed(started)} ms`);
      throw new BeatError("cancelled", "beat detection cancelled");
    }
    if (code !== 0) {
      const reason = failureReason(stderr.replace(/^supa_beat_detect\..*$/gm, ""));
      log?.(`beats failed in ${elapsed(started)} ms exit ${code}: ${reason}`);
      const kind = code === 2 ? "bad_input" : code === 3 ? "runtime_failed" : "failed";
      throw new BeatError(kind, `beat runner exit ${code}: ${reason}`);
    }
    let out: z.infer<typeof detectOutput>;
    try {
      out = parseOutput(stdout);
    } catch (error) {
      log?.(`beats failed in ${elapsed(started)} ms: ${(error as Error).message}`);
      throw error;
    }
    const fellBack = out.cudaError
      ? ` (CUDA failed: ${out.cudaError.split("\n")[0]})`
      : out.device === "cpu" && runner.cudaProblem
        ? ` (CUDA pack: ${runner.cudaProblem})`
        : "";
    const timing = out.timing
      ? ` (mel ${out.timing.melMs} ms, inference ${out.timing.inferenceMs} ms)`
      : "";
    log?.(`beats done in ${elapsed(started)} ms on ${out.device}${timing}${fellBack}`);
    return {
      beats: out.beats,
      downbeats: out.downbeats,
      tempoBpm: tempoOf(out.beats),
      device: out.device,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
