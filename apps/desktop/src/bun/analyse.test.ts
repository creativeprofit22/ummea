import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { DEFAULT_BUILD, encoderArgs } from "@ummea/core";
import {
  analyseAudio,
  analyseVideo,
  contactSheet,
  grabFrame,
  keepLine,
  parseLoudness,
  parseSceneCuts,
  parseShowinfoTimes,
  parseSilences,
  pickStills,
  sceneStills,
  shotCuts,
  type Runner,
} from "./analyse";
import { probeMedia, runFfmpeg } from "./ffmpeg";
import { diffStrips } from "./reference-diff";
import type { Element } from "./reference-elements";
import { resolveTools, type Tools } from "./toolchain";

// Recorded from the pinned 8.1.2 build: 2 s tone, 1 s silence, 2 s tone; 3 x 1 s distinct scenes.
const fixtures = join(import.meta.dir, "fixtures/ffmpeg");
const read = (name: string) => Bun.file(join(fixtures, name)).text();

// Replays recorded stderr in uneven chunks, split mid-line, like a live process.
const replay =
  (text: string, calls: string[][]): Runner =>
  async (_exe, args, options) => {
    calls.push(args);
    for (let i = 0; i < text.length; i += 97) options.onStderr?.(text.slice(i, i + 97));
  };

describe("parsers on recorded stderr", () => {
  test("silencedetect spans", async () => {
    expect(parseSilences(await read("audio-pass.txt"))).toEqual([{ startS: 2, endS: 3 }]);
  });

  test("silence running to end of stream is closed by FFmpeg, not dropped", async () => {
    // Recorded from the pinned 8.1.2 build: 1 s tone then 1 s silence, no trailing tone.
    expect(parseSilences(await read("audio-tail-silence.txt"))).toEqual([{ startS: 1, endS: 2 }]);
  });

  test("tail-silence loudness: summary read, short-term all silent", async () => {
    const loud = parseLoudness(await read("audio-tail-silence.txt"));
    expect(loud.integratedLufs).toBe(-22.5);
    expect(loud.truePeakDbfs).toBe(-18.1);
    // 2 s of audio never fills the 3 s short-term window.
    expect(loud.shortTerm.map((s) => s.lufs)).toEqual([null, null]);
  });

  test("all-silent audio reads as null loudness and null peak", async () => {
    // Recorded from the pinned 8.1.2 build: 2 s anullsrc; summary I -70.0 LUFS, Peak -inf dBFS.
    const text = await read("audio-silent.txt");
    expect(parseSilences(text)).toEqual([{ startS: 0, endS: 2 }]);
    const loud = parseLoudness(text);
    expect(loud.integratedLufs).toBeNull();
    expect(loud.truePeakDbfs).toBeNull();
    expect(loud.shortTerm).toEqual([
      { t: 1, lufs: null },
      { t: 2, lufs: null },
    ]);
  });

  test("a silence left open throws instead of vanishing", () => {
    expect(() => parseSilences("[x] silence_start: 4.5")).toThrow("silence open at 4.5 s");
  });

  test("ebur128 summary and 1 s short-term series", async () => {
    expect(parseLoudness(await read("audio-pass.txt"))).toEqual({
      integratedLufs: -21.9,
      lraLu: 0.4,
      truePeakDbfs: -18.1,
      shortTerm: [
        { t: 1, lufs: null },
        { t: 2, lufs: null },
        { t: 3, lufs: -23.5 },
        { t: 4, lufs: -23.3 },
        { t: 5, lufs: -23.1 },
      ],
    });
  });

  test("ebur128 without a summary throws instead of reading as silent", async () => {
    const noSummary = (await read("audio-pass.txt")).split(/\r?\n/);
    const at = noSummary.findIndex((l) => l.includes("Summary:"));
    expect(() => parseLoudness(noSummary.slice(0, at).join("\n"))).toThrow(
      "ebur128 summary missing",
    );
  });

  test("keepLine drops frame lines between whole seconds only", async () => {
    const all = (await read("audio-pass.txt")).split(/\r?\n/);
    const kept = all.filter(keepLine);
    expect(all.length - kept.length).toBe(45);
    expect(parseLoudness(kept.join("\n"))).toEqual(parseLoudness(all.join("\n")));
  });

  test("scdet cuts split hard and soft", async () => {
    expect(parseSceneCuts(await read("video-pass.txt"))).toEqual([
      { t: 1, score: 21.544, kind: "hard" },
      { t: 2, score: 20.578, kind: "hard" },
    ]);
    expect(
      parseSceneCuts("[Parsed_scdet_1 @ 0] lavfi.scd.score: 7.2, lavfi.scd.time: 4.4"),
    ).toEqual([{ t: 4.4, score: 7.2, kind: "soft" }]);
  });

  test("showinfo times and still picking", async () => {
    const times = parseShowinfoTimes(await read("stills-pass.txt"));
    expect(times).toEqual([0, 0.52, 1, 1.52, 2, 2.52]);
    expect(pickStills(times, 12, 0.75)).toEqual([0, 2, 4]);
    expect(pickStills(times, 2, 0.25)).toEqual([0, 3]);
  });
});

describe("passes with a recorded runner", () => {
  test("audio pass builds the filter and parses streamed stderr", async () => {
    const calls: string[][] = [];
    const out = await analyseAudio("ffmpeg", "C:/media/a.wav", {
      run: replay(await read("audio-pass.txt"), calls),
    });
    expect(calls[0]).toContain("silencedetect=noise=-35dB:d=0.4,ebur128=peak=true:framelog=info");
    expect(out.silences).toEqual([{ startS: 2, endS: 3 }]);
    expect(out.loudness.integratedLufs).toBe(-21.9);
    expect(out.loudness.shortTerm).toHaveLength(5);
  });

  test("scene stills throw when showinfo times and files disagree", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "ummea-stills-"));
    try {
      const stderr = await read("stills-pass.txt");
      const calls: string[][] = [];
      const run: Runner = async (exe, args, options) => {
        for (let i = 1; i <= 7; i++) await Bun.write(join(outDir, `still-00${i}.jpg`), "x");
        await replay(stderr, calls)(exe, args, options);
      };
      await expect(
        sceneStills("ffmpeg", "C:/media/v.mp4", outDir, { run, durationS: 3 }),
      ).rejects.toThrow("scene stills: 7 files but 6 showinfo times");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test("scene stills whose numbers outgrow the pattern's width stay in frame order", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "ummea-stills-"));
    try {
      // The last two numbers are wider than the pattern, as FFmpeg writes them; by name they'd sort first.
      const frames = Array.from({ length: 16 }, (_, i) => 999_986 + i);
      const run: Runner = async (_exe, args, options) => {
        const pattern = args.at(-1)!;
        const width = Number(pattern.match(/%0(\d+)d/)![1]);
        expect(String(frames.at(-1)).length).toBeGreaterThan(width);
        const lines = frames.map((f, i) => {
          writeFileSync(pattern.replace(/%0\d+d/, String(f).padStart(width, "0")), "x");
          return `[Parsed_showinfo_1 @ 0] n:${i} pts:${f} pts_time:${(f - 1) / 2} fmt:yuv420p`;
        });
        options.onStderr?.(lines.join("\n") + "\n");
      };
      const stills = await sceneStills("ffmpeg", "C:/media/v.mp4", outDir, { run, durationS: 8 });
      expect(stills).toHaveLength(12);
      for (const s of stills) {
        const frame = Number(s.path.match(/still-(\d+)\.jpg$/)![1]);
        expect(s.t).toBe((frame - 1) / 2);
      }
      expect(stills.map((s) => s.t)).toEqual(stills.map((s) => s.t).sort((a, b) => a - b));
      expect(stills.at(-1)!.path).toEndWith("still-1000000.jpg");
      expect(readdirSync(outDir).sort()).toEqual(stills.map((s) => basename(s.path)).sort());
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test("video pass scales to 320 px before scdet", async () => {
    const calls: string[][] = [];
    const out = await analyseVideo("ffmpeg", "C:/media/v.mp4", {
      run: replay(await read("video-pass.txt"), calls),
    });
    expect(calls[0]).toContain("scale=320:-2,scdet=threshold=6");
    expect(out.sceneCuts.map((c) => c.t)).toEqual([1, 2]);
  });

  test("shot cuts keep hard and gradual boundaries, not soft ones", () => {
    const cuts = [
      { t: 2, score: 40, kind: "hard" as const },
      { t: 3, score: 7, kind: "soft" as const },
      { t: 4.5, score: 0, kind: "gradual" as const },
    ];
    expect(shotCuts(cuts, 9)).toEqual([2, 4.5]);
  });
});

describe("frames with the pinned FFmpeg", () => {
  const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
  let tools: Tools;
  let dir: string;
  let source: string;
  let transitions: string;

  beforeAll(async () => {
    tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    dir = mkdtempSync(join(tmpdir(), "ummea-analyse-"));
    source = join(dir, "scenes.mp4");
    transitions = join(dir, "transitions.mp4");
    const plate = (c: string, d: number) => [
      "-f",
      "lavfi",
      "-i",
      `color=c=${c}:s=160x90:r=25:d=${d}`,
    ];
    const transitionsDone = runFfmpeg(
      tools.ffmpeg,
      [
        ...plate("0x202020", 2),
        ...plate("0xe0e0e0", 3),
        ...plate("0xc03030", 3.5),
        ...plate("0x60c0f0", 2.5),
        "-filter_complex",
        // Hard cut at 2 s, wipe 4-5 s, dissolve 6.5-7.5 s (same fixture as reference.test.ts).
        "[0][1]concat=n=2:v=1:a=0,settb=AVTB[ab];[2]settb=AVTB[c];[3]settb=AVTB[d];" +
          "[ab][c]xfade=transition=wipeleft:duration=1:offset=4[abc];" +
          "[abc][d]xfade=transition=fade:duration=1:offset=6.5,format=yuv420p[v]",
        "-map",
        "[v]",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        transitions,
      ],
      { label: "fixture" },
    );
    const scenes = ["testsrc2=", "color=c=red:", "smptebars="].flatMap((s) => [
      "-f",
      "lavfi",
      "-i",
      `${s}s=320x180:r=25:d=1`,
    ]);
    await runFfmpeg(
      tools.ffmpeg,
      [
        ...scenes,
        "-filter_complex",
        "[0][1][2]concat=n=3:v=1:a=0[v]",
        "-map",
        "[v]",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        source,
      ],
      { label: "fixture" },
    );
    await transitionsDone;
  }, 300_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("video pass finds the wipe and dissolve as gradual cuts, so pacing sees three shots' edges", async () => {
    const durationS = 9;
    const { sceneCuts } = await analyseVideo(tools.ffmpeg, transitions, { durationS, tmpDir: dir });
    expect(sceneCuts.filter((c) => c.kind === "hard").map((c) => c.t)).toEqual([2]);
    expect(sceneCuts.filter((c) => c.kind === "gradual")).toHaveLength(2);
    const shots = shotCuts(sceneCuts, durationS);
    expect(shots).toHaveLength(3);
    expect(Math.abs(shots[1]! - 4.5)).toBeLessThan(0.6);
    expect(Math.abs(shots[2]! - 7)).toBeLessThan(0.6);
    expect(readdirSync(dir).filter((f) => f.startsWith("video-"))).toEqual([]);
  });

  test("contact sheet is one JPEG with long edge at most 1568 px", async () => {
    const out = join(dir, "sheet.jpg");
    await contactSheet(tools.ffmpeg, source, out, { durationS: 3 });
    const info = await probeMedia(tools.ffprobe, out);
    expect(info.video?.width).toBe(1568);
    expect(info.video!.height).toBeGreaterThan(800);
    expect(info.video!.height).toBeLessThanOrEqual(1568);
  });

  test("scene stills keep timed JPEGs at most 768 px", async () => {
    const outDir = join(dir, "stills");
    mkdirSync(outDir);
    const stills = await sceneStills(tools.ffmpeg, source, outDir, { durationS: 3, max: 4 });
    expect(stills.length).toBeGreaterThan(0);
    expect(stills.length).toBeLessThanOrEqual(4);
    expect(stills[0]!.t).toBe(0);
    expect(readdirSync(outDir).length).toBe(stills.length);
    const info = await probeMedia(tools.ffprobe, stills[0]!.path);
    expect(Math.max(info.video!.width, info.video!.height)).toBeLessThanOrEqual(768);
  });

  test("every image shows an HD clip's true colours", async () => {
    const colours = [0xfc6000, 0x4f7f8e, 0x29ab4e];
    const clip = join(dir, "stripes.mp4");
    const stripes = colours.map(
      (c, i) => `color=c=0x${c.toString(16)}:s=640x1080:r=25:d=0.2,format=rgb24[s${i}]`,
    );
    await runFfmpeg(
      tools.ffmpeg,
      [
        "-f",
        "lavfi",
        "-i",
        `${stripes.join(";")};[s0][s1][s2]hstack=3`,
        // The export's own arguments: converted to BT.709 and tagged.
        ...encoderArgs("libx264"),
        clip,
      ],
      { label: "fixture" },
    );

    const grab = join(dir, "stripes-grab.jpg");
    const sheet = join(dir, "stripes-sheet.jpg");
    const strip = join(dir, "stripes-strip.jpg");
    const stillsDir = join(dir, "stripes-stills");
    mkdirSync(stillsDir);
    const box: Element["box"] = [0, 0, 999, 999];
    const whole: Element = {
      colour: "#000000",
      box,
      centroid: [500, 500],
      area: 1000,
      atS: 0,
      fromS: 0,
      toS: 0.1,
      keys: [],
    };
    const [, , stills, strips] = await Promise.all([
      grabFrame(tools.ffmpeg, clip, 0, grab, { maxEdge: 768 }),
      contactSheet(tools.ffmpeg, clip, sheet, { durationS: 0.2 }),
      sceneStills(tools.ffmpeg, clip, stillsDir, { durationS: 0.2 }),
      diffStrips(tools.ffmpeg, clip, clip, [{ ref: whole, draft: whole }], {
        window: { startS: 0, endS: 0.2 },
        frame: { width: 1920, height: 1080 },
        rate: 25,
        tmpDir: dir,
      }),
    ]);
    writeFileSync(strip, strips[0]!);

    // The image's grid of frames; the first and last are read.
    const images = [
      { name: "grab", path: grab, cols: 1, rows: 1 },
      { name: "sheet", path: sheet, cols: 4, rows: 4 },
      { name: "still", path: stills[0]!.path, cols: 1, rows: 1 },
      { name: "strip", path: strip, cols: 3, rows: 2 },
    ];
    const wrong: string[] = [];
    for (const { name, path, cols, rows } of images) {
      const { width, height } = (await probeMedia(tools.ffprobe, path)).video!;
      const raw = join(dir, "stripes.rgb");
      // BT.601 full range, stated: what every JPEG reader assumes.
      const decode = "scale=in_color_matrix=bt601:in_range=pc:out_range=pc,format=rgb24";
      await runFfmpeg(tools.ffmpeg, ["-i", path, "-vf", decode, "-f", "rawvideo", "-y", raw], {
        label: "decode",
      });
      const rgb = readFileSync(raw);
      for (const [col, row] of [
        [0, 0],
        [cols - 1, rows - 1],
      ] as const) {
        colours.forEach((want, i) => {
          const x = Math.floor(((col + (i + 0.5) / 3) / cols) * width);
          const y = Math.floor(((row + 0.5) / rows) * height);
          const got = rgb.readUIntBE((y * width + x) * 3, 3);
          const off = [16, 8, 0].map((b) => Math.abs(((got >> b) & 255) - ((want >> b) & 255)));
          if (Math.max(...off) > 4)
            wrong.push(`${name} ${col},${row}: ${want.toString(16)} read as ${got.toString(16)}`);
        });
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("grabFrame", () => {
  test("seeks once, crops the region, then fits the long edge", async () => {
    const calls: string[][] = [];
    const run: Runner = async (_exe, args) => void calls.push(args);
    await grabFrame("ffmpeg", "C:/media/a.mp4", 1.23456, "C:/out/f.jpg", {
      run,
      maxEdge: 768,
      region: { x: 10.4, y: 20, width: 99.6, height: 1 },
    });
    await grabFrame("ffmpeg", "C:/media/a.mp4", -1, "C:/out/g.jpg", { run, maxEdge: 768 });
    expect(calls[0]!.slice(0, 4)).toEqual(["-ss", "1.235", "-i", "C:/media/a.mp4"]);
    expect(calls[0]).toContain(
      "crop=100:2:10:20,scale=768:768:force_original_aspect_ratio=decrease:out_color_matrix=bt601:flags=bicubic+accurate_rnd",
    );
    expect(calls[1]!.slice(0, 2)).toEqual(["-ss", "0.000"]);
    expect(calls[1]).toContain(
      "scale=768:768:force_original_aspect_ratio=decrease:out_color_matrix=bt601:flags=bicubic+accurate_rnd",
    );
    expect(calls[1]!.at(-1)).toBe("C:/out/g.jpg");
  });
});
