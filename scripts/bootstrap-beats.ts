// Fetches the pinned Beat This! runner and models into git-ignored .gg/tools/beat-detect/
// (hash-checked; see toolchain.ts) and prints the runner path. Honours UMMEA_BEAT_DIR.
// --cuda           also download supa's pinned CUDA archives (about 1.7 GB) and unpack the pack.
// --cuda=<folder>  link (or copy) an existing pack instead, e.g. supa's .cache/beat-runtime/cuda.
// Either way every file is hashed against its pin and stamped; only then does the app use CUDA.
// The pack goes to UMMEA_BEAT_CUDA_DIR when set, else .gg/tools/beat-detect/cuda.
import { copyFileSync, linkSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  BEAT_RUNTIME,
  fetchPinned,
  resolveBeatRunner,
  verifyPinned,
} from "../apps/desktop/src/bun/toolchain";

const TOOLS = resolve(import.meta.dir, "../.gg/tools");
const TAR = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

// supa beat-detect-runtime-manifest.json gpuPack.archives; member paths per BEAT_RUNTIME.cuda file.
const ARCHIVES = [
  {
    url: "https://github.com/microsoft/onnxruntime/releases/download/v1.28.0/onnxruntime-win-x64-gpu_cuda12-1.28.0.zip",
    byteLength: 455344532,
    sha256: "6b7bf16d6d30180db7f386fb179aa4e4f1313f0924531a2879b7b090b56518c1",
    dir: "onnxruntime-win-x64-gpu_cuda12-1.28.0/lib",
    match: /^onnxruntime/,
  },
  {
    url: "https://developer.download.nvidia.com/compute/cuda/redist/cuda_cudart/windows-x86_64/cuda_cudart-windows-x86_64-12.8.90-archive.zip",
    byteLength: 3037735,
    sha256: "4a39058fd8519444a81cfc7ae055d136f48d1a31ffa41ae255b35b2edd61e13b",
    dir: "cuda_cudart-windows-x86_64-12.8.90-archive/bin",
    match: /^cudart/,
  },
  {
    url: "https://developer.download.nvidia.com/compute/cuda/redist/libcublas/windows-x86_64/libcublas-windows-x86_64-12.8.4.1-archive.zip",
    byteLength: 563660944,
    sha256: "57a470112cec7e112c95253dde8b3c7184d795dbd92b0bde77a4cb7f8c94c8aa",
    dir: "libcublas-windows-x86_64-12.8.4.1-archive/bin",
    match: /^cublas/,
  },
  {
    url: "https://developer.download.nvidia.com/compute/cudnn/redist/cudnn/windows-x86_64/cudnn-windows-x86_64-9.10.2.21_cuda12-archive.zip",
    byteLength: 683336095,
    sha256: "c1a4567d822ebda7373fa1f19255dff4942302de741f830160b6c7d1fb31af23",
    dir: "cudnn-windows-x86_64-9.10.2.21_cuda12-archive/bin",
    match: /^cudnn/,
  },
];

const names = BEAT_RUNTIME.cuda.map(([file]) => file);

function linkFrom(from: string, target: string) {
  for (const name of names) {
    rmSync(join(target, name), { force: true });
    try {
      linkSync(join(from, name), join(target, name));
    } catch {
      copyFileSync(join(from, name), join(target, name));
    }
  }
}

async function download(target: string) {
  for (const archive of ARCHIVES) {
    const zip = join(TOOLS, "downloads", archive.url.split("/").at(-1)!);
    console.log(`fetching ${archive.url}`);
    await fetchPinned(zip, archive, {}, zip);
    const members = names.filter((n) => archive.match.test(n));
    const staging = join(target, ".extract");
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    const tar = Bun.spawnSync(
      [TAR, "-xf", zip, "-C", staging, ...members.map((n) => `${archive.dir}/${n}`)],
      { stderr: "pipe" },
    );
    if (tar.exitCode !== 0) throw new Error(`unpack failed: ${tar.stderr.toString().trim()}`);
    for (const name of members) {
      rmSync(join(target, name), { force: true });
      renameSync(join(staging, archive.dir, name), join(target, name));
    }
    rmSync(staging, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const runner = await resolveBeatRunner(TOOLS);
    console.log(runner.exe);
    const flag = process.argv.slice(2).find((a) => a === "--cuda" || a.startsWith("--cuda="));
    if (flag) {
      const target = process.env.UMMEA_BEAT_CUDA_DIR || join(TOOLS, "beat-detect", "cuda");
      mkdirSync(target, { recursive: true });
      if (flag === "--cuda") await download(target);
      else linkFrom(flag.slice("--cuda=".length), target);
      const problem = await verifyPinned(target, BEAT_RUNTIME.cuda);
      if (problem) throw new Error(`CUDA pack ${problem}`);
      console.log(`CUDA pack verified: ${target}`);
    }
  } catch (error) {
    console.error(`bootstrap-beats: ${(error as Error).message}`);
    process.exit(1);
  }
}
