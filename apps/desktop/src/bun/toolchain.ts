// Pinned downloads: Gyan FFmpeg builds (download, check size + SHA-256, unpack, pin both
// executables) and the Beat This! runner with its models. No Electrobun imports, so the
// bootstrap scripts can share it.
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
import { dirname, join } from "node:path";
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
export type Pin = { url: string; byteLength: number; sha256: string };
type PinnedFile = Pin & { file: string };

type ToolchainErrorCode =
  | "unknown_build"
  | "download_failed"
  | "hash_mismatch"
  | "unpack_failed"
  | "ffmpeg_unavailable"
  | "beat_unavailable";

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

// Empties staging and unpacks zip (or only the given members) into it with Windows tar.
export function extractArchive(zip: string, staging: string, members: string[] = []): void {
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  const tar = Bun.spawnSync([TAR, "-xf", zip, "-C", staging, ...members], { stderr: "pipe" });
  if (tar.exitCode !== 0)
    throw new ToolchainError("unpack_failed", `unpack failed: ${tar.stderr.toString().trim()}`);
}

// Streams so the ~110 MB archive and executables never sit in memory whole.
export async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

const binDir = (build: Build, toolsDir: string) => join(toolsDir, build.id, "bin");

// Null when every file (relative to dir) matches its pin. A `.verified` stamp (pins + size +
// mtime) skips rehashing big files on every launch when nothing changed on disk; with
// hash: false only the stamp is trusted and nothing is hashed.
export async function verifyPinned(
  dir: string,
  files: readonly (readonly [string, string])[],
  { hash = true } = {},
): Promise<string | null> {
  const missing = files.find(([name]) => !existsSync(join(dir, name)));
  if (missing) return `${missing[0]} missing`;
  const stamp = JSON.stringify(
    files.map(([name, pin]) => {
      const stat = statSync(join(dir, name));
      return { name, pin, size: stat.size, mtimeMs: stat.mtimeMs };
    }),
  );
  const stampPath = join(dir, ".verified");
  if (existsSync(stampPath) && readFileSync(stampPath, "utf8") === stamp) return null;
  if (!hash) return "not verified";
  for (const [name, pin] of files) {
    const got = await sha256File(join(dir, name));
    if (got !== pin) return `${name} mismatch: sha256 ${got}`;
  }
  writeFileSync(stampPath, stamp);
  return null;
}

export const verifyBuild = (bin: string, build: Build) =>
  verifyPinned(bin, [
    ["ffmpeg.exe", build.exeSha256],
    ["ffprobe.exe", build.ffprobeSha256],
  ]);

// Aborts when no bytes arrive for this long, so a slow link still finishes but a stall fails loud.
const STALL_MS = 60_000;
export type DownloadOptions = {
  fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  stallMs?: number;
};

// Rejects with fail() as soon as the signal aborts, so a fetch or read that ignores it still settles.
export function abortable<T>(
  work: Promise<T>,
  signal: AbortSignal,
  fail: () => unknown = () => signal.reason,
): Promise<T> {
  if (signal.aborted) return Promise.reject(fail());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(fail());
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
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

// Downloads pin.url to file unless it is already there, then checks size + SHA-256; a mismatch
// deletes the file and throws, so the next call downloads it again.
export async function fetchPinned(
  file: string,
  pin: Pin,
  options: DownloadOptions = {},
  label = file,
): Promise<void> {
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    await download(pin.url, `${file}.part`, options);
    renameSync(`${file}.part`, file);
  }
  const size = Bun.file(file).size;
  const hash = await sha256File(file);
  if (size !== pin.byteLength || hash !== pin.sha256) {
    rmSync(file);
    throw new ToolchainError(
      "hash_mismatch",
      `${label} mismatch: got ${size} bytes sha256 ${hash}; deleted`,
    );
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

  const zip = join(toolsDir, "downloads", `${build.id}.zip`);
  await fetchPinned(zip, build, options, `${build.id} archive`);

  const staging = join(toolsDir, `${build.id}.extract`);
  extractArchive(zip, staging);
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

// Beat This! runner (tools/beat-detect, release beat-detect-v1) and its models, pins from supa's
// beat-detect-runtime-manifest.json. The CUDA pack is never downloaded by the app:
// `bun scripts/bootstrap-beats.ts --cuda` installs and hashes it; the app trusts its stamp only.
export const BEAT_RUNTIME = {
  version: "rs-1.1.0",
  exe: {
    file: "supa-beat-detect.exe",
    url: "https://github.com/creativeprofit22/ummea/releases/download/beat-detect-v1/supa-beat-detect.exe",
    byteLength: 5834240,
    sha256: "8cb481e876e344a562108433dc0ef710f638b0ae4773fa16496fed980caa5a4d",
  },
  models: [
    {
      file: "mel_spectrogram.onnx",
      url: "https://raw.githubusercontent.com/danigb/beat-this-rs/1ae768e78f1ad83b0ed3886241dc29ffde853c40/models/mel_spectrogram.onnx",
      byteLength: 270742,
      sha256: "fdd59e65c515331308e4c8841edf99972deca646bdf6197744c2a5b7755e3de9",
    },
    {
      file: "beat_this.onnx",
      url: "https://github.com/danigb/beat-this-rs/releases/download/model-large/beat_this.onnx",
      byteLength: 83162650,
      sha256: "5f810debe53459b559127fb55bbad40035bb47cc567b20e501670f968c770f02",
    },
  ],
  // The CUDA and cuDNN DLLs here must match CUDA_LIBRARIES + CUDNN_LIBRARIES in tools/beat-detect/src/cuda.rs.
  cuda: [
    ["onnxruntime.dll", "26f031bfda1d4c5e5e257de72c45dad2f6f19c4f29c30e315e1808faaadbfe0e"],
    [
      "onnxruntime_providers_shared.dll",
      "e3b1c6abb05ad0c4cb63bbaf5b2284c43d6aa31cf0f5fa6398d31c13fb423e65",
    ],
    [
      "onnxruntime_providers_cuda.dll",
      "b8012b65a44a721113bee42aa3826b90e2957d24c2431254e6090b73450e027f",
    ],
    ["cudart64_12.dll", "c2c9a9c22a9bcba90e261825968836787b331038047a26770cffb7a583c28344"],
    ["cublasLt64_12.dll", "b199d1ff892a81b7fd3d57ba1781549609b41500b36008fef326038393ad46c7"],
    ["cublas64_12.dll", "9513540e4ec4c51ee9e7304138c2cc255c29a8c181f9e80c38efa25738becd99"],
    ["cudnn64_9.dll", "9edbcdff73b0af070eb160b2ce66e59feca04aa017351d8eedcc5e8e149967d2"],
    ["cudnn_graph64_9.dll", "a933efeb280a3252297f92d79f7e83003bcbc6f665872d11645d1dbbab9cb598"],
    ["cudnn_ops64_9.dll", "851d8f4191a24b322b0be738d191a3159455f0da4db47a19f5cc7ad6e55edf61"],
    ["cudnn_heuristic64_9.dll", "458175f12771a35de0ea39c04250d727c2424d42a7ffe0bc987ae81204748fba"],
    ["cudnn_adv64_9.dll", "f202e8ff36209ac4292fe2ef79d4539487495b3b948f0c978cc63298f43a1850"],
    ["cudnn_cnn64_9.dll", "3f03dec3b81f137f049e1d1c06ff469248eef54ff9424b3b9045fc0f69559d1a"],
    [
      "cudnn_engines_precompiled64_9.dll",
      "ebc2c1f74366b029a4350f7f9a3b109ccd5aa9b4ae02527950793dd29f7b74fb",
    ],
    [
      "cudnn_engines_runtime_compiled64_9.dll",
      "93ab6351ca0f2b6ca842f83d284e56c427525778c14657229801a13cf8121bd8",
    ],
  ],
} as const;

export type BeatRuntime = {
  exe: PinnedFile;
  models: readonly PinnedFile[];
  cuda: readonly (readonly [string, string])[];
};
// cudaProblem: why an installed CUDA pack was skipped (stale or incomplete); unset when none is installed.
export type BeatRunner = { exe: string; models: string; cuda: string | null; cudaProblem?: string };
type BeatCuda = Pick<BeatRunner, "cuda" | "cudaProblem">;

const beatFiles = (runtime: BeatRuntime): PinnedFile[] => [
  runtime.exe,
  ...runtime.models.map((m) => ({ ...m, file: join("models", m.file) })),
];

// Fetches the runner and models into dir when missing or changed; the stamp skips rehashing the
// 83 MB model on later calls.
export async function installBeatRunner(
  dir: string,
  runtime: BeatRuntime = BEAT_RUNTIME,
  options: DownloadOptions = {},
): Promise<{ exe: string; models: string }> {
  const files = beatFiles(runtime);
  const paths = { exe: join(dir, runtime.exe.file), models: join(dir, "models") };
  const pins = files.map((f) => [f.file, f.sha256] as const);
  if ((await verifyPinned(dir, pins)) === null) return paths;
  for (const f of files) {
    const path = join(dir, f.file);
    // A wrong-size leftover would only fail its hash; drop it so it is fetched again.
    if (existsSync(path) && statSync(path).size !== f.byteLength) rmSync(path);
    await fetchPinned(path, f, options, f.file);
  }
  const problem = await verifyPinned(dir, pins);
  if (problem) throw new ToolchainError("hash_mismatch", `beat runner ${problem}`);
  return paths;
}

// The CUDA pack folder when bootstrap-beats stamped it as verified; cuda null means CPU.
export async function beatCudaDir(
  dir: string,
  runtime: BeatRuntime = BEAT_RUNTIME,
): Promise<BeatCuda> {
  if (!existsSync(dir)) return { cuda: null };
  const problem = await verifyPinned(dir, runtime.cuda, { hash: false });
  return problem === null ? { cuda: dir } : { cuda: null, cudaProblem: problem };
}

// UMMEA_BEAT_DIR points at a ready folder (runner + models/); otherwise the pinned Windows runner.
// UMMEA_BEAT_CUDA_DIR overrides <toolsDir>/beat-detect/cuda.
export async function resolveBeatRunner(
  toolsDir: string,
  options: DownloadOptions = {},
): Promise<BeatRunner> {
  const base = join(toolsDir, "beat-detect");
  const cuda = () => beatCudaDir(process.env.UMMEA_BEAT_CUDA_DIR || join(base, "cuda"));
  const dir = process.env.UMMEA_BEAT_DIR;
  if (dir) {
    const ext = process.platform === "win32" ? ".exe" : "";
    const runner = { exe: join(dir, `supa-beat-detect${ext}`), models: join(dir, "models") };
    for (const path of [runner.exe, runner.models])
      if (!existsSync(path))
        throw new ToolchainError("beat_unavailable", `UMMEA_BEAT_DIR has no ${path}`);
    return { ...runner, ...(await cuda()) };
  }
  if (process.platform !== "win32")
    throw new ToolchainError(
      "beat_unavailable",
      `no pinned beat runner for ${process.platform}; set UMMEA_BEAT_DIR to a folder with supa-beat-detect and models/`,
    );
  return { ...(await installBeatRunner(base, BEAT_RUNTIME, options)), ...(await cuda()) };
}
