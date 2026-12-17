// Music analysis bench: the 3-minute stereo 48 kHz synthetic song from bench-song.ts (built once
// into .gg/tmp/stretch-bench/), timed through analyseMusic (one FFmpeg decode to two
// mono f32 files, then key, tempo, SuperFlux onsets and Foote sections), or with --ffmpeg the same
// decode alone. Prints BENCH analysisMs=.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "../packages/core/src/index";
import { analyseMusic, musicDecodeArgs } from "../apps/desktop/src/bun/audio-analysis";
import { runFfmpeg, toolsFor } from "../apps/desktop/src/bun/ffmpeg";
import { ensureBenchSong } from "./bench-song";

const ROOT = resolve(import.meta.dir, "..");
const tmpRoot = join(ROOT, ".gg/tmp/audio-analysis-bench");
const log = (line: string) => console.error(line);

const tools = await toolsFor(DEFAULT_BUILD, join(ROOT, ".gg/tools"));
const song = await ensureBenchSong(tools.ffmpeg, log);
mkdirSync(tmpRoot, { recursive: true });

if (process.argv.includes("--ffmpeg")) {
  const dir = mkdtempSync(join(tmpRoot, "decode-"));
  const started = performance.now();
  try {
    await runFfmpeg(tools.ffmpeg, musicDecodeArgs(song, join(dir, "a.f32"), join(dir, "b.f32")), {
      label: "decode",
      log,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`BENCH analysisMs=${Math.round(performance.now() - started)}`);
  process.exit(0);
}

const started = performance.now();
const music = await analyseMusic(tools.ffmpeg, song, { tmpDir: tmpRoot, log });
const analysisMs = Math.round(performance.now() - started);
log(
  `key ${music.tone?.key?.tonic} ${music.tone?.key?.mode}, tempo ${music.tone?.tempo?.bpm}, ` +
    `${music.onsetsUs.length} onsets, ${music.sectionsUs.length} sections`,
);
console.log(`BENCH analysisMs=${analysisMs}`);
