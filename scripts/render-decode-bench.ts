// Decode bench: four overlapping H.264 clips (one full frame, three insets) over 8 s of 1920x1080,
// decoded in software or on the NVIDIA card. --source 1080p|4k|mixed, --quality draft|export,
// --decode software|card|card-all, --clips <n> puts n such clips end to end instead, a second each.
// --encoder auto|h264_nvenc|libx264. Prints BENCH renderMs=. Fixtures are built once, outside the timing.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DECODE_MODES,
  DEFAULT_BUILD,
  NO_MOTION_BLUR,
  projectSchema,
  settingsSchema,
} from "../packages/core/src/index";
import { chooseEncoder, toolsFor } from "../apps/desktop/src/bun/ffmpeg";
import { render } from "../apps/desktop/src/bun/render";
import { id, lavfi, makeMedia, range, t, transform } from "./bench-fixtures";

function option<T extends string>(name: string, allowed: readonly T[]): T {
  const at = process.argv.indexOf(`--${name}`);
  const value = at < 0 ? allowed[0]! : process.argv[at + 1];
  const found = allowed.find((a) => a === value);
  if (!found) throw new Error(`--${name} ${allowed.join("|")}`);
  return found;
}
const quality = option("quality", ["draft", "export"]);
const decode = option("decode", DECODE_MODES);
const encoder = option("encoder", ["auto", "h264_nvenc", "libx264"]);
const source = option("source", ["mixed", "1080p", "4k"]);
const row = process.argv.includes("--clips")
  ? Number(process.argv[process.argv.indexOf("--clips") + 1])
  : 0;

const ROOT = resolve(import.meta.dir, "..");
const toolsDir = join(ROOT, ".gg/tools");
const dir = join(ROOT, ".gg/tmp/render-decode-bench");
const log = (line: string) => console.error(line);
const SECONDS = 8;
mkdirSync(dir, { recursive: true });

// Moving pattern with noise at camera-like bitrates, so decoding costs what footage does.
const tools = await toolsFor(DEFAULT_BUILD, toolsDir);
const SIZES = {
  "1080p": { size: "1920x1080", rate: "16M" },
  "4k": { size: "3840x2160", rate: "50M" },
} as const;
const pathOf = (name: string) => join(dir, `${name}.mp4`);
for (const [name, { size, rate }] of Object.entries(SIZES))
  await makeMedia(tools.ffmpeg, pathOf(name), log, [
    ...lavfi(`testsrc2=s=${size}:r=30:d=${SECONDS + 4},noise=alls=8:allf=t`),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-b:v",
    rate,
    "-g",
    "60",
    "-pix_fmt",
    "yuv420p",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
  ]);

const clip = (n: number, from: number, to: number, place = {}) => {
  const media = source === "mixed" ? n % 2 : source === "4k" ? 0 : 1;
  return {
    id: id(30 + n),
    kind: "video",
    range: range(from, to),
    source: { kind: "asset", assetId: id(1 + media) },
    sourceIn: t((n % 4) * 30),
    transform: { ...transform, ...place },
    gainMilliDecibels: 0,
  };
};
const inset = (x: number, y: number) => ({
  positionXPermille: x,
  positionYPermille: y,
  scaleXPermille: 450,
  scaleYPermille: 450,
});
const tracks = row
  ? [Array.from({ length: row }, (_, n) => clip(n, n * 30, (n + 1) * 30))]
  : [{}, inset(-250, -250), inset(250, -250), inset(250, 250)].map((place, n) => [
      clip(n, 0, SECONDS * 30, place),
    ]);
const project = projectSchema.parse({
  id: id(99),
  name: "Decode bench",
  assets: (["4k", "1080p"] as const).map((name, n) => ({
    id: id(1 + n),
    name,
    path: pathOf(name),
    media: "video",
  })),
  sequences: [
    {
      id: id(10),
      name: "Bench",
      rate: { numerator: 30, denominator: 1 },
      width: 1920,
      height: 1080,
      audioSampleRate: 48_000,
      tracks: tracks.map((items, n) => ({ id: id(20 + n), kind: "video", items })),
    },
  ],
  activeSequenceId: id(10),
});

// The encoder probe runs once per launch; warm it so the bench times the render alone.
await chooseEncoder({ settings: settingsSchema.parse({ encoder }), toolsDir, log });
const result = await render(project, id(10), {
  quality,
  outPath: join(dir, `out-${quality}-${source}-${decode}.mp4`),
  toolsDir,
  log,
  motionBlur: NO_MOTION_BLUR,
  cacheDir: join(dir, "cache"),
  decode,
});
// A fallback would time software under the card's name.
if (result.decode !== decode) throw new Error(`card decoding fell back to ${result.decode}`);
if (encoder !== "auto" && result.encoder !== encoder)
  throw new Error(`encoder fell back to ${result.encoder}`);
console.log(`BENCH renderMs=${result.ms}`);
