// Reference-video bench: a 60 s 1920x1080 30 fps libx264 clip with uneven cuts (built once into
// .gg/tmp/reference-bench/), timed through measureReference uncached (one FFmpeg decode with cut
// detection and small frames, then Lab k-means, grade hints and energy), or with --ffmpeg the
// FFmpeg pass alone. Prints BENCH referenceMs=.
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "../packages/core/src/index";
import { runFfmpeg, toolsFor } from "../apps/desktop/src/bun/ffmpeg";
import { measureReference, referenceArgs } from "../apps/desktop/src/bun/reference";

const ROOT = resolve(import.meta.dir, "..");
const tmpRoot = join(ROOT, ".gg/tmp/reference-bench");
const source = join(tmpRoot, "reference-60s-1920x1080.mp4");
const DURATION_S = 60;
const log = (line: string) => console.error(line);

const tools = await toolsFor(DEFAULT_BUILD, join(ROOT, ".gg/tools"));
mkdirSync(tmpRoot, { recursive: true });

if (!existsSync(source)) {
  const size = "s=1920x1080:r=30";
  const segments: [string, number][] = [
    ["testsrc2", 7],
    ["smptebars", 3],
    ["mandelbrot", 11],
    ["color=c=0x203040:", 2],
    ["testsrc2", 5],
    ["smptebars", 1.5],
    ["mandelbrot", 9.5],
    ["color=c=0xd8c8a0:", 4],
    ["testsrc2", 12],
    ["smptebars", 5],
  ];
  const inputs = segments.flatMap(([src, d]) => [
    "-f",
    "lavfi",
    "-i",
    src.startsWith("color")
      ? `${src}${size}:d=${d}`
      : `${src}=${size},trim=duration=${d},setpts=PTS-STARTPTS`,
  ]);
  const chain = `${segments.map((_, i) => `[${i}]`).join("")}concat=n=${segments.length}:v=1:a=0,format=yuv420p[v]`;
  const part = join(tmpRoot, "build.part.mp4");
  const started = performance.now();
  await runFfmpeg(
    tools.ffmpeg,
    [
      ...inputs,
      "-filter_complex",
      chain,
      "-map",
      "[v]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-y",
      part,
    ],
    { label: "reference bench fixture", log },
  );
  renameSync(part, source);
  log(`fixture built in ${Math.round(performance.now() - started)} ms`);
}

const dir = mkdtempSync(join(tmpRoot, "run-"));
try {
  if (process.argv.includes("--ffmpeg")) {
    const started = performance.now();
    await runFfmpeg(tools.ffmpeg, referenceArgs(source, DURATION_S, join(dir, "frames.rgb")), {
      label: "reference pass",
      logLevel: "info",
      onStderr: () => {},
      log,
    });
    console.log(`BENCH referenceMs=${Math.round(performance.now() - started)}`);
  } else {
    const started = performance.now();
    const m = await measureReference(tools.ffmpeg, source, {
      durationS: DURATION_S,
      tmpDir: dir,
      log,
    });
    const referenceMs = Math.round(performance.now() - started);
    log(
      `${m.shotsS.length} shots, median ${m.shotS.median} s, ${m.swatches.length} swatches, energy ${m.energy.level}`,
    );
    console.log(`BENCH referenceMs=${referenceMs}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
