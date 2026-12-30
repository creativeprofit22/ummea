// Frame-level render output: colour grade, transitions and delivery aspect crops. Split from
// render.test.ts so neither file is the long pole under --parallel.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  compileRenderPlan,
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  applyCube,
  gradeToCube,
  OLDER_NVENC_BUILD,
  parseCube,
  projectSchema,
  resolveStylePreset,
  TRANSITION_KINDS,
  type Project,
  type Track,
} from "@ummea/core";
import * as ffmpeg from "./ffmpeg";
import { probeMedia, runFfmpeg } from "./ffmpeg";
import { render } from "./render";
import { gradeLut } from "./render-grade";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let tools: Tools;
const lines: string[] = [];
const log = (line: string) => lines.push(line);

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
const CLIP = id(2);
const SEQ = id(10);

// CLIP's path is set by each test to its own fixture.
function project(tracks: Track[], width = 160, height = 90): Project {
  return {
    id: id(99),
    name: "P",
    assets: [{ id: CLIP, name: "clip", path: "unset.mp4", media: "video" }],
    sequences: [
      {
        id: SEQ,
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width,
        height,
        audioSampleRate: 48_000,
        tracks,
      },
    ],
    activeSequenceId: SEQ,
  };
}
const clipTrack = (frames: number): Track => ({
  id: id(20),
  kind: "video",
  items: [
    {
      id: id(30),
      kind: "video",
      range: range(0, frames),
      source: { kind: "asset", assetId: CLIP },
      sourceIn: t(0),
      transform,
      gainMilliDecibels: 0,
    },
  ],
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

async function decodeRaw(args: string[]): Promise<Uint8Array> {
  const proc = Bun.spawn([tools.ffmpeg, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`ffmpeg exited ${code}: ${err.trim()}`);
  return new Uint8Array(out);
}

// One decode per frame, many pixels: [x, y] points give their RGB in order.
async function pixels(
  path: string,
  at: number,
  width: number,
  points: [number, number][],
): Promise<number[][]> {
  const rgb = await decodeRaw(
    ["-v", "error", "-ss", String(at), "-i", path, "-frames:v", "1"].concat([
      "-vf",
      "format=rgb24",
      "-f",
      "rawvideo",
      "-",
    ]),
  );
  return points.map(([x, y]) => [...rgb.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)]);
}

let dir: string;
beforeAll(async () => {
  tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  dir = mkdtempSync(join(tmpdir(), "ummea-render-frame-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("colour grade", () => {
  const grade = { exposure: 0.3, contrast: 0.15, saturation: 0.1, temperature: 0.2 };
  const style = resolveStylePreset({ colour: { grade } });
  let root: string;
  let cache: string;
  let flat: string;
  // A flat colour clip under a graphics rect, so pixels are predictable.
  const graded = (): Project => {
    const p = project([
      clipTrack(10),
      { id: id(23), kind: "graphics", items: [rect(40, 0, 10, "#3d7bff")] },
    ]);
    return { ...p, assets: p.assets.map((a) => (a.id === CLIP ? { ...a, path: flat } : a)) };
  };
  const sha = async (path: string) =>
    new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex");
  const run = (name: string, s = style) =>
    render(graded(), SEQ, {
      quality: "draft",
      outPath: join(root, name),
      toolsDir,
      log,
      style: s,
      cacheDir: cache,
    });

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "ummea-grade-"));
    // Quote, brackets, comma, semicolon and space: every character the filter path must escape.
    cache = join(root, "it's [a], b; c");
    flat = join(root, "flat.mp4");
    await runFfmpeg(
      tools.ffmpeg,
      ["-f", "lavfi", "-i", "color=c=0x8a6a5a:s=160x90:r=30:d=1"].concat([
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-y",
        flat,
      ]),
      { label: "fixture flat" },
    );
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("a graded frame matches the LUT, graphics stay exact, reruns are byte-identical", async () => {
    await run("plain.mp4", DEFAULT_STYLE_PRESET);
    expect(existsSync(join(cache, "luts"))).toBe(false);
    await run("graded-1.mp4");
    expect(lines.some((l) => /^grade lut [0-9a-f]{12} written in \d+ ms$/.test(l))).toBe(true);
    await run("graded-2.mp4");
    expect(lines.some((l) => /^grade lut [0-9a-f]{12} reused$/.test(l))).toBe(true);
    expect(readdirSync(join(cache, "luts")).filter((f) => f.endsWith(".cube"))).toHaveLength(1);
    expect(await sha(join(root, "graded-1.mp4"))).toBe(await sha(join(root, "graded-2.mp4")));

    const cube = parseCube(gradeToCube(style.colour.grade).text);
    const [plain, rectPlain] = (await pixels(join(root, "plain.mp4"), 0.1, 160, [
      [120, 70],
      [40, 13],
    ])) as [number[], number[]];
    const [got, rectGraded] = (await pixels(join(root, "graded-1.mp4"), 0.1, 160, [
      [120, 70],
      [40, 13],
    ])) as [number[], number[]];
    const want = applyCube(cube, plain.map((v) => v / 255) as [number, number, number]).map((v) =>
      Math.round(v * 255),
    );
    for (let ch = 0; ch < 3; ch++) expect(Math.abs(got[ch]! - want[ch]!)).toBeLessThanOrEqual(3);
    expect(Math.max(...got.map((v, ch) => Math.abs(v - plain[ch]!)))).toBeGreaterThan(10);

    // Inside the rect (x 16-63, y 9-17): the palette colour, untouched by the grade.
    for (let ch = 0; ch < 3; ch++)
      expect(Math.abs(rectGraded[ch]! - rectPlain[ch]!)).toBeLessThanOrEqual(3);
  }, 60_000);

  test("a graded render without a cache folder fails before FFmpeg", () => {
    expect(() => gradeLut(style.colour.grade, undefined, log)).toThrow(/cache folder/);
  });

  test("a broken imported cube fails naming the file and line", () => {
    const bad = join(root, "bad.cube");
    writeFileSync(bad, "LUT_3D_SIZE 2\n0 0 0\n");
    const g = { ...style.colour.grade, cubePath: bad };
    expect(() => gradeLut(g, cache, log)).toThrow(/bad\.cube: \.cube line \d+/);
  });
});

describe("transitions", () => {
  let root: string;
  let red: string;
  let blue: string;
  const RED = id(5);
  const BLUE = id(6);
  const item = (n: number, asset: string, a: number, b: number): Track["items"][number] => ({
    id: id(n),
    kind: "video",
    range: range(a, b),
    source: { kind: "asset", assetId: asset },
    sourceIn: t(15),
    transform,
    gainMilliDecibels: 0,
  });
  // Red 0..30, blue 30..60; a 10-frame fade covers frames 25..34.
  const cutProject = (withTransition: boolean): Project => {
    const p = project([
      {
        id: id(20),
        kind: "video",
        items: [item(30, RED, 0, 30), item(31, BLUE, 30, 60)],
        ...(withTransition
          ? {
              transitions: [
                {
                  id: id(60),
                  fromItemId: id(30),
                  toItemId: id(31),
                  kind: "fade",
                  durationFrames: 10,
                },
              ],
            }
          : {}),
      },
    ]);
    p.assets.push(
      { id: RED, name: "red", path: red, media: "video" },
      { id: BLUE, name: "blue", path: blue, media: "video" },
    );
    return projectSchema.parse(p);
  };
  // Each output is decoded once, all frames; frame n is the nth decoded picture.
  const decoded = new Map<string, Promise<Uint8Array>>();
  async function frameRgb(path: string, frame: number): Promise<number[]> {
    let all = decoded.get(path);
    if (!all) {
      all = decodeRaw(
        ["-v", "error", "-i", path, "-vf", "format=rgb24", "-fps_mode", "passthrough"].concat([
          "-f",
          "rawvideo",
          "-",
        ]),
      );
      decoded.set(path, all);
    }
    const rgb = await all;
    expect(rgb.length).toBe(160 * 90 * 3 * 60);
    const at = frame * 160 * 90 * 3 + (45 * 160 + 80) * 3;
    return [rgb[at]!, rgb[at + 1]!, rgb[at + 2]!];
  }
  let faded: string;
  let hard: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "ummea-transition-"));
    red = join(root, "red.mp4");
    blue = join(root, "blue.mp4");
    const fixture = (path: string, colour: string, hz: number) =>
      runFfmpeg(
        tools.ffmpeg,
        [
          "-f",
          "lavfi",
          "-i",
          `color=c=${colour}:s=160x90:r=30:d=2`,
          "-f",
          "lavfi",
          "-i",
          `sine=frequency=${hz}:sample_rate=48000:duration=2`,
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-shortest",
          "-y",
          path,
        ],
        { label: "fixture colour" },
      );
    await Promise.all([fixture(red, "red", 330), fixture(blue, "blue", 550)]);
    faded = join(root, "faded.mp4");
    hard = join(root, "hard.mp4");
    await render(cutProject(true), SEQ, { quality: "draft", outPath: faded, toolsDir, log });
    await render(cutProject(false), SEQ, { quality: "draft", outPath: hard, toolsDir, log });
  }, 120_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("the mid-window frame mixes both sources and the length is unchanged", async () => {
    const [r, , b] = await frameRgb(faded, 30);
    expect(r).toBeGreaterThan(60);
    expect(r).toBeLessThan(200);
    expect(b).toBeGreaterThan(60);
    expect(b).toBeLessThan(200);
    const [withFade, without] = await Promise.all([
      probeMedia(tools.ffprobe, faded),
      probeMedia(tools.ffprobe, hard),
    ]);
    expect(withFade.durationUs).toBe(without.durationUs);
    expect(withFade.audio.length).toBe(1);
  });

  test("frames outside the window match the hard cut", async () => {
    for (const frame of [10, 24, 35, 50]) {
      const [a, b] = await Promise.all([frameRgb(faded, frame), frameRgb(hard, frame)]);
      for (const c of [0, 1, 2]) expect(Math.abs(a[c]! - b[c]!)).toBeLessThanOrEqual(2);
    }
  });

  test("clip sound crossfades through acrossfade", () => {
    const media = new Map(
      [RED, BLUE].map((asset) => [
        asset,
        {
          durationUs: 2_000_000,
          video: { width: 160, height: 90, rate: { numerator: 30, denominator: 1 } },
          audio: [{ index: 0 }],
        },
      ]),
    );
    const plan = compileRenderPlan({
      project: cutProject(true),
      sequenceId: SEQ,
      media,
      quality: "draft",
      encoder: "libx264",
      outPath: faded,
    });
    expect(plan.audio!.filter).toContain("acrossfade=d=0.333333:c1=qsin:c2=qsin");
  });

  test("every curated xfade kind exists in this FFmpeg", async () => {
    const parts = TRANSITION_KINDS.map(
      (_, i) => `color=c=${i % 2 ? "blue" : "red"}:s=16x16:r=10:d=0.3,settb=1/10[s${i}]`,
    );
    parts.push(`color=c=white:s=16x16:r=10:d=0.3,settb=1/10[s${TRANSITION_KINDS.length}]`);
    let current = "s0";
    TRANSITION_KINDS.forEach((kind, i) => {
      const offset = (0.3 + i * 0.2 - 0.1).toFixed(1);
      parts.push(
        `[${current}][s${i + 1}]xfade=transition=${kind}:duration=0.1:offset=${offset}[x${i}]`,
      );
      current = `x${i}`;
    });
    await runFfmpeg(
      tools.ffmpeg,
      ["-filter_complex", parts.join(";"), "-map", `[${current}]`, "-f", "null", "-"],
      { label: "xfade kinds" },
    );
  }, 30_000);
});

test("a 16:9 clip exported at 9:16 crops around the focus point", async () => {
  const halves = join(dir, "halves.mp4");
  await runFfmpeg(
    tools.ffmpeg,
    [
      "-f",
      "lavfi",
      "-i",
      "color=c=red:s=320x180:r=30:d=0.2,drawbox=x=160:y=0:w=160:h=180:c=blue:t=fill",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-y",
      halves,
    ],
    { label: "fixture halves" },
  );
  const p = project([clipTrack(5)], 320, 180);
  p.assets = p.assets.map((a) => (a.id === CLIP ? { ...a, path: halves } : a));
  const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
    encoder: "libx264",
    build: DEFAULT_BUILD,
    tools,
    results: [],
  });
  try {
    const out = join(dir, "portrait.mp4");
    const result = await render(p, SEQ, {
      quality: "export",
      outPath: out,
      toolsDir,
      log,
      frame: { aspect: "9:16", fit: "crop", focus: { xPermille: 0, yPermille: 500 } },
    });
    expect([result.width, result.height]).toEqual([1080, 1920]);
    const info = await probeMedia(tools.ffprobe, out);
    expect([info.video?.width, info.video?.height]).toEqual([1080, 1920]);
    // A centred crop would show blue on the right; focus at the left edge keeps it all red.
    const row = await pixels(out, 0.05, 1080, [
      [0, 960],
      [540, 960],
      [1079, 960],
    ]);
    for (const [r, g, b] of row) {
      expect(r).toBeGreaterThan(200);
      expect(Math.max(g!, b!)).toBeLessThan(60);
    }
  } finally {
    choose.mockRestore();
  }
}, 30_000);

// RENDER-4: a full-frame red plate slides over navy at 32 px/frame (frames 0..5), then holds with
// its edge at x=160. Edge width = row pixels strictly between 10% and 90% of the red step.
describe("plate edges", () => {
  const plate = (n: number, color: string): Track["items"][number] => ({
    id: id(n),
    kind: "graphics",
    range: range(0, 12),
    transform,
    layers: [
      {
        kind: "rect",
        box: { xPermille: 0, yPermille: 0, widthPermille: 1000, heightPermille: 1000 },
        color,
      },
    ],
  });
  const slide = {
    ...plate(71, "#fb485a"),
    keyframes: [
      { property: "positionXPermille" as const, frame: 0, value: -1000, easing: "linear" },
      { property: "positionXPermille" as const, frame: 5, value: -500 },
    ],
  };
  const p = projectSchema.parse(
    project(
      [
        { id: id(24), kind: "graphics", items: [plate(70, "#1c1941")] },
        { id: id(25), kind: "graphics", items: [slide] },
      ],
      320,
      180,
    ),
  );
  // Edge widths at frames 3 and 9 from one decode.
  async function edgeWidths(path: string): Promise<[number, number]> {
    const rgb = await decodeRaw(
      [
        "-v",
        "error",
        "-i",
        path,
        "-vf",
        "select=eq(n\\,3)+eq(n\\,9),format=rgb24,crop=320:1:0:90",
      ].concat(["-fps_mode", "passthrough", "-f", "rawvideo", "-"]),
    );
    expect(rgb.length).toBe(320 * 3 * 2);
    const width = (row: number) => {
      const red = Array.from({ length: 320 }, (_, x) => rgb[(row * 320 + x) * 3]!);
      const lo = Math.min(...red);
      const step = Math.max(...red) - lo;
      return red.filter((r) => r > lo + step * 0.1 && r < lo + step * 0.9).length;
    };
    return [width(0), width(1)];
  }
  const widths: Record<string, number> = {};

  beforeAll(async () => {
    const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
      encoder: "libx264",
      build: DEFAULT_BUILD,
      tools,
      results: [],
    });
    try {
      const exportWith = async (name: string, blurSamples: "auto" | number) => {
        const out = join(dir, `${name}.mp4`);
        const style = resolveStylePreset({ motion: { blurSamples } });
        await render(p, SEQ, { quality: "export", outPath: out, toolsDir, log, style });
        return out;
      };
      const [blurOn, blurOff] = await Promise.all([
        exportWith("plate-blur", DEFAULT_STYLE_PRESET.motion.blurSamples),
        exportWith("plate-sharp", 1),
      ]);
      [[widths.movingBlurOn, widths.held], [widths.movingBlurOff, widths.heldBlurOff]] =
        await Promise.all([edgeWidths(blurOn), edgeWidths(blurOff)]);
      console.log(`plate edge widths (px): ${JSON.stringify(widths)}`);
    } finally {
      choose.mockRestore();
    }
  }, 60_000);

  test("a held plate edge is crisp", () => {
    expect(widths.held).toBeLessThanOrEqual(2);
    expect(widths.heldBlurOff).toBeLessThanOrEqual(2);
  });

  test("a moving edge is crisp with motion blur off", () => {
    expect(widths.movingBlurOff).toBeLessThanOrEqual(2);
  });

  test("the default export motion blur smears a moving edge by about half its travel", () => {
    expect(widths.movingBlurOn).toBeGreaterThanOrEqual(10);
  });
});

// RENDER-6: a fast circle wipe (mask radius 0 -> 270 px over frames 0..5, centred on the left
// edge of the top half) with motionBlur false, beside the RENDER-4 slide in the bottom half.
describe("per-item motion blur", () => {
  const plate = (n: number, y: number, h: number, color: string) => ({
    id: id(n),
    kind: "graphics" as const,
    range: range(0, 12),
    transform,
    layers: [
      {
        kind: "rect" as const,
        box: { xPermille: 0, yPermille: y, widthPermille: 1000, heightPermille: h },
        color,
      },
    ],
  });
  const wipe = {
    ...plate(80, 0, 500, "#fb485a"),
    mask: { type: "ellipse" as const, centre: [0, 250] as [number, number], rx: 1000, ry: 1000 },
    keyframes: [
      { property: "maskScalePermille" as const, frame: 0, value: 0, easing: "linear" as const },
      { property: "maskScalePermille" as const, frame: 5, value: 1500 },
    ],
  };
  const slide = {
    ...plate(81, 500, 500, "#fb485a"),
    keyframes: [
      { property: "positionXPermille" as const, frame: 0, value: -1000, easing: "linear" as const },
      { property: "positionXPermille" as const, frame: 5, value: -500 },
    ],
  };
  const withItems = (wipeBlur: boolean | undefined, slideBlur: boolean | undefined) =>
    projectSchema.parse(
      project(
        [
          {
            id: id(26),
            kind: "graphics",
            items: [plate(82, 0, 1000, "#1c1941")],
          },
          {
            id: id(27),
            kind: "graphics",
            items: [
              { ...wipe, ...(wipeBlur === undefined ? {} : { motionBlur: wipeBlur }) },
              { ...slide, ...(slideBlur === undefined ? {} : { motionBlur: slideBlur }) },
            ],
          },
        ],
        320,
        180,
      ),
    );
  // Edge widths at frame 3 on a row through the wipe (y 45) and one through the slide (y 135).
  async function edgeWidths(path: string): Promise<{ wipe: number; slide: number }> {
    const rgb = await decodeRaw(
      ["-v", "error", "-i", path, "-vf", "select=eq(n\\,3),format=rgb24"].concat([
        "-fps_mode",
        "passthrough",
        "-f",
        "rawvideo",
        "-",
      ]),
    );
    expect(rgb.length).toBe(320 * 180 * 3);
    const width = (y: number) => {
      const red = Array.from({ length: 320 }, (_, x) => rgb[(y * 320 + x) * 3]!);
      const lo = Math.min(...red);
      const step = Math.max(...red) - lo;
      return red.filter((r) => r > lo + step * 0.1 && r < lo + step * 0.9).length;
    };
    return { wipe: width(45), slide: width(135) };
  }
  const widths: Record<string, { wipe: number; slide: number }> = {};

  beforeAll(async () => {
    const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
      encoder: "libx264",
      build: DEFAULT_BUILD,
      tools,
      results: [],
    });
    try {
      const exportWith = async (name: string, p: Project, blurSamples: "auto" | number) => {
        const out = join(dir, `${name}.mp4`);
        const style = resolveStylePreset({ motion: { blurSamples } });
        await render(p, SEQ, { quality: "export", outPath: out, toolsDir, log, style });
        return edgeWidths(out);
      };
      [widths.optOut, widths.optIn] = await Promise.all([
        exportWith(
          "wipe-sharp",
          withItems(false, undefined),
          DEFAULT_STYLE_PRESET.motion.blurSamples,
        ),
        exportWith("slide-opt-in", withItems(undefined, true), 1),
      ]);
      console.log(`per-item edge widths (px): ${JSON.stringify(widths)}`);
    } finally {
      choose.mockRestore();
    }
  }, 60_000);

  test("a wipe with motionBlur false keeps a hard edge while the preset blurs the slide", () => {
    expect(widths.optOut!.wipe).toBeLessThanOrEqual(2);
    expect(widths.optOut!.slide).toBeGreaterThanOrEqual(10);
  });

  test("motionBlur true blurs an item when the preset turns blur off, and only that item", () => {
    expect(widths.optIn!.slide).toBeGreaterThanOrEqual(10);
    expect(widths.optIn!.wipe).toBeLessThanOrEqual(2);
  });
});

describe("film grain", () => {
  const style = resolveStylePreset({ grain: { amount: 0.6 } });
  let root: string;
  let bands: string;
  // Luma planes only, one per frame.
  const lumaFrames = async (path: string) => {
    const luma = await decodeRaw(
      ["-v", "error", "-i", path, "-vf", "extractplanes=y", "-f", "rawvideo"].concat([
        "-pix_fmt",
        "gray",
        "-",
      ]),
    );
    return Array.from({ length: luma.length / (160 * 90) }, (_, n) =>
      luma.subarray(n * 160 * 90, (n + 1) * 160 * 90),
    );
  };
  const run = async (name: string, s = style, span?: { inFrame: number; outFrame: number }) => {
    const p = project([clipTrack(10)]);
    const outPath = join(root, name);
    await render(
      { ...p, assets: p.assets.map((a) => (a.id === CLIP ? { ...a, path: bands } : a)) },
      SEQ,
      {
        quality: "draft",
        outPath,
        toolsDir,
        log,
        style: s,
        cacheDir: join(root, "cache"),
        ...(span ? { range: span } : {}),
      },
    );
    return lumaFrames(outPath);
  };
  const apart = (a: Uint8Array, b: Uint8Array) =>
    a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;
  // Mean of the middle of each of the three flat bands.
  const means = (frame: Uint8Array) =>
    [0, 1, 2].map((band) => {
      let sum = 0;
      for (let y = 0; y < 90; y++)
        for (let x = 0; x < 40; x++) sum += frame[y * 160 + band * 53 + 7 + x]!;
      return sum / (90 * 40);
    });
  let plain: Uint8Array[];
  let first: Uint8Array[];

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "ummea-grain-"));
    bands = join(root, "bands.mp4");
    // Dark, mid and light grey, side by side.
    const graph =
      "color=c=0x303030:s=160x90:r=30:d=1,drawbox=x=53:w=54:h=90:color=0x808080:t=fill," +
      "drawbox=x=107:w=53:h=90:color=0xd0d0d0:t=fill";
    await runFfmpeg(
      tools.ffmpeg,
      ["-f", "lavfi", "-i", graph, "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p"].concat([
        "-y",
        bands,
      ]),
      { label: "fixture bands" },
    );
    plain = await run("plain.mp4", DEFAULT_STYLE_PRESET);
    first = await run("grain-1.mp4");
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("two renders decode identically and the plate is reused", async () => {
    const second = await run("grain-2.mp4");
    expect(second).toHaveLength(10);
    expect(second.map((f) => Buffer.from(f).toString("base64"))).toEqual(
      first.map((f) => Buffer.from(f).toString("base64")),
    );
    expect(lines.some((l) => /^grain plate [0-9a-f]{16} reused$/.test(l))).toBe(true);
  }, 60_000);

  test("grain moves every frame and keeps each tone's brightness", () => {
    expect(apart(plain[0]!, plain[1]!)).toBeLessThan(0.5);
    for (let n = 1; n < first.length; n++)
      expect(apart(first[n]!, first[n - 1]!)).toBeGreaterThan(4);
    const want = means(plain[0]!);
    means(first[0]!).forEach((got, band) =>
      expect(Math.abs(got - want[band]!)).toBeLessThanOrEqual(1.5),
    );
  });

  test("a range render gets the same grain as the full render", async () => {
    const part = await run("range.mp4", style, { inFrame: 4, outFrame: 7 });
    expect(part).toHaveLength(3);
    expect(apart(part[0]!, first[4]!)).toBeLessThan(apart(part[0]!, first[3]!) / 3);
    expect(apart(part[0]!, first[4]!)).toBeLessThan(apart(part[0]!, first[5]!) / 3);
  }, 60_000);

  for (const [numerator, denominator] of [
    [30_000, 1_001],
    [30, 1],
  ] as const)
    test(`grain keeps the reported length at ${numerator}/${denominator}`, async () => {
      const at = (value: number) => ({
        value,
        rateNumerator: numerator,
        rateDenominator: denominator,
      });
      const box = { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 };
      const grey = {
        ...rect(31, 0, 10, "#808080"),
        range: { in: at(0), out: at(10) },
        layers: [{ kind: "rect", box, color: "#808080" }],
      } as Track["items"][number];
      const p = project([{ id: id(21), kind: "graphics", items: [grey] }]);
      p.sequences[0]!.rate = { numerator, denominator };
      // Only this build hides the last frame when the output rate is missing; 8.1.2 doesn't.
      const older = await resolveTools(OLDER_NVENC_BUILD, toolsDir);
      const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
        encoder: "libx264",
        build: OLDER_NVENC_BUILD,
        tools: older,
        results: [],
      });
      try {
        const make = async (
          name: string,
          s = style,
          span?: { inFrame: number; outFrame: number },
        ) => {
          const outPath = join(root, `${name}-${numerator}.mp4`);
          await render(p, SEQ, {
            quality: "export",
            outPath,
            toolsDir,
            log,
            style: s,
            cacheDir: join(root, "cache"),
            ...(span ? { range: span } : {}),
          });
          const { durationUs } = await probeMedia(tools.ffprobe, outPath);
          return { frames: await lumaFrames(outPath), durationUs: durationUs! };
        };
        const bare = await make("length-plain", DEFAULT_STYLE_PRESET);
        const grained = await make("length-grain");
        const part = await make("length-range", style, { inFrame: 4, outFrame: 7 });
        const frameUs = (1e6 * denominator) / numerator;
        expect([bare, grained, part].map((v) => v.frames.length)).toEqual([10, 10, 3]);
        expect(Math.abs(bare.durationUs - 10 * frameUs)).toBeLessThanOrEqual(1_000);
        expect(grained.durationUs).toBe(bare.durationUs);
        expect(Math.abs(part.durationUs - 3 * frameUs)).toBeLessThanOrEqual(1_000);
        expect(apart(grained.frames[9]!, bare.frames[9]!)).toBeGreaterThan(4);
      } finally {
        choose.mockRestore();
      }
    }, 60_000);
});
