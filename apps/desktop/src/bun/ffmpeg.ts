// Runs FFmpeg/ffprobe with argument arrays only (never a shell), plus encoder choice per launch.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, win32 } from "node:path";
import {
  DEFAULT_BUILD,
  encoderArgs,
  encoderLadder,
  inputPath,
  needsOlderNvenc,
  OLDER_NVENC_BUILD,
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
  // Piped to stdin with backpressure: the next chunk is pulled only after the last one flushed.
  input?: AsyncIterable<Uint8Array>;
  belowNormal?: boolean;
  onStderr?: (text: string) => void;
  logLevel?: "error" | "info";
  // Abort as `failed: stalled` when no progress arrives for this long.
  stallMs?: number;
  onSpawn?: (pid: number) => void;
};

export class FfmpegError extends Error {
  constructor(
    readonly code: "failed" | "cancelled",
    message: string,
    readonly stderr = "",
    // Only "exit" says anything about the encoder; stalls and input errors are not its fault.
    // "decode": FFmpeg finished, but frames decoded on the card were bad.
    readonly failure?: "exit" | "stalled" | "input" | "decode",
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "FfmpegError";
  }
}

const STDERR_LIMIT = 16_384;
export const elapsed = (started: number) => Math.round(performance.now() - started);
const toolName = (exe: string) => (/ffprobe(\.exe)?$/i.test(exe) ? "ffprobe" : "ffmpeg");

async function collect(
  stream: ReadableStream<Uint8Array>,
  onText?: (text: string) => void,
  keep = !onText,
) {
  const decoder = new TextDecoder();
  let kept = "";
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true });
    onText?.(text);
    // Keep the tail: FFmpeg's real error comes last, after info and per-frame lines.
    if (keep) kept = (kept + text).slice(-STDERR_LIMIT);
  }
  return kept;
}

// The first error-like line names the cause; FFmpeg's last lines are generic summaries.
export function failureReason(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const cause = lines.find((line) =>
    /error|invalid|unknown|no such|matches no|not found|failed/i.test(line),
  );
  return cause ?? lines.at(-1) ?? "no error output";
}

// A dying FFmpeg makes writes throw; its exit code reports the real cause, so writing just stops.
// Errors from the input itself are returned: FFmpeg may still exit 0 on a short stream.
async function feed(
  sink: import("bun").FileSink,
  input: AsyncIterable<Uint8Array>,
): Promise<Error | null> {
  const chunks = input[Symbol.asyncIterator]();
  let failure: Error | null = null;
  for (;;) {
    let next: IteratorResult<Uint8Array>;
    try {
      next = await chunks.next();
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      break;
    }
    if (next.done) break;
    try {
      // write may return a promise that rejects with EPIPE once FFmpeg is killed; await it.
      await sink.write(next.value);
      await sink.flush();
    } catch {
      // reported through the exit code
      await chunks.return?.().catch(() => {});
      break;
    }
  }
  try {
    await sink.end();
  } catch {
    // already closed
  }
  return failure;
}

// CreateProcess takes 32,767 characters; the margin covers quoting.
const WINDOWS_COMMAND_CHARS = 32_000;
const commandLength = (argv: string[]) => argv.reduce((sum, arg) => sum + arg.length + 3, 0);

// The folder holding every path, or null (different drives, or a network share).
function commonFolder(paths: string[]): string | null {
  const [first, ...rest] = paths.map((p) => win32.dirname(win32.normalize(p)).split("\\"));
  if (!first?.[0]) return null;
  let length = first.length;
  for (const parts of rest) {
    let same = 0;
    while (same < length && parts[same]?.toLowerCase() === first[same]!.toLowerCase()) same++;
    length = same;
  }
  const parts = first.slice(0, length).filter(Boolean);
  return parts.length ? `${parts.join("\\")}\\` : null;
}

// Windows paths after -i made relative to their common folder, to spawn there. FFmpeg reads the
// same files, so the output is unchanged; this only raises the limit.
export function shortenInputs(args: string[]): { args: string[]; cwd?: string } {
  const isInput = (i: number) => args[i - 1] === "-i" && /^[a-z]:[\\/]/i.test(args[i]!);
  const cwd = commonFolder(args.filter((_, i) => isInput(i)));
  if (!cwd) return { args };
  const short = args.map((arg, i) => {
    if (isInput(i)) return win32.relative(cwd, arg);
    // Outputs must not move with the working folder.
    return args[i - 1] === "-y" ? win32.resolve(arg) : arg;
  });
  return { args: short, cwd };
}

// One timed log line per run; rejects with FfmpegError on failure or abort.
async function run(exe: string, args: string[], options: RunOptions): Promise<string> {
  const { label, signal, onProgress, log, input, stallMs } = options;
  const tag = `${toolName(exe)} ${label}`;
  const started = performance.now();
  if (signal?.aborted) {
    log?.(`${tag} cancelled after 0 ms`);
    throw new FfmpegError("cancelled", `${tag} cancelled`);
  }
  const spawn = () => {
    const short =
      process.platform === "win32" && commandLength([exe, ...args]) > WINDOWS_COMMAND_CHARS
        ? shortenInputs(args)
        : { args };
    try {
      return Bun.spawn([exe, ...short.args], {
        ...(short.cwd ? { cwd: short.cwd } : {}),
        stdin: input ? "pipe" : "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENAMETOOLONG") throw error;
      const reason = "too many clips for one render: the command is over Windows' length limit";
      log?.(`${tag} failed: ${reason}`);
      throw new FfmpegError("failed", `${tag} failed: ${reason}`, "", "input");
    }
  };
  const proc = spawn();
  if (options.belowNormal) {
    try {
      os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch (error) {
      log?.(`${tag} could not lower priority: ${(error as Error).message}`);
    }
  }
  const kill = () => proc.kill();
  signal?.addEventListener("abort", kill, { once: true });
  // A throwing caller callback must end the run like any other failure, never orphan FFmpeg.
  let callbackError: Error | undefined;
  const guard = <T>(callback: (value: T) => void) => {
    return (value: T) => {
      if (callbackError) return;
      try {
        callback(value);
      } catch (error) {
        callbackError = error instanceof Error ? error : new Error(String(error));
        kill();
      }
    };
  };
  if (options.onSpawn) guard(options.onSpawn)(proc.pid);
  // An abort raised inside onSpawn may fire before the listener could react.
  if (signal?.aborted) kill();
  let stalled = false;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const armStall = () => {
    if (!stallMs) return;
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stalled = true;
      proc.kill();
    }, stallMs);
  };
  armStall();
  let pending = "";
  let stdout = "";
  const progress = onProgress && guard(onProgress);
  const out = collect(
    proc.stdout,
    progress
      ? (text) => {
          const parsed = parseProgress(pending + text);
          pending = parsed.rest;
          for (const event of parsed.events) {
            armStall();
            progress(event);
          }
        }
      : (text) => (stdout += text),
  );
  const fed = input ? feed(proc.stdin as import("bun").FileSink, input) : null;
  const [stderr, , code, inputError] = await Promise.all([
    collect(proc.stderr, options.onStderr && guard(options.onStderr), true),
    out,
    proc.exited,
    fed,
  ]);
  clearTimeout(stallTimer);
  signal?.removeEventListener("abort", kill);
  if (stalled) {
    log?.(`${tag} stalled: no progress for ${stallMs} ms, stopped after ${elapsed(started)} ms`);
    throw new FfmpegError("failed", `${tag} failed: stalled`, stderr, "stalled");
  }
  if (signal?.aborted) {
    log?.(`${tag} cancelled after ${elapsed(started)} ms`);
    throw new FfmpegError("cancelled", `${tag} cancelled`, stderr);
  }
  if (callbackError) {
    const reason = `callback failed: ${callbackError.message}`;
    log?.(`${tag} failed in ${elapsed(started)} ms: ${reason}`);
    throw new FfmpegError("failed", `${tag} ${reason}`, stderr, "input");
  }
  if (inputError) {
    log?.(`${tag} failed in ${elapsed(started)} ms: input failed: ${inputError.message}`);
    throw new FfmpegError(
      "failed",
      `${tag} input failed: ${inputError.message}`,
      stderr,
      "input",
      inputError,
    );
  }
  if (code !== 0) {
    const reason = failureReason(stderr);
    log?.(`${tag} failed in ${elapsed(started)} ms exit ${code}: ${reason}`);
    throw new FfmpegError("failed", `${tag} failed (exit ${code}): ${reason}`, stderr, "exit");
  }
  log?.(`${tag} done in ${elapsed(started)} ms`);
  return stdout;
}

// Options that take no value; any other option consumes the next token.
const FLAGS = new Set(
  "-y -n -an -vn -sn -dn -shortest -re -nostdin -hide_banner -nostats -stats -copyts -accurate_seek -noaccurate_seek".split(
    " ",
  ),
);

// Caps threads at the start of each input and output section, so a later explicit option still wins.
export function withThreadCap(args: string[], n: number): string[] {
  const cap = String(n);
  const out = ["-filter_threads", cap, "-filter_complex_threads", cap];
  let section: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === "-i") {
      out.push("-threads", cap, ...section, token, ...args.slice(i + 1, i + 2));
      section = [];
      i++;
    } else if (token.startsWith("-") && token !== "-") {
      section.push(token);
      if (!FLAGS.has(token) && i + 1 < args.length) section.push(args[++i]!);
    } else {
      out.push("-threads", cap, ...section, token);
      section = [];
    }
  }
  return [...out, ...section];
}

export function ffmpegArgs(
  args: string[],
  level: string,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const full = ["-hide_banner", "-nostats", "-v", level, "-progress", "pipe:1", ...args];
  const threads = env.UMMEA_FFMPEG_THREADS ?? "";
  return /^[1-9]\d*$/.test(threads) ? withThreadCap(full, Number(threads)) : full;
}

// Windows caps a command line at 32,767 characters; the rest of it (many -i paths) needs room too.
export const FILTER_SCRIPT_CHARS = 8_000;

export async function runFfmpeg(exe: string, args: string[], options: RunOptions): Promise<void> {
  const argv = ffmpegArgs(args, options.logLevel ?? "error");
  const graphs = argv.flatMap((arg, i) => (arg === "-filter_complex" ? [i] : []));
  const chars = graphs.reduce((n, i) => n + argv[i + 1]!.length, 0);
  // Short graphs still move out when everything else has filled the Windows command line.
  const full =
    process.platform === "win32" && commandLength([exe, ...argv]) > WINDOWS_COMMAND_CHARS;
  const scripts: string[] = [];
  try {
    for (const at of full || chars > FILTER_SCRIPT_CHARS ? graphs : []) {
      const script = join(os.tmpdir(), `ummea-graph-${crypto.randomUUID()}.txt`);
      scripts.push(script);
      writeFileSync(script, argv[at + 1]!);
      argv.splice(at, 2, "-filter_complex_script", script);
    }
    await run(exe, argv, { ...options, onProgress: options.onProgress ?? (() => {}) });
  } finally {
    for (const script of scripts) rmSync(script, { force: true });
  }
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
  options: { log?: Log; label?: string } = {},
): Promise<{ ok: boolean; detail: string }> {
  const args = ["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30", "-t", "2", ...encoderArgs(encoder)];
  try {
    await runFfmpeg(ffmpeg, [...args, "-f", "null", "-"], {
      ...options,
      label: options.label ?? `probe ${encoder}`,
    });
    return { ok: true, detail: "ok" };
  } catch (error) {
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

type EncoderChoice = EncoderCandidate & { tools: Tools; results: ProbeResult[] };
type ChooseOptions = { settings: Settings; toolsDir: string; log: Log };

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

async function choose({ settings, toolsDir, log }: ChooseOptions): Promise<EncoderChoice> {
  const started = performance.now();
  const ladder = encoderLadder(settings.encoder, process.platform);
  const pick = await pickEncoder(ladder, async (candidate, earlier) => {
    const fail = (detail: string) => ({ ...candidate, ok: false, detail });
    if (candidate.build === OLDER_NVENC_BUILD) {
      const newer = earlier.find(
        (r) => r.encoder === candidate.encoder && r.build === DEFAULT_BUILD,
      );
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
    `encoder ${pick.chosen.encoder}@${pick.chosen.build} chosen in ${elapsed(started)} ms (setting ${settings.encoder}: ${summary})`,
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

// The settings the app last chose with, so a retry after a failed startup probe keeps the user's setting.
export function encoderSettings(): Settings {
  return lastOptions?.settings ?? settingsSchema.parse({});
}

// A failed choice (e.g. offline first launch) must not stick: the next call retries.
function forgetOnFailure(choice: Promise<EncoderChoice>): Promise<EncoderChoice> {
  choice.catch(() => {
    if (chosen === choice) chosen = null;
  });
  return choice;
}

// After a GPU draft or export failed and libx264 finished it: libx264 for the rest of the launch. Never upgrades.
export function demoteEncoder(reason: string): Promise<EncoderChoice> {
  if (!lastOptions) throw new Error("demoteEncoder called before chooseEncoder");
  const { toolsDir, log } = lastOptions;
  chosen = forgetOnFailure(
    (async () => {
      const tools = await toolsFor(DEFAULT_BUILD, toolsDir);
      log(`encoder demoted to libx264@${DEFAULT_BUILD}: ${reason}`);
      return { encoder: "libx264" as const, build: DEFAULT_BUILD, tools, results: [] };
    })(),
  );
  return chosen;
}

export function resetEncoderChoice(): void {
  chosen = null;
  lastOptions = null;
}
