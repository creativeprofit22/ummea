// Fetches a pinned Gyan FFmpeg build into git-ignored .gg/tools/ (hash-checked; see toolchain.ts).
// Usage: bun scripts/bootstrap-ffmpeg.ts [8.1.2|7.1]   (prints the ffmpeg.exe path)
import { resolve } from "node:path";
import { bootstrap as bootstrapTools } from "../apps/desktop/src/bun/toolchain";
import { DEFAULT_BUILD, type FfmpegBuild } from "../packages/core/src/index";

export const TOOLS = resolve(import.meta.dir, "../.gg/tools");

export async function bootstrap(version: FfmpegBuild): Promise<string> {
  return (await bootstrapTools(version, TOOLS)).ffmpeg;
}

if (import.meta.main) {
  try {
    // Unchecked cast: toolchain bootstrap rejects unknown builds with unknown_build.
    console.log(await bootstrap((process.argv[2] as FfmpegBuild | undefined) ?? DEFAULT_BUILD));
  } catch (error) {
    console.error(`bootstrap-ffmpeg: ${(error as Error).message}`);
    process.exit(1);
  }
}
