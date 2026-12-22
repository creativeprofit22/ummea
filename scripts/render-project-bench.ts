// Saved-project export bench: renders <project.json> at export quality and prints BENCH <metric>=
// (--metric renderMs|drawMs|readMs|blendMs, default renderMs;
// a stage metric also prints BENCH stageMs=). Run from the repo root: tools come
// from ./.gg/tools and LUT/stretch caches and the output go to ./.gg/tmp/render-project-bench.
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { projectSchema } from "../packages/core/src/index";
import { render } from "../apps/desktop/src/bun/render";

const METRICS = ["renderMs", "drawMs", "readMs", "blendMs"] as const;
const file = process.argv[2];
const metric = process.argv.includes("--metric")
  ? process.argv[process.argv.indexOf("--metric") + 1]!
  : "renderMs";
if (!file || !METRICS.some((m) => m === metric))
  throw new Error(`render-project-bench.ts <project.json> [--metric ${METRICS.join("|")}]`);

const project = projectSchema.parse(JSON.parse(readFileSync(file, "utf8")));
const dir = resolve(".gg/tmp/render-project-bench");
mkdirSync(dir, { recursive: true });
let graphics = "";
const result = await render(project, project.activeSequenceId!, {
  quality: "export",
  outPath: join(dir, "out.mp4"),
  toolsDir: resolve(".gg/tools"),
  cacheDir: join(dir, "cache"),
  log: (line) => {
    if (line.startsWith("render graphics:")) graphics = line;
    console.error(line);
  },
});
const stage = graphics.match(/draw (\d+) ms, read (\d+) ms, blend (\d+) ms/);
if (!stage) throw new Error("No render graphics line");
const values = {
  renderMs: result.ms,
  drawMs: Number(stage[1]),
  readMs: Number(stage[2]),
  blendMs: Number(stage[3]),
};
console.log(`BENCH ${metric}=${values[metric as keyof typeof values]}`);
// One name across the stages, so a bench config can set them side by side.
if (metric !== "renderMs") console.log(`BENCH stageMs=${values[metric as keyof typeof values]}`);
