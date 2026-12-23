// Render bench: a 60 s 1080x1920 timeline (punched-in video split at 30 s with a 15-frame dissolve,
// voice, ducked music, two graphics, a caption)
// rendered as draft or export; blur is forced off unless --blur (the product export default) is passed;
// --grade adds a fixed colour grade (one lut3d per video chain); --captions swaps the caption for
// word-timed karaoke cues (two lifted keywords) over frames 600-900; --aspect 9:16 makes the source and
// sequence 1920x1080 and exports at that aspect, cropped around the centre; --loudness prints the
// output's integrated loudness and true peak; --lottie adds the test Lottie, looping in a full-width
// square over the whole 60 s; --tint colourises both video items; --grain adds film grain at 0.25.
// Prints BENCH renderMs=.
// Fixtures are built once, outside the timing.
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  applyCommands,
  ASPECT_PRESETS,
  captionCommands,
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  motionBlurFrom,
  NO_MOTION_BLUR,
  punchInCommands,
  resolveStylePreset,
  settingsSchema,
  type Aspect,
  type Command,
  type Project,
} from "../packages/core/src/index";
import { chooseEncoder, runFfmpeg, toolsFor } from "../apps/desktop/src/bun/ffmpeg";
import { render } from "../apps/desktop/src/bun/render";
import { measureLoudness } from "../apps/desktop/src/bun/render-measure";

const quality = process.argv.includes("--quality")
  ? process.argv[process.argv.indexOf("--quality") + 1]
  : "draft";
if (quality !== "draft" && quality !== "export") throw new Error("--quality draft|export");
const motionBlur = process.argv.includes("--blur")
  ? motionBlurFrom(DEFAULT_STYLE_PRESET.motion)
  : NO_MOTION_BLUR;
const style = resolveStylePreset({
  ...(process.argv.includes("--grade")
    ? { colour: { grade: { exposure: 0.3, contrast: 0.15, saturation: 0.1, temperature: 0.2 } } }
    : {}),
  ...(process.argv.includes("--grain") ? { grain: { amount: 0.25 } } : {}),
});
const captions = process.argv.includes("--captions");
const lottie = process.argv.includes("--lottie");
const tint = process.argv.includes("--tint") ? "#ff7a1a" : null;
const aspect = process.argv.includes("--aspect")
  ? (process.argv[process.argv.indexOf("--aspect") + 1] as Aspect)
  : null;
if (aspect && !Object.hasOwn(ASPECT_PRESETS, aspect))
  throw new Error(`--aspect ${Object.keys(ASPECT_PRESETS).join("|")}`);
// The source and sequence are landscape when exporting to an aspect, portrait otherwise.
const [srcW, srcH] = aspect ? [1920, 1080] : [1080, 1920];
const ROOT = resolve(import.meta.dir, "..");
const toolsDir = join(ROOT, ".gg/tools");
const dir = join(ROOT, ".gg/tmp/render-bench");
const log = (line: string) => console.error(line);
const SECONDS = 60;
const FRAMES = SECONDS * 30;
const HALF = FRAMES / 2;

const files = {
  video: join(dir, aspect ? "video-16x9.mp4" : "video.mp4"),
  voice: join(dir, "voice.wav"),
  music: join(dir, "music.wav"),
  lottie: join(ROOT, "apps/desktop/src/bun/fixtures/lottie-square.json"),
};

async function fixtures(ffmpeg: string) {
  mkdirSync(dir, { recursive: true });
  const lavfi = (graph: string) => ["-f", "lavfi", "-i", graph];
  const make = async (out: string, args: string[]) => {
    if (existsSync(out)) return;
    await runFfmpeg(ffmpeg, [...args, "-y", out], { label: `fixture ${out}`, log });
  };
  await make(files.video, [
    ...lavfi(`testsrc2=s=${srcW}x${srcH}:r=30:d=${SECONDS}`),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
  ]);
  // Speech-like: a voiced tone that talks for 1.2 s, pauses 0.8 s.
  await make(files.voice, [
    ...lavfi(`sine=frequency=220:sample_rate=48000:duration=${SECONDS}`),
    "-af",
    "volume='if(lt(mod(t,2),1.2),0.5,0)':eval=frame",
    "-ac",
    "2",
  ]);
  await make(files.music, [
    ...lavfi(`anoisesrc=color=pink:amplitude=0.2:sample_rate=48000:duration=${SECONDS}`),
    "-ac",
    "2",
  ]);
}

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const range = (a: number, b: number) => ({ in: t(a), out: t(b) });
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};
const box = (y: number, h: number) => ({
  xPermille: 80,
  yPermille: y,
  widthPermille: 840,
  heightPermille: h,
});
const audio = (n: number, assetId: string) => ({
  id: id(n),
  kind: "audio" as const,
  range: range(0, FRAMES),
  source: { kind: "asset" as const, assetId },
  sourceIn: t(0),
  gainMilliDecibels: 0,
});

const unkeyed: Project = {
  id: id(99),
  name: "Render bench",
  assets: [
    { id: id(1), name: "video", path: files.video, media: "video" },
    { id: id(2), name: "voice", path: files.voice, media: "audio" },
    { id: id(3), name: "music", path: files.music, media: "audio" },
    ...(lottie
      ? [{ id: id(4), name: "lottie", path: files.lottie, media: "lottie" as const }]
      : []),
  ],
  sequences: [
    {
      id: id(10),
      name: "Bench",
      rate: { numerator: 30, denominator: 1 },
      width: srcW,
      height: srcH,
      audioSampleRate: 48_000,
      tracks: [
        {
          id: id(20),
          kind: "video",
          // Two items cut at 900; the dissolve's handles come from the 60 s source.
          items: [0, 1].map((half) => ({
            id: id(30 + half * 3),
            kind: "video" as const,
            range: range(half * HALF, (half + 1) * HALF),
            source: { kind: "asset" as const, assetId: id(1) },
            sourceIn: t(half * HALF),
            transform,
            gainMilliDecibels: 0,
            ...(tint ? { tint } : {}),
          })),
        },
        { id: id(21), kind: "audio", items: [audio(31, id(2))] },
        {
          id: id(22),
          kind: "audio",
          gainMilliDecibels: -6_000,
          ducking: {
            sidechainTrackIds: [id(21)],
            depthMilliDecibels: -9_000,
            attackMs: 20,
            releaseMs: 300,
          },
          items: [audio(32, id(3))],
        },
        {
          id: id(23),
          kind: "graphics",
          items: [
            {
              id: id(40),
              kind: "graphics",
              range: range(0, 150),
              transform,
              layers: [
                { kind: "rect", box: box(100, 160), color: "#101418cc" },
                {
                  kind: "text",
                  box: box(120, 120),
                  text: "Render bench title",
                  color: "#ffffff",
                  fontSizePermille: 50,
                },
              ],
            },
            {
              id: id(41),
              kind: "graphics",
              range: range(300, 600),
              transform: { ...transform, positionYPermille: 250 },
              layers: [{ kind: "rect", box: box(450, 100), color: "#ffcc00" }],
              // Slides in over 12 frames and out over the last 12, so blur has moves to smear.
              keyframes: [
                { property: "positionXPermille", frame: 0, value: -1_000, easing: "easeOut" },
                { property: "positionXPermille", frame: 12, value: 0 },
                { property: "positionXPermille", frame: 288, value: 0, easing: "easeIn" },
                { property: "positionXPermille", frame: 299, value: 1_000 },
              ],
            },
          ],
        },
        {
          id: id(24),
          kind: "caption",
          items: captions
            ? []
            : [
                {
                  id: id(42),
                  kind: "caption",
                  range: range(600, 900),
                  text: "A caption drawn by the same canvas path",
                },
              ],
        },
        ...(lottie
          ? [
              {
                id: id(25),
                kind: "graphics" as const,
                items: [
                  {
                    id: id(43),
                    kind: "graphics" as const,
                    range: range(0, FRAMES),
                    transform,
                    layers: [
                      {
                        kind: "lottie" as const,
                        assetId: id(4),
                        box: {
                          xPermille: 0,
                          yPermille: 200,
                          widthPermille: 1_000,
                          heightPermille: 563,
                        },
                        loop: true,
                      },
                    ],
                  },
                ],
              },
            ]
          : []),
      ],
    },
  ],
  activeSequenceId: id(10),
};

// Speech-paced synthetic words from 20 s to 30 s: 0.3 s each with 0.1 s gaps.
const SCRIPT =
  "Every word lights up as it is spoken so the viewer reads along and the keywords look designed and fast on the same canvas path";
const LIFTS = new Set(["designed", "fast"]);
const speech = SCRIPT.split(" ").map((text, i) => ({
  text,
  startUs: 20_000_000 + i * 400_000,
  endUs: 20_000_000 + i * 400_000 + 300_000,
}));
const captionCues = (): Command[] =>
  captionCommands(unkeyed.sequences[0]!, id(24), speech, {
    fromUs: 20_000_000,
    toUs: 30_000_000,
    atFrame: 600,
  }).map((command) => {
    if (command.type !== "addItem" || command.item.kind !== "caption") return command;
    const words = command.item.words?.map((w) =>
      LIFTS.has(w.text) ? { ...w, lift: true as const } : w,
    );
    return { ...command, item: { ...command.item, ...(words ? { words } : {}) } };
  });

// Keyframed video: punch-in on a cut every 10 s, eased over 6 frames.
const cuts = Array.from({ length: SECONDS / 10 - 1 }, (_, i) => (i + 1) * 300);
const project = applyCommands(unkeyed, [
  ...punchInCommands(unkeyed.sequences[0]!, id(20), cuts, { rampFrames: 6 }),
  ...(captions ? captionCues() : []),
  {
    type: "addTransition",
    sequenceId: id(10),
    trackId: id(20),
    transition: {
      id: id(50),
      fromItemId: id(30),
      toItemId: id(33),
      kind: "dissolve",
      durationFrames: 15,
    },
  },
]).project;

const tools = await toolsFor(DEFAULT_BUILD, toolsDir);
await fixtures(tools.ffmpeg);
// The encoder probe runs once per launch; warm it so the bench times the render alone.
if (quality === "export")
  await chooseEncoder({ settings: settingsSchema.parse({}), toolsDir, log });
const aspectTag = aspect ? `-${aspect.replace(":", "x")}` : "";
const tags = `${captions ? "-captions" : ""}${lottie ? "-lottie" : ""}${tint ? "-tint" : ""}${aspectTag}`;
const outPath = join(dir, `out-${quality}${tags}.mp4`);
const result = await render(project, id(10), {
  quality,
  outPath,
  toolsDir,
  log,
  motionBlur,
  style,
  cacheDir: join(dir, "cache"),
  ...(aspect ? { frame: { aspect, fit: "crop" as const } } : {}),
});
console.log(`BENCH renderMs=${result.ms}`);

if (process.argv.includes("--loudness")) {
  const m = await measureLoudness(
    tools.ffmpeg,
    ["-i", outPath, "-af", "loudnorm=print_format=json", "-f", "null", "-"],
    { label: "loudness check" },
  );
  if (!m || m === "silent") throw new Error("loudness check: unmeasurable output");
  console.log(`loudness ${quality} I=${m.inputI} LUFS TP=${m.inputTp} dBTP (${result.encoder})`);
}
