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
  NO_MOTION_BLUR,
  projectSchema,
  sampleKeyframes,
  type Keyframe,
  type MotionBlur,
  type OverlayItem,
  type Project,
  type Track,
} from "@ummea/core";
import * as ffmpeg from "./ffmpeg";
import { FfmpegError, probeMedia, runFfmpeg } from "./ffmpeg";
import { render } from "./render";
import { checkFonts, forgetFonts, registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let tools: Tools;
let dir: string;
let tone: string;
let clip: string;
let boxClip: string;
// Blend and alpha fixtures, in their own folder so the draft test's file list stays as it is.
let fxDir: string;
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
// The silent 1.4 s box clip: for tests whose claim is not about sound, so render skips the
// loudness measure and audio encode.
const BOX = id(3);
const boxTrack = (frames: number): Track => ({
  id: id(20),
  kind: "video",
  items: [
    { ...clipTrack(frames).items[0]!, source: { kind: "asset", assetId: BOX } },
  ] as Track["items"],
});
function boxProject(tracks: Track[], width = 160, height = 90): Project {
  const p = project(tracks, width, height);
  p.assets.push({ id: BOX, name: "box", path: boxClip, media: "video" });
  return p;
}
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
// column of the box. One decode for all asked frames (ascending), so one FFmpeg run per output.
async function boxEdges(path: string, frames: number[]) {
  const pick = frames.map((f) => `eq(n\\,${f})`).join("+");
  const rgb = await decodeRaw(
    ["-v", "error", "-i", path, "-vf", `select=${pick},format=rgb24`].concat([
      "-fps_mode",
      "passthrough",
      "-f",
      "rawvideo",
      "-",
    ]),
  );
  const size = 160 * 90 * 3;
  expect(rgb.length).toBe(size * frames.length);
  return frames.map((_, i) => edgesOf(rgb.subarray(i * size, (i + 1) * size)));
}

function edgesOf(rgb: Uint8Array) {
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
  fxDir = mkdtempSync(join(tmpdir(), "ummea-render-fx-"));
  // Left half clear, right half opaque red.
  const halfRed =
    "color=c=red:s=160x90:r=30:d=1,format=rgba,drawbox=x=0:y=0:w=80:h=90:c=black@0:t=fill:replace=1";
  const fixture = (args: string[], name: string) =>
    runFfmpeg(tools.ffmpeg, [...args, "-y", join(fxDir, name)], { label: `fixture ${name}` });
  await Promise.all([
    fixture([...lavfi("color=c=0x808080:s=160x90"), "-frames:v", "1"], "grey.png"),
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

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(fxDir, { recursive: true, force: true });
});

// A loaded font is cached for the process, so forget it first.
test("a font that fails to load rejects the render before FFmpeg starts", async () => {
  forgetFonts();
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
      ["box.mp4", "clip.mp4", "draft.mp4", "tone.wav"].sort(),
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
    const edges = await boxEdges(out, frames);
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
    const edges = await boxEdges(out, frames);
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
    const edges = (await boxEdges(out, [20]))[0]!;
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
        const source = graphicsFrames({
          items: g.items,
          endFrame: g.endFrame,
          width: plan.width,
          height: plan.height,
          blur: NO_MOTION_BLUR,
          style: DEFAULT_STYLE_PRESET,
        });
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
    const a = render(boxProject([boxTrack(15)]), SEQ, {
      quality: "draft",
      outPath: join(dir, "a.mp4"),
      toolsDir,
      log: tag("a"),
    });
    const b = render(boxProject([boxTrack(15)]), SEQ, {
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
    const result = render(boxProject([boxTrack(40), graphicsTrack], 1080, 1920), SEQ, {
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
  const source = graphicsFrames({
    items: [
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
    endFrame: 30,
    width: 16,
    height: 16,
    blur: NO_MOTION_BLUR,
    style: DEFAULT_STYLE_PRESET,
  });
  const alphas: number[] = [];
  for await (const pixels of source.frames) alphas.push(pixels[3]!);
  expect(source.draws()).toBe(11);
  expect(alphas[0]).toBe(0);
  expect(alphas[5]).toBeWithin(120, 136);
  expect(alphas.slice(10)).toEqual(Array(20).fill(255));
});

test("a word-timed caption redraws as the highlight moves, then reuses its still frames", async () => {
  const caption = {
    id: id(62),
    kind: "caption" as const,
    range: range(0, 60),
    text: "one two",
    words: [
      { text: "one", startFrame: 0, endFrame: 10 },
      { text: "two", startFrame: 20, endFrame: 30 },
    ],
  };
  const source = graphicsFrames({
    items: [caption],
    endFrame: 60,
    width: 90,
    height: 160,
    blur: NO_MOTION_BLUR,
    style: DEFAULT_STYLE_PRESET,
  });
  const frames: Uint8Array[] = [];
  for await (const pixels of source.frames) frames.push(pixels.slice());
  // Highlight on "one" (frame 8) and on "two" (frame 25) are different pictures, not one frozen buffer.
  expect(Buffer.compare(frames[8]!, frames[25]!)).not.toBe(0);
  expect(Buffer.compare(frames[50]!, frames[59]!)).toBe(0);
  expect(source.draws()).toBeGreaterThan(2);
  expect(source.draws()).toBeLessThan(60);
});

test("keyed draw-on redraws each new draw value and keys its held frames apart", async () => {
  const source = graphicsFrames({
    items: [
      {
        id: id(63),
        kind: "graphics",
        range: range(0, 30),
        transform,
        layers: [
          {
            kind: "shape",
            geometry: {
              type: "line",
              points: [
                [0, 500],
                [1000, 500],
              ],
            },
            stroke: "#ffffff",
            strokeWidthPermille: 250,
          },
        ],
        keyframes: [
          { property: "drawPermille", frame: 0, value: 0, easing: "linear" },
          { property: "drawPermille", frame: 10, value: 1_000 },
        ],
      },
    ],
    endFrame: 30,
    width: 32,
    height: 16,
    blur: NO_MOTION_BLUR,
    style: DEFAULT_STYLE_PRESET,
  });
  const frames: Uint8Array[] = [];
  for await (const pixels of source.frames) frames.push(pixels.slice());
  expect(source.draws()).toBe(11);
  expect(Buffer.compare(frames[3]!, frames[7]!)).not.toBe(0);
  expect(Buffer.compare(frames[7]!, frames[10]!)).not.toBe(0);
  expect(Buffer.compare(frames[15]!, frames[25]!)).toBe(0);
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
    const source = graphicsFrames({
      items: moving(end),
      endFrame: end,
      width: 32,
      height: 32,
      blur: b,
      style: DEFAULT_STYLE_PRESET,
    });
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
      for await (const px of graphicsFrames({
        items,
        endFrame: 3,
        width: 320,
        height: 180,
        blur: NO_MOTION_BLUR,
        style: DEFAULT_STYLE_PRESET,
      }).frames)
        frames.push(px.slice());
      return frames;
    };
    const [a, b] = [await run(), await run()];
    expect(a.length).toBe(3);
    a.forEach((f, i) => expect(Buffer.compare(f, b[i]!)).toBe(0));
    expect(a[0]!.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
  });
  describe("styled graphics text in Archivo", () => {
    const W = 320;
    const H = 180;
    const style = {
      ...DEFAULT_STYLE_PRESET,
      type: {
        ...DEFAULT_STYLE_PRESET.type,
        roles: { ...DEFAULT_STYLE_PRESET.type.roles, display: "Archivo" as const },
      },
    };
    const frame = async (extra: object) => {
      registerFonts(log);
      const layer = {
        kind: "text" as const,
        box: { xPermille: 50, yPermille: 200, widthPermille: 900, heightPermille: 600 },
        text: "WIDE",
        color: "#ffffff",
        fontSizePermille: 200,
        role: "display" as const,
        ...extra,
      };
      const items = [
        { id: id(82), kind: "graphics" as const, range: range(0, 1), transform, layers: [layer] },
      ];
      for await (const px of graphicsFrames({
        items,
        endFrame: 1,
        width: W,
        height: H,
        blur: NO_MOTION_BLUR,
        style,
      }).frames)
        return px.slice();
      throw new Error("no frame");
    };
    // Inked columns' span and summed alpha.
    const ink = (px: Uint8Array) => {
      let left = W;
      let right = -1;
      let sum = 0;
      for (let i = 3; i < px.length; i += 4) {
        if (px[i]! === 0) continue;
        const x = ((i - 3) / 4) % W;
        left = Math.min(left, x);
        right = Math.max(right, x);
        sum += px[i]!;
      }
      return { width: right - left + 1, sum };
    };

    test("weight 900 at expanded width draws wider and heavier than weight 400", async () => {
      const regular = ink(await frame({ weight: 400 }));
      const wide = ink(await frame({ weight: 900, width: "expanded" }));
      const heavy = ink(await frame({ weight: 900 }));
      expect(heavy.sum).toBeGreaterThan(regular.sum * 1.3);
      // Width alone, at the same weight, so it proves fontStretch drives the wdth axis.
      expect(wide.width).toBeGreaterThan(heavy.width * 1.1);
    });

    test("an italic outlined title picks the italic face, draws its outline and repeats", async () => {
      const outline = { color: "#ff0000", widthPermille: 80 };
      const upright = await frame({ weight: 900, outline });
      const italic = await frame({ weight: 900, italic: true, outline });
      expect(Buffer.compare(upright, italic)).not.toBe(0);
      expect(Buffer.compare(italic, await frame({ weight: 900, italic: true, outline }))).toBe(0);
      const red = (px: Uint8Array) => {
        let n = 0;
        for (let i = 0; i < px.length; i += 4)
          if (px[i]! > 200 && px[i + 1]! < 60 && px[i + 3]! > 200) n++;
        return n;
      };
      expect(red(italic)).toBeGreaterThan(50);
      expect(red(await frame({ weight: 900, italic: true }))).toBe(0);
      // Registered with an italic descriptor, so Skia picks the italic file, not a synthetic slant.
      expect(
        GlobalFonts.families
          .find((f) => f.family === "Archivo")
          ?.styles.some((s) => s.style === "italic"),
      ).toBe(true);
    });
  });
});

describe("lottie layers", () => {
  const FX = id(70);
  const lottie = { [FX]: resolve(import.meta.dir, "fixtures/lottie-square.json") };
  const fxItem = (extra: object = {}): OverlayItem =>
    ({
      id: id(71),
      kind: "graphics",
      range: range(0, 60),
      transform,
      layers: [
        {
          kind: "lottie",
          assetId: FX,
          box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
        },
      ],
      ...extra,
    }) as OverlayItem;
  const draw = async (item: OverlayItem) => {
    const source = graphicsFrames({
      items: [item],
      endFrame: 60,
      width: 200,
      height: 200,
      blur: NO_MOTION_BLUR,
      style: DEFAULT_STYLE_PRESET,
      lottie,
      fps: 30,
    });
    const frames: Uint8Array[] = [];
    for await (const px of source.frames) frames.push(px.slice());
    return { frames, draws: source.draws() };
  };
  // Covered columns on row 100 (the square's middle), as [first, last].
  const span = (px: Uint8Array, minAlpha = 128): [number, number] | null => {
    const xs = [];
    for (let x = 0; x < 200; x++) if (px[(100 * 200 + x) * 4 + 3]! >= minAlpha) xs.push(x);
    return xs.length ? [xs[0]!, xs.at(-1)!] : null;
  };

  test("the same frames render to identical pixels twice", async () => {
    const a = await draw(fxItem());
    const b = await draw(fxItem());
    a.frames.forEach((px, i) => expect(Buffer.compare(px, b.frames[i]!)).toBe(0));
  });

  test("the test Lottie shows its square where its frame puts it", async () => {
    const { frames } = await draw(fxItem());
    // 100 px animation in a 200 px box: centre x = 2 * (10 + 80 * frame / 30).
    for (const [frame, centre] of [
      [0, 20],
      [6, 52],
      [15, 100],
    ] as const) {
      const [l, r] = span(frames[frame]!)!;
      expect(Math.abs((l + r + 1) / 2 - centre)).toBeLessThanOrEqual(1);
      expect(r - l + 1).toBeWithin(39, 42);
    }
  });

  test("a moving Lottie redraws every frame, then holds its last frame from the cache", async () => {
    const { frames, draws } = await draw(fxItem());
    expect(Buffer.compare(frames[5]!, frames[6]!)).not.toBe(0);
    expect(Buffer.compare(frames[29]!, frames[59]!)).toBe(0);
    expect(draws).toBe(30);
  });

  test("item opacity and mask apply to the Lottie", async () => {
    const { frames } = await draw(
      fxItem({
        transform: { ...transform, opacityPermille: 500 },
        mask: {
          type: "polygon",
          points: [
            [0, 0],
            [500, 0],
            [500, 1000],
            [0, 1000],
          ],
        },
      }),
    );
    const alpha = frames[6]![(100 * 200 + 52) * 4 + 3]!;
    expect(alpha).toBeWithin(120, 136);
    expect(span(frames[25]!, 1)).toBeNull();
  });
});

test("a 1 s range renders 30 frames whose first matches the full draft's frame 30", async () => {
  const moving: Track = {
    id: id(23),
    kind: "graphics",
    items: [
      {
        ...rect(40, 10, 70),
        keyframes: [
          { property: "positionXPermille", frame: 0, value: 0, easing: "linear" },
          { property: "positionXPermille", frame: 60, value: 400 },
        ],
      } as Track["items"][number],
    ],
  };
  const p = project([clipTrack(90), moving, toneTrack]);
  const full = join(dir, "range-full.mp4");
  const part = join(dir, "range-30-60.mp4");
  const opts = { quality: "draft" as const, toolsDir, log };
  await render(p, SEQ, { ...opts, outPath: full });
  await render(p, SEQ, { ...opts, outPath: part, range: { inFrame: 30, outFrame: 60 } });
  const info = await probeMedia(tools.ffprobe, part);
  expect(info.durationUs).toBeWithin(990_000, 1_050_000);
  expect(info.audio).toHaveLength(1);
  const rgb = (path: string) =>
    decodeRaw(
      ["-v", "error", "-i", path, "-vf", "format=rgb24", "-fps_mode", "passthrough"].concat([
        "-f",
        "rawvideo",
        "-",
      ]),
    );
  const size = 160 * 90 * 3;
  const [all, ranged] = await Promise.all([rgb(full), rgb(part)]);
  expect(ranged.length).toBe(size * 30);
  // Mean absolute byte difference from the range's first frame; x264 loss alone is a few levels.
  const diff = (n: number) =>
    ranged.subarray(0, size).reduce((a, v, i) => a + Math.abs(v - all[n * size + i]!), 0) / size;
  const near = [27, 28, 29, 30, 31, 32, 33].map(diff);
  expect(Math.min(...near)).toBe(diff(30));
  expect(diff(30)).toBeLessThan(10);
  expect(diff(30)).toBeLessThan(diff(25) / 2);
  rmSync(full);
  rmSync(part);
}, 30_000);

test("a range starting after frame 0 keeps graphics-only frames matching the full draft", async () => {
  const p = project([{ id: id(23), kind: "graphics", items: [rect(41, 0, 150)] }]);
  const full = join(dir, "gfx-full.mp4");
  const part = join(dir, "gfx-60-120.mp4");
  const opts = { quality: "draft" as const, toolsDir, log };
  await render(p, SEQ, { ...opts, outPath: full });
  await render(p, SEQ, { ...opts, outPath: part, range: { inFrame: 60, outFrame: 120 } });
  const rgb = (path: string) =>
    decodeRaw(
      ["-v", "error", "-i", path, "-vf", "format=rgb24", "-fps_mode", "passthrough"].concat([
        "-f",
        "rawvideo",
        "-",
      ]),
    );
  const size = 160 * 90 * 3;
  const [all, ranged] = await Promise.all([rgb(full), rgb(part)]);
  expect(ranged.length).toBe(size * 60);
  // Centre of the rect's box (x 16..64, y 9..18): yellow, not black.
  const at = (buf: Uint8Array, f: number) =>
    Array.from(buf.subarray(f * size + (13 * 160 + 40) * 3, f * size + (13 * 160 + 40) * 3 + 3));
  for (const f of [0, 30, 59]) {
    const [r, g, b] = at(ranged, f);
    expect(r!).toBeGreaterThan(200);
    expect(g!).toBeGreaterThan(160);
    expect(b!).toBeLessThan(60);
  }
  const diff = (f: number, n: number) =>
    ranged
      .subarray(f * size, (f + 1) * size)
      .reduce((a, v, i) => a + Math.abs(v - all[n * size + i]!), 0) / size;
  expect(diff(0, 60)).toBeLessThan(10);
  expect(diff(30, 90)).toBeLessThan(10);
  rmSync(full);
  rmSync(part);
}, 30_000);

// Single-pass loudnorm emits NaN on a 1 s silent mix (longer ones happen to survive).
test("a range draft over silent audio keeps a silent audio track", async () => {
  const silent = join(dir, "silent.mp4");
  await runFfmpeg(
    tools.ffmpeg,
    ["-f", "lavfi", "-i", "color=c=black:s=160x90:r=30:d=1"]
      .concat(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-shortest"])
      .concat(["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-y", silent]),
    { label: "fixture silent" },
  );
  const p = project([clipTrack(30)]);
  p.assets = p.assets.map((a) => (a.id === CLIP ? { ...a, path: silent } : a));
  const outPath = join(dir, "silent-range.mp4");
  lines.length = 0;
  await render(p, SEQ, {
    quality: "draft",
    toolsDir,
    log,
    outPath,
    range: { inFrame: 15, outFrame: 30 },
  });
  expect((await probeMedia(tools.ffprobe, outPath)).audio).toHaveLength(1);
  expect(lines).toContain("loudness: mix is silent; skipping loudnorm, silent track kept");
  rmSync(outPath);
}, 30_000);

describe("blend and alpha", () => {
  const GREY = id(4);
  const FX = id(5);
  // A grey still under one layer item, rendered at 160x90.
  async function over(
    fx: string,
    layer: Partial<Extract<Track["items"][number], { kind: "video" }>>,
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
    const out = join(fxDir, `out-${Bun.hash(fx + JSON.stringify(layer))}.mp4`);
    await render(p, SEQ, { quality: "draft", outPath: out, toolsDir, log });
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
    ...rect(40, 0, 30),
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
  const p = boxProject(tracks);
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
