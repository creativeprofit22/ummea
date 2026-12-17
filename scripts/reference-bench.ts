// Reference-video bench: a 60 s 1920x1080 30 fps libx264 clip with uneven cuts (built once into
// .gg/tmp/reference-bench/), timed through measureReference uncached (one FFmpeg decode with cut
// detection and small frames, then Lab k-means, grade hints and energy), or with --ffmpeg the
// FFmpeg pass alone. Prints BENCH referenceMs=. --decode cuda decodes with NVDEC and shrinks on the
// GPU before hwdownload; cuda-full decodes with NVDEC and downloads full frames; --compare runs all
// three decode paths once and checks each cuda chain agrees with cpu.
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "../packages/core/src/index";
import { runFfmpeg, toolsFor } from "../apps/desktop/src/bun/ffmpeg";
import {
  measureReference,
  referenceArgs,
  type ReferenceMeasure,
} from "../apps/desktop/src/bun/reference";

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

const DECODES = ["cpu", "cuda", "cuda-full"] as const;
type Decode = (typeof DECODES)[number];
const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
};
const decodeArg = flag("--decode") ?? "cpu";
const isDecode = (d: string): d is Decode => (DECODES as readonly string[]).includes(d);
if (!isDecode(decodeArg))
  throw new Error(`--decode must be ${DECODES.join(", ")}, got ${decodeArg}`);
const decode: Decode = decodeArg;

const once = (args: string[], match: (a: string) => boolean, what: string) => {
  const hits = args.flatMap((a, i) => (match(a) ? [i] : []));
  if (hits.length !== 1)
    throw new Error(`cuda rewrite: expected one ${what}, found ${hits.length}`);
  return hits[0]!;
};
// Decode on the GPU, then run `prefix` before the unchanged split; branches stay unchanged.
function toCuda(args: string[], prefix: string): string[] {
  const split = "[0:V:0]split=2";
  const input = once(args, (a) => a === "-i", "-i");
  const graph = once(args, (a) => a.includes(split), split);
  if (args[graph]!.split(split).length !== 2)
    throw new Error(`cuda rewrite: expected one ${split}`);
  const out = [...args];
  out[graph] = out[graph]!.replace(split, `[0:V:0]${prefix},split=2`);
  out.splice(input, 0, "-hwaccel", "cuda", "-hwaccel_output_format", "cuda");
  return out;
}
// cuda shrinks on the GPU so only 320-wide frames cross PCIe; cuda-full downloads full frames.
const GPU_PREFIX: Record<Exclude<Decode, "cpu">, string> = {
  cuda: "scale_cuda=320:-2,hwdownload,format=nv12",
  "cuda-full": "hwdownload,format=nv12",
};
const argsFor = (d: Decode, args: string[]) => (d === "cpu" ? args : toCuda(args, GPU_PREFIX[d]));

const measure = (d: Decode, dir: string) =>
  measureReference(tools.ffmpeg, source, {
    durationS: DURATION_S,
    tmpDir: dir,
    run: (ffmpeg, args, opts) => runFfmpeg(ffmpeg, argsFor(d, args), opts),
    log,
  });

const deltaE76 = (a: number[], b: number[]) =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
function compare(cpu: ReferenceMeasure, cuda: ReferenceMeasure): string[] {
  const misses: string[] = [];
  if (cpu.cutsS.length !== cuda.cutsS.length)
    misses.push(`cut count ${cpu.cutsS.length} vs ${cuda.cutsS.length}`);
  else
    cpu.cutsS.forEach((c, i) => {
      if (Math.abs(c - cuda.cutsS[i]!) > 1 / 30) misses.push(`cut ${c} vs ${cuda.cutsS[i]}`);
    });
  for (const s of cpu.swatches) {
    const nearest = Math.min(...cuda.swatches.map((t) => deltaE76(s.lab, t.lab)));
    if (!(nearest < 5)) misses.push(`swatch ${s.hex} nearest ΔE76 ${nearest.toFixed(2)}`);
  }
  if (cpu.energy.level !== cuda.energy.level)
    misses.push(`energy ${cpu.energy.level} vs ${cuda.energy.level}`);
  return misses;
}
const show = (d: Decode, m: ReferenceMeasure) => {
  console.log(`${d}: ${m.cutsS.length} cuts [${m.cutsS.join(", ")}]`);
  console.log(`${d}: swatches ${m.swatches.map((s) => `${s.hex} ${s.share}`).join(", ")}`);
  console.log(`${d}: energy ${m.energy.level} (meanDiff ${m.energy.meanDiff})`);
};

const dir = mkdtempSync(join(tmpRoot, "run-"));
try {
  if (process.argv.includes("--compare")) {
    const results = {} as Record<Decode, ReferenceMeasure>;
    for (const d of DECODES) {
      results[d] = await measure(d, dir);
      show(d, results[d]);
    }
    for (const d of ["cuda", "cuda-full"] as const) {
      const misses = compare(results.cpu, results[d]);
      console.log(
        misses.length ? `compare ${d}: MISMATCH (${misses.join("; ")})` : `compare ${d}: match`,
      );
      if (misses.length) process.exitCode = 1;
    }
  } else if (process.argv.includes("--ffmpeg")) {
    const started = performance.now();
    await runFfmpeg(
      tools.ffmpeg,
      argsFor(decode, referenceArgs(source, DURATION_S, join(dir, "frames.rgb"))),
      { label: `reference pass (${decode})`, logLevel: "info", onStderr: () => {}, log },
    );
    console.log(`BENCH referenceMs=${Math.round(performance.now() - started)}`);
  } else {
    const started = performance.now();
    const m = await measure(decode, dir);
    const referenceMs = Math.round(performance.now() - started);
    log(
      `${decode}: ${m.shotsS.length} shots, median ${m.shotS.median} s, ${m.swatches.length} swatches, energy ${m.energy.level}`,
    );
    console.log(`BENCH referenceMs=${referenceMs}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
