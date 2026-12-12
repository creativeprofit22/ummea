// Downloads pinned Gyan FFmpeg builds into git-ignored .gg/tools/, checks size + SHA-256, unpacks.
// Usage: bun scripts/bootstrap-ffmpeg.ts [8.1.2|7.1]   (prints the ffmpeg.exe path)
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

export type Build = {
  id: string;
  url: string;
  byteLength: number;
  sha256: string;
  exeSha256: string;
};

// 8.1.2 pins from supa media-toolchain/manifest.v1.json.
// 7.1 (nv-codec-headers 12.x) kept for NVENC on drivers < 610, which 8.1.2's NVENC API 13.1
// requires; GTX 10-series cards top out at the 580 driver line.
export const BUILDS: Record<string, Build> = {
  "8.1.2": {
    id: "ffmpeg-8.1.2-essentials_build",
    url: "https://github.com/GyanD/codexffmpeg/releases/download/8.1.2/ffmpeg-8.1.2-essentials_build.zip",
    byteLength: 109728040,
    sha256: "db580001caa24ac104c8cb856cd113a87b0a443f7bdf47d8c12b1d740584a2ec",
    exeSha256: "1326dde4c84ff1f96fe6b8916c5bed29e163e9b5dccf995f6f3db069d143ec5e",
  },
  "7.1": {
    id: "ffmpeg-7.1-essentials_build",
    url: "https://github.com/GyanD/codexffmpeg/releases/download/7.1/ffmpeg-7.1-essentials_build.zip",
    byteLength: 92100272,
    sha256: "fa7d4d7e795db0e2503f49f105f46ed5852386f0cfdd819899be3b65ebde24fc",
    exeSha256: "2ce797a0f88d7f067180338fb227f7b1928ea727bd9a4d7a1d022f7c52af71a3",
  },
};

const TOOLS = resolve(import.meta.dir, "../.gg/tools");
const TAR = "C:\\Windows\\System32\\tar.exe";

const sha256 = async (path: string) =>
  createHash("sha256")
    .update(new Uint8Array(await Bun.file(path).arrayBuffer()))
    .digest("hex");

export function exePath(build: Build): string {
  return join(TOOLS, build.id, "bin", "ffmpeg.exe");
}

export async function bootstrap(version: string): Promise<string> {
  const build = BUILDS[version];
  if (!build)
    throw new Error(`unknown FFmpeg build ${version}; known: ${Object.keys(BUILDS).join(", ")}`);
  const exe = exePath(build);
  if (build.exeSha256 && existsSync(exe) && (await sha256(exe)) === build.exeSha256) return exe;

  const downloads = join(TOOLS, "downloads");
  mkdirSync(downloads, { recursive: true });
  const zip = join(downloads, `${build.id}.zip`);
  if (!existsSync(zip)) {
    const started = performance.now();
    const res = await fetch(build.url);
    if (!res.ok) throw new Error(`download failed: ${res.status} ${build.url}`);
    await Bun.write(`${zip}.part`, res);
    renameSync(`${zip}.part`, zip);
    console.error(`downloaded ${build.id} in ${Math.round(performance.now() - started)} ms`);
  }
  const size = Bun.file(zip).size;
  const hash = await sha256(zip);
  if (!build.sha256) {
    throw new Error(`${build.id} is not pinned yet: byteLength ${size}, sha256 ${hash}`);
  }
  if (size !== build.byteLength || hash !== build.sha256) {
    rmSync(zip);
    throw new Error(`${build.id} archive mismatch: got ${size} bytes sha256 ${hash}; deleted`);
  }

  const staging = join(TOOLS, `${build.id}.extract`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  const tar = Bun.spawnSync([TAR, "-xf", zip, "-C", staging], { stderr: "pipe" });
  if (tar.exitCode !== 0) throw new Error(`unpack failed: ${tar.stderr.toString().trim()}`);
  const top = readdirSync(staging);
  if (top.length !== 1) throw new Error(`unexpected archive layout: ${top.join(", ")}`);
  rmSync(join(TOOLS, build.id), { recursive: true, force: true });
  renameSync(join(staging, top[0]!), join(TOOLS, build.id));
  rmSync(staging, { recursive: true, force: true });

  const exeHash = await sha256(exe);
  if (!build.exeSha256) throw new Error(`${build.id} ffmpeg.exe not pinned yet: sha256 ${exeHash}`);
  if (exeHash !== build.exeSha256)
    throw new Error(`${build.id} ffmpeg.exe mismatch: sha256 ${exeHash}`);
  return exe;
}

if (import.meta.main) {
  try {
    console.log(await bootstrap(process.argv[2] ?? "8.1.2"));
  } catch (error) {
    console.error(`bootstrap-ffmpeg: ${(error as Error).message}`);
    process.exit(1);
  }
}
