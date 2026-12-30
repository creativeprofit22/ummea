// Drafts encoded on the graphics card: when they are, the libx264 fallback, and real NVENC pictures.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  DEFAULT_BUILD,
  DEFAULT_STYLE_PRESET,
  type Encoder,
  type FfmpegBuild,
  NO_MOTION_BLUR,
  projectSchema,
} from "@ummea/core";
import { createDraftRenderer, draftName, recipeFor } from "./draft-render";
import * as ffmpeg from "./ffmpeg";
import { exportFrame } from "./frame-tools";
import type { Snapshot } from "./journal";
import { draftEncoder, render } from "./render";
import { resolveTools, type Tools } from "./toolchain";

const { FfmpegError, runFfmpeg } = ffmpeg;
const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
const work = mkdtempSync(join(tmpdir(), "ummea-draft-encoder-"));
const gpu = process.env.UMMEA_GPU;
let tools: Tools;
beforeAll(async () => {
  delete process.env.UMMEA_GPU;
  tools = await resolveTools(DEFAULT_BUILD, toolsDir);
});
afterAll(() => {
  if (gpu !== undefined) process.env.UMMEA_GPU = gpu;
  ffmpeg.resetEncoderChoice();
  rmSync(work, { recursive: true, force: true });
});

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const [W, H] = [640, 360];
const box = (
  xPermille: number,
  yPermille: number,
  widthPermille: number,
  heightPermille: number,
) => ({
  xPermille,
  yPermille,
  widthPermille,
  heightPermille,
});

// Full-colour blocks, small text and a thin line, sliding across the frame.
function scene(frames: number, fps = 30) {
  const at = (value: number) => ({ value, rateNumerator: fps, rateDenominator: 1 });
  const item = {
    id: id(30),
    kind: "graphics",
    range: { in: at(0), out: at(frames) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1_000,
      scaleYPermille: 1_000,
      rotationMilliDegrees: 0,
      opacityPermille: 1_000,
    },
    layers: [
      { kind: "rect", box: box(0, 0, 300, 400), color: "#e23b4e" },
      { kind: "rect", box: box(300, 0, 300, 400), color: "#12b5d6" },
      { kind: "rect", box: box(0, 600, 900, 3), color: "#ffffff" },
      {
        kind: "text",
        box: box(50, 700, 900, 100),
        text: "small words on a draft",
        color: "#ffffff",
        fontSizePermille: 40,
      },
    ],
    keyframes: [
      { property: "positionXPermille", frame: 0, value: 0 },
      { property: "positionXPermille", frame: frames - 1, value: 300 },
    ],
  };
  return projectSchema.parse({
    id: id(99),
    name: "P",
    assets: [],
    sequences: [
      {
        id: id(10),
        name: "S",
        rate: { numerator: fps, denominator: 1 },
        width: W,
        height: H,
        audioSampleRate: 48_000,
        tracks: [{ id: id(20), kind: "graphics", items: [item] }],
      },
    ],
    activeSequenceId: id(10),
  });
}

function drafts(projectId: string, frames: number, log: (line: string) => void = () => {}) {
  const project = scene(frames);
  const draft = createDraftRenderer({
    load: () => ({ project, revision: 1 }) as Snapshot,
    appDataDir: work,
    projectId,
    toolsDir,
    cacheDir: join(work, "cache"),
    log,
    style: DEFAULT_STYLE_PRESET,
  });
  return { project, draft };
}
const nameOf = (encoder: Encoder, build: FfmpegBuild) =>
  `${draftName(1, id(10), DEFAULT_STYLE_PRESET, recipeFor({ encoder, build }))}.mp4`;
const { signal } = new AbortController();

test("only a proven NVENC takes drafts, at a size it accepts, with the card allowed", async () => {
  const chosen = { build: "7.1" as const, tools, results: [] };
  const choose = spyOn(ffmpeg, "chooseEncoder");
  const options = { toolsDir, log: () => {} };
  const cpu = { encoder: "libx264" as const, build: DEFAULT_BUILD };
  const hd = { width: 960, height: 540 };
  try {
    choose.mockResolvedValue({ ...chosen, encoder: "h264_nvenc" });
    expect(await draftEncoder(hd, options)).toEqual({ encoder: "h264_nvenc", build: "7.1" });
    expect(await draftEncoder({ width: 160, height: 90 }, options)).toEqual(cpu);
    expect(await draftEncoder({ width: 5400, height: 540 }, options)).toEqual(cpu);
    process.env.UMMEA_GPU = "off";
    expect(await draftEncoder(hd, options)).toEqual(cpu);
    delete process.env.UMMEA_GPU;
    choose.mockResolvedValue({ ...chosen, encoder: "h264_mf" });
    expect(await draftEncoder(hd, options)).toEqual(cpu);
  } finally {
    delete process.env.UMMEA_GPU;
    choose.mockRestore();
  }
});

// NVENC is chosen and always fails; libx264 works unless `cpuFails`. `events` is what happened, in order.
function failingCard(cpuFails = false) {
  const chosen = { build: DEFAULT_BUILD, tools, results: [] };
  const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
    ...chosen,
    encoder: "h264_nvenc",
  });
  const events: string[] = [];
  const demote = spyOn(ffmpeg, "demoteEncoder").mockImplementation(async () => {
    events.push("demoted");
    const choice = { ...chosen, encoder: "libx264" as const };
    choose.mockResolvedValue(choice);
    return choice;
  });
  const real = runFfmpeg;
  const run = spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (exe, args, options) => {
    if (options.label !== "render draft") return real(exe, args, options);
    const encoder = args.find((a) => a === "h264_nvenc" || a === "libx264")!;
    events.push(encoder);
    if (encoder === "h264_nvenc")
      throw new FfmpegError("failed", "OpenEncodeSessionEx failed", "", "exit");
    if (cpuFails) throw new FfmpegError("failed", "No space left on device", "", "exit");
    await real(exe, args, options);
    events.push("finished");
  });
  const restore = () => {
    for (const spy of [choose, demote, run]) spy.mockRestore();
  };
  return { events, demote, restore };
}

test("a failed card encode finishes on libx264, under its name, and is reused", async () => {
  const { events, demote, restore } = failingCard();
  try {
    const { draft } = drafts("fell-back", 10);
    const first = await draft(undefined, signal);
    expect(events).toEqual(["h264_nvenc", "libx264", "finished", "demoted"]);
    expect(demote).toHaveBeenCalledWith("h264_nvenc render failed: OpenEncodeSessionEx failed");
    expect(basename(first.path)).toBe(nameOf("libx264", DEFAULT_BUILD));
    expect(await draft(undefined, signal)).toMatchObject({ path: first.path, ms: null });
    const [frame] = await draft.forFrames(undefined, signal, [4]);
    expect(frame!.path).toBe(first.path);
    expect(events).toHaveLength(4);
  } finally {
    restore();
  }
}, 30_000);

test("a draft that fails on libx264 too keeps the card's encoder", async () => {
  const { events, demote, restore } = failingCard(true);
  try {
    const { draft } = drafts("both-fail", 10);
    await expect(draft(undefined, signal)).rejects.toThrow("No space left on device");
    expect(events).toEqual(["h264_nvenc", "libx264"]);
    expect(demote).not.toHaveBeenCalled();
    const next = await ffmpeg.chooseEncoder({ settings: { encoder: "auto" }, toolsDir, log() {} });
    expect(next.encoder).toBe("h264_nvenc");
  } finally {
    restore();
  }
}, 30_000);

function hasNvidia(): boolean {
  try {
    return Bun.spawnSync(["nvidia-smi", "-L"]).exitCode === 0;
  } catch {
    return false;
  }
}

// On this PC's own card; skipped where there is none, as in CI.
describe.if(hasNvidia())("drafts from the real card", () => {
  const FRAMES = 60;
  const lines: string[] = [];
  const { project, draft } = drafts("real", FRAMES, (line) => lines.push(line));
  const pixels = (path: string) =>
    Bun.spawnSync(
      [tools.ffmpeg, "-v", "error", "-i", path].concat([
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
      ]),
    ).stdout;
  const size = W * H * 3;
  function psnr(a: Uint8Array, b: Uint8Array) {
    expect(a.length).toBe(b.length);
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += (a[i]! - b[i]!) ** 2;
    return sum ? 10 * Math.log10((255 ** 2 * a.length) / sum) : Infinity;
  }
  const lowest = (a: Uint8Array, b: Uint8Array) =>
    Math.min(
      ...Array.from({ length: a.length / size }, (_, f) =>
        psnr(a.subarray(f * size, (f + 1) * size), b.subarray(f * size, (f + 1) * size)),
      ),
    );
  let build: FfmpegBuild;
  let full: Uint8Array;
  beforeAll(async () => {
    ffmpeg.resetEncoderChoice();
    const made = await draft(undefined, signal);
    const choice = await ffmpeg.chooseEncoder({
      settings: { encoder: "auto" },
      toolsDir,
      log() {},
    });
    build = choice.build;
    expect(basename(made.path)).toBe(nameOf("h264_nvenc", build));
    full = pixels(made.path);
    expect(full.length).toBe(size * FRAMES);
  }, 60_000);

  test("a range draft matches the same frames of the full draft", async () => {
    const range = { inFrame: 20, outFrame: 50 };
    const part = pixels((await draft(undefined, signal, { range })).path);
    const db = lowest(part, full.subarray(20 * size, 50 * size));
    console.log(`range against full: ${db.toFixed(1)} dB`);
    expect(db).toBeGreaterThan(44);
  }, 30_000);

  test("a two-frame range can be read back", async () => {
    const range = { inFrame: 30, outFrame: 32 };
    const part = pixels((await draft(undefined, signal, { range })).path);
    expect(part.length).toBe(size * 2);
  }, 30_000);

  test("colours and graphics match an export's, and libx264's", async () => {
    const outPath = join(work, "export.mp4");
    const options = { toolsDir, log: () => {}, style: DEFAULT_STYLE_PRESET };
    const blur = { motionBlur: NO_MOTION_BLUR };
    await render(project, id(10), { ...options, ...blur, quality: "export", outPath });
    const db = lowest(full, pixels(outPath));
    process.env.UMMEA_GPU = "off";
    try {
      await render(project, id(10), { ...options, quality: "draft", outPath });
    } finally {
      delete process.env.UMMEA_GPU;
    }
    const old = lowest(full, pixels(outPath));
    console.log(`draft against export: ${db.toFixed(1)} dB, against libx264: ${old.toFixed(1)} dB`);
    expect(db).toBeGreaterThan(42);
    expect(old).toBeGreaterThan(42);
  }, 60_000);

  for (const fps of [25, 30])
    test(`every frame of a short range is read back at ${fps} fps`, async () => {
      const short = scene(10, fps);
      const outPath = join(work, `short-${fps}.mp4`);
      const options = { toolsDir, log: () => {}, style: DEFAULT_STYLE_PRESET, outPath };
      const wrong: string[] = [];
      for (const quality of ["draft", "export"] as const)
        for (const length of [2, 3, 4, 5, 7]) {
          // Drafts end with the sequence, where an fps filter would lose a frame; exports stop short.
          const inFrame = quality === "draft" ? 10 - length : 0;
          const range = { inFrame, outFrame: inFrame + length };
          const made = await render(short, id(10), { ...options, quality, range });
          expect(made.encoder).toBe("h264_nvenc");
          const count = pixels(outPath).length / made.width / made.height / 3;
          if (count !== length) wrong.push(`${quality} ${inFrame}+${length}: ${count}`);
        }
      expect(wrong).toEqual([]);
    }, 30_000);

  test("the last frame of a 25 fps sequence can be shown full size", async () => {
    const ctx = { toolsDir, cacheDir: join(work, "cache"), log: () => {} };
    const image = await exportFrame(ctx, scene(10, 25), 9, { signal });
    expect(image.data.length).toBeGreaterThan(0);
  }, 30_000);

  // Last: it turns the card's encoder off.
  test("a real choice that then fails is demoted with one log line", async () => {
    const real = runFfmpeg;
    const run = spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (exe, args, options) => {
      if (args.includes("h264_nvenc")) throw new FfmpegError("failed", "no session", "", "exit");
      return real(exe, args, options);
    });
    try {
      lines.length = 0;
      const made = await draft(undefined, signal, { range: { inFrame: 0, outFrame: 10 } });
      expect(basename(made.path)).toBe(
        nameOf("libx264", DEFAULT_BUILD).replace(".mp4", "-f0-10.mp4"),
      );
      expect(lines.filter((l) => l.startsWith("encoder demoted to libx264"))).toHaveLength(1);
    } finally {
      run.mockRestore();
    }
  }, 30_000);
});
