// The style's film grain as a cached raw noise plate for FFmpeg.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { grainPlate, grainPlateSize, RENDER_RECIPE_VERSION, type GrainStyle } from "@ummea/core";
import type { Log } from "./ffmpeg";
import { ms } from "./render-shared";

export type PlanGrain = { platePath: string; width: number; height: number; seed: number } | null;

// Writes the plate named by what shapes its bytes (reused when present); null when grain is off.
export function grainFile(
  grain: Readonly<GrainStyle>,
  size: { width: number; height: number },
  cacheDir: string | undefined,
  log: Log,
): PlanGrain {
  if (grain.amount === 0) return null;
  if (!cacheDir) throw new Error("render needs a cache folder (cacheDir) for film grain");
  const started = performance.now();
  const key = [RENDER_RECIPE_VERSION, size.width, size.height, grain];
  const hash = createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 16);
  const dir = join(cacheDir, "grain");
  const file = join(dir, `${hash}.yuv`);
  if (existsSync(file)) {
    log(`grain plate ${hash} reused`);
  } else {
    const { bytes } = grainPlate(size.width, size.height, grain);
    mkdirSync(dir, { recursive: true });
    // Unique part file, so two renders writing the same plate never share one.
    const part = `${file}.${crypto.randomUUID()}.part`;
    writeFileSync(part, bytes);
    try {
      renameSync(part, file);
    } catch (error) {
      rmSync(part, { force: true });
      if (!existsSync(file)) throw error;
    }
    log(`grain plate ${hash} written in ${ms(started)} ms`);
  }
  return { platePath: file, ...grainPlateSize(size.width, size.height), seed: grain.seed };
}
