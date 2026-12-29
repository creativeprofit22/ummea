// Draft range bench (RENDER-5): renders a saved project's active sequence as a draft, whole or one
// frame range (--range in,out, out exclusive). The project JSON (--project, default the 59 s template
// rebuild in .gg/tmp/template-59s.json) is built outside the timing. --encoder libx264 keeps it off
// the graphics card. Prints BENCH renderMs=.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { projectSchema, settingsSchema } from "../packages/core/src/index";
import { chooseEncoder } from "../apps/desktop/src/bun/ffmpeg";
import { render } from "../apps/desktop/src/bun/render";

const arg = (name: string) =>
  process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const ROOT = resolve(import.meta.dir, "..");
const projectPath = resolve(arg("--project") ?? join(ROOT, ".gg/tmp/template-59s.json"));
if (!existsSync(projectPath))
  throw new Error(`No project at ${projectPath}. Save one first, or pass --project <json>.`);
const project = projectSchema.parse(JSON.parse(readFileSync(projectPath, "utf8")));
const rangeArg = arg("--range");
const range = rangeArg
  ? (([inFrame, outFrame]) => ({ inFrame: inFrame!, outFrame: outFrame! }))(
      rangeArg.split(",").map(Number),
    )
  : undefined;
const dir = join(ROOT, ".gg/tmp/draft-range-bench");
mkdirSync(dir, { recursive: true });
const toolsDir = join(ROOT, ".gg/tools");
const log = (line: string) => console.error(line);
const settings = settingsSchema.parse({ encoder: arg("--encoder") });
// The app probes the encoder at launch, so it is not part of a draft's time.
await chooseEncoder({ settings, toolsDir, log });
const result = await render(project, project.activeSequenceId ?? project.sequences[0]!.id, {
  quality: "draft",
  outPath: join(dir, range ? "range.mp4" : "full.mp4"),
  toolsDir,
  cacheDir: join(dir, "cache"),
  log,
  ...(range ? { range } : {}),
});
if (settings.encoder !== "auto" && result.encoder !== settings.encoder)
  throw new Error(`encoder fell back to ${result.encoder}`);
console.log(`BENCH renderMs=${result.ms}`);
