import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os, { tmpdir } from "node:os";
import { GlobalFonts } from "@napi-rs/canvas";
import { join, resolve } from "node:path";
import {
  BUNDLED_FONT_FAMILIES,
  compileRenderPlan,
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  applyCube,
  gradeToCube,
  parseCube,
  projectSchema,
  resolveStylePreset,
  sampleKeyframes,
  TRANSITION_KINDS,
  type Keyframe,
  type MotionBlur,
  type Project,
  type Track,
} from "@ummea/core";
import * as ffmpeg from "./ffmpeg";
import { FfmpegError, probeMedia, runFfmpeg } from "./ffmpeg";
import {
  checkFonts,
  gradeLut,
  graphicsFrames,
  measureLoudness,
  registerFonts,
  render,
} from "./render";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let tools: Tools;
let dir: string;
let tone: string;
let clip: string;
let boxClip: string;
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
const TONE = id(1);
const CLIP = id(2);
const SEQ = id(10);

function project(tracks: Track[], width = 160, height = 90): Project {
  return {
    id: id(99),
    name: "P",
    assets: [
      { id: TONE, name: "tone", path: tone, media: "audio" },
      { id: CLIP, name: "clip", path: clip, media: "video" },
    ],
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
const toneTrack: Track = {
  id: id(21),
  kind: "audio",
  items: [
    {
      id: id(31),
      kind: "audio",
      range: range(0, 90),
      source: { kind: "asset", assetId: TONE },
      sourceIn: t(0),
      gainMilliDecibels: 0,
    },
  ],
};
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
const rect = (n: number, a: number, b: number, color = "#ffcc00"): Track["items"][number] => ({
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
const graphicsTrack: Track = {
  id: id(23),
  kind: "graphics",
  items: [rect(40, 0, 10), rect(41, 5, 20, "#ffcc0080")],
};

async function loudnessOf(path: string): Promise<number> {
  const args = ["-i", path, "-af", "loudnorm=print_format=json", "-f", "null", "-"];
  const measured = await measureLoudness(tools.ffmpeg, args, { label: "check loudness" });
  return Number(measured!.inputI);
}

// runFfmpeg can't hand back raw stdout; this decodes and fails loudly with FFmpeg's own error.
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

async function pixel(path: string, at: number, x: number, y: number): Promise<number[]> {
  const rgb = await decodeRaw(
    ["-v", "error", "-ss", String(at), "-i", path, "-frames:v", "1"].concat([
      "-vf",
      `crop=1:1:${x}:${y},format=rgb24`,
      "-f",
      "rawvideo",
      "-",
    ]),
  );
  return [...rgb];
}

// Sub-pixel box edges from coverage: brightness-weighted centre and total along the middle row and
// column of the box.
async function boxEdges(path: string, frame: number) {
  const rgb = await decodeRaw(
    ["-v", "error", "-i", path, "-vf", `select=eq(n\\,${frame}),format=rgb24`].concat([
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "-",
    ]),
  );
  const at = (x: number, y: number) => rgb[(y * 160 + x) * 3]! / 255;
  const span = (values: number[]) => {
    const total = values.reduce((a, v) => a + v, 0);
    const centre = values.reduce((a, v, i) => a + (i + 0.5) * v, 0) / total;
    return [centre - total / 2, centre + total / 2] as const;
  };
  const [left, right] = span(Array.from({ length: 160 }, (_, x) => at(x, 45)));
  const column = Math.floor((left + right) / 2);
  const [top, bottom] = span(Array.from({ length: 90 }, (_, y) => at(column, y)));
  return { left, right, top, bottom };
}

beforeAll(async () => {
  tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  dir = mkdtempSync(join(tmpdir(), "ummea-render-"));
  tone = join(dir, "tone.wav");
  clip = join(dir, "clip.mp4");
  boxClip = join(dir, "box.mp4");
  const lavfi = (graph: string) => ["-f", "lavfi", "-i", graph];
  await Promise.all([
    runFfmpeg(
      tools.ffmpeg,
      [
        ...lavfi("anoisesrc=color=pink:amplitude=0.05:sample_rate=48000:duration=3"),
        ...lavfi("sine=frequency=330:sample_rate=48000:duration=3"),
        "-filter_complex",
        "[0][1]amix=inputs=2:normalize=0,volume=-6dB",
        "-ac",
        "2",
        "-y",
        tone,
      ],
      { label: "fixture tone" },
    ),
    runFfmpeg(
      tools.ffmpeg,
      [
        ...lavfi("testsrc2=s=160x90:r=30:d=4"),
        ...lavfi("sine=frequency=440:sample_rate=48000:duration=4"),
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
        clip,
      ],
      { label: "fixture clip" },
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

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Must run before any successful render: a loaded font is cached for the process.
test("a font that fails to load rejects the render before FFmpeg starts", async () => {
  const register = spyOn(GlobalFonts, "registerFromPath").mockReturnValue(null);
  const spawn = spyOn(ffmpeg, "runFfmpeg");
  try {
    const out = join(dir, "no-font.mp4");
    const p = project([]);
    await expect(render(p, SEQ, { quality: "draft", outPath: out, toolsDir, log })).rejects.toThrow(
      /render font failed to load/,
    );
    expect(spawn).not.toHaveBeenCalled();
    expect(existsSync(out)).toBe(false);
  } finally {
    register.mockRestore();
    spawn.mockRestore();
  }
});

test("an item pointing at a missing asset names that asset before FFmpeg starts", async () => {
  const spawn = spyOn(ffmpeg, "runFfmpeg");
  try {
    const p = project([clipTrack(30)]);
    const missing = { ...p, assets: p.assets.filter((a) => a.id !== CLIP) };
    const out = join(dir, "missing-asset.mp4");
    await expect(
      render(missing, SEQ, { quality: "draft", outPath: out, toolsDir, log }),
    ).rejects.toThrow(`asset ${CLIP} is used on the timeline but missing from the project`);
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    spawn.mockRestore();
  }
});

describe("render", () => {
  test("two-pass loudness hits -16 and -23 LUFS within 1 LU", async () => {
    for (const target of [-16, -23]) {
      const out = join(dir, `loud${target}.mp4`);
      await render(project([toneTrack]), SEQ, {
        quality: "draft",
        outPath: out,
        toolsDir,
        log,
        style: {
          ...DEFAULT_STYLE_PRESET,
          mix: { ...DEFAULT_STYLE_PRESET.mix, integratedLufs: target },
        },
      });
      expect(Math.abs((await loudnessOf(out)) - target)).toBeLessThanOrEqual(1);
    }
    expect(lines.some((l) => /^loudness measured I=-?[\d.]+ LUFS/.test(l))).toBe(true);
  }, 30_000);

  test("draft draws graphics at draft size, once per distinct set, with no stray files", async () => {
    const before = new Set(readdirSync(tmpdir()));
    const out = join(dir, "draft.mp4");
    const priorities: number[] = [];
    const result = await render(project([clipTrack(30), graphicsTrack], 1080, 1920), SEQ, {
      quality: "draft",
      outPath: out,
      toolsDir,
      log,
      onSpawn: (pid) => priorities.push(os.getPriority(pid)),
    });
    expect(result).toMatchObject({ width: 540, height: 960, encoder: "libx264" });
    expect(result.graphicsDraws).toBe(3); // {A}, {A,B}, {B}
    const info = await probeMedia(tools.ffprobe, out);
    expect(info.video).toMatchObject({ width: 540, height: 960 });
    expect(info.audio).toHaveLength(1);
    // Half-transparent yellow over black: straight alpha gives red ~128, double-darkened ~64.
    expect((await pixel(out, 0.5, 100, 140))[0]).toBeWithin(116, 141);
    expect(priorities).toEqual([os.constants.priority.PRIORITY_BELOW_NORMAL]);
    expect(readdirSync(dir).sort()).toEqual(
      ["box.mp4", "clip.mp4", "draft.mp4", "loud-16.mp4", "loud-23.mp4", "tone.wav"].sort(),
    );
    // ummea-* folders belong to other test files running in parallel, not to this render.
    const stray = readdirSync(tmpdir()).filter(
      (f) =>
        !before.has(f) && !f.startsWith("ummea-") && /ffmpeg|\.(mp4|mov|png|rgba|raw)$/i.test(f),
    );
    expect(stray).toEqual([]);
    expect(lines.at(-1)).toMatch(
      /^render draft done in \d+ ms, 540x960, encoder libx264, 3 graphics draws$/,
    );
  }, 30_000);

  test("keyed scale and position land within 1 px of sampleKeyframes at eased frames", async () => {
    const scale = (frame: number, value: number, easing?: string): Keyframe[] =>
      (["scaleXPermille", "scaleYPermille"] as const).map((property) => ({
        property,
        frame,
        value,
        ...(easing ? { easing } : {}),
      }));
    const keyframes: Keyframe[] = [
      ...scale(0, 1_000, "easeInOut"),
      ...scale(20, 2_000, "gentle"),
      ...scale(40, 1_000),
      { property: "positionXPermille" as const, frame: 0, value: 0, easing: "linear" },
      { property: "positionXPermille" as const, frame: 40, value: 100 },
    ].sort((a, b) => a.frame - b.frame);
    const track: Track = {
      id: id(20),
      kind: "video",
      items: [
        {
          id: id(30),
          kind: "video",
          range: range(0, 40),
          source: { kind: "asset", assetId: id(3) },
          sourceIn: t(0),
          transform,
          gainMilliDecibels: 0,
          keyframes,
        },
      ],
    };
    const p = project([track]);
    p.assets.push({ id: id(3), name: "box", path: boxClip, media: "video" });
    expect(projectSchema.safeParse(p).success).toBe(true);
    const out = join(dir, "keyed.mp4");
    await render(p, SEQ, { quality: "draft", outPath: out, toolsDir, log });
    // Frame 6 is where easeInOut and linear differ by ~4 px; frame 30 is mid-spring.
    const frames = [6, 10, 30];
    const edges = await Promise.all(frames.map((frame) => boxEdges(out, frame)));
    for (const [i, frame] of frames.entries()) {
      const s = sampleKeyframes(keyframes, "scaleXPermille", frame)! / 1000;
      const cx = 80 + (sampleKeyframes(keyframes, "positionXPermille", frame)! / 1000) * 160;
      const want = { left: cx - 20 * s, right: cx + 20 * s, top: 45 - 10 * s, bottom: 45 + 10 * s };
      const got = edges[i]!;
      for (const edge of ["left", "right", "top", "bottom"] as const)
        expect(Math.abs(got[edge] - want[edge])).toBeLessThanOrEqual(1);
    }
    rmSync(out);
  }, 30_000);

  test("held and moving windows meet without a seam", async () => {
    const scale = (frame: number, value: number, easing: string): Keyframe[] =>
      (["scaleXPermille", "scaleYPermille"] as const).map((property) => ({
        property,
        frame,
        value,
        easing,
      }));
    // Identity hold to 10, eased ramp to 16, steps(1) hold to 30, identity after.
    const keyframes: Keyframe[] = [
      ...scale(10, 1_000, "easeOut"),
      ...scale(16, 1_500, "steps(1)"),
      ...scale(30, 1_000, "steps(1)"),
    ];
    const track: Track = {
      id: id(20),
      kind: "video",
      items: [
        {
          id: id(30),
          kind: "video",
          range: range(0, 34),
          source: { kind: "asset", assetId: id(3) },
          sourceIn: t(0),
          transform,
          gainMilliDecibels: 0,
          keyframes,
        },
      ],
    };
    const p = project([track]);
    p.assets.push({ id: id(3), name: "box", path: boxClip, media: "video" });
    const out = join(dir, "seam.mp4");
    await render(p, SEQ, { quality: "draft", outPath: out, toolsDir, log });
    const frames = [9, 10, 13, 15, 16, 29, 30];
    const edges = await Promise.all(frames.map((frame) => boxEdges(out, frame)));
    for (const [i, frame] of frames.entries()) {
      const s = sampleKeyframes(keyframes, "scaleXPermille", frame)! / 1000;
      const want = { left: 80 - 20 * s, right: 80 + 20 * s, top: 45 - 10 * s, bottom: 45 + 10 * s };
      for (const edge of ["left", "right", "top", "bottom"] as const)
        expect(Math.abs(edges[i]![edge] - want[edge])).toBeLessThanOrEqual(1);
    }
    rmSync(out);
  }, 30_000);

  test("a split item keeps its keyed scale under rotation", async () => {
    // Identity hold to 10, quarter turn by 12, scale still moving at 20.
    const keyframes: Keyframe[] = [
      { property: "rotationMilliDegrees", frame: 10, value: 0, easing: "linear" },
      { property: "scaleXPermille", frame: 10, value: 1_000, easing: "linear" },
      { property: "scaleYPermille", frame: 10, value: 1_000, easing: "linear" },
      { property: "rotationMilliDegrees", frame: 12, value: 90_000 },
      { property: "scaleXPermille", frame: 30, value: 1_500 },
      { property: "scaleYPermille", frame: 30, value: 1_500 },
    ];
    const track: Track = {
      id: id(20),
      kind: "video",
      items: [
        {
          id: id(30),
          kind: "video",
          range: range(0, 34),
          source: { kind: "asset", assetId: id(3) },
          sourceIn: t(0),
          transform,
          gainMilliDecibels: 0,
          keyframes,
        },
      ],
    };
    const p = project([track]);
    p.assets.push({ id: id(3), name: "box", path: boxClip, media: "video" });
    const out = join(dir, "turn.mp4");
    await render(p, SEQ, { quality: "draft", outPath: out, toolsDir, log });
    const edges = await boxEdges(out, 20);
    // A quarter turn swaps the box's 40x20 extent. Size, not centre: the turn's centre sits ~1.1 px
    // right on the unsplit path too.
    const s = sampleKeyframes(keyframes, "scaleXPermille", 20)! / 1000;
    expect(Math.abs(edges.right - edges.left - 20 * s)).toBeLessThanOrEqual(1);
    expect(Math.abs(edges.bottom - edges.top - 40 * s)).toBeLessThanOrEqual(1);
    rmSync(out);
  }, 30_000);

  // Same-run comparison only: CI's FFmpeg differs from the pinned build, so no stored hash.
  test("filter thread count does not change the output bytes", async () => {
    const p = project([clipTrack(10), graphicsTrack]);
    const info = await probeMedia(tools.ffprobe, clip);
    const media = new Map([[CLIP, info]]);
    const hashes = await Promise.all(
      [1, 4].map(async (threads) => {
        const outPath = join(dir, `threads${threads}.mp4`);
        const plan = compileRenderPlan({
          project: p,
          sequenceId: SEQ,
          media,
          quality: "draft",
          encoder: "libx264",
          outPath,
        });
        const g = plan.graphics!;
        const source = graphicsFrames(g.items, g.endFrame, plan.width, plan.height);
        await runFfmpeg(tools.ffmpeg, plan.args({ threads }), {
          label: `threads ${threads}`,
          input: source.frames,
        });
        const hash = new Bun.CryptoHasher("sha256").update(await Bun.file(outPath).arrayBuffer());
        rmSync(outPath);
        return hash.digest("hex");
      }),
    );
    expect(hashes[0]).toBe(hashes[1]!);
  }, 30_000);

  test("a second render waits for the first", async () => {
    const order: string[] = [];
    const tag = (name: string) => (line: string) => order.push(`${name}: ${line}`);
    const a = render(project([clipTrack(15)]), SEQ, {
      quality: "draft",
      outPath: join(dir, "a.mp4"),
      toolsDir,
      log: tag("a"),
    });
    const b = render(project([clipTrack(15)]), SEQ, {
      quality: "draft",
      outPath: join(dir, "b.mp4"),
      toolsDir,
      log: tag("b"),
    });
    await Promise.all([a, b]);
    const queued = order.indexOf("b: render queued behind 1");
    const aDone = order.findIndex((l) => l.startsWith("a: render draft done"));
    const bStart = order.findIndex((l) => l.startsWith("b: ") && !l.includes("queued"));
    expect(queued).toBeGreaterThanOrEqual(0);
    expect(aDone).toBeLessThan(bStart);
  }, 30_000);

  test("abort cancels a render and leaves no output", async () => {
    const out = join(dir, "abort.mp4");
    const controller = new AbortController();
    const result = render(project([clipTrack(120), graphicsTrack], 1080, 1920), SEQ, {
      quality: "draft",
      outPath: out,
      toolsDir,
      log,
      signal: controller.signal,
      onSpawn: () => controller.abort(),
    });
    const error = await result.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FfmpegError);
    expect((error as FfmpegError).code).toBe("cancelled");
    expect(existsSync(out)).toBe(false);
  }, 30_000);

  test("a failed loudness pass does not demote the GPU encoder", async () => {
    const spies = [
      spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
        encoder: "h264_nvenc",
        build: DEFAULT_BUILD,
        tools,
        results: [],
      }),
      spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (_exe, _args, options) => {
        if (options.label === "loudness measure") throw new FfmpegError("failed", "measure broke");
      }),
    ];
    const demote = spyOn(ffmpeg, "demoteEncoder");
    try {
      const out = join(dir, "measure-fail.mp4");
      const error = await render(project([toneTrack]), SEQ, {
        quality: "export",
        outPath: out,
        toolsDir,
        log,
      }).catch((e: unknown) => e);
      expect((error as FfmpegError).message).toBe("measure broke");
      expect(demote).not.toHaveBeenCalled();
    } finally {
      for (const spy of [...spies, demote]) spy.mockRestore();
    }
  });

  test("a graphics input failure does not demote the GPU encoder", async () => {
    const spies = [
      spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
        encoder: "h264_nvenc",
        build: DEFAULT_BUILD,
        tools,
        results: [],
      }),
      spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (_exe, _args, options) => {
        if (options.label === "render export")
          throw new FfmpegError("failed", "render export input failed: draw broke", "", "input");
      }),
    ];
    const demote = spyOn(ffmpeg, "demoteEncoder");
    try {
      const out = join(dir, "input-fail.mp4");
      const error = await render(project([toneTrack]), SEQ, {
        quality: "export",
        outPath: out,
        toolsDir,
        log,
      }).catch((e: unknown) => e);
      expect((error as FfmpegError).message).toBe("render export input failed: draw broke");
      expect(demote).not.toHaveBeenCalled();
    } finally {
      for (const spy of [...spies, demote]) spy.mockRestore();
    }
  });
});

test("a 10-frame fade then a 20-frame hold draws 11 times, not 30", async () => {
  const source = graphicsFrames(
    [
      {
        id: id(60),
        kind: "graphics",
        range: range(0, 30),
        transform,
        layers: [
          {
            kind: "rect",
            box: { xPermille: 0, yPermille: 0, widthPermille: 500, heightPermille: 500 },
            color: "#ffffff",
          },
        ],
        keyframes: [
          { property: "opacityPermille", frame: 0, value: 0 },
          { property: "opacityPermille", frame: 10, value: 1_000 },
        ],
      },
    ],
    30,
    16,
    16,
  );
  const alphas: number[] = [];
  for await (const pixels of source.frames) alphas.push(pixels[3]!);
  expect(source.draws()).toBe(11);
  expect(alphas[0]).toBe(0);
  expect(alphas[5]).toBeWithin(120, 136);
  expect(alphas.slice(10)).toEqual(Array(20).fill(255));
});

describe("motion blur", () => {
  const rect = (y: number) => ({
    kind: "rect" as const,
    box: { xPermille: 0, yPermille: y, widthPermille: 250, heightPermille: 500 },
    color: "#ffffff",
  });
  const moving = (end: number) => [
    {
      id: id(70),
      kind: "graphics" as const,
      range: range(0, end),
      transform,
      layers: [rect(0)],
      keyframes: [
        { property: "positionXPermille" as const, frame: 0, value: 0 },
        { property: "positionXPermille" as const, frame: 8, value: 500 },
      ],
    },
    { id: id(71), kind: "graphics" as const, range: range(0, end), transform, layers: [rect(500)] },
  ];
  const blur: MotionBlur = { samples: 8, shutter: 0.5, start: "centred" };
  const run = async (end: number, b = blur) => {
    const source = graphicsFrames(moving(end), end, 32, 32, undefined, b);
    const frames: Uint8Array[] = [];
    for await (const pixels of source.frames) frames.push(pixels.slice());
    return { frames, draws: source.draws() };
  };
  const rowAlphas = (pixels: Uint8Array, y: number) =>
    Array.from({ length: 32 }, (_, x) => pixels[(y * 32 + x) * 4 + 3]!);

  test("two runs give byte-identical frames", async () => {
    const [a, b] = [await run(20), await run(20)];
    expect(a.frames.length).toBe(20);
    a.frames.forEach((f, i) => expect(Buffer.compare(f, b.frames[i]!)).toBe(0));
  });

  test("a moving rect's edge is smeared while a static rect stays crisp", async () => {
    const { frames } = await run(20);
    const movingRow = rowAlphas(frames[4]!, 4);
    expect(movingRow.some((a) => a > 0 && a < 255)).toBe(true);
    for (const f of frames) expect(rowAlphas(f, 24).every((a) => a === 0 || a === 255)).toBe(true);
    const { frames: sharp } = await run(20, { ...blur, samples: 1 });
    expect(rowAlphas(sharp[4]!, 4).every((a) => a === 0 || a === 255)).toBe(true);
  });

  test("held frames are drawn once, not sub-sampled", async () => {
    expect((await run(60)).draws).toBe((await run(20)).draws);
  });

  test("a shutter opening at the frame leaves the landing frame sharp", async () => {
    const plain = await run(20, { ...blur, samples: 1 });
    const atFrame = await run(20, { ...blur, start: "frame" });
    const centred = await run(20);
    expect(Buffer.compare(atFrame.frames[8]!, plain.frames[8]!)).toBe(0);
    expect(Buffer.compare(centred.frames[8]!, plain.frames[8]!)).not.toBe(0);
  });
});

describe("bundled fonts", () => {
  const assets = resolve(import.meta.dir, "../../assets/fonts");
  const fontDir = (sha256: string, copy = true) => {
    const d = mkdtempSync(join(tmpdir(), "ummea-fonts-"));
    mkdirSync(join(d, "anton"));
    if (copy)
      copyFileSync(join(assets, "anton/Anton-Regular.ttf"), join(d, "anton/Anton-Regular.ttf"));
    const fonts = [{ family: "Anton", file: "anton/Anton-Regular.ttf", sha256 }];
    writeFileSync(join(d, "manifest.json"), JSON.stringify({ fonts }));
    return d;
  };

  test("the shipped manifest matches every font file", () => {
    const fonts = checkFonts(assets);
    expect(new Set(fonts.map((f) => f.family)).size).toBe(7);
  });

  test("core's bundled family list matches the manifest", () => {
    const families = new Set(checkFonts(assets).map((f) => f.family));
    expect(new Set<string>(BUNDLED_FONT_FAMILIES)).toEqual(families);
  });

  test("a wrong SHA-256 fails naming the file", () => {
    const d = fontDir("0".repeat(64));
    try {
      expect(() => checkFonts(d)).toThrow(/render font SHA-256 mismatch: .*Anton-Regular\.ttf/);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("a missing file fails naming the file", () => {
    const d = fontDir("0".repeat(64), false);
    try {
      expect(() => checkFonts(d)).toThrow(/render font missing: .*Anton-Regular\.ttf/);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("a text fixture renders byte-identical frames twice, drawn in Inter", async () => {
    registerFonts(log);
    expect(GlobalFonts.has("Inter")).toBe(true);
    const items = [
      {
        id: id(80),
        kind: "graphics" as const,
        range: range(0, 3),
        transform,
        layers: [
          {
            kind: "text" as const,
            box: { xPermille: 50, yPermille: 100, widthPermille: 900, heightPermille: 300 },
            text: "Designed type",
            color: "#ffffff",
            fontSizePermille: 120,
          },
        ],
      },
      { id: id(81), kind: "caption" as const, range: range(0, 3), text: "Every frame the same" },
    ];
    const run = async () => {
      const frames: Uint8Array[] = [];
      for await (const px of graphicsFrames(items, 3, 320, 180).frames) frames.push(px.slice());
      return frames;
    };
    const [a, b] = [await run(), await run()];
    expect(a.length).toBe(3);
    a.forEach((f, i) => expect(Buffer.compare(f, b[i]!)).toBe(0));
    expect(a[0]!.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
  });
});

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
    const plain = await pixel(join(root, "plain.mp4"), 0.1, 120, 70);
    const got = await pixel(join(root, "graded-1.mp4"), 0.1, 120, 70);
    const want = applyCube(cube, plain.map((v) => v / 255) as [number, number, number]).map((v) =>
      Math.round(v * 255),
    );
    for (let ch = 0; ch < 3; ch++) expect(Math.abs(got[ch]! - want[ch]!)).toBeLessThanOrEqual(3);
    expect(Math.max(...got.map((v, ch) => Math.abs(v - plain[ch]!)))).toBeGreaterThan(10);

    // Inside the rect (x 16-63, y 9-17): the palette colour, untouched by the grade.
    const rectPlain = await pixel(join(root, "plain.mp4"), 0.1, 40, 13);
    const rectGraded = await pixel(join(root, "graded-1.mp4"), 0.1, 40, 13);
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
  async function frameRgb(path: string, frame: number): Promise<number[]> {
    const rgb = await decodeRaw(
      ["-v", "error", "-i", path, "-vf", `select=eq(n\\,${frame}),format=rgb24`].concat([
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-",
      ]),
    );
    const at = (45 * 160 + 80) * 3;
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
