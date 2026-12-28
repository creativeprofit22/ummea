// Layer compositing renders: blend, alpha, track order, keyed opacity and very long graphs. Apart
// from render.test.ts so the two run on separate test workers.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  compileRenderPlan,
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  NO_MOTION_BLUR,
  projectSchema,
  type Keyframe,
  type MediaInfo,
  type Project,
  type Track,
} from "@ummea/core";
import * as ffmpeg from "./ffmpeg";
import { probeMedia, runFfmpeg } from "./ffmpeg";
import { render } from "./render";
import { gradeLut } from "./render-grade";
import { graphicsFrames } from "./render-graphics";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let tools: Tools;
let fxDir: string;
let boxClip: string;
const log = () => {};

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
const BOX = id(3);
const SEQ = id(10);

const project = (tracks: Track[]): Project => ({
  id: id(99),
  name: "P",
  assets: [],
  sequences: [
    {
      id: SEQ,
      name: "S",
      rate: { numerator: 30, denominator: 1 },
      width: 160,
      height: 90,
      audioSampleRate: 48_000,
      tracks,
    },
  ],
  activeSequenceId: SEQ,
});
const rect = (n: number, a: number, b: number, color: string): Track["items"][number] => ({
  id: id(n),
  kind: "graphics",
  range: range(a, b),
  transform,
  layers: [
    {
      kind: "rect",
      box: { xPermille: 100, yPermille: 100, widthPermille: 300, heightPermille: 100 },
      color,
    },
  ],
});

const pixel = (path: string, at: number, x: number, y: number) =>
  rgb(path, at, `crop=1:1:${x}:${y},`);

async function rgb(path: string, at: number, crop = ""): Promise<number[]> {
  const args = ["-v", "error", "-ss", String(at), "-i", path, "-frames:v", "1"].concat([
    "-vf",
    `${crop}format=rgb24`,
    "-f",
    "rawvideo",
    "-",
  ]);
  const proc = Bun.spawn([tools.ffmpeg, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`ffmpeg exited ${code}: ${err.trim()}`);
  return [...new Uint8Array(out)];
}

beforeAll(async () => {
  tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  fxDir = mkdtempSync(join(tmpdir(), "ummea-render-fx-"));
  boxClip = join(fxDir, "box.mp4");
  const lavfi = (graph: string) => ["-f", "lavfi", "-i", graph];
  // Left half clear, right half opaque red.
  const halfRed =
    "color=c=red:s=160x90:r=30:d=1,format=rgba,drawbox=x=0:y=0:w=80:h=90:c=black@0:t=fill:replace=1";
  const fixture = (args: string[], name: string) =>
    runFfmpeg(tools.ffmpeg, [...args, "-y", join(fxDir, name)], { label: `fixture ${name}` });
  await Promise.all([
    fixture([...lavfi("color=c=0x808080:s=160x90"), "-frames:v", "1"], "grey.png"),
    // 25 fps stock, resampled to the 30 fps timeline.
    fixture(
      [...lavfi("color=c=0x808080:s=160x90:r=25:d=1"), "-c:v", "libx264", "-pix_fmt", "yuv420p"],
      "grey25.mp4",
    ),
    fixture([...lavfi("sine=frequency=440:sample_rate=48000:duration=4")], "tone.wav"),
    fixture(
      [...lavfi(halfRed), "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le"],
      "alpha.mov",
    ),
    fixture(
      [
        ...lavfi(halfRed),
        "-c:v",
        "libvpx-vp9",
        "-pix_fmt",
        "yuva420p",
        "-deadline",
        "realtime",
        "-cpu-used",
        "8",
        "-b:v",
        "0",
        "-crf",
        "20",
      ],
      "alpha.webm",
    ),
    runFfmpeg(
      tools.ffmpeg,
      [
        ...lavfi("color=c=black:s=160x90:r=30:d=1.4,drawbox=x=60:y=35:w=40:h=20:c=white:t=fill"),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-qp",
        "0",
        "-pix_fmt",
        "yuv444p",
        "-y",
        boxClip,
      ],
      { label: "fixture box" },
    ),
  ]);
}, 300_000);

afterAll(() => rmSync(fxDir, { recursive: true, force: true }));

describe("blend and alpha", () => {
  const GREY = id(4);
  const FX = id(5);
  // A grey still under one layer item, rendered at 160x90.
  async function over(
    fx: string,
    layer: Partial<Extract<Track["items"][number], { kind: "video" }>>,
    quality: "draft" | "export" = "draft",
  ) {
    const p = project([
      {
        id: id(20),
        kind: "video",
        items: [{ id: id(30), kind: "image", range: range(0, 30), assetId: GREY, transform }],
      },
      {
        id: id(22),
        kind: "video",
        items: [
          {
            id: id(31),
            kind: "video",
            range: range(0, 30),
            source: { kind: "asset", assetId: FX },
            sourceIn: t(0),
            transform,
            gainMilliDecibels: 0,
            ...layer,
          },
        ],
      },
    ]);
    p.assets.push(
      { id: GREY, name: "grey", path: join(fxDir, "grey.png"), media: "image" },
      { id: FX, name: "fx", path: fx, media: "video" },
    );
    expect(projectSchema.safeParse(p).success).toBe(true);
    const out = join(fxDir, `out-${Bun.hash(fx + quality + JSON.stringify(layer))}.mp4`);
    await render(p, SEQ, { quality, outPath: out, toolsDir, log });
    return out;
  }
  const near = (got: number[], want: number[], within: number) =>
    got.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThanOrEqual(within));

  test("screen: a white-on-black clip brightens the footage and leaves black areas unchanged", async () => {
    const out = await over(boxClip, { blend: "screen" });
    const [box, black] = await Promise.all([pixel(out, 0.5, 80, 45), pixel(out, 0.5, 10, 10)]);
    for (const v of box) expect(v).toBeGreaterThanOrEqual(250);
    near(black, [128, 128, 128], 3);
  }, 30_000);

  for (const quality of ["draft", "export"] as const)
    test(`tint recolours a screened element and nothing around it (${quality})`, async () => {
      const [plain, tinted] = await Promise.all([
        over(boxClip, { blend: "screen" }, quality),
        over(boxClip, { blend: "screen", tint: "#ff0000" }, quality),
      ]);
      near(await pixel(tinted, 0.5, 80, 45), [255, 128, 128], 6);
      // The box is x 60-99, y 35-54. Skip the 16 px encoder blocks it touches: they share noise.
      const [before, after] = await Promise.all([rgb(plain, 0.5), rgb(tinted, 0.5)]);
      let worst = 0;
      for (let i = 0; i < before.length; i++) {
        const x = Math.floor(i / 3) % 160;
        const y = Math.floor(i / 3 / 160);
        if (x >= 48 && x < 112 && y >= 32 && y < 64) continue;
        worst = Math.max(worst, Math.abs(before[i]! - after[i]!));
      }
      expect(before).toHaveLength(160 * 90 * 3);
      expect(worst).toBeLessThanOrEqual(2);
    }, 30_000);

  test("tint recolours only the opaque part of an alpha clip", async () => {
    const out = await over(join(fxDir, "alpha.mov"), { tint: "#0000ff" });
    const [clear, solid] = await Promise.all([pixel(out, 0.5, 20, 45), pixel(out, 0.5, 140, 45)]);
    near(clear, [128, 128, 128], 3);
    // Red's brightness (0.2126) in blue.
    near(solid, [0, 0, 54], 8);
  }, 30_000);

  for (const name of ["alpha.mov", "alpha.webm"])
    test(`${name} keeps its transparent area`, async () => {
      const out = await over(join(fxDir, name), {});
      const [clear, red] = await Promise.all([pixel(out, 0.5, 20, 45), pixel(out, 0.5, 140, 45)]);
      near(clear, [128, 128, 128], 3);
      expect(red[0]!).toBeGreaterThanOrEqual(230);
      expect(red[1]!).toBeLessThanOrEqual(30);
      expect(red[2]!).toBeLessThanOrEqual(30);
    }, 30_000);
});

describe("glow over footage", () => {
  const STOCK = id(6);
  const [W, H] = [160, 90];
  let stock: string;
  // Every colour, near-black and near-white included.
  beforeAll(async () => {
    stock = join(fxDir, "stock.mp4");
    const graph = "testsrc2=s=160x90:r=30:d=0.4,format=yuv420p";
    const args = ["-f", "lavfi", "-i", graph, "-c:v", "libx264", "-qp", "0", "-y", stock];
    await runFfmpeg(tools.ffmpeg, args, { label: "fixture stock" });
  });
  // Before any encoder: the finished picture's brightness, and red, green and blue as they are before video
  // shares colour between neighbouring pixels.
  async function finished(strengthPermille: number, grade: Parameters<typeof gradeLut>[0] | null) {
    const lamp = {
      id: id(40),
      kind: "graphics" as const,
      range: range(0, 6),
      transform,
      layers: [
        {
          kind: "rect" as const,
          box: { xPermille: 450, yPermille: 300, widthPermille: 100, heightPermille: 400 },
          color: "#2040ff",
          ...(strengthPermille ? { glow: { strengthPermille, reachPermille: 300 } } : {}),
        },
      ],
    };
    const source = { kind: "asset" as const, assetId: STOCK };
    const p = project([
      {
        id: id(20),
        kind: "video",
        items: [
          {
            id: id(30),
            kind: "video",
            range: range(0, 6),
            source,
            sourceIn: t(0),
            transform,
            gainMilliDecibels: 0,
          },
        ],
      },
      { id: id(21), kind: "graphics", items: [lamp] },
    ]);
    p.assets.push({ id: STOCK, name: "stock", path: stock, media: "video" });
    const plan = compileRenderPlan({
      project: p,
      sequenceId: SEQ,
      media: new Map([[STOCK, await probeMedia(tools.ffprobe, stock)]]),
      quality: "draft",
      encoder: "libx264",
      outPath: "unused.mp4",
      grade: grade && gradeLut(grade, fxDir, log),
    });
    const g = plan.graphics!;
    const { frames } = graphicsFrames({
      items: g.items,
      endFrame: g.endFrame,
      width: W,
      height: H,
      blur: NO_MOTION_BLUR,
      style: DEFAULT_STYLE_PRESET,
      light: g.lights[0]!,
    });
    const read = (format: string, name: string) => {
      const out = join(fxDir, `${name}-${strengthPermille}-${!!grade}.raw`);
      return { out, args: ["-map", `[${name}]`, "-pix_fmt", format, "-f", "rawvideo", "-y", out] };
    };
    const chains = plan.videoFilter.split(";");
    const delivery = chains.pop()!;
    const [grey, colour] = [read("gray", "y"), read("rgb24", "c")];
    await runFfmpeg(
      tools.ffmpeg,
      [
        ...plan.inputs.flat(),
        "-filter_complex",
        `${chains.join(";")};[g]split[c][last];${delivery.replace("[g]", "[last]").replace("[vout]", "[y]")}`,
        ...grey.args,
        ...colour.args,
      ],
      { label: "glow over footage", input: frames },
    );
    const bytes = async (path: string) => new Uint8Array(await Bun.file(path).arrayBuffer());
    return { grey: await bytes(grey.out), colour: await bytes(colour.out) };
  }

  for (const graded of [false, true])
    test(`it brightens and never darkens${graded ? ", with a grade that lifts black" : ""}`, async () => {
      const grade = graded
        ? { ...DEFAULT_STYLE_PRESET.colour.grade, shadows: 0.6, gradeGraphics: true }
        : null;
      const [plain, lit] = [await finished(0, grade), await finished(1_500, grade)];
      expect(lit.grey).toHaveLength(6 * W * H);
      let [darkest, brighter] = [0, 0];
      lit.grey.forEach((v, n) => {
        darkest = Math.min(darkest, v - plain.grey[n]!);
        const [x, y] = [n % W, Math.floor(n / W) % H];
        const near = x >= 60 && x < 100 && y >= 20 && y < 70;
        const inside = x >= 71 && x < 89 && y >= 26 && y < 64;
        if (near && !inside && v - plain.grey[n]! > 2) brighter++;
      });
      expect(darkest).toBeGreaterThanOrEqual(-1);
      expect(brighter).toBeGreaterThan(3_000);
      const drops = lit.colour.map((v, n) => Math.max(0, plain.colour[n]! - v));
      expect(Math.max(...drops)).toBeLessThanOrEqual(1);
      // Beyond the reach nothing changes.
      for (let n = 0; n < lit.grey.length; n += W)
        expect(Math.abs(lit.grey[n]! - plain.grey[n]!)).toBeLessThanOrEqual(1);
    }, 30_000);
});

test("an image between two graphics tracks is covered by the top graphics only", async () => {
  const GREY = id(4);
  const box = (n: number, color: string, b: [number, number, number, number]) => ({
    ...rect(n, 0, 30, color),
    layers: [
      {
        kind: "rect" as const,
        box: { xPermille: b[0], yPermille: b[1], widthPermille: b[2], heightPermille: b[3] },
        color,
      },
    ],
  });
  const p = project([
    { id: id(23), kind: "graphics", items: [box(40, "#ff0000", [0, 0, 1000, 1000])] },
    {
      id: id(20),
      kind: "video",
      items: [{ id: id(30), kind: "image", range: range(0, 30), assetId: GREY, transform }],
    },
    { id: id(24), kind: "graphics", items: [box(41, "#0000ff", [100, 100, 300, 100])] },
  ]);
  p.assets.push({ id: GREY, name: "grey", path: join(fxDir, "grey.png"), media: "image" });
  const near = (got: number[], want: number[]) =>
    got.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThanOrEqual(12));
  for (const r of [null, { inFrame: 10, outFrame: 20 }]) {
    const out = join(fxDir, `order-${r ? "range" : "full"}.mp4`);
    await render(p, SEQ, {
      quality: "draft",
      outPath: out,
      toolsDir,
      log,
      ...(r ? { range: r } : {}),
    });
    // Inside the top box (x 16..64, y 9..18) it shows; elsewhere the grey image hides the red.
    const [top, middle] = await Promise.all([pixel(out, 0.1, 40, 13), pixel(out, 0.1, 120, 60)]);
    near(top, [0, 0, 255]);
    near(middle, [128, 128, 128]);
  }
}, 30_000);

test("image opacity keys half-blend at the midpoint in full, range and export renders", async () => {
  const GREY = id(4);
  const full = {
    ...rect(40, 0, 30, "#ff0000"),
    layers: [
      {
        kind: "rect" as const,
        box: { xPermille: 0, yPermille: 0, widthPermille: 1000, heightPermille: 1000 },
        color: "#ff0000",
      },
    ],
  };
  const fading: Track["items"][number] = {
    id: id(30),
    kind: "image",
    range: range(0, 30),
    assetId: GREY,
    transform,
    keyframes: [
      { property: "opacityPermille", frame: 0, value: 0, easing: "linear" },
      { property: "opacityPermille", frame: 20, value: 1_000 },
    ],
  };
  const p = project([
    { id: id(23), kind: "graphics", items: [full] },
    { id: id(20), kind: "video", items: [fading] },
  ]);
  p.assets.push({ id: GREY, name: "grey", path: join(fxDir, "grey.png"), media: "image" });
  for (const [name, quality, inFrame] of [
    ["full", "draft", 0],
    ["range", "draft", 5],
    ["export", "export", 0],
  ] as const) {
    const outPath = join(fxDir, `fade-${name}.mp4`);
    await render(p, SEQ, {
      quality,
      outPath,
      toolsDir,
      log,
      ...(inFrame ? { range: { inFrame, outFrame: 30 } } : {}),
    });
    // Half grey (128) over red.
    const got = await pixel(outPath, (10 - inFrame) / 30 - 0.001, 80, 45);
    [191, 64, 64].forEach((want, i) => expect(Math.abs(got[i]! - want)).toBeLessThanOrEqual(5));
  }
}, 30_000);

test("a key on every frame of a long move renders, each frame at its own place", async () => {
  const keyframes = Array.from({ length: 150 }, (_, frame): Keyframe => ({
    property: "positionXPermille",
    frame,
    value: frame % 2 ? 500 : 0,
    easing: "linear",
  }));
  const GREY = id(4);
  const p = project([
    {
      id: id(200),
      kind: "video",
      items: [
        { id: id(210), kind: "image", range: range(0, 150), assetId: GREY, transform, keyframes },
      ],
    },
  ]);
  p.assets.push({ id: GREY, name: "grey", path: join(fxDir, "grey.png"), media: "image" });
  const out = join(fxDir, "dense-keys.mp4");
  await render(p, SEQ, { quality: "draft", outPath: out, toolsDir, log });
  for (const frame of [0, 1, 74, 75, 148, 149]) {
    const [red] = await pixel(out, Math.max(0, frame - 0.5) / 30, 40, 45);
    if (frame % 2) expect(red!).toBeLessThan(20);
    else expect(red!).toBeGreaterThan(80);
  }
}, 30_000);

test("eased keys past the Windows command line limit still render a draft", async () => {
  const keyframes: Keyframe[] = Array.from({ length: 16 }, (_, i) =>
    (["positionXPermille", "scaleXPermille", "scaleYPermille"] as const).map((property) => ({
      property,
      frame: i * 2,
      value: (property === "positionXPermille" ? 0 : 1_000) + (i % 2) * 100,
      easing: "easeInOut",
    })),
  ).flat();
  const GREY = id(4);
  const tracks: Track[] = Array.from({ length: 6 }, (_, i) => ({
    id: id(200 + i),
    kind: "video",
    items: [
      i % 2
        ? {
            id: id(210 + i),
            kind: "image",
            range: range(0, 30),
            assetId: GREY,
            transform,
            keyframes,
          }
        : {
            id: id(210 + i),
            kind: "video",
            range: range(0, 30),
            source: { kind: "asset", assetId: BOX },
            sourceIn: t(0),
            transform,
            gainMilliDecibels: 0,
            keyframes,
          },
    ],
  }));
  const p = project(tracks);
  p.assets.push({ id: BOX, name: "box", path: boxClip, media: "video" });
  p.assets.push({ id: GREY, name: "grey", path: join(fxDir, "grey.png"), media: "image" });
  const run = spyOn(ffmpeg, "runFfmpeg");
  const spawn = spyOn(Bun, "spawn");
  try {
    const out = join(fxDir, "long-graph.mp4");
    await render(p, SEQ, { quality: "draft", outPath: out, toolsDir, log });
    const args = run.mock.calls.at(-1)![1];
    expect(args[args.indexOf("-filter_complex") + 1]!.length).toBeGreaterThan(32_767);
    expect(spawn.mock.calls.some(([argv]) => String(argv).includes("-filter_complex_script"))).toBe(
      true,
    );
    const info = await probeMedia(tools.ffprobe, out);
    expect(info.video).toMatchObject({ width: 160, height: 90 });
  } finally {
    run.mockRestore();
    spawn.mockRestore();
  }
}, 30_000);

for (const media of ["image", "video"] as const)
  test(`short ${media} items at frames 88, 94 and 113 show on every one of their frames`, async () => {
    const GREY = id(4);
    const items = [88, 94, 113].map((start, i): Track["items"][number] => ({
      id: id(30 + i),
      range: range(start, start + 6),
      transform,
      ...(media === "image"
        ? { kind: "image", assetId: GREY }
        : {
            kind: "video",
            source: { kind: "asset", assetId: GREY },
            sourceIn: t(3),
            gainMilliDecibels: 0,
          }),
    }));
    const p = project([{ id: id(20), kind: "video", items }]);
    const file = media === "image" ? "grey.png" : "grey25.mp4";
    p.assets.push({ id: GREY, name: "grey", path: join(fxDir, file), media });
    for (const inFrame of [0, 80]) {
      const out = join(fxDir, `short-${media}-${inFrame}.mp4`);
      await render(p, SEQ, {
        quality: "draft",
        outPath: out,
        toolsDir,
        log,
        ...(inFrame ? { range: { inFrame, outFrame: 119 } } : {}),
      });
      const shown = items.flatMap((o) => Array.from({ length: 6 }, (_, k) => o.range.in.value + k));
      // Every frame decoded in order: seeking can land on a neighbour and hide a dropped one.
      const raw = join(fxDir, "centre.raw");
      await runFfmpeg(
        tools.ffmpeg,
        ["-i", out, "-vf", "crop=2:2:80:45,format=gray", "-f", "rawvideo", "-y", raw],
        { label: "centre pixels" },
      );
      const centre = new Uint8Array(await Bun.file(raw).arrayBuffer());
      const levels = shown.map((f) => [f, centre[(f - inFrame) * 4]! > 64]);
      expect(levels).toEqual(shown.map((f) => [f, true]));
    }
  }, 60_000);

// FFmpeg 7.1 (older NVENC exports) drops it, 8.1 doesn't: run 7.1 when it is already fetched.
// On the plan's own graph, as a full render renders drafts with 8.1.
for (const zoom of [false, true])
  test(`a lone 25 fps ${zoom ? "zooming " : ""}clip keeps its last frame when the timeline runs on`, async () => {
    const [CLIP, TONE] = [id(4), id(6)];
    const keys = (["scaleXPermille", "scaleYPermille"] as const).flatMap((property): Keyframe[] => [
      { property, frame: 0, value: 1_100, easing: "linear" },
      { property, frame: 6, value: 1_000 },
    ]);
    const clip = {
      id: id(30),
      range: range(88, 94),
      transform,
      gainMilliDecibels: 0,
      ...(zoom ? { keyframes: keys } : {}),
    };
    const tone = { id: id(50), range: range(0, 119), gainMilliDecibels: 0 };
    const from = (assetId: string) => ({ source: { kind: "asset" as const, assetId } });
    const p = project([
      {
        id: id(20),
        kind: "video",
        items: [{ ...clip, ...from(CLIP), kind: "video", sourceIn: t(3) }],
      },
      {
        id: id(21),
        kind: "audio",
        items: [{ ...tone, ...from(TONE), kind: "audio", sourceIn: t(0) }],
      },
    ]);
    const media = new Map<string, MediaInfo>();
    for (const [assetId, name, kind] of [
      [CLIP, "grey25.mp4", "video"],
      [TONE, "tone.wav", "audio"],
    ] as const) {
      p.assets.push({ id: assetId, name, path: join(fxDir, name), media: kind });
      media.set(assetId, await probeMedia(tools.ffprobe, join(fxDir, name)));
    }
    const plan = compileRenderPlan({
      project: p,
      sequenceId: SEQ,
      media,
      quality: "draft",
      encoder: "libx264",
      outPath: join(fxDir, "unused.mp4"),
    });
    const older = join(toolsDir, "ffmpeg-7.1-essentials_build/bin/ffmpeg.exe");
    const ffmpegExe = !process.env.UMMEA_FFMPEG_DIR && existsSync(older) ? older : tools.ffmpeg;
    const raw = join(fxDir, "lone.raw");
    const graph = `${plan.videoFilter};[vout]crop=2:2:80:45,format=gray[px]`;
    await runFfmpeg(
      ffmpegExe,
      [
        ...plan.inputs.flat(),
        "-filter_complex",
        graph,
        "-map",
        "[px]",
        "-f",
        "rawvideo",
        "-y",
        raw,
      ],
      { label: "lone clip" },
    );
    const centre = new Uint8Array(await Bun.file(raw).arrayBuffer());
    const shown = [88, 89, 90, 91, 92, 93];
    expect(shown.map((f) => [f, centre[f * 4]! > 64])).toEqual(shown.map((f) => [f, true]));
  }, 30_000);
