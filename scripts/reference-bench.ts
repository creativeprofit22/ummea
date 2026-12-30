// Reference-video bench: a 60 s 1920x1080 30 fps libx264 clip with uneven cuts (built once into
// .gg/tmp/reference-bench/), timed through measureReference uncached (one FFmpeg decode with cut
// detection, small frames and every frame as an 80x45 grey picture, then the look-alike cut search over
// those pictures (reference-cuts.ts), Lab k-means, grade hints and energy), or with --ffmpeg the
// FFmpeg pass alone. Prints BENCH referenceMs=. --decode auto (default) takes the app's path (cuda on
// Windows, cpu retry on failure); cpu, cuda-shrink and cuda-exact force one path (CUDA_FRAMES in
// reference.ts picks the app's); cuda-full decodes with NVDEC and downloads every full frame; --compare
// runs them all once and checks each agrees with cpu
// (cuts, swatches, beats, energy).
// --elements also measures each shot's flat-colour elements (LOOK-17) and camera moves (LOOK-18), from a second CPU decode in parallel.
// --source <path> times that file instead of the built clip.
// --draft times only what compare_reference elements: true adds: the draft-side elements pass, the notes and
// four strips, with the source standing in for the draft (every shape noted as missing, so all strips run).
// --video times the measure tool's video pass (analyseVideo: scdet, every-frame grey pictures with the
// look-alike cut search (reference-cuts.ts), and gradual boundaries) instead;
// --video-scdet the same pass without a duration, so scdet alone (the pass before gradual cuts).
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "../packages/core/src/index";
import { analyseVideo } from "../apps/desktop/src/bun/analyse";
import { probeMedia, runFfmpeg, toolsFor } from "../apps/desktop/src/bun/ffmpeg";
import {
  measureElements,
  measureReference,
  referenceArgs,
  referenceDecode,
  sampleRate,
  type ReferenceMeasure,
} from "../apps/desktop/src/bun/reference";
import { diffElements, diffStrips } from "../apps/desktop/src/bun/reference-diff";

const ROOT = resolve(import.meta.dir, "..");
const tmpRoot = join(ROOT, ".gg/tmp/reference-bench");
const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
};
const given = flag("--source");
const source = given ? resolve(given) : join(tmpRoot, "reference-60s-1920x1080.mp4");
const log = (line: string) => console.error(line);

const tools = await toolsFor(DEFAULT_BUILD, join(ROOT, ".gg/tools"));
mkdirSync(tmpRoot, { recursive: true });

if (!given && !existsSync(source)) {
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

// media-cache.ts is not imported: it pulls app-only types into the scripts typecheck.
const probed = given ? await probeMedia(tools.ffprobe, source) : undefined;
const DURATION_S = probed?.durationUs ? probed.durationUs / 1e6 : 60;
const video = probed?.video;
const turned = video?.rotation === 90 || video?.rotation === 270;
const SIZE = video
  ? { width: turned ? video.height : video.width, height: turned ? video.width : video.height }
  : { width: 1920, height: 1080 };

const RATE = video ? video.rate.numerator / video.rate.denominator : 30;

const DECODES = ["auto", "cpu", "cuda-shrink", "cuda-exact", "cuda-full"] as const;
type Decode = (typeof DECODES)[number];
const decodeArg = flag("--decode") ?? "auto";
const isDecode = (d: string): d is Decode => (DECODES as readonly string[]).includes(d);
if (!isDecode(decodeArg))
  throw new Error(`--decode must be ${DECODES.join(", ")}, got ${decodeArg}`);
const decode: Decode = decodeArg;

const once = (args: string[], match: (a: string) => boolean, what: string) => {
  const hits = args.flatMap((a, i) => (match(a) ? [i] : []));
  if (hits.length !== 1)
    throw new Error(`cuda-full rewrite: expected one ${what}, found ${hits.length}`);
  return hits[0]!;
};
// cuda-full (bench only): decode on the GPU, download full frames, then the unchanged cpu graph.
function toCudaFull(args: string[]): string[] {
  const split = "[0:V:0]split=2";
  const input = once(args, (a) => a === "-i", "-i");
  const graph = once(args, (a) => a.includes(split), split);
  if (args[graph]!.split(split).length !== 2)
    throw new Error(`cuda-full rewrite: expected one ${split}`);
  const out = [...args];
  out[graph] = out[graph]!.replace(split, "[0:V:0]hwdownload,format=nv12,split=2");
  out.splice(input, 0, "-hwaccel", "cuda", "-hwaccel_output_format", "cuda");
  return out;
}
const passArgs = (d: Decode, frames: string) =>
  d === "cuda-full"
    ? toCudaFull(referenceArgs(source, DURATION_S, frames, "cpu"))
    : d === "cuda-shrink" || d === "cuda-exact"
      ? referenceArgs(source, DURATION_S, frames, "cuda", d === "cuda-exact" ? "exact" : "shrink")
      : referenceArgs(source, DURATION_S, frames, d === "auto" ? referenceDecode() : d);

async function measure(d: Decode, dir: string): Promise<ReferenceMeasure> {
  const base = {
    durationS: DURATION_S,
    tmpDir: dir,
    log,
    ...(process.argv.includes("--elements") && { elements: SIZE, sourceRate: RATE }),
  };
  if (d === "auto") return (await measureReference(tools.ffmpeg, source, base)).measure;
  if (d === "cuda-full")
    return (
      await measureReference(tools.ffmpeg, source, {
        ...base,
        decode: "cpu",
        run: (ffmpeg, args, opts) =>
          runFfmpeg(ffmpeg, opts.label === "reference" ? toCudaFull(args) : args, opts),
      })
    ).measure;
  const want = d === "cpu" ? "cpu" : "cuda";
  const result = await measureReference(tools.ffmpeg, source, {
    ...base,
    decode: want,
    run: (ffmpeg, args, opts) =>
      runFfmpeg(ffmpeg, opts.label === "reference" ? passArgs(d, args.at(-1)!) : args, opts),
  });
  if (result.decode !== want) throw new Error(`asked for ${d} decode, ran on ${result.decode}`);
  return result.measure;
}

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
  // Beats paired within one sample step.
  const step = 1 / sampleRate(DURATION_S);
  if (cpu.beatsS.length !== cuda.beatsS.length)
    misses.push(`beat count ${cpu.beatsS.length} vs ${cuda.beatsS.length}`);
  else
    cpu.beatsS.forEach((b, i) => {
      if (Math.abs(b - cuda.beatsS[i]!) > step) misses.push(`beat ${b} vs ${cuda.beatsS[i]}`);
    });
  if (cpu.energy.level !== cuda.energy.level)
    misses.push(`energy ${cpu.energy.level} vs ${cuda.energy.level}`);
  return misses;
}
const show = (d: Decode, m: ReferenceMeasure) => {
  console.log(`${d}: ${m.cutsS.length} cuts [${m.cutsS.join(", ")}]`);
  console.log(`${d}: ${m.beatsS.length} beats [${m.beatsS.join(", ")}]`);
  console.log(`${d}: swatches ${m.swatches.map((s) => `${s.hex} ${s.share}`).join(", ")}`);
  console.log(`${d}: energy ${m.energy.level} (meanDiff ${m.energy.meanDiff})`);
};

const dir = mkdtempSync(join(tmpRoot, "run-"));
try {
  const video = process.argv.find((a) => a === "--video" || a === "--video-scdet");
  if (process.argv.includes("--draft")) {
    const { measure: ref } = await measureReference(tools.ffmpeg, source, {
      durationS: DURATION_S,
      tmpDir: dir,
      elements: SIZE,
      log,
    });
    const basis = ref.elementBasis!;
    const window = { startS: 0, endS: DURATION_S };
    const started = performance.now();
    await measureElements(tools.ffmpeg, source, basis, window, { tmpDir: dir, log });
    const { noted } = diffElements(ref.elements!, [], { fps: 30, rate: basis.rate, window });
    await diffStrips(tools.ffmpeg, source, source, noted, {
      window,
      frame: basis,
      rate: basis.rate,
      tmpDir: dir,
      log,
    });
    console.log(`BENCH referenceMs=${Math.round(performance.now() - started)}`);
  } else if (video) {
    const started = performance.now();
    const { sceneCuts } = await analyseVideo(tools.ffmpeg, source, {
      ...(video === "--video" && { durationS: DURATION_S, tmpDir: dir }),
      log,
    });
    log(`video pass: ${sceneCuts.map((c) => `${c.t} ${c.kind}`).join(", ")}`);
    console.log(`BENCH referenceMs=${Math.round(performance.now() - started)}`);
  } else if (process.argv.includes("--compare")) {
    const results = {} as Record<Decode, ReferenceMeasure>;
    for (const d of ["cpu", "cuda-shrink", "cuda-exact", "cuda-full"] as const) {
      results[d] = await measure(d, dir);
      show(d, results[d]);
    }
    for (const d of ["cuda-shrink", "cuda-exact", "cuda-full"] as const) {
      const misses = compare(results.cpu, results[d]);
      console.log(
        misses.length ? `compare ${d}: MISMATCH (${misses.join("; ")})` : `compare ${d}: match`,
      );
      if (misses.length) process.exitCode = 1;
    }
  } else if (process.argv.includes("--ffmpeg")) {
    const started = performance.now();
    await runFfmpeg(tools.ffmpeg, passArgs(decode, join(dir, "frames.rgb")), {
      label: `reference pass (${decode})`,
      logLevel: "info",
      onStderr: () => {},
      log,
    });
    console.log(`BENCH referenceMs=${Math.round(performance.now() - started)}`);
  } else {
    const started = performance.now();
    const m = await measure(decode, dir);
    const referenceMs = Math.round(performance.now() - started);
    log(
      `${decode}: ${m.shotsS.length} shots, median ${m.shotS.median} s, ${m.swatches.length} swatches, energy ${m.energy.level}` +
        (m.elements ? `, ${m.elements.reduce((n, s) => n + s.elements.length, 0)} elements` : "") +
        (m.camera ? `, ${m.camera.length} camera moves` : ""),
    );
    console.log(`BENCH referenceMs=${referenceMs}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
