// Runs FFmpeg/ffprobe with argument arrays only (never a shell), plus encoder choice per launch.
import { existsSync, readFileSync } from "node:fs";
import {
  encoderArgs,
  encoderLadder,
  inputPath,
  needsOlderNvenc,
  parseProbe,
  parseProgress,
  pickEncoder,
  settingsSchema,
  type Encoder,
  type EncoderCandidate,
  type FfmpegBuild,
  type MediaInfo,
  type ProbeResult,
  type Progress,
  type Settings,
} from "@ummea/core";
import { resolveTools, type Tools } from "./toolchain";

export type Log = (line: string) => void;
export type RunOptions = {
  label: string;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
  log?: Log;
};

export class FfmpegError extends Error {
  constructor(
    readonly code: "failed" | "cancelled",
    message: string,
    readonly stderr = "",
  ) {
    super(message);
    this.name = "FfmpegError";
  }
}

const STDERR_LIMIT = 16_384;
const ms = (started: number) => Math.round(performance.now() - started);
const toolName = (exe: string) => (/ffprobe(\.exe)?$/i.test(exe) ? "ffprobe" : "ffmpeg");

async function collect(stream: ReadableStream<Uint8Array>, onText?: (text: string) => void) {
  const decoder = new TextDecoder();
  let kept = "";
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true });
    onText?.(text);
    if (!onText && kept.length < STDERR_LIMIT) kept += text.slice(0, STDERR_LIMIT - kept.length);
  }
  return kept;
}

// One timed log line per run; rejects with FfmpegError on failure or abort.
async function run(exe: string, args: string[], options: RunOptions): Promise<string> {
  const { label, signal, onProgress, log } = options;
  const tag = `${toolName(exe)} ${label}`;
  const started = performance.now();
  if (signal?.aborted) {
    log?.(`${tag} cancelled after 0 ms`);
    throw new FfmpegError("cancelled", `${tag} cancelled`);
  }
  const proc = Bun.spawn([exe, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const kill = () => proc.kill();
  signal?.addEventListener("abort", kill, { once: true });
  let pending = "";
  let stdout = "";
  const out = collect(
    proc.stdout,
    onProgress
      ? (text) => {
          const parsed = parseProgress(pending + text);
          pending = parsed.rest;
          for (const event of parsed.events) onProgress(event);
        }
      : (text) => (stdout += text),
  );
  const [stderr, , code] = await Promise.all([collect(proc.stderr), out, proc.exited]);
  signal?.removeEventListener("abort", kill);
  if (signal?.aborted) {
    log?.(`${tag} cancelled after ${ms(started)} ms`);
    throw new FfmpegError("cancelled", `${tag} cancelled`, stderr);
  }
  if (code !== 0) {
    const reason = stderr.trim().split(/\r?\n/)[0] || "no error output";
    log?.(`${tag} failed in ${ms(started)} ms exit ${code}: ${reason}`);
    throw new FfmpegError("failed", `${tag} failed (exit ${code}): ${reason}`, stderr);
  }
  log?.(`${tag} done in ${ms(started)} ms`);
  return stdout;
}

export function runFfmpeg(exe: string, args: string[], options: RunOptions): Promise<void> {
  const head = ["-hide_banner", "-nostats", "-v", "error", "-progress", "pipe:1"];
  return run(exe, [...head, ...args], {
    ...options,
    onProgress: options.onProgress ?? (() => {}),
  }).then(() => {});
}

export async function probeMedia(
  ffprobe: string,
  path: string,
  options: Omit<RunOptions, "label" | "onProgress"> = {},
): Promise<MediaInfo> {
  const args = ["-v", "error", "-print_format", "json", "-show_format", "-show_streams"];
  const json = await run(ffprobe, [...args, inputPath(path)], { ...options, label: "probe" });
  return parseProbe(JSON.parse(json));
}

export async function probeEncoder(
  ffmpeg: string,
  encoder: Encoder,
  options: { log?: Log; signal?: AbortSignal; label?: string } = {},
): Promise<{ ok: boolean; detail: string }> {
  const args = ["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30", "-t", "2", ...encoderArgs(encoder)];
  try {
    await runFfmpeg(ffmpeg, [...args, "-f", "null", "-"], {
      ...options,
      label: options.label ?? `probe ${encoder}`,
    });
    return { ok: true, detail: "ok" };
  } catch (error) {
    if (error instanceof FfmpegError && error.code === "cancelled") throw error;
    const detail =
      error instanceof FfmpegError ? error.stderr.trim() || error.message : String(error);
    return { ok: false, detail };
  }
}

export function loadSettings(path: string, log?: Log): Settings {
  if (!existsSync(path)) return settingsSchema.parse({});
  try {
    return settingsSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    log?.(`settings ${path} invalid, using defaults: ${(error as Error).message}`);
    return settingsSchema.parse({});
  }
}

export type EncoderChoice = EncoderCandidate & { tools: Tools; results: ProbeResult[] };
export type ChooseOptions = { settings: Settings; toolsDir: string; log: Log; platform?: string };

const toolCache = new Map<string, Promise<Tools>>();
export function toolsFor(build: FfmpegBuild, toolsDir: string): Promise<Tools> {
  const key = `${build}|${toolsDir}`;
  let tools = toolCache.get(key);
  if (!tools) {
    tools = resolveTools(build, toolsDir);
    tools.catch(() => toolCache.delete(key));
    toolCache.set(key, tools);
  }
  return tools;
}

const short = (detail: string) => detail.split(/\r?\n/)[0] ?? "";

async function choose({
  settings,
  toolsDir,
  log,
  platform,
}: ChooseOptions): Promise<EncoderChoice> {
  const started = performance.now();
  const ladder = encoderLadder(settings.encoder, platform ?? process.platform);
  const pick = await pickEncoder(ladder, async (candidate, earlier) => {
    const fail = (detail: string) => ({ ...candidate, ok: false, detail });
    if (candidate.build === "7.1") {
      const newer = earlier.find((r) => r.encoder === candidate.encoder && r.build === "8.1.2");
      if (newer && !needsOlderNvenc(newer.detail)) return fail("skipped: driver is not the cause");
    }
    try {
      const tools = await toolsFor(candidate.build, toolsDir);
      const label = `probe ${candidate.encoder}@${candidate.build}`;
      return {
        ...candidate,
        ...(await probeEncoder(tools.ffmpeg, candidate.encoder, { log, label })),
      };
    } catch (error) {
      return fail((error as Error).message);
    }
  });
  const tools = await toolsFor(pick.chosen.build, toolsDir);
  const summary = pick.results
    .map((r) => `${r.encoder}@${r.build} ${r.ok ? "ok" : short(r.detail)}`)
    .join("; ");
  log(
    `encoder ${pick.chosen.encoder}@${pick.chosen.build} chosen in ${ms(started)} ms (setting ${settings.encoder}: ${summary})`,
  );
  return { ...pick.chosen, tools, results: pick.results };
}

let chosen: Promise<EncoderChoice> | null = null;
let lastOptions: ChooseOptions | null = null;

// One probe run per launch; later callers share the cached choice.
export function chooseEncoder(options: ChooseOptions): Promise<EncoderChoice> {
  lastOptions = options;
  chosen ??= forgetOnFailure(choose(options));
  return chosen;
}

// A failed choice (e.g. offline first launch) must not stick: the next call retries.
function forgetOnFailure(choice: Promise<EncoderChoice>): Promise<EncoderChoice> {
  choice.catch(() => {
    if (chosen === choice) chosen = null;
  });
  return choice;
}

// After a failed GPU export: libx264 for the rest of the launch. Never upgrades.
export function demoteEncoder(reason: string): Promise<EncoderChoice> {
  if (!lastOptions) throw new Error("demoteEncoder called before chooseEncoder");
  const { toolsDir, log } = lastOptions;
  chosen = forgetOnFailure(
    (async () => {
      const tools = await toolsFor("8.1.2", toolsDir);
      log(`encoder demoted to libx264@8.1.2: ${reason}`);
      return { encoder: "libx264" as const, build: "8.1.2" as const, tools, results: [] };
    })(),
  );
  return chosen;
}

export function resetEncoderChoice(): void {
  chosen = null;
  lastOptions = null;
}
