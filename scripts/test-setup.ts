// Runs before `bun run test` (as pretest): parallel test files on a fresh copy would otherwise each
// download and unpack FFmpeg into the same folder and break each other.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { BUILDS, resolveTools } from "../apps/desktop/src/bun/toolchain";
import type { FfmpegBuild } from "../packages/core/src/index";

const ROOT = resolve(import.meta.dir, "..");
const DESKTOP = resolve(ROOT, "apps/desktop");
const PRELOAD = resolve(DESKTOP, ".hutch/devkit/api/preload/.generated/compiled.ts");

if (import.meta.main) {
  try {
    if (process.platform === "win32")
      for (const version of Object.keys(BUILDS) as FfmpegBuild[])
        await resolveTools(version, resolve(ROOT, ".gg/tools"));
    if (!existsSync(PRELOAD)) {
      const { exitCode } = Bun.spawnSync(["bun", "run", "electrobun", "prepare"], {
        cwd: DESKTOP,
        stdio: ["ignore", "inherit", "inherit"],
      });
      if (exitCode !== 0) throw new Error(`electrobun prepare failed (exit ${exitCode})`);
    }
  } catch (error) {
    console.error(`test-setup: ${(error as Error).message}`);
    process.exit(1);
  }
}
