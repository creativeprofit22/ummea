import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { projectSchema, type DecodeMode, type FfmpegBuild, type MediaInfo } from "@ummea/core";
import * as ffmpeg from "./ffmpeg";
import { FfmpegError, runFfmpeg } from "./ffmpeg";
import { render } from "./render";
import { decodeMode, resetCardDecoding, stopCardDecoding } from "./render-decode";
import { resolveTools, type Tools } from "./toolchain";

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};
const SEQ = id(10);
type Clip = { path: string; from?: number; keyframes?: object[] };
const FRAMES = 10;

// Ten frames of each clip, one after another; the last two are joined by a dissolve if asked.
function timeline(clips: Clip[], width: number, height: number, dissolve = false) {
  const items = clips.map(({ from = 0, keyframes }, n) => ({
    id: id(100 + n),
    kind: "video",
    range: { in: t(n * FRAMES), out: t((n + 1) * FRAMES) },
    source: { kind: "asset", assetId: id(200 + n) },
    sourceIn: t(from),
    transform,
    gainMilliDecibels: 0,
    ...(keyframes ? { keyframes } : {}),
  }));
  const [a, b] = items.slice(-2);
  const join = { id: id(50), fromItemId: a!.id, toItemId: b?.id, kind: "dissolve" };
  return projectSchema.parse({
    id: id(99),
    name: "P",
    assets: clips.map(({ path }, n) => ({ id: id(200 + n), name: "c", path, media: "video" })),
    sequences: [
      {
        id: SEQ,
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width,
        height,
        audioSampleRate: 48_000,
        tracks: [
          {
            id: id(20),
            kind: "video",
            items,
            ...(dissolve ? { transitions: [{ ...join, durationFrames: 6 }] } : {}),
          },
        ],
      },
    ],
    activeSequenceId: SEQ,
  });
}

let dir: string;
let tools: Tools;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "ummea-decode-"));
  tools = await resolveTools("8.1.2", toolsDir);
}, 300_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => resetCardDecoding());

const make = (name: string, size: string, args: string[], filter = "null") => {
  const path = join(dir, name);
  const graph = `testsrc2=s=${size}:r=30:d=1.4,${filter}`;
  return runFfmpeg(tools.ffmpeg, ["-f", "lavfi", "-i", graph, ...args, "-y", path], {
    label: name,
  }).then(() => path);
};
const X264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
const TAGGED = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"];

describe("a render whose card decoding fails", () => {
  const info: MediaInfo = {
    durationUs: 2_000_000,
    video: {
      width: 3840,
      height: 2160,
      rate: { numerator: 30, denominator: 1 },
      cardFormat: "yuv420p",
    },
    audio: [],
  };
  // Each try is what FFmpeg does on that render; past the end it works.
  // `small` is shown at full size, so it is decoded in software.
  async function failing(tries: ((options: ffmpeg.RunOptions) => void)[], small?: string) {
    const lines: string[] = [];
    const runs: { card: boolean; encoder: string }[] = [];
    const outPath = join(dir, "failing.mp4");
    const chosen = { build: "8.1.2" as const, tools, results: [] };
    const spies = [
      spyOn(ffmpeg, "probeMedia").mockImplementation(async (_exe, path) =>
        path === small ? { ...info, video: { ...info.video!, width: 1920, height: 1080 } } : info,
      ),
      spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({ ...chosen, encoder: "h264_nvenc" }),
      spyOn(ffmpeg, "demoteEncoder").mockResolvedValue({ ...chosen, encoder: "libx264" }),
      spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (_exe, args, options) => {
        if (options.label === "card decode check") return;
        expect(existsSync(outPath)).toBe(false);
        writeFileSync(outPath, "part");
        const encoder = args.find((a) => a === "h264_nvenc" || a === "libx264")!;
        runs.push({ card: args.includes("-hwaccel"), encoder });
        tries[runs.length - 1]?.(options);
      }),
    ];
    const clips = ["C:/m/one.mp4", "C:/m/two.mp4"].map((path) => ({ path }));
    const project = timeline(clips, 1920, 1080);
    const gpu = process.env.UMMEA_GPU;
    delete process.env.UMMEA_GPU;
    try {
      const result = await render(project, SEQ, {
        quality: "export",
        outPath,
        toolsDir,
        log: (line) => lines.push(line),
        decode: "card",
      });
      const next = await decodeMode(
        project.sequences[0]!,
        async () => tools,
        () => {},
      );
      const starting = (start: string) => lines.filter((l) => l.startsWith(start));
      const [off, on] = [starting("card decoding off"), starting("card decoding stays on")];
      return { runs, result, off, on, next };
    } finally {
      if (gpu !== undefined) process.env.UMMEA_GPU = gpu;
      for (const spy of spies) spy.mockRestore();
      rmSync(outPath, { force: true });
    }
  }
  const fail =
    (failure: "exit" | "stalled", stderr = "") =>
    () => {
      throw new FfmpegError("failed", `ffmpeg failed: ${failure}`, stderr, failure);
    };
  const BAD_SECOND =
    "[vist#1:0/h264 @ 0000028e] [dec:h264 @ 0000028e] Error submitting packet to decoder: Invalid data found when processing input\n";
  const card = { card: true, encoder: "h264_nvenc" };
  const software = { card: false, encoder: "h264_nvenc" };

  test("a bad exit is redone in software with the same encoder, naming the file and reason", async () => {
    const { runs, result, off } = await failing([fail("exit", BAD_SECOND)]);
    expect(runs).toEqual([card, software]);
    expect(result).toMatchObject({ encoder: "h264_nvenc", decode: "software" });
    expect(off).toEqual([
      `card decoding off until the next launch, rendered again in software: C:/m/two.mp4: ${BAD_SECOND.trim()}`,
    ]);
  });

  test("a stall is redone in software, naming every card-decoded file", async () => {
    const { runs, off } = await failing([fail("stalled")]);
    expect(runs).toEqual([card, software]);
    expect(off).toHaveLength(1);
    expect(off[0]).toEndWith("C:/m/one.mp4, C:/m/two.mp4: ffmpeg failed: stalled");
  });

  test("decoder errors in a render that exits 0 are not trusted", async () => {
    const { runs, result, off } = await failing([(o) => o.onStderr?.(BAD_SECOND)]);
    expect(runs).toEqual([card, software]);
    expect(result.encoder).toBe("h264_nvenc");
    expect(off).toHaveLength(1);
    expect(off[0]).toContain("C:/m/two.mp4: [vist#1:0/h264");
  });

  test("libx264 is used only when software decoding fails too", async () => {
    const { runs, result, off, on, next } = await failing([fail("exit"), fail("exit")]);
    expect(runs).toEqual([card, software, { card: false, encoder: "libx264" }]);
    expect(result.encoder).toBe("libx264");
    // Software failed the same way, so the encoder was at fault and not the card.
    expect(off).toEqual([]);
    expect(on).toHaveLength(1);
    expect(next).toBe("card");
  });

  const UNNUMBERED = "[h264 @ 0000013c2099b100] out of range intra chroma pred mode\n";
  const damaged = (o: ffmpeg.RunOptions) => o.onStderr?.(UNNUMBERED);

  test("errors that software decoding repeats leave the card on", async () => {
    const { runs, result, off, on, next } = await failing([damaged, damaged], "C:/m/two.mp4");
    expect(runs).toEqual([card, software]);
    expect(result).toMatchObject({ encoder: "h264_nvenc", decode: "software" });
    expect(off).toEqual([]);
    expect(on).toEqual([
      `card decoding stays on, software decoding failed too: footage is damaged: ${UNNUMBERED.trim()}`,
    ]);
    expect(next).toBe("card");
  });

  test("errors only on the card turn it off, with the file unknown if FFmpeg gives no number", async () => {
    const { runs, off, on, next } = await failing([damaged]);
    expect(runs).toEqual([card, software]);
    expect(off).toEqual([
      `card decoding off until the next launch, rendered again in software: file unknown, decoded on the card: C:/m/one.mp4, C:/m/two.mp4: ${UNNUMBERED.trim()}`,
    ]);
    expect(on).toEqual([]);
    expect(next).toBe("software");
  });

  test("a numbered input decoded in software never blames a card file", async () => {
    const { off } = await failing([(o) => o.onStderr?.(BAD_SECOND)], "C:/m/two.mp4");
    expect(off).toHaveLength(1);
    expect(off[0]).toContain("input 1, decoded in software: [vist#1:0/h264");
    expect(off[0]).not.toContain("C:/m/one.mp4");
  });

  test("an encoder failing in between does not clear a card that gave decoder errors", async () => {
    const { result, off, next } = await failing([fail("exit", BAD_SECOND), fail("exit")]);
    expect(result.encoder).toBe("libx264");
    expect(off).toHaveLength(1);
    expect(next).toBe("software");
  });

  test("a clean card render is kept", async () => {
    const { runs, result, off } = await failing([]);
    expect(runs).toEqual([card]);
    expect(result.decode).toBe("card");
    expect(off).toEqual([]);
  });
});

test("a real FFmpeg that finds no card still finishes the draft", async () => {
  const path = await make("lost.mp4", "640x360", [...X264, ...TAGGED]);
  const real = ffmpeg.runFfmpeg;
  // Card 99 doesn't exist, so FFmpeg fails as it does on a PC without one.
  const run = spyOn(ffmpeg, "runFfmpeg").mockImplementation((exe, args, options) => {
    const lost = args.flatMap((a) => (a === "-hwaccel" ? ["-hwaccel_device", "99", a] : [a]));
    return real(exe, lost, options);
  });
  const lines: string[] = [];
  const draw = async (decode: DecodeMode) => {
    const outPath = join(dir, `lost-${decode}.mp4`);
    const options = { quality: "draft" as const, outPath, toolsDir, decode };
    const log = (line: string) => void lines.push(line);
    const { decode: used } = await render(timeline([{ path }], 320, 180), SEQ, { ...options, log });
    return { used, bytes: readFileSync(outPath) };
  };
  try {
    const card = await draw("card");
    expect(card.used).toBe("software");
    expect(card.bytes.equals((await draw("software")).bytes)).toBe(true);
    const off = lines.filter((l) => l.startsWith("card decoding off"));
    expect(off).toHaveLength(1);
    expect(off[0]).toContain(`${path}: `);
  } finally {
    run.mockRestore();
  }
}, 30_000);

test("the card is checked once per FFmpeg, and only for footage with the card allowed", async () => {
  const before = process.env.UMMEA_GPU;
  const run = spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (exe) => {
    if (exe === "none") throw new FfmpegError("failed", "no card");
  });
  const sequence = timeline([{ path: "C:/m/one.mp4" }], 320, 180).sequences[0]!;
  const mode = (exe: string, of = sequence) =>
    decodeMode(
      of,
      async () => ({ ...tools, ffmpeg: exe }),
      () => {},
    );
  try {
    process.env.UMMEA_GPU = "off";
    expect(await mode("a")).toBe("software");
    delete process.env.UMMEA_GPU;
    expect(await mode("a", { ...sequence, tracks: [] })).toBe("software");
    expect(run).not.toHaveBeenCalled();
    expect(await Promise.all([mode("a"), mode("a")])).toEqual(["card", "card"]);
    expect(await mode("none")).toBe("software");
    expect(run).toHaveBeenCalledTimes(2);
    stopCardDecoding(new FfmpegError("failed", "lost"), [], () => {});
    expect(await mode("a")).toBe("software");
  } finally {
    run.mockRestore();
    if (before === undefined) delete process.env.UMMEA_GPU;
    else process.env.UMMEA_GPU = before;
  }
});

function hasNvidia(): boolean {
  try {
    return Bun.spawnSync(["nvidia-smi", "-L"]).exitCode === 0;
  } catch {
    return false;
  }
}

test.if(hasNvidia())(
  "a damaged clip decoded in software leaves the real card on",
  async () => {
    const intact = await make("intact.mp4", "1280x720", [...X264, ...TAGGED]);
    const path = await make("damaged.mp4", "640x360", [...X264, ...TAGGED]);
    const bytes = readFileSync(path);
    const from = bytes.indexOf("mdat") + 4_000;
    const to = bytes.indexOf("moov") - 1_000;
    for (let i = 0; i < 3_000; i++) bytes[from + ((i * 7_919) % (to - from))] = (i * 31) % 256;
    writeFileSync(path, bytes);
    const lines: string[] = [];
    const result = await render(timeline([{ path: intact }, { path }], 640, 360), SEQ, {
      quality: "draft",
      outPath: join(dir, "damaged-out.mp4"),
      toolsDir,
      decode: "card",
      log: (line) => lines.push(line),
    });
    expect(result.decode).toBe("software");
    expect(lines.filter((l) => l.startsWith("card decoding off"))).toEqual([]);
    expect(lines.filter((l) => l.startsWith("card decoding stays on"))).toHaveLength(1);
  },
  30_000,
);

const CASES = [
  "plain",
  "trimmed",
  "25 fps",
  "10-bit HEVC",
  "untagged HD",
  "rotated",
  "alpha WebM",
  "VP9",
  "keyed zoom",
  "dissolve out",
  "dissolve in",
] as const;
const BUILDS: FfmpegBuild[] = ["8.1.2", "7.1"];
// Lossless, so a clip that differs can't change the frames encoded after it; and quick.
const LOSSLESS = new Map([
  ["-preset", "ultrafast"],
  ["-crf", "0"],
]);
// Smallest PSNR of luma allowed per frame; the lowest measured is in render.md, GPU-4.
const SHRUNK_DB = 37;

// Both FFmpeg builds on this PC's own card; skipped where there is no NVIDIA card, as in CI.
describe.if(hasNvidia())("pictures decoded on the card", () => {
  const drawn = new Map<string, { frames: string[]; raw: Uint8Array; reads: number }>();

  async function draw(clips: Clip[], build: FfmpegBuild, decode: DecodeMode, w: number, h: number) {
    const at = await resolveTools(build, toolsDir);
    const outPath = join(dir, `${build}-${decode}-${w}.mp4`);
    const choice = { encoder: "libx264" as const, build, tools: at, results: [] };
    const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue(choice);
    const real = ffmpeg.runFfmpeg;
    const run = spyOn(ffmpeg, "runFfmpeg").mockImplementation((exe, args, options) =>
      real(
        exe,
        args.map((a, i) => LOSSLESS.get(args[i - 1]!) ?? a),
        options,
      ),
    );
    try {
      const options = { quality: "export" as const, outPath, toolsDir, log: () => {}, decode };
      const result = await render(timeline(clips, w, h, true), SEQ, options);
      expect(result.decode).toBe(decode);
      const args = run.mock.calls.find(([, , o]) => o.label === "render export")![1];
      const reads = args.filter((a) => a === "-hwaccel").length;
      const read = (format: string[]) =>
        Bun.spawnSync([tools.ffmpeg, "-v", "error", "-i", outPath, ...format, "-"]).stdout;
      const frames = read(["-f", "framemd5"]).toString().split(/\r?\n/);
      const md5s = frames.filter((l) => l && !l.startsWith("#")).map((l) => l.split(",").at(-1)!);
      const raw = w < 640 ? read(["-f", "rawvideo", "-pix_fmt", "gray"]) : new Uint8Array();
      drawn.set(`${build} ${decode} ${w}`, { frames: md5s, raw, reads });
    } finally {
      choose.mockRestore();
      run.mockRestore();
    }
  }

  beforeAll(async () => {
    const X265 = ["-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "log-level=error"];
    const VP9 = ["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8"];
    const [plain, slow, ten, hd, alpha, vp9] = await Promise.all([
      make("plain.mp4", "640x360", [...X264, ...TAGGED]),
      make("slow.mp4", "640x360", [...X264, ...TAGGED], "fps=25"),
      make("ten.mp4", "640x360", [...X265, "-pix_fmt", "yuv420p10le", ...TAGGED]),
      make("hd.mp4", "1280x720", X264),
      make(
        "alpha.webm",
        "640x360",
        [...VP9, "-pix_fmt", "yuva420p"],
        "format=rgba,colorchannelmixer=aa=0.5",
      ),
      make("vp9.webm", "640x360", [...VP9, "-pix_fmt", "yuv420p"]),
    ]);
    const rotated = join(dir, "rotated.mp4");
    await runFfmpeg(
      tools.ffmpeg,
      ["-display_rotation", "90", "-i", plain, "-c", "copy", "-y", rotated],
      { label: "rotated" },
    );
    const zoom = [0, 3, 7].map((frame, i) => ({
      property: "scaleXPermille",
      frame,
      value: i === 2 ? 1_200 : 1_000,
    }));
    const clips: Clip[] = [
      { path: plain },
      { path: plain, from: 17 },
      { path: slow, from: 5 },
      { path: ten, from: 3 },
      { path: hd },
      { path: rotated },
      { path: alpha },
      { path: vp9 },
      { path: plain, keyframes: zoom },
      { path: plain, from: 10 },
      { path: ten, from: 10 },
    ];
    for (const build of BUILDS) {
      await draw(clips, build, "software", 640, 360);
      await draw(clips, build, "card-all", 640, 360);
      await draw(clips, build, "software", 320, 180);
      await draw(clips, build, "card", 320, 180);
    }
  }, 120_000);

  const segment = (n: number) => [n * FRAMES, (n + 1) * FRAMES] as const;

  test.each(BUILDS)("FFmpeg %s reads every clip it can on the card, and no other", (build) => {
    // Eight clips qualify; the keyed one is read three times.
    expect(drawn.get(`${build} card-all 640`)!.reads).toBe(10);
    expect(drawn.get(`${build} card 320`)!.reads).toBe(10);
    expect(drawn.get(`${build} software 320`)!.reads).toBe(0);
  });

  for (const build of BUILDS)
    test.each(CASES.map((name, n) => [name, n] as const))(
      `FFmpeg ${build}: %s matches software at full size, and closely when shrunk`,
      (name, n) => {
        const full = (mode: DecodeMode) =>
          drawn.get(`${build} ${mode} 640`)!.frames.slice(...segment(n));
        expect(full("software")).toHaveLength(FRAMES);
        // The HD clip is shown at half size here, so it is shrunk too.
        if (name !== "untagged HD") expect(full("card-all")).toEqual(full("software"));
        const size = 320 * 180;
        const [from, to] = segment(n);
        const small = (mode: DecodeMode) =>
          drawn.get(`${build} ${mode} 320`)!.raw.subarray(from * size, to * size);
        const [a, b] = [small("software"), small("card")];
        expect(a.length).toBe(FRAMES * size);
        // Per frame, so one frame out of place can't hide in the average.
        for (let f = 0; f < FRAMES; f++) {
          let error = 0;
          for (let i = f * size; i < (f + 1) * size; i++) error += (a[i]! - b[i]!) ** 2 / size;
          const db = error === 0 ? Infinity : 10 * Math.log10(255 ** 2 / error);
          expect(db).toBeGreaterThan(SHRUNK_DB);
        }
      },
    );
});
