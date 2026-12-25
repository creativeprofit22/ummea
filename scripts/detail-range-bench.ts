// DETAIL-7: a 0.3 s draft_look range on a clip whose whole-film reading is already cached.
// --before lists the cached shapes seen in the range, as draft_look did; without it the range is read again closely.
// The whole-film reading is made (once) outside the timed part. Prints BENCH rangeMs=.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

// Loaded by path, as detail-notes-bench does: scripts/ doesn't typecheck desktop code.
const load = <T>(file: string) =>
  import(resolve(import.meta.dir, "../apps/desktop/src/bun", file)) as Promise<T>;
type Shots = { elements: unknown[] }[];
type Options = Record<string, unknown>;
const { toolsFor } = await load<{ toolsFor(build: string, dir: string): Promise<unknown> }>(
  "ffmpeg.ts",
);
const { readReference, readReferenceRange } = await load<{
  readReference(
    path: string,
    options: Options,
  ): Promise<{ elements?: Shots; elementBasis?: unknown }>;
  readReferenceRange(
    path: string,
    range: object,
    basis: unknown,
    options: Options,
  ): Promise<{ elements: Shots }>;
}>("media-cache.ts");
const { rangeElements } = await load<{
  rangeElements(shots: Shots, startS: number, endS: number): { shots: Shots };
}>("reference-elements.ts");
const { DEFAULT_BUILD } = await import("../packages/core/src/index");

const ROOT = resolve(import.meta.dir, "..");
const clip = join(ROOT, ".gg/references/taste/15.mp4");
if (!existsSync(clip)) throw new Error(`No clip at ${clip} (git-ignored study clip).`);
const range = { startS: 7.44, endS: 7.74 };
const options = {
  tools: await toolsFor(DEFAULT_BUILD, join(ROOT, ".gg/tools")),
  cacheDir: join(ROOT, ".gg/tmp/detail-range-bench"),
  decode: "cpu",
  elements: true,
  log: (line: string) => console.error(line),
};
await readReference(clip, options);

const started = performance.now();
const film = await readReference(clip, options);
const elements = process.argv.includes("--before")
  ? film.elements!
  : (await readReferenceRange(clip, range, film.elementBasis, options)).elements;
const { shots } = rangeElements(elements, range.startS, range.endS);
const ms = performance.now() - started;
console.error(`${shots.flatMap((s) => s.elements).length} shapes listed`);
console.log(`BENCH rangeMs=${ms.toFixed(1)}`);
