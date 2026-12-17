import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "@ummea/core";
import { runFfmpeg } from "./ffmpeg";
import {
  kmeansLab,
  measureReference,
  mergeCuts,
  motionEnergy,
  parseMetadataCuts,
  rgbToLab,
  samplePixels,
  shotLengths,
  shotStats,
  type Lab,
} from "./reference";
import { resolveTools, type Tools } from "./toolchain";

const deltaE = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const FRAME = 1 / 25;

test("parses pts_time from metadata=print lines only", () => {
  const stderr = [
    "[Parsed_metadata_3 @ 0000] frame:0    pts:0       pts_time:0",
    "[Parsed_metadata_3 @ 0000] lavfi.scene_score=1.000000",
    "[Parsed_metadata_3 @ 0000] frame:1    pts:12800   pts_time:1.04",
    "[Parsed_showinfo_1 @ 0000] n:0 pts_time:9",
  ].join("\r\n");
  expect(parseMetadataCuts(stderr)).toEqual([0, 1.04]);
});

test("merges cuts under 0.2 s apart and drops ones at the edges", () => {
  expect(mergeCuts([0, 1, 1.1, 3, 3.19, 4.9], 5)).toEqual([1, 3]);
  expect(shotLengths([1, 3], 5)).toEqual([1, 2, 2]);
});

test("shot percentiles interpolate linearly", () => {
  expect(shotStats([1, 2, 0.5, 1])).toEqual({ p10: 0.65, median: 1, p90: 1.7 });
  expect(shotStats([])).toEqual({ p10: 0, median: 0, p90: 0 });
});

test("sRGB to Lab matches known D65 values", () => {
  expect(deltaE(rgbToLab(255, 255, 255), [100, 0, 0])).toBeLessThan(0.01);
  expect(deltaE(rgbToLab(255, 0, 0), [53.24, 80.09, 67.2])).toBeLessThan(0.05);
  expect(deltaE(rgbToLab(0, 0, 255), [32.3, 79.19, -107.86])).toBeLessThan(0.05);
});

test("k-means is deterministic and stops at the number of distinct colours", () => {
  const rgb = new Uint8Array(3000);
  for (let i = 0; i < 1000; i++) rgb.set(i % 4 === 0 ? [0, 0, 255] : [255, 0, 0], i * 3);
  const pixels = samplePixels(rgb);
  const swatches = kmeansLab(pixels);
  expect(swatches.map((s) => [s.hex, s.share])).toEqual([
    ["#ff0000", 0.75],
    ["#0000ff", 0.25],
  ]);
  expect(kmeansLab(samplePixels(rgb))).toEqual(swatches);
});

test("motion energy skips frame pairs across a cut", () => {
  const frame = (v: number) => new Uint8Array(64 * 64 * 3).fill(v);
  const rgb = new Uint8Array([...frame(0), ...frame(0), ...frame(255), ...frame(255)]);
  expect(motionEnergy(rgb, 4, [0.5])).toEqual({ level: "calm", meanDiff: 0 });
  expect(motionEnergy(rgb, 4, []).level).toBe("high");
});

describe("reference measurements with the pinned FFmpeg", () => {
  const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
  let tools: Tools;
  let dir: string;
  const clip = async (name: string, inputs: string[]) => {
    const out = join(dir, name);
    const chain = `${inputs.map((_, i) => `[${i}]`).join("")}concat=n=${inputs.length}:v=1:a=0,format=yuv420p[v]`;
    await runFfmpeg(
      tools.ffmpeg,
      [
        ...inputs.flatMap((s) => ["-f", "lavfi", "-i", s]),
        "-filter_complex",
        chain,
        "-map",
        "[v]",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        out,
      ],
      { label: "fixture" },
    );
    return out;
  };
  const measure = (source: string, durationS: number) =>
    measureReference(tools.ffmpeg, source, { durationS, tmpDir: dir });
  const size = "s=160x90:r=25";
  let cuts: string;
  let twoColour: string;
  let moving: string;
  let cutsFirst: Awaited<ReturnType<typeof measure>>;

  beforeAll(async () => {
    tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    dir = mkdtempSync(join(tmpdir(), "ummea-reference-"));
    [cuts, twoColour, moving] = await Promise.all([
      clip("cuts.mp4", [
        `color=c=black:${size}:d=1`,
        `color=c=white:${size}:d=2`,
        `color=c=black:${size}:d=0.5`,
        `color=c=white:${size}:d=1`,
      ]),
      clip("two.mp4", [`color=c=red:${size}:d=2`, `color=c=blue:${size}:d=2`]),
      clip("moving.mp4", [
        "life=s=160x90:r=25:ratio=0.5:mold=0:death_color=black:life_color=white,trim=duration=2",
      ]),
    ]);
  }, 300_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("known cuts give their shot lengths within one frame", async () => {
    const m = (cutsFirst = await measure(cuts, 4.5));
    expect(m.cutsS).toHaveLength(3);
    [1, 2, 0.5, 1].forEach((want, i) => expect(Math.abs(m.shotsS[i]! - want)).toBeLessThan(FRAME));
    expect(Math.abs(m.shotS.median - 1)).toBeLessThan(FRAME);
  });

  test("a two-colour clip gives those two swatches at about half each", async () => {
    const m = await measure(twoColour, 4);
    expect(m.swatches).toHaveLength(2);
    const red = m.swatches.find((s) => deltaE(s.lab, rgbToLab(255, 0, 0)) < 5);
    const blue = m.swatches.find((s) => deltaE(s.lab, rgbToLab(0, 0, 255)) < 5);
    expect(red?.share).toBeCloseTo(0.5, 1);
    expect(blue?.share).toBeCloseTo(0.5, 1);
  });

  // Flat colour shots are still between cuts, so the cuts clip doubles as the calm case.
  test("still shots are calm and a busy clip is high energy", async () => {
    expect(cutsFirst.energy.level).toBe("calm");
    expect((await measure(moving, 2)).energy.level).toBe("high");
  });

  test("two runs give identical output", async () => {
    expect(await measure(cuts, 4.5)).toEqual(cutsFirst);
  });
});

test("k-means handles no pixels, a single centre and tied shares", () => {
  expect(kmeansLab(samplePixels(new Uint8Array(0)))).toEqual([]);
  const rgb = new Uint8Array(600);
  for (let i = 0; i < 200; i++) rgb.set(i % 2 ? [255, 255, 255] : [0, 0, 0], i * 3);
  const one = kmeansLab(samplePixels(rgb), 1);
  expect(one.map((s) => s.share)).toEqual([1]);
  expect(one[0]!.hex).toBe("#808080");
  // Equal shares fall back to hex order, so black comes first.
  expect(kmeansLab(samplePixels(rgb)).map((s) => [s.hex, s.share])).toEqual([
    ["#000000", 0.5],
    ["#ffffff", 0.5],
  ]);
});
