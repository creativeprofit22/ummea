// SPIKE-2 (throwaway): draw supa's graphics bench scene with CPU Skia in Bun workers and pipe raw
// RGBA frames into FFmpeg stdin. Modes: --probe | --encoder <name|auto> | --still <n> | --vmaf
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, type FfmpegBuild } from "../packages/core/src/index";
import { bootstrap } from "./bootstrap-ffmpeg";

export const W = 1080;
export const H = 1920;
export const FPS = 30;
export const FRAMES = 300;
export const WORKERS = 3;
export const IN_FLIGHT_PER_WORKER = 2;
export const ENCODERS = ["libx264-ref", "libx264", "h264_mf", "h264_nvenc"] as const;
export type Encoder = (typeof ENCODERS)[number];
export const PROBE_ORDER: Encoder[] = ["h264_nvenc", "h264_mf", "libx264"];

const OUT_DIR = resolve(import.meta.dir, "../.gg/tmp/export");
const FONT = "C:\\Windows\\Fonts\\arial.ttf";
const COLOR = [
  "-colorspace",
  "bt709",
  "-color_primaries",
  "bt709",
  "-color_trc",
  "bt709",
  "-color_range",
  "tv",
];

// Explicit bt709 matrix: swscale defaults to bt601 for rgb->yuv, which would shift colours.
// setparams too: untagged rawvideo frame props otherwise override the -color_* output flags.
const vf = (pix: string) => [
  "-vf",
  `scale=out_color_matrix=bt709:out_range=tv,format=${pix},setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709`,
];

export function encoderArgs(encoder: Encoder): string[] {
  switch (encoder) {
    case "libx264-ref":
      return ["-c:v", "libx264", "-crf", "18", "-preset", "medium", ...vf("yuv420p"), ...COLOR];
    case "libx264":
      return [
        "-c:v",
        "libx264",
        "-crf",
        "18",
        "-preset",
        "slow",
        "-tune",
        "animation",
        ...vf("yuv420p"),
        ...COLOR,
      ];
    case "h264_mf":
      return [
        "-c:v",
        "h264_mf",
        "-hw_encoding",
        "1",
        "-profile:v",
        "100",
        "-b:v",
        "12007k",
        ...vf("nv12"),
        ...COLOR,
      ];
    case "h264_nvenc":
      return ["-c:v", "h264_nvenc", "-preset", "p5", "-cq", "19", ...vf("yuv420p"), ...COLOR];
  }
}

// NVENC runs on the 7.1 build (nv-codec-headers 12.x): 8.1.2 needs driver 610+ (API 13.1).
export const buildFor = (encoder: Encoder): FfmpegBuild =>
  encoder === "h264_nvenc" ? "7.1" : DEFAULT_BUILD;
// Downloads the build if missing and checks its pinned SHA-256; once per build per run.
const ready = new Map<string, Promise<string>>();
export function ensureFfmpeg(encoder: Encoder): Promise<string> {
  const build = buildFor(encoder);
  let exe = ready.get(build);
  if (!exe) {
    exe = bootstrap(build).catch((error: Error) => {
      ready.delete(build);
      throw new Error(
        `FFmpeg ${build} unavailable (bun scripts/bootstrap-ffmpeg.ts ${build}): ${error.message}`,
      );
    });
    ready.set(build, exe);
  }
  return exe;
}

export const workerFor = (frame: number, workers: number) => frame % workers;

export type ProbeResult = { encoder: Encoder; ok: boolean; detail: string };

export async function pickEncoder(
  order: Encoder[],
  probe: (encoder: Encoder) => Promise<ProbeResult>,
): Promise<{ chosen: Encoder; results: ProbeResult[] }> {
  const results: ProbeResult[] = [];
  for (const encoder of order) {
    const result = await probe(encoder);
    results.push(result);
    if (result.ok) return { chosen: encoder, results };
  }
  return { chosen: "libx264", results };
}

export function probeStatus(results: ProbeResult[] | null, failedEncoder?: Encoder): string {
  let status = !results
    ? "skipped"
    : results.some((r) => r.ok)
      ? "ok"
      : "all failed, libx264 fallback";
  if (failedEncoder) status += `; reran on libx264 after ${failedEncoder} failed`;
  return status;
}

const lastLine = (text: string) => text.trim().split(/\r?\n/).at(-1) ?? "";

async function probeEncoder(encoder: Encoder): Promise<ProbeResult> {
  let exe: string;
  try {
    exe = await ensureFfmpeg(encoder);
  } catch (error) {
    return { encoder, ok: false, detail: (error as Error).message };
  }
  const args = ["-hide_banner", "-f", "lavfi", "-i", `testsrc2=s=${W}x${H}:r=${FPS}`, "-t", "2"];
  const proc = Bun.spawn([exe, ...args, ...encoderArgs(encoder), "-f", "null", "-"], {
    stderr: "pipe",
  });
  const stderr = await new Response(proc.stderr).text();
  const ok = (await proc.exited) === 0;
  return { encoder, ok, detail: ok ? "ok" : lastLine(stderr) };
}

// ---------- scene ----------

type Ctx = import("@napi-rs/canvas").SKRSContext2D;
const ease = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
};
const COLORS = [
  "#ff5a5f",
  "#ffb400",
  "#00a699",
  "#3d7eff",
  "#8e44ad",
  "#f78fb3",
  "#2ecc71",
  "#e67e22",
];

export function drawAt(ctx: Ctx, t: number): void {
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#101418";
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 8; i++) {
    const enter = ease((t - 0.25 * i) / 0.9);
    const exit = ease((t - 8.5 - 0.1 * i) / 1.2);
    const x = 110 - (1 - enter) * 1000 + exit * 1000;
    const y = 180 + i * 210 + 24 * Math.sin(2 * Math.PI * (t / 4 + i / 8));
    ctx.globalAlpha = enter * (1 - exit);
    ctx.fillStyle = COLORS[i]!;
    ctx.beginPath();
    ctx.roundRect(x, y, 860, 160, 36);
    ctx.fill();
    const textIn = ease((t - 0.25 * i - 0.5) / 0.8);
    ctx.globalAlpha = textIn * (1 - exit);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 64px Arial";
    ctx.fillText(`Layer ${i + 1} · ${t.toFixed(2)} s`, x + 48 + (1 - textIn) * 60, y + 102);
  }
  ctx.globalAlpha = 1;
}

async function makeCanvas() {
  const { createCanvas, GlobalFonts } = await import("@napi-rs/canvas");
  if (!GlobalFonts.registerFromPath(FONT, "Arial")) throw new Error(`font failed to load: ${FONT}`);
  const canvas = createCanvas(W, H);
  return { canvas, ctx: canvas.getContext("2d") };
}

// ---------- worker ----------

declare const self: Worker;
if (!Bun.isMainThread) {
  const { canvas, ctx } = await makeCanvas();
  self.onmessage = (event: MessageEvent<number>) => {
    const frame = event.data;
    drawAt(ctx, frame / FPS);
    const pixels = new Uint8Array(canvas.data());
    postMessage({ frame, pixels }, [pixels.buffer]);
  };
  postMessage({ ready: true });
}

// ---------- export ----------

type FrameMsg = { frame: number; pixels: Uint8Array };

// Frames arrive out of order; a worker error must wake the waiter, or the export hangs silently.
export function frameQueue() {
  const ready = new Map<number, Uint8Array>();
  let failure: string | null = null;
  let wake: (() => void) | null = null;
  return {
    deliver(frame: number, pixels: Uint8Array) {
      ready.set(frame, pixels);
      wake?.();
    },
    fail(message: string) {
      failure ??= message;
      wake?.();
    },
    async take(next: number): Promise<Uint8Array> {
      while (!ready.has(next)) {
        if (failure !== null) throw new Error(`worker failed drawing frame ${next}: ${failure}`);
        await new Promise<void>((ok) => (wake = ok));
      }
      const pixels = ready.get(next)!;
      ready.delete(next);
      return pixels;
    },
  };
}

function startWorkers(count: number): Promise<Worker[]> {
  return Promise.all(
    Array.from({ length: count }, () => {
      const worker = new Worker(import.meta.url);
      return new Promise<Worker>((ok, fail) => {
        worker.onmessage = () => ok(worker);
        worker.onerror = (e) => fail(new Error(e.message));
      });
    }),
  );
}

const listing = (dir: string) => new Set(existsSync(dir) ? readdirSync(dir) : []);

type GpuStats = { stop: () => Promise<string> };
function sampleGpu(): GpuStats {
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  try {
    proc = Bun.spawn(
      [
        "nvidia-smi",
        "--query-gpu=utilization.gpu,utilization.encoder",
        "--format=csv,noheader,nounits",
        "-lms",
        "250",
      ],
      { stdout: "pipe", stderr: "ignore" },
    );
  } catch {
    proc = null;
  }
  return {
    async stop() {
      if (!proc) return "gpu utilisation unavailable (nvidia-smi missing)";
      proc.kill();
      const text = await new Response(proc.stdout as ReadableStream).text();
      const rows = text
        .trim()
        .split(/\r?\n/)
        .map((l) => l.split(",").map((v) => Number(v.trim())))
        .filter((r) => r.length === 2 && r.every(Number.isFinite));
      if (rows.length === 0) return "gpu utilisation unavailable (no samples)";
      const stat = (k: number) => {
        const vals = rows.map((r) => r[k]!);
        return `mean ${(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)}% max ${Math.max(...vals)}%`;
      };
      return `gpu ${stat(0)}, encoder ${stat(1)} (${rows.length} samples)`;
    },
  };
}

async function encode(
  encoder: Encoder,
  out: string,
  ffTemp: string,
): Promise<{ ms: number; ffCpuS: number }> {
  const exe = await ensureFfmpeg(encoder);
  const workers = await startWorkers(WORKERS);
  const args = [
    "-hide_banner",
    "-y",
    "-benchmark",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "-s",
    `${W}x${H}`,
    "-r",
    String(FPS),
    "-i",
    "-",
    ...encoderArgs(encoder),
    out,
  ];
  const started = performance.now();
  const ff = spawn(exe, args, {
    stdio: ["pipe", "ignore", "pipe"],
    env: { ...process.env, TEMP: ffTemp, TMP: ffTemp },
  });
  let stderr = "";
  ff.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
  let spawnError = "";
  const exited = new Promise<number>((ok) => {
    ff.on("close", (code) => ok(code ?? -1));
    ff.on("error", (error) => {
      spawnError = `could not run ${exe}: ${error.message}`;
      ok(-1);
    });
  });
  ff.stdin.on("error", () => {}); // a dying FFmpeg reports through its exit code

  const queue = frameQueue();
  for (const worker of workers) {
    worker.onmessage = (e: MessageEvent<FrameMsg>) => queue.deliver(e.data.frame, e.data.pixels);
    worker.onerror = (e) => queue.fail(e.message || "unknown worker error");
  }
  let requested = 0;
  const window = WORKERS * IN_FLIGHT_PER_WORKER;
  try {
    for (let next = 0; next < FRAMES; next++) {
      while (requested < FRAMES && requested < next + window) {
        workers[workerFor(requested, WORKERS)]!.postMessage(requested++);
      }
      const pixels = await queue.take(next);
      if (ff.exitCode !== null || spawnError) break;
      if (!ff.stdin.write(pixels)) await Promise.race([once(ff.stdin, "drain"), exited]);
    }
    ff.stdin.end();
  } catch (error) {
    ff.kill();
    await exited;
    throw error;
  } finally {
    for (const worker of workers) worker.terminate();
  }
  const code = await exited;
  const ms = Math.round(performance.now() - started);
  if (code !== 0)
    throw new Error(`${encoder} failed (exit ${code}): ${spawnError || lastLine(stderr)}`);
  const bench = /utime=([\d.]+)s stime=([\d.]+)s/.exec(stderr);
  return { ms, ffCpuS: bench ? Number(bench[1]) + Number(bench[2]) : NaN };
}

// FFmpeg -y creates the output at start, so a failed encoder leaves a partial file behind.
export function discardFailedAttempt(out: string, ffTemp: string): void {
  rmSync(out, { force: true });
  rmSync(ffTemp, { recursive: true, force: true });
  mkdirSync(ffTemp);
}

async function exportOnce(
  requested: Encoder | "auto",
): Promise<{ encoder: Encoder; out: string; ms: number; probe: string }> {
  let encoder: Encoder = requested === "auto" ? "libx264" : requested;
  let probeResults: ProbeResult[] | null = null;
  let failedEncoder: Encoder | undefined;
  if (requested === "auto") {
    const pick = await pickEncoder(PROBE_ORDER, probeEncoder);
    for (const r of pick.results) console.log(`probe ${r.encoder}: ${r.detail}`);
    encoder = pick.chosen;
    probeResults = pick.results;
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const temp = tmpdir();
  const ffTemp = join(OUT_DIR, "ffmpeg-temp");
  rmSync(ffTemp, { recursive: true, force: true });
  mkdirSync(ffTemp);
  const beforeOut = listing(OUT_DIR);
  const beforeTmp = listing(temp);
  const gpu = sampleGpu();
  const cpu0 = process.cpuUsage();
  let out = join(OUT_DIR, `${encoder}.mp4`);
  let result: { ms: number; ffCpuS: number };
  try {
    result = await encode(encoder, out, ffTemp);
  } catch (error) {
    if (encoder === "libx264" || encoder === "libx264-ref") throw error;
    console.log(`${(error as Error).message}; rerunning on libx264`);
    discardFailedAttempt(out, ffTemp);
    failedEncoder = encoder;
    encoder = "libx264";
    out = join(OUT_DIR, `${encoder}.mp4`);
    result = await encode(encoder, out, ffTemp);
  }
  const cpu = process.cpuUsage(cpu0);
  console.log(await gpu.stop());
  const bunCpuS = (cpu.user + cpu.system) / 1e6;
  const cores = navigator.hardwareConcurrency;
  const cpuPct = ((bunCpuS + result.ffCpuS) / (result.ms / 1000) / cores) * 100;
  console.log(
    `cpu ${cpuPct.toFixed(1)}% of ${cores} cores (bun ${bunCpuS.toFixed(1)} s, ffmpeg ${result.ffCpuS.toFixed(1)} s)`,
  );

  const outName = `${encoder}.mp4`;
  const newOut = [...listing(OUT_DIR)].filter((n) => !beforeOut.has(n) && n !== outName);
  const ffTempFiles = readdirSync(ffTemp);
  // The OS temp dir is shared with every program, so only frame-sized newcomers count there.
  const newTmp = [...listing(temp)].filter((n) => !beforeTmp.has(n));
  const bigTmp = newTmp.filter((n) => {
    const path = join(temp, n);
    return existsSync(path) && (statSync(path).isDirectory() || statSync(path).size >= W * H * 4);
  });
  const leaked = [
    ...newOut,
    ...ffTempFiles.map((n) => join(ffTemp, n)),
    ...bigTmp.map((n) => join(temp, n)),
  ];
  if (leaked.length) throw new Error(`files appeared during export: ${leaked.join(", ")}`);
  rmSync(ffTemp, { recursive: true, force: true });
  console.log(
    `no-disk check ok: only ${outName} written (ffmpeg TEMP empty; ${newTmp.length} small unrelated files in ${temp})`,
  );
  return { encoder, out, ms: result.ms, probe: probeStatus(probeResults, failedEncoder) };
}

async function still(frame: number) {
  const { canvas, ctx } = await makeCanvas();
  drawAt(ctx, frame / FPS);
  mkdirSync(OUT_DIR, { recursive: true });
  const out = join(OUT_DIR, `frame${frame}.png`);
  await Bun.write(out, canvas.encodeSync("png"));
  console.log(`still written ${out}`);
}

async function vmaf() {
  const available: Encoder[] = [];
  for (const encoder of ENCODERS) {
    if (encoder !== "libx264-ref" && !(await probeEncoder(encoder)).ok) {
      console.log(`vmaf ${encoder}: skipped, probe failed`);
      continue;
    }
    const done = await exportOnce(encoder);
    if (done.encoder !== encoder) continue;
    console.log(`export ${encoder} done in ${(done.ms / 1000).toFixed(2)} s`);
    available.push(encoder);
  }
  const ref = join(OUT_DIR, "libx264-ref.mp4");
  const exe = await ensureFfmpeg("libx264");
  for (const encoder of available) {
    const graph = "[0:v]setpts=N/(30*TB)[d];[1:v]setpts=N/(30*TB)[r];[d][r]libvmaf=n_threads=6";
    const dist = join(OUT_DIR, `${encoder}.mp4`);
    const proc = Bun.spawn(
      [exe, "-hide_banner", "-i", dist, "-i", ref, "-lavfi", graph, "-f", "null", "-"],
      {
        stderr: "pipe",
      },
    );
    const stderr = await new Response(proc.stderr).text();
    if ((await proc.exited) !== 0) throw new Error(`vmaf ${encoder} failed: ${lastLine(stderr)}`);
    const score = /VMAF score: ([\d.]+)/.exec(stderr)?.[1] ?? "not printed";
    const size = Bun.file(dist).size;
    console.log(`VMAF ${encoder} vs libx264-ref: ${score} (file ${size} bytes)`);
  }
}

if (Bun.isMainThread && import.meta.main) {
  const [mode, value] = process.argv.slice(2);
  try {
    if (mode === "--probe") {
      for (const encoder of PROBE_ORDER) {
        const r = await probeEncoder(encoder);
        console.log(
          `probe ${encoder} (ffmpeg ${buildFor(encoder)}): ${r.ok ? "ok" : `failed: ${r.detail}`}`,
        );
      }
    } else if (mode === "--encoder") {
      const wanted = (value ?? "auto") as Encoder | "auto";
      if (wanted !== "auto" && !ENCODERS.includes(wanted))
        throw new Error(`unknown encoder ${wanted}`);
      const done = await exportOnce(wanted);
      console.log(`BENCH exportMs=${done.ms}`);
      console.log(
        `export done in ${(done.ms / 1000).toFixed(2)} s, encoder ${done.encoder}, probe ${done.probe}`,
      );
    } else if (mode === "--still") {
      await still(Number(value ?? 150));
    } else if (mode === "--vmaf") {
      await vmaf();
    } else {
      throw new Error("usage: --probe | --encoder <name|auto> | --still <frame> | --vmaf");
    }
  } catch (error) {
    console.error(`spike-export: ${(error as Error).message}`);
    process.exit(1);
  }
}
