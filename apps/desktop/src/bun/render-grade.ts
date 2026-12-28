// The style's colour grade as a cached .cube LUT for FFmpeg.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyCube,
  gradeToCube,
  inputPath,
  isNeutralGrade,
  parseCube,
  type Grade,
} from "@ummea/core";
import type { Log } from "./ffmpeg";
import { ms } from "./render-shared";

export type PlanGrade = { lutPath: string; graphics: boolean; black: number[] } | null;

function importedCube(grade: Readonly<Grade>) {
  if (grade.cubePath === undefined) return undefined;
  const path = inputPath(grade.cubePath);
  try {
    return parseCube(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`grade cube ${path}: ${(error as Error).message}`);
  }
}

// Writes the style's grade as a .cube named by its hash (reused when present); null when neutral.
export function gradeLut(
  grade: Readonly<Grade>,
  cacheDir: string | undefined,
  log: Log,
): PlanGrade {
  if (isNeutralGrade(grade)) return null;
  if (!cacheDir) throw new Error("render needs a cache folder (cacheDir) for a colour grade LUT");
  const started = performance.now();
  const { text, hash } = gradeToCube(grade, importedCube(grade));
  const dir = join(cacheDir, "luts");
  const file = join(dir, `${hash}.cube`);
  const short = hash.slice(0, 12);
  if (existsSync(file)) {
    log(`grade lut ${short} reused`);
  } else {
    mkdirSync(dir, { recursive: true });
    // Unique part file, so two renders writing the same LUT never share one.
    const part = `${file}.${crypto.randomUUID()}.part`;
    writeFileSync(part, text);
    try {
      renameSync(part, file);
    } catch (error) {
      rmSync(part, { force: true });
      if (!existsSync(file)) throw error;
    }
    log(`grade lut ${short} written in ${ms(started)} ms`);
  }
  const black = [...applyCube(parseCube(text), [0, 0, 0])];
  return { lutPath: file, graphics: grade.gradeGraphics, black };
}
