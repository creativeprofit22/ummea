// Fetches a pinned Gyan FFmpeg build into git-ignored .gg/tools/ (hash-checked; see toolchain.ts).
// Usage: bun scripts/bootstrap-ffmpeg.ts [8.1.2|7.1]   (prints the ffmpeg path; honours UMMEA_FFMPEG_DIR)
import { resolve } from "node:path";
import { resolveTools } from "../apps/desktop/src/bun/toolchain";
import { DEFAULT_BUILD, type FfmpegBuild } from "../packages/core/src/index";

const TOOLS = resolve(import.meta.dir, "../.gg/tools");

if (import.meta.main) {
  try {
    // Unchecked cast: on Windows resolveTools reaches bootstrap, which rejects unknown builds with unknown_build.
    const version = (process.argv[2] as FfmpegBuild | undefined) ?? DEFAULT_BUILD;
    console.log((await resolveTools(version, TOOLS)).ffmpeg);
  } catch (error) {
    console.error(`bootstrap-ffmpeg: ${(error as Error).message}`);
    process.exit(1);
  }
}
