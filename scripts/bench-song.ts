// The 3-minute stereo 48 kHz synthetic song (chord tones, bass, pulses, noise) that the stretch,
// music-analysis and beat benches all time, built once into git-ignored .gg/tmp/stretch-bench/.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runFfmpeg } from "../apps/desktop/src/bun/ffmpeg";

export const BENCH_SONG_SR = 48_000;
const SR = BENCH_SONG_SR;
const SECONDS = 180;
const song = join(resolve(import.meta.dir, ".."), ".gg/tmp/stretch-bench/song.wav");

export async function ensureBenchSong(
  ffmpeg: string,
  log: (line: string) => void,
): Promise<string> {
  if (existsSync(song)) return song;
  mkdirSync(dirname(song), { recursive: true });
  const lavfi = (graph: string) => ["-f", "lavfi", "-i", graph];
  const sine = (hz: number) => lavfi(`sine=frequency=${hz}:sample_rate=${SR}:duration=${SECONDS}`);
  await runFfmpeg(
    ffmpeg,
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
  return song;
}
