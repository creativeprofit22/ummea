import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, encoderArgs } from "@ummea/core";
import {
  analyseAudio,
  analyseVideo,
  contactSheet,
  grabFrame,
  keepLine,
  parseLoudness,
  parseSceneCuts,
  parseSilences,
  shotCuts,
  type Runner,
} from "./analyse";
import { probeMedia, runFfmpeg } from "./ffmpeg";
import { framesFilter } from "./reference";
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

  test("video pass scales to 320 px before scdet", async () => {
    const calls: string[][] = [];
    const out = await analyseVideo("ffmpeg", "C:/media/v.mp4", {
      run: replay(await read("video-pass.txt"), calls),
    });
    expect(calls[0]).toContain("scale=320:-2,scdet=threshold=6");
    expect(out.sceneCuts.map((c) => c.t)).toEqual([1, 2]);
    expect(out.motion).toBeUndefined();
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
    const options = { durationS, tmpDir: dir };
    const { sceneCuts, motion } = await analyseVideo(tools.ffmpeg, transitions, options);
    expect(sceneCuts.filter((c) => c.kind === "hard").map((c) => c.t)).toEqual([2]);
    expect(sceneCuts.filter((c) => c.kind === "gradual")).toHaveLength(2);
    const shots = shotCuts(sceneCuts, durationS);
    expect(shots).toHaveLength(3);
    // Still plates: nothing moves before the wipe, and the pair across the hard cut is left out.
    expect(motion!.rate).toBe(4);
    expect(Math.abs(motion!.steps.length - 35)).toBeLessThanOrEqual(1);
    expect(motion!.steps.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(motion!.steps.slice(7, 9)).toContain(null);
    expect(Math.max(...motion!.steps.map((s) => s ?? 0))).toBeGreaterThan(3);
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

  test.each(["tagged", "untagged"])(
    "every image shows an HD clip's true colours: %s",
    async (kind) => {
      const colours = [0xfc6000, 0x4f7f8e, 0x29ab4e];
      const work = join(dir, kind);
      mkdirSync(work);
      const tagged = join(work, "tagged.mp4");
      const clip = join(work, `${kind}.mp4`);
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
          tagged,
        ],
        { label: "fixture" },
      );
      // The same BT.709 pixels with the tags taken out.
      if (kind === "untagged") {
        const none = "setparams=colorspace=unknown:color_primaries=unknown:color_trc=unknown";
        await runFfmpeg(
          tools.ffmpeg,
          [
            "-i",
            tagged,
            "-vf",
            none,
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "10",
            clip,
          ],
          { label: "fixture" },
        );
      }
      const { assumeBt709 } = (await probeMedia(tools.ffprobe, clip)).video!;
      expect(assumeBt709).toBe(kind === "untagged" ? true : undefined);

      const grab = join(work, "grab.jpg");
      const sheet = join(work, "sheet.jpg");
      const strip = join(work, "strip.jpg");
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
      const [, , strips] = await Promise.all([
        grabFrame(tools.ffmpeg, clip, 0, grab, { maxEdge: 768, assumeBt709 }),
        contactSheet(tools.ffmpeg, clip, sheet, { durationS: 0.2, assumeBt709 }),
        diffStrips(tools.ffmpeg, clip, tagged, [{ ref: whole, draft: whole }], {
          window: { startS: 0, endS: 0.2 },
          frame: { width: 1920, height: 1080 },
          rate: 25,
          tmpDir: work,
          assumeBt709,
        }),
      ]);
      writeFileSync(strip, strips[0]!);

      // The image's grid of frames; the first and last are read.
      const images = [
        { name: "grab", path: grab, cols: 1, rows: 1 },
        { name: "sheet", path: sheet, cols: 4, rows: 4 },
        { name: "strip", path: strip, cols: 3, rows: 2 },
      ];
      const wrong: string[] = [];
      for (const { name, path, cols, rows } of images) {
        const { width, height } = (await probeMedia(tools.ffprobe, path)).video!;
        const raw = join(work, "image.rgb");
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
      // The raw frames the reference and scene-cut measurements read.
      const frames = join(work, "frames.rgb");
      const filter = framesFilter(0.2, { assumeBt709 });
      await runFfmpeg(tools.ffmpeg, ["-i", clip, "-vf", filter, "-f", "rawvideo", "-y", frames], {
        label: "frames",
      });
      colours.forEach((want, i) => {
        const got = readFileSync(frames).readUIntBE((32 * 64 + [10, 32, 53][i]!) * 3, 3);
        const off = [16, 8, 0].map((b) => Math.abs(((got >> b) & 255) - ((want >> b) & 255)));
        if (Math.max(...off) > 4)
          wrong.push(`raw: ${want.toString(16)} read as ${got.toString(16)}`);
      });
      expect(wrong).toEqual([]);
    },
  );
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
      "crop=100:2:10:20,scale=768:768:force_original_aspect_ratio=decrease:out_color_matrix=bt601:flags=bicubic+accurate_rnd,format=yuvj444p|yuvj422p|yuvj420p",
    );
    expect(calls[1]!.slice(0, 2)).toEqual(["-ss", "0.000"]);
    expect(calls[1]).toContain(
      "scale=768:768:force_original_aspect_ratio=decrease:out_color_matrix=bt601:flags=bicubic+accurate_rnd,format=yuvj444p|yuvj422p|yuvj420p",
    );
    expect(calls[1]!.at(-1)).toBe("C:/out/g.jpg");
  });
});
