// Fixture media and timeline builders shared by the render benches.
import { existsSync } from "node:fs";
import { runFfmpeg, type Log } from "../apps/desktop/src/bun/ffmpeg";
import { id, IDENTITY as transform, t } from "../apps/desktop/src/bun/render-graphics-fuzz";

export { id, t, transform };
export const range = (a: number, b: number) => ({ in: t(a), out: t(b) });

export const lavfi = (graph: string) => ["-f", "lavfi", "-i", graph];

// Built once: an existing file is kept, so fixtures stay outside the timing.
export async function makeMedia(ffmpeg: string, out: string, log: Log, args: string[]) {
  if (existsSync(out)) return;
  await runFfmpeg(ffmpeg, [...args, "-y", out], { label: `fixture ${out}`, log });
}

export const makeVideo = (ffmpeg: string, out: string, size: string, seconds: number, log: Log) =>
  makeMedia(ffmpeg, out, log, [
    ...lavfi(`testsrc2=s=${size}:r=30:d=${seconds}`),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
  ]);

export const makeMusic = (ffmpeg: string, out: string, seconds: number, log: Log) =>
  makeMedia(ffmpeg, out, log, [
    ...lavfi(`anoisesrc=color=pink:amplitude=0.2:sample_rate=48000:duration=${seconds}`),
    "-ac",
    "2",
  ]);
