// Music analysis bench: the 3-minute stereo 48 kHz synthetic song from stretch-bench.ts (reused
// from .gg/tmp/stretch-bench/ when present), timed through analyseMusic (one FFmpeg decode to two
// mono f32 files, then key, tempo, SuperFlux onsets and Foote sections), or with --ffmpeg the same
// decode alone. Prints BENCH analysisMs=.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "../packages/core/src/index";
import { analyseMusic } from "../apps/desktop/src/bun/audio-analysis";
import { runFfmpeg, toolsFor } from "../apps/desktop/src/bun/ffmpeg";

const ROOT = resolve(import.meta.dir, "..");
const songDir = join(ROOT, ".gg/tmp/stretch-bench");
const song = join(songDir, "song.wav");
const SR = 48_000;
const SECONDS = 180;
const log = (line: string) => console.error(line);

const tools = await toolsFor(DEFAULT_BUILD, join(ROOT, ".gg/tools"));
mkdirSync(songDir, { recursive: true });
if (!existsSync(song)) {
  // Same graph as stretch-bench.ts, so both benches read the same song.
  const lavfi = (graph: string) => ["-f", "lavfi", "-i", graph];
  const sine = (hz: number) => lavfi(`sine=frequency=${hz}:sample_rate=${SR}:duration=${SECONDS}`);
  await runFfmpeg(
    tools.ffmpeg,
    [
      ...sine(261.63),
      ...sine(329.63),
      ...sine(392),
      ...sine(65.41),
      ...lavfi(`aevalsrc='0.6*sin(2*PI*55*t)*exp(-8*mod(t\\,0.5))':s=${SR}:d=${SECONDS}`),
      ...lavfi(`anoisesrc=color=pink:amplitude=0.05:sample_rate=${SR}:duration=${SECONDS}:seed=1`),
      "-filter_complex",
      "[0][1][2]amix=inputs=3:normalize=0,volume=0.3,apulsator=hz=0.5[chord];[3]volume=0.4[bass];" +
        "[chord][bass][4][5]amix=inputs=4:normalize=0,volume=-6dB,aformat=channel_layouts=stereo",
      "-c:a",
      "pcm_s16le",
      "-y",
      song,
    ],
    { label: "fixture song", log },
  );
}

const tmpRoot = join(ROOT, ".gg/tmp/audio-analysis-bench");
mkdirSync(tmpRoot, { recursive: true });

if (process.argv.includes("--ffmpeg")) {
  const dir = mkdtempSync(join(tmpRoot, "decode-"));
  const pcm = (rate: number, name: string) =>
    [
      "-map",
      "0:a:0",
      "-ac",
      "1",
      "-ar",
      String(rate),
      "-c:a",
      "pcm_f32le",
      "-f",
      "f32le",
      "-y",
    ].concat(join(dir, name));
  const started = performance.now();
  try {
    await runFfmpeg(tools.ffmpeg, ["-i", song, ...pcm(44_100, "a.f32"), ...pcm(22_050, "b.f32")], {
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
