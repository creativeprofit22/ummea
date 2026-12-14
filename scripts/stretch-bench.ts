// Stretch bench: a 3-minute stereo 48 kHz synthetic song (chord tones, bass, pulses, noise), pitch
// +3 semitones and time x1.1 with Signalsmith Stretch, or with --ffmpeg FFmpeg's asetrate+atempo
// baseline (decode included, output discarded). Fixture build stays outside the timing.
// Prints BENCH stretchMs=.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, stretchAudio } from "../packages/core/src/index";
import { runFfmpeg, toolsFor } from "../apps/desktop/src/bun/ffmpeg";

const ROOT = resolve(import.meta.dir, "..");
const dir = join(ROOT, ".gg/tmp/stretch-bench");
const song = join(dir, "song.wav");
const SR = 48_000;
const SECONDS = 180;
const log = (line: string) => console.error(line);

const tools = await toolsFor(DEFAULT_BUILD, join(ROOT, ".gg/tools"));
mkdirSync(dir, { recursive: true });
if (!existsSync(song)) {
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

if (process.argv.includes("--ffmpeg")) {
  const pitch = 2 ** (3 / 12);
  const started = performance.now();
  await runFfmpeg(
    tools.ffmpeg,
    [
      "-i",
      song,
      "-af",
      `asetrate=${SR * pitch},aresample=${SR},atempo=${1 / (1.1 * pitch)}`,
      "-f",
      "null",
      "-",
    ],
    { label: "ffmpeg stretch", log },
  );
  console.log(`BENCH stretchMs=${Math.round(performance.now() - started)}`);
  process.exit(0);
}

const raw = join(dir, `song-${process.pid}.f32`);
await runFfmpeg(tools.ffmpeg, ["-i", song, "-ac", "2", "-f", "f32le", "-y", raw], {
  label: "decode",
  log,
});
const bytes = readFileSync(raw);
rmSync(raw, { force: true });
const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
const frames = pcm.length / 2;
const left = new Float32Array(frames);
const right = new Float32Array(frames);
for (let i = 0; i < frames; i++) {
  left[i] = pcm[2 * i]!;
  right[i] = pcm[2 * i + 1]!;
}

const started = performance.now();
const [out] = await stretchAudio([left, right], SR, { pitchSemitones: 3, timeRatio: 1.1 });
const stretchMs = Math.round(performance.now() - started);
log(`stretch ${frames} frames -> ${out!.length} frames`);
console.log(`BENCH stretchMs=${stretchMs}`);
