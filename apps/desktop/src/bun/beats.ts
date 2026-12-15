// Beats, downbeats and tempo from Beat This! (tools/beat-detect): FFmpeg writes a 22.05 kHz mono
// 16-bit WAV, then the pinned runner prints one JSON object (see tools/beat-detect/src/cli.rs).
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inputPath } from "@ummea/core";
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

export const BEAT_SAMPLE_RATE = 22_050;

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
    const out = JSON.parse(stdout) as {
      beats: number[];
      downbeats: number[];
      device: "cuda" | "cpu";
      cudaError: string | null;
    };
    const fellBack = out.cudaError ? ` (CUDA failed: ${out.cudaError.split("\n")[0]})` : "";
    log?.(`beats done in ${elapsed(started)} ms on ${out.device}${fellBack}`);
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
