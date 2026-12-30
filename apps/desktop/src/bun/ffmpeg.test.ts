import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, type Progress } from "@ummea/core";
import {
  FfmpegError,
  chooseEncoder,
  demoteEncoder,
  encoderSettings,
  failureReason,
  ffmpegArgs,
  FILTER_SCRIPT_CHARS,
  loadSettings,
  probeMedia,
  resetEncoderChoice,
  runFfmpeg,
  shortenInputs,
  withThreadCap,
} from "./ffmpeg";
import * as ffmpeg from "./ffmpeg";
import { referenceArgs } from "./reference";
import { resolveTools, type Tools } from "./toolchain";

// Repo tools folder: the pinned build is fetched once on a clean Windows checkout.
const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
let tools: Tools;
let dir: string;
let fixture: string;
const lines: string[] = [];
const log = (line: string) => lines.push(line);
const encoderOptions = () => ({ settings: { encoder: "libx264" as const }, toolsDir, log });
// The 2 s encoder probe is a shared fixture, run alongside the media fixture.
let firstChoice: ReturnType<typeof chooseEncoder>;

beforeAll(async () => {
  tools = await resolveTools(DEFAULT_BUILD, toolsDir);
  dir = mkdtempSync(join(tmpdir(), "ummea-ffmpeg-"));
  fixture = join(dir, "-y fixture.mp4");
  resetEncoderChoice();
  firstChoice = chooseEncoder(encoderOptions());
  const made = runFfmpeg(
    tools.ffmpeg,
    [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=160x90:r=30000/1001",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-t",
      "1",
      "-ac",
      "2",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      fixture,
    ],
    { label: "fixture", log },
  );
  await Promise.all([made, firstChoice]);
}, 300_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("ffprobe media probe", () => {
  test("returns duration, rate, size and audio streams", async () => {
    const info = await probeMedia(tools.ffprobe, fixture, { log });
    expect(info.durationUs).toBeGreaterThan(900_000);
    expect(info.durationUs).toBeLessThan(1_200_000);
    expect(info.video).toEqual({
      width: 160,
      height: 90,
      rate: { numerator: 30000, denominator: 1001 },
    });
    expect(info.audio).toEqual([{ index: 0 }]);
    expect(lines.some((l) => /^ffprobe probe done in \d+ ms$/.test(l))).toBe(true);
  });

  test("relative paths never reach ffprobe", async () => {
    expect(probeMedia(tools.ffprobe, "-y")).rejects.toThrow("must be absolute");
  });
});

describe("runFfmpeg", () => {
  test("streams progress and logs one timed line", async () => {
    const events: Progress[] = [];
    await runFfmpeg(tools.ffmpeg, ["-i", fixture, "-f", "null", "-"], {
      label: "decode",
      log,
      onProgress: (p) => events.push(p),
    });
    expect(events.length).toBeGreaterThan(0);
    expect(events.at(-1)?.done).toBe(true);
    expect(events.at(-1)?.frame).toBeGreaterThanOrEqual(29);
    expect(lines.some((l) => /^ffmpeg decode done in \d+ ms$/.test(l))).toBe(true);
  });

  test("abort kills the run and rejects with cancelled", async () => {
    const controller = new AbortController();
    const started = performance.now();
    const run = runFfmpeg(
      tools.ffmpeg,
      [
        "-re",
        "-stats_period",
        "0.05",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=160x90:r=30",
        "-t",
        "60",
        "-f",
        "null",
        "-",
      ],
      { label: "long", log, signal: controller.signal, onProgress: () => controller.abort() },
    );
    const error = await run.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FfmpegError);
    expect((error as FfmpegError).code).toBe("cancelled");
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(lines.some((l) => /^ffmpeg long cancelled after \d+ ms$/.test(l))).toBe(true);
  });

  test("abort inside onSpawn still kills the run", async () => {
    const controller = new AbortController();
    const started = performance.now();
    const error = await runFfmpeg(
      tools.ffmpeg,
      ["-re", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30", "-t", "60", "-f", "null", "-"],
      { label: "spawn-abort", log, signal: controller.signal, onSpawn: () => controller.abort() },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FfmpegError);
    expect((error as FfmpegError).code).toBe("cancelled");
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test("a failing run rejects with FFmpeg's reason", async () => {
    const error = await runFfmpeg(
      tools.ffmpeg,
      [
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=160x90:r=30",
        "-t",
        "1",
        "-c:v",
        "bogus_enc",
        "-f",
        "null",
        "-",
      ],
      { label: "bogus", log },
    ).catch((e: unknown) => e);
    expect((error as FfmpegError).code).toBe("failed");
    expect((error as Error).message).toContain("bogus_enc");
    expect(lines.some((l) => /^ffmpeg bogus failed in \d+ ms exit \d+: /.test(l))).toBe(true);
  });

  test("with info logging the reason is the error line, not the first info line", async () => {
    const error = await runFfmpeg(
      tools.ffmpeg,
      [
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=160x90:r=30",
        "-t",
        "1",
        "-c:v",
        "bogus_enc",
        "-f",
        "null",
        "-",
      ],
      { label: "bogus info", log, logLevel: "info" },
    ).catch((e: unknown) => e);
    expect((error as Error).message).toContain("bogus_enc");
    expect((error as Error).message).not.toContain("Input #0");
  });

  test("failureReason picks the first error line, else the last line", () => {
    const stderr = [
      "[aist#0:0/pcm_s16le @ 0000023c6dc94bc0] Guessed Channel Layout: mono",
      "Input #0, matroska,webm, from 'tail.mkv':",
      "[in#0 @ 000001] Error opening input: No such file or directory",
      "Error opening input file tail.mkv.",
      "",
    ].join("\r\n");
    expect(failureReason(stderr)).toBe(
      "[in#0 @ 000001] Error opening input: No such file or directory",
    );
    expect(failureReason("first\nlast line\n")).toBe("last line");
    expect(failureReason("  \n")).toBe("no error output");
  });

  test("an input that throws fails the run even when FFmpeg exits 0", async () => {
    const broke = new Error("frame draw broke");
    async function* frames() {
      yield new Uint8Array(16 * 16 * 4);
      throw broke;
    }
    const error = await runFfmpeg(
      tools.ffmpeg,
      ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", "16x16", "-i", "pipe:0", "-f", "null", "-"],
      { label: "piped", log, input: frames() },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FfmpegError);
    expect((error as FfmpegError).code).toBe("failed");
    expect((error as Error).message).toBe("ffmpeg piped input failed: frame draw broke");
    expect((error as Error).cause).toBe(broke);
    expect(
      lines.some((l) => /^ffmpeg piped failed in \d+ ms: input failed: frame draw broke$/.test(l)),
    ).toBe(true);
  });

  test("a cancelled run doesn't carry the input's error as its cause", async () => {
    const controller = new AbortController();
    async function* frames() {
      yield new Uint8Array(16 * 16 * 4);
      controller.abort();
      throw new Error("frame draw broke");
    }
    const error = await runFfmpeg(
      tools.ffmpeg,
      ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", "16x16", "-i", "pipe:0", "-f", "null", "-"],
      { label: "piped", log, input: frames(), signal: controller.signal },
    ).catch((e: unknown) => e);
    expect((error as FfmpegError).code).toBe("cancelled");
    expect((error as Error).cause).toBeUndefined();
  });
});

describe("encoder probe and choice", () => {
  // The choice's result row is probeEncoder's own answer for libx264.
  test("libx264 probes ok, is chosen, cached for the launch, and demotion keeps libx264", async () => {
    const first = firstChoice;
    expect(chooseEncoder(encoderOptions())).toBe(first);
    const choice = await first;
    expect(choice.encoder).toBe("libx264");
    expect(choice.results).toEqual([
      { encoder: "libx264", build: "8.1.2", ok: true, detail: "ok" },
    ]);
    expect(lines.some((l) => l.startsWith("encoder libx264@8.1.2 chosen in "))).toBe(true);
    expect((await demoteEncoder("test")).encoder).toBe("libx264");
    resetEncoderChoice();
  });

  test("a failed choice is not cached: the next call retries", async () => {
    resetEncoderChoice();
    const saved = process.env.UMMEA_FFMPEG_DIR;
    process.env.UMMEA_FFMPEG_DIR = mkdtempSync(join(tmpdir(), "ummea-noffmpeg-"));
    const settings = { encoder: "libx264" as const };
    try {
      // Fresh toolsDir so the shared tool cache can't answer for the empty folder.
      const offline = { settings, toolsDir: join(dir, "offline-tools"), log };
      await expect(chooseEncoder(offline)).rejects.toThrow("UMMEA_FFMPEG_DIR has no");
      // Exports retry with the user's setting, not the defaults.
      expect(encoderSettings()).toEqual(settings);
    } finally {
      if (saved === undefined) delete process.env.UMMEA_FFMPEG_DIR;
      else process.env.UMMEA_FFMPEG_DIR = saved;
    }
    // The real libx264 probe is covered above; here only that the retry probes again.
    const probe = spyOn(ffmpeg, "probeEncoder").mockResolvedValue({ ok: true, detail: "ok" });
    try {
      expect((await chooseEncoder({ settings, toolsDir, log })).encoder).toBe("libx264");
      expect(probe).toHaveBeenCalledTimes(1);
    } finally {
      probe.mockRestore();
    }
    resetEncoderChoice();
  });

  test("settings file: default auto, bad values fall back loudly", () => {
    expect(loadSettings(join(dir, "missing.json"))).toEqual({ encoder: "auto" });
    const path = join(dir, "settings.json");
    writeFileSync(path, JSON.stringify({ encoder: "h264_mf" }));
    expect(loadSettings(path)).toEqual({ encoder: "h264_mf" });
    writeFileSync(path, JSON.stringify({ encoder: "nope" }));
    const seen: string[] = [];
    expect(loadSettings(path, (l) => seen.push(l))).toEqual({ encoder: "auto" });
    expect(seen[0]).toContain("invalid, using defaults");
  });
});

describe("thread cap", () => {
  const front = ["-filter_threads", "2", "-filter_complex_threads", "2"];

  test("one input, one output", () => {
    expect(withThreadCap(["-y", "-i", "in.mp4", "-c:v", "libx264", "out.mp4"], 2)).toEqual([
      ...front,
      "-threads",
      "2",
      "-y",
      "-i",
      "in.mp4",
      "-threads",
      "2",
      "-c:v",
      "libx264",
      "out.mp4",
    ]);
  });

  test("several inputs get a cap before their own options", () => {
    const args = ["-vn", "-ss", "1", "-t", "2", "-i", "a.wav", "-vn", "-ss", "-1", "-i", "b.wav"];
    expect(withThreadCap([...args, "-f", "wav", "-"], 3)).toEqual([
      "-filter_threads",
      "3",
      "-filter_complex_threads",
      "3",
      "-threads",
      "3",
      "-vn",
      "-ss",
      "1",
      "-t",
      "2",
      "-i",
      "a.wav",
      "-threads",
      "3",
      "-vn",
      "-ss",
      "-1",
      "-i",
      "b.wav",
      "-threads",
      "3",
      "-f",
      "wav",
      "-",
    ]);
  });

  test("every output gets a cap", () => {
    const capped = withThreadCap(referenceArgs("/in.mp4", 10, "frames.rgb"), 2);
    const filter = capped[capped.indexOf("-filter_complex") + 1]!;
    expect(capped).toEqual([
      ...front,
      "-threads",
      "2",
      "-i",
      "/in.mp4",
      "-threads",
      "2",
      "-filter_complex",
      filter,
      "-map",
      "[c]",
      "-f",
      "null",
      "-",
      "-threads",
      "2",
      "-map",
      "[g]",
      "-fps_mode",
      "passthrough",
      "-f",
      "rawvideo",
      "-y",
      "frames.rgb.grey",
      "-threads",
      "2",
      "-map",
      "[d]",
      "-f",
      "rawvideo",
      "-y",
      "frames.rgb",
    ]);
  });

  test("an explicit later -threads still wins", () => {
    const args = ["-filter_complex_threads", "4", "-i", "in.mp4", "-threads", "6", "out.mp4"];
    expect(withThreadCap(args, 2)).toEqual([
      ...front,
      "-threads",
      "2",
      "-filter_complex_threads",
      "4",
      "-i",
      "in.mp4",
      "-threads",
      "2",
      "-threads",
      "6",
      "out.mp4",
    ]);
  });

  test("args are unchanged unless UMMEA_FFMPEG_THREADS is a positive integer", () => {
    const args = ["-i", "in.mp4", "-f", "null", "-"];
    const plain = ["-hide_banner", "-nostats", "-v", "error", "-progress", "pipe:1", ...args];
    for (const value of [undefined, "", "0", "-2", "2.5", "two", "02"]) {
      expect(ffmpegArgs(args, "error", { UMMEA_FFMPEG_THREADS: value })).toEqual(plain);
    }
    expect(ffmpegArgs(args, "error", { UMMEA_FFMPEG_THREADS: "2" })).toEqual(
      withThreadCap(plain, 2),
    );
  });
});

test("a long filter graph goes through a script file that is removed after the run", async () => {
  const spawn = spyOn(Bun, "spawn");
  const input = ["-f", "lavfi", "-i", "color=s=16x16:d=0.1"];
  const output = ["-map", "[v]", "-f", "null", "-"];
  const go = (graph: string) =>
    runFfmpeg(tools.ffmpeg, [...input, "-filter_complex", graph, ...output], { label: "script" });
  const argv = () => spawn.mock.calls.at(-1)![0] as unknown as string[];
  const scriptPath = () => argv()[argv().indexOf("-filter_complex_script") + 1]!;
  const pad = " ".repeat(FILTER_SCRIPT_CHARS);
  try {
    await go("[0:v]null[v]");
    expect(argv()).toContain("-filter_complex");
    expect(argv()).not.toContain("-filter_complex_script");

    await go(`[0:v]null${pad}[v]`);
    expect(argv()).not.toContain("-filter_complex");
    expect(existsSync(scriptPath())).toBe(false);

    await expect(go(`[0:v]bogus_filter${pad}[v]`)).rejects.toThrow(/bogus_filter/);
    expect(existsSync(scriptPath())).toBe(false);

    // Two graphs share the command line, so their total length decides.
    const half = " ".repeat(FILTER_SCRIPT_CHARS / 2);
    const second = ["-filter_complex", `anullsrc=d=0.1${half}[a]`, "-map", "[a]"];
    await runFfmpeg(
      tools.ffmpeg,
      [...input, "-filter_complex", `[0:v]null${half}[v]`, ...second, ...output],
      { label: "scripts" },
    );
    expect(argv()).not.toContain("-filter_complex");
    expect(argv().filter((arg) => arg === "-filter_complex_script")).toHaveLength(2);
  } finally {
    spawn.mockRestore();
  }
});

test("input paths shorten to their common folder; outputs stay put", () => {
  const argv = (a: string, b: string) => [
    "-i",
    a,
    "-i",
    b,
    "-f",
    "lavfi",
    "-i",
    "anullsrc",
    "-y",
    "C:\\out\\o.mp4",
  ];
  const short = shortenInputs(argv("C:\\media\\a\\1.mp4", "c:/Media/b/2.mp4"));
  expect(short.cwd).toBe("C:\\media\\");
  expect(short.args).toEqual(argv("a\\1.mp4", "b\\2.mp4"));
  expect(shortenInputs(argv("C:\\a.mp4", "D:\\b.mp4")).cwd).toBeUndefined();
});

test.if(process.platform === "win32")("inputs past the command line limit still run", async () => {
  const root = mkdtempSync(join(tmpdir(), "ummea-argv-"));
  try {
    // A long folder name, so few inputs reach the limit.
    const folder = join(root, "f".repeat(180));
    mkdirSync(folder);
    const image = join(folder, "i.ppm");
    writeFileSync(image, `P6 2 2 255 ${"a".repeat(12)}`);
    const inputs = Array.from({ length: 140 }, () => ["-i", image]).flat();
    const out = join(root, "o.ppm");
    await runFfmpeg(tools.ffmpeg, [...inputs, "-frames:v", "1", "-y", out], { label: "long argv" });
    expect(existsSync(out)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["onSpawn", "onProgress", "onStderr"] as const)(
  "a throwing %s fails the run and leaves no FFmpeg behind",
  async (name) => {
    let pid = 0;
    const boom = () => {
      throw new Error("callback broke");
    };
    const options = {
      label: name,
      logLevel: "info" as const,
      onSpawn: (spawned: number) => {
        pid = spawned;
        if (name === "onSpawn") boom();
      },
      ...(name === "onSpawn" ? {} : { [name]: boom }),
    };
    const args = ["-re", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30", "-t", "60"];
    const error = await runFfmpeg(tools.ffmpeg, [...args, "-f", "null", "-"], options).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(FfmpegError);
    expect((error as Error).message).toBe(`ffmpeg ${name} callback failed: callback broke`);
    expect(() => process.kill(pid, 0)).toThrow();
  },
);

test.if(process.platform === "win32")(
  "a short graph moves to a script when the inputs have filled the command line",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "ummea-full-"));
    try {
      // Sibling folders, so shortening to the common folder still leaves long paths.
      const images = ["a", "b"].map((letter) => {
        const folder = join(root, letter.repeat(100));
        mkdirSync(folder);
        writeFileSync(join(folder, "i.ppm"), `P6 2 2 255 ${"a".repeat(12)}`);
        return join(folder, "i.ppm");
      });
      const inputs = Array.from({ length: 230 }, (_, i) => ["-i", images[i % 2]!]).flat();
      const graph = `[0:v]null${" ".repeat(FILTER_SCRIPT_CHARS - 1_000)}[v]`;
      const out = join(root, "o.ppm");
      const args = [...inputs, "-filter_complex", graph, "-map", "[v]", "-frames:v", "1"];
      await runFfmpeg(tools.ffmpeg, [...args, "-y", out], { label: "full argv" });
      expect(existsSync(out)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
