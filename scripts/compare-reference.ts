// Draft vs reference compare (LOOK-16): reference cuts from a cpu measureReference, then the compare
// table and notes, and BENCH referenceMs= (the compare alone, both decodes plus the maths).
// bun scripts/compare-reference.ts <reference> <draft>; with no args the reference-bench fixture
// against a held-then-popped copy of it (6 fps held to 30, built once into .gg/tmp/reference-bench/).
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "../packages/core/src/index";
import { probeMedia, runFfmpeg, toolsFor } from "../apps/desktop/src/bun/ffmpeg";
import { measureReference } from "../apps/desktop/src/bun/reference";
import { compareReference, formatCompare } from "../apps/desktop/src/bun/reference-compare";

const ROOT = resolve(import.meta.dir, "..");
const tmpRoot = join(ROOT, ".gg/tmp/reference-bench");
const log = (line: string) => console.error(line);
const tools = await toolsFor(DEFAULT_BUILD, join(ROOT, ".gg/tools"));

const argv = process.argv.slice(2);
if (argv.length !== 0 && argv.length !== 2) {
  throw new Error(
    "Usage: bun scripts/compare-reference.ts <reference> <draft> (or no args for the bench fixture)",
  );
}
let [refPath, draftPath] = argv.map((p) => resolve(p));
if (!refPath || !draftPath) {
  refPath = join(tmpRoot, "reference-60s-1920x1080.mp4");
  draftPath = join(tmpRoot, "reference-60s-popped.mp4");
  if (!existsSync(refPath)) {
    const built = Bun.spawnSync(["bun", "scripts/reference-bench.ts", "--ffmpeg"], {
      cwd: ROOT,
      stderr: "inherit",
    });
    if (built.exitCode !== 0) throw new Error("reference-bench fixture build failed");
  }
  if (!existsSync(draftPath)) {
    const part = join(tmpRoot, "popped.part.mp4");
    const args = ["-i", refPath, "-vf", "fps=6,fps=30", "-c:v", "libx264", "-preset", "veryfast"];
    await runFfmpeg(tools.ffmpeg, [...args, "-y", part], { label: "popped fixture", log });
    renameSync(part, draftPath);
  }
}

const info = await probeMedia(tools.ffprobe, refPath);
const durationS = info.durationUs === null ? null : info.durationUs / 1e6;
if (durationS === null) throw new Error(`${refPath} has no readable duration`);
const draftRate = (await probeMedia(tools.ffprobe, draftPath)).video?.rate;
if (!draftRate) throw new Error(`${draftPath} has no video`);
const dir = mkdtempSync(join(ROOT, ".gg/tmp/compare-"));
try {
  const { measure } = await measureReference(tools.ffmpeg, refPath, {
    durationS,
    tmpDir: dir,
    decode: "cpu",
    assumeBt709: info.video?.assumeBt709,
    log,
  });
  const started = performance.now();
  const result = await compareReference(tools.ffmpeg, refPath, draftPath, {
    cutsS: measure.cutsS,
    durationS: measure.durationS,
    clock: { fps: draftRate.numerator / draftRate.denominator },
    tmpDir: dir,
    log,
  });
  const ms = Math.round(performance.now() - started);
  console.log(formatCompare(result));
  console.log(`BENCH referenceMs=${ms}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
