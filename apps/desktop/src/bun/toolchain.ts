// Pinned Gyan FFmpeg builds: download, check size + SHA-256, unpack, then pin both executables.
// No Electrobun imports, so scripts/bootstrap-ffmpeg.ts can share it.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { FfmpegBuild } from "@ummea/core";

export type Build = {
  id: string;
  url: string;
  byteLength: number;
  sha256: string;
  exeSha256: string;
  ffprobeSha256: string;
};

export type Tools = { ffmpeg: string; ffprobe: string };

export type ToolchainErrorCode =
  | "unknown_build"
  | "download_failed"
  | "hash_mismatch"
  | "unpack_failed"
  | "ffmpeg_unavailable";

export class ToolchainError extends Error {
  constructor(
    readonly code: ToolchainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolchainError";
  }
}

// 8.1.2 pins from supa media-toolchain/manifest.v1.json.
// 7.1 (nv-codec-headers 12.x) kept for NVENC on drivers < 610, which 8.1.2's NVENC API 13.1
// requires; GTX 10-series cards top out at the 580 driver line.
export const BUILDS: Record<FfmpegBuild, Build> = {
  "8.1.2": {
    id: "ffmpeg-8.1.2-essentials_build",
    url: "https://github.com/GyanD/codexffmpeg/releases/download/8.1.2/ffmpeg-8.1.2-essentials_build.zip",
    byteLength: 109728040,
    sha256: "db580001caa24ac104c8cb856cd113a87b0a443f7bdf47d8c12b1d740584a2ec",
    exeSha256: "1326dde4c84ff1f96fe6b8916c5bed29e163e9b5dccf995f6f3db069d143ec5e",
    ffprobeSha256: "b49ccc7c6547b141ad5a2f6ec69cc04323d7133d7704d70b331b904c63eecb07",
  },
  "7.1": {
    id: "ffmpeg-7.1-essentials_build",
    url: "https://github.com/GyanD/codexffmpeg/releases/download/7.1/ffmpeg-7.1-essentials_build.zip",
    byteLength: 92100272,
    sha256: "fa7d4d7e795db0e2503f49f105f46ed5852386f0cfdd819899be3b65ebde24fc",
    exeSha256: "2ce797a0f88d7f067180338fb227f7b1928ea727bd9a4d7a1d022f7c52af71a3",
    ffprobeSha256: "436bf02524d50135ed9965b90d1e0ad7f26c5c236132613a2edb87ef8b6873d0",
  },
};

const TAR = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

// Streams so the ~110 MB archive and executables never sit in memory whole.
export async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

const binDir = (build: Build, toolsDir: string) => join(toolsDir, build.id, "bin");

// Null when both executables match their pins. A `.verified` stamp (pins + size + mtime) skips
// rehashing ~100 MB on every launch when nothing changed on disk.
export async function verifyBuild(bin: string, build: Build): Promise<string | null> {
  const files: [string, string][] = [
    ["ffmpeg.exe", build.exeSha256],
    ["ffprobe.exe", build.ffprobeSha256],
  ];
  const missing = files.find(([name]) => !existsSync(join(bin, name)));
  if (missing) return `${missing[0]} missing`;
  const stamp = JSON.stringify(
    files.map(([name, pin]) => {
      const stat = statSync(join(bin, name));
      return { name, pin, size: stat.size, mtimeMs: stat.mtimeMs };
    }),
  );
  const stampPath = join(bin, ".verified");
  if (existsSync(stampPath) && readFileSync(stampPath, "utf8") === stamp) return null;
  for (const [name, pin] of files) {
    const hash = await sha256File(join(bin, name));
    if (hash !== pin) return `${name} mismatch: sha256 ${hash}`;
  }
  writeFileSync(stampPath, stamp);
  return null;
}

// Aborts when no bytes arrive for this long, so a slow link still finishes but a stall fails loud.
const STALL_MS = 60_000;
export type DownloadOptions = {
  fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  stallMs?: number;
};

// Races so a fetch or read that ignores the signal still settles.
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

async function download(url: string, dest: string, options: DownloadOptions): Promise<void> {
  const stallMs = options.stallMs ?? STALL_MS;
  const abort = new AbortController();
  let timer = setTimeout(() => abort.abort(), stallMs);
  const sink = Bun.file(dest).writer();
  try {
    const res = await abortable(
      (options.fetch ?? fetch)(url, { signal: abort.signal }),
      abort.signal,
    );
    if (!res.ok || !res.body)
      throw new ToolchainError("download_failed", `download failed: ${res.status} ${url}`);
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await abortable(reader.read(), abort.signal);
      if (done) break;
      clearTimeout(timer);
      timer = setTimeout(() => abort.abort(), stallMs);
      sink.write(value);
    }
    await sink.end();
  } catch (error) {
    await Promise.resolve(sink.end()).catch(() => {});
    rmSync(dest, { force: true });
    if (error instanceof ToolchainError) throw error;
    const detail = abort.signal.aborted
      ? `timed out: no data for ${stallMs / 1000} s`
      : (error as Error).message;
    throw new ToolchainError("download_failed", `download ${detail}: ${url}`);
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

export async function bootstrap(
  version: FfmpegBuild,
  toolsDir: string,
  options: DownloadOptions = {},
): Promise<Tools> {
  const build = BUILDS[version];
  if (!build)
    throw new ToolchainError(
      "unknown_build",
      `unknown FFmpeg build ${version}; known: ${Object.keys(BUILDS).join(", ")}`,
    );
  const bin = binDir(build, toolsDir);
  const tools = { ffmpeg: join(bin, "ffmpeg.exe"), ffprobe: join(bin, "ffprobe.exe") };
  if ((await verifyBuild(bin, build)) === null) return tools;

  const downloads = join(toolsDir, "downloads");
  mkdirSync(downloads, { recursive: true });
  const zip = join(downloads, `${build.id}.zip`);
  if (!existsSync(zip)) {
    await download(build.url, `${zip}.part`, options);
    renameSync(`${zip}.part`, zip);
  }
  const size = Bun.file(zip).size;
  const hash = await sha256File(zip);
  if (size !== build.byteLength || hash !== build.sha256) {
    rmSync(zip);
    throw new ToolchainError(
      "hash_mismatch",
      `${build.id} archive mismatch: got ${size} bytes sha256 ${hash}; deleted`,
    );
  }

  const staging = join(toolsDir, `${build.id}.extract`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  const tar = Bun.spawnSync([TAR, "-xf", zip, "-C", staging], { stderr: "pipe" });
  if (tar.exitCode !== 0)
    throw new ToolchainError("unpack_failed", `unpack failed: ${tar.stderr.toString().trim()}`);
  const top = readdirSync(staging);
  if (top.length !== 1)
    throw new ToolchainError("unpack_failed", `unexpected archive layout: ${top.join(", ")}`);
  rmSync(join(toolsDir, build.id), { recursive: true, force: true });
  renameSync(join(staging, top[0]!), join(toolsDir, build.id));
  rmSync(staging, { recursive: true, force: true });

  const problem = await verifyBuild(bin, build);
  if (problem) throw new ToolchainError("hash_mismatch", `${build.id} ${problem}`);
  return tools;
}

// UMMEA_FFMPEG_DIR points at a ready folder (Linux CI); otherwise the pinned Windows build.
export async function resolveTools(version: FfmpegBuild, toolsDir: string): Promise<Tools> {
  const dir = process.env.UMMEA_FFMPEG_DIR;
  if (dir) {
    const ext = process.platform === "win32" ? ".exe" : "";
    const tools = { ffmpeg: join(dir, `ffmpeg${ext}`), ffprobe: join(dir, `ffprobe${ext}`) };
    for (const exe of Object.values(tools))
      if (!existsSync(exe))
        throw new ToolchainError("ffmpeg_unavailable", `UMMEA_FFMPEG_DIR has no ${exe}`);
    return tools;
  }
  if (process.platform !== "win32")
    throw new ToolchainError(
      "ffmpeg_unavailable",
      `no pinned FFmpeg build for ${process.platform}; set UMMEA_FFMPEG_DIR to a folder with ffmpeg and ffprobe`,
    );
  return bootstrap(version, toolsDir);
}
