// Beat bench: the 3-minute synthetic song from stretch-bench.ts (.gg/tmp/stretch-bench/song.wav),
// timed through detectBeats (FFmpeg decode to a 22.05 kHz WAV, then Beat This! in the pinned
// runner, models loaded each run as in the app). --device cpu|cuda (default cpu); cuda needs the
// pack from `bun scripts/bootstrap-beats.ts --cuda`. Prints BENCH beatsMs=.
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "../packages/core/src/index";
import { detectBeats } from "../apps/desktop/src/bun/beats";
import { toolsFor } from "../apps/desktop/src/bun/ffmpeg";
import { resolveBeatRunner } from "../apps/desktop/src/bun/toolchain";

const ROOT = resolve(import.meta.dir, "..");
const song = join(ROOT, ".gg/tmp/stretch-bench/song.wav");
const log = (line: string) => console.error(line);
const at = process.argv.indexOf("--device");
const device = at > 0 ? process.argv[at + 1] : "cpu";
if (device !== "cpu" && device !== "cuda") throw new Error("--device must be cpu or cuda");
if (!existsSync(song)) throw new Error(`no ${song}: run bun scripts/stretch-bench.ts once`);

const toolsDir = join(ROOT, ".gg/tools");
const tools = await toolsFor(DEFAULT_BUILD, toolsDir);
const runner = await resolveBeatRunner(toolsDir);
if (device === "cuda" && !runner.cuda) throw new Error("no verified CUDA pack");
const tmpDir = join(ROOT, ".gg/tmp/beats-bench");
mkdirSync(tmpDir, { recursive: true });

const started = performance.now();
const beats = await detectBeats(runner, tools.ffmpeg, song, { tmpDir, device, log });
const beatsMs = Math.round(performance.now() - started);
log(`${beats.beats.length} beats, ${beats.downbeats.length} downbeats, ${beats.tempoBpm} BPM`);
console.log(`BENCH beatsMs=${beatsMs}`);
