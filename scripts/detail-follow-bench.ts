// DETAIL-12: following the ball on clip 08 over 72 frames (1140-1211), tight around it or in the whole frame.
// The whole frame holds the striped mountain too; it times the largest reading. Prints BENCH followMs=.
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

// Loaded by path, as detail-range-bench does: scripts/ doesn't typecheck desktop code.
const load = <T>(file: string) =>
  import(resolve(import.meta.dir, "../apps/desktop/src/bun", file)) as Promise<T>;
const { toolsFor } = await load<{
  toolsFor(build: string, dir: string): Promise<{ ffmpeg: string }>;
}>("ffmpeg.ts");
const { followObject } = await load<{ followObject(options: object): Promise<string> }>(
  "follow-object.ts",
);
const { DEFAULT_BUILD } = await import("../packages/core/src/index");

const ROOT = resolve(import.meta.dir, "..");
const clip = join(ROOT, ".gg/references/taste/08.mp4");
if (!existsSync(clip)) throw new Error(`No clip at ${clip} (git-ignored study clip).`);
const tmpDir = join(ROOT, ".gg/tmp/detail-follow-bench");
mkdirSync(tmpDir, { recursive: true });
const { ffmpeg } = await toolsFor(DEFAULT_BUILD, join(ROOT, ".gg/tools"));
const whole = process.argv.includes("--whole");

const started = performance.now();
const text = await followObject({
  ffmpeg,
  source: { path: clip, name: "08.mp4", size: { width: 1920, height: 1080 }, fps: 24 },
  range: { inFrame: 1140, outFrame: 1212 },
  region: whole
    ? { x: 0, y: 0, width: 1920, height: 1080 }
    : { x: 760, y: 90, width: 400, height: 400 },
  colour: "#ff6000",
  rgb: [255, 96, 0],
  tolerance: 30,
  tmpDir,
});
const ms = performance.now() - started;
console.error(text.split("frame x y")[0]);
console.log(`BENCH followMs=${ms.toFixed(1)}`);
