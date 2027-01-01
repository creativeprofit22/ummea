import { motionTiming } from "./reference-look";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, DEFAULT_STYLE_PRESET, resolveStylePreset } from "@ummea/core";
import type { Runner } from "./analyse";
import { FfmpegError, runFfmpeg } from "./ffmpeg";
import {
  CUDA_FRAMES,
  type CudaFrames,
  accentSwatches,
  byAccentRank,
  diffStyle,
  findBeats,
  findGradual,
  kmeansLab,
  lookDraft,
  mergeStyle,
  patchStyle,
  measureRange,
  measureReference,
  mergeCuts,
  motionEnergy,
  motionSteps,
  parseMetadataCuts,
  referenceArgs,
  referenceDecode,
  resetReferenceDecode,
  rgbToLab,
  samplePixels,
  shotLengths,
  shotStats,
  type ReferenceMeasure,
  type Lab,
  type Swatch,
} from "./reference";
import { cameraMoves, fitSimilarity, parseTrf, type Step } from "./reference-camera";
import { cutFiles } from "./reference-cuts";
import { beatShotTiming, gradualMidpoint, gradualWindow, isBeatStep } from "./reference-motion";
import {
  busiestStretch,
  createElementTracker,
  elementsInRange,
  fitEasing,
  MAX_LISTED_CHARS,
  rangeElements,
  topElements,
  type ElementKey,
  type ShotElements,
} from "./reference-elements";
import { readReference } from "./media-cache";
import { resolveTools, type Tools } from "./toolchain";

// What a stand-in decode must leave beside its frames: no every-frame pictures, so no look-alike cuts.
const noCutFrames = (frames: string) => {
  const files = cutFiles(frames);
  writeFileSync(files.grey, "");
  writeFileSync(files.times, "");
};

const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");

// One-frame cuda decode with the pinned FFmpeg; false off Windows, without NVIDIA, or on any error.
async function probeCuda(): Promise<boolean> {
  if (process.platform !== "win32") return false;
  const dir = mkdtempSync(join(tmpdir(), "ummea-cuda-probe-"));
  try {
    const { ffmpeg } = await resolveTools(DEFAULT_BUILD, toolsDir);
    const clip = join(dir, "probe.mp4");
    await runFfmpeg(
      ffmpeg,
      [
        "-f",
        "lavfi",
        "-i",
        "color=c=gray:s=320x180:d=1",
        "-frames:v",
        "1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        clip,
      ],
      { label: "cuda probe fixture" },
    );
    await runFfmpeg(
      ffmpeg,
      [
        "-hwaccel",
        "cuda",
        "-hwaccel_output_format",
        "cuda",
        "-i",
        clip,
        "-frames:v",
        "1",
        "-f",
        "null",
        "-",
      ],
      { label: "cuda probe" },
    );
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const cudaWorks = await probeCuda();

const deltaE = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const FRAME = 1 / 25;

// Worst nearest-match ΔE76 over both directions: every swatch in a has a partner in b, and back.
const worstPair = (a: Swatch[], b: Swatch[]) => {
  const oneWay = (x: Swatch[], y: Swatch[]) =>
    Math.max(0, ...x.map((s) => Math.min(...y.map((t) => deltaE(s.lab, t.lab)))));
  return Math.max(oneWay(a, b), oneWay(b, a));
};

// 64x64 frames with many saturated colours: colour bars, a hue sweep and blended edges.
function syntheticFrames(): Uint8Array {
  const side = 64;
  const bars = [
    [191, 191, 191],
    [191, 191, 0],
    [0, 191, 191],
    [0, 191, 0],
    [191, 0, 191],
    [191, 0, 0],
    [0, 0, 191],
  ];
  const hue = (h: number, v: number) => {
    const f = (n: number) => {
      const k = (n + h * 6) % 6;
      return Math.round(v * 255 * (1 - Math.max(0, Math.min(k, 4 - k, 1))));
    };
    return [f(5), f(3), f(1)];
  };
  const frames: number[] = [];
  for (let f = 0; f < 12; f++) {
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        let px: number[];
        if (f % 3 === 0) {
          const pos = ((x + f) * bars.length) / side;
          const i = Math.floor(pos) % bars.length;
          const j = (i + 1) % bars.length;
          const t = Math.max(0, (pos % 1) - 0.8) * 5;
          px =
            y < 48
              ? bars[i]!.map((c, n) => Math.round(c * (1 - t) + bars[j]![n]! * t))
              : [16, 16, 16];
        } else if (f % 3 === 1) {
          px = hue(((x + f * 5) % side) / side, 0.4 + (0.6 * y) / side);
        } else {
          const r = Math.hypot(x - 32, y - 32);
          px = r < 12 + f ? hue((f / 12 + r / 80) % 1, 1) : [32 + y * 2, 32 + x, 200 - x - y];
        }
        frames.push(...px);
      }
    }
  }
  return Uint8Array.from(frames);
}

// ±2 per channel from a fixed seed, so the "slightly changed copy" is the same every run.
function nudged(rgb: Uint8Array): Uint8Array {
  let state = 12345;
  const next = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0);
  return rgb.map((v) => Math.max(0, Math.min(255, v + ((next() >>> 16) % 5) - 2)));
}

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

test("swatches from frames and a slightly noisy copy pair up within ΔE76 5", () => {
  const rgb = syntheticFrames();
  const a = kmeansLab(samplePixels(rgb));
  const b = kmeansLab(samplePixels(nudged(rgb)));
  expect(a).toHaveLength(6);
  expect(b).toHaveLength(6);
  expect(worstPair(a, b)).toBeLessThan(5);
});

const PINK = [255, 80, 160];

// 64x64 frames of a smooth colour field pulled 60% toward grey (every swatch under chroma 40),
// optionally with a pink patch on 2 rows of 61 px per frame: 2.98% of the pixels.
function pinkPatchFrames(withPink = true): Uint8Array {
  const side = 64;
  const frames: number[] = [];
  for (let f = 0; f < 4; f++) {
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        if (withPink && y >= 30 && y < 32 && x < 61) {
          frames.push(...PINK);
          continue;
        }
        const rgb = [(x * 4 + f * 37) % 256, (y * 4 + f * 61) % 256, ((x + y) * 2 + f * 89) % 256];
        const grey = (rgb[0]! + rgb[1]! + rgb[2]!) / 3;
        frames.push(...rgb.map((c) => Math.round(grey + (c - grey) * 0.4)));
      }
    }
  }
  return Uint8Array.from(frames);
}

describe("extra accents", () => {
  const pink = rgbToLab(PINK[0]!, PINK[1]!, PINK[2]!);

  test("a 3% pink patch absent from the six swatches is kept as an accent", () => {
    const pixels = samplePixels(pinkPatchFrames());
    const main = kmeansLab(pixels);
    expect(main).toHaveLength(6);
    expect(Math.min(...main.map((s) => deltaE(s.lab, pink)))).toBeGreaterThan(25);
    const accents = accentSwatches(pixels, main);
    expect(accents.length).toBeGreaterThanOrEqual(1);
    expect(deltaE(accents[0]!.lab, pink)).toBeLessThan(5);
    expect(accents[0]!.share).toBeCloseTo(0.03, 2);
    // No swatch is vivid, so the pink becomes the draft's main accent.
    const draft = lookDraft({
      durationS: 4,
      cutsS: [],
      shotsS: [4],
      shotS: { p10: 4, median: 4, p90: 4 },
      beatsS: [],
      beatS: { p10: 0, median: 0, p90: 0 },
      swatches: main,
      accents,
      grade: { meanL: 50, spreadL: 22, meanChroma: 20, tintA: 0, warmthB: 0 },
      energy: { level: "calm", meanDiff: 0 },
    });
    expect(draft.style.colour?.palette?.accent).toBe(accents[0]!.hex);
  });

  test("accents are identical across runs and within ΔE76 5 on a slightly noisy copy", () => {
    const rgb = pinkPatchFrames();
    const run = () => {
      const pixels = samplePixels(rgb);
      return accentSwatches(pixels, kmeansLab(pixels));
    };
    expect(run()).toEqual(run());
    const noisy = samplePixels(nudged(rgb));
    const b = accentSwatches(noisy, kmeansLab(noisy));
    expect(b).toHaveLength(run().length);
    expect(worstPair(run(), b)).toBeLessThan(5);
  });

  test("the same frames without the pink give no accents", () => {
    const pixels = samplePixels(pinkPatchFrames(false));
    expect(accentSwatches(pixels, kmeansLab(pixels))).toEqual([]);
  });
});

test("motion energy skips frame pairs across a cut", () => {
  const frame = (v: number) => new Uint8Array(64 * 64 * 3).fill(v);
  const rgb = new Uint8Array([...frame(0), ...frame(0), ...frame(255), ...frame(255)]);
  expect(motionEnergy(rgb, 4, [0.5])).toEqual({ level: "calm", meanDiff: 0 });
  expect(motionEnergy(rgb, 4, []).level).toBe("high");
});

test("fast half-second shots before a long still card read as high energy", () => {
  const rate = 4;
  // Cuts sit between samples, so a half-sample pad around each cut used to drop every moving pair.
  const cuts = [0.375, 0.875, 1.375, 1.875, 2.375];
  const n = 26;
  const rgb = new Uint8Array(n * 64 * 64 * 3);
  for (let f = 0; f < n; f++) {
    const t = f / rate;
    const shot = cuts.filter((c) => c <= t).length;
    for (let y = 0; y < 64; y++)
      for (let x = 0; x < 64; x++) {
        // Each shot pans fast over its own stripes; the last shot is a still card.
        const u = shot < cuts.length ? x + t * 40 : x;
        const v = (Math.floor((u + y / 4) / 8) + shot) % 2 ? 230 : 25;
        rgb.set([v, v, v], ((f * 64 + y) * 64 + x) * 3);
      }
  }
  const energy = motionEnergy(rgb, rate, cuts);
  expect(energy.level).toBe("high");
  expect(motionEnergy(rgb, rate, cuts)).toEqual(energy);
});

test("motion steps give each frame pair's change, and null across a cut", () => {
  const greys = [0, 0, 255, 255, 0];
  const rgb = Uint8Array.from(
    { length: greys.length * 64 * 64 * 3 },
    (_, i) => greys[Math.floor(i / (64 * 64 * 3))]!,
  );
  const steps = motionSteps(rgb, 4, [0.4]);
  expect(steps.map((s) => s && Math.round(s))).toEqual([0, null, 0, 100]);
  expect(motionSteps(new Uint8Array(0), 4, [])).toEqual([]);
});

describe("gradual scene changes", () => {
  const RATE = 4;
  type Pic = (x: number, y: number) => number[];
  // Textured shots with different brightness: a base colour plus a fixed 8-px pattern.
  const shot =
    (base: number[]): Pic =>
    (x, y) =>
      base.map((c) =>
        Math.max(0, Math.min(255, c + (((x >> 3) * 7 + (y >> 3) * 13) % 5) * 12 - 24)),
      );
  const frames = (seconds: number, at: (t: number) => Pic) => {
    const n = Math.round(seconds * RATE);
    const out = new Uint8Array(n * 64 * 64 * 3);
    for (let f = 0; f < n; f++) {
      const pic = at(f / RATE);
      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++) out.set(pic(x, y), ((f * 64 + y) * 64 + x) * 3);
    }
    return out;
  };
  const [a, b, c, d] = [
    [40, 40, 60],
    [210, 200, 190],
    [190, 60, 60],
    [80, 160, 220],
  ].map(shot);
  // Hard cut at 2 s, left-to-right wipe 4-5 s, dissolve 7-8 s, 10 s at 4 fps.
  const edit = frames(10, (t) => {
    if (t < 2) return a!;
    if (t < 4) return b!;
    if (t < 5) return (x, y) => (x < (t - 4) * 64 ? c! : b!)(x, y);
    if (t < 7) return c!;
    if (t < 8)
      return (x, y) => c!(x, y).map((v, i) => Math.round(v * (8 - t) + d!(x, y)[i]! * (t - 7)));
    return d!;
  });

  test("a hard cut, a wipe and a dissolve give three boundaries", () => {
    const gradual = findGradual(edit, RATE, [2]);
    expect(gradual).toHaveLength(2);
    const cuts = mergeCuts([2, ...gradual], 10);
    expect(cuts).toHaveLength(3);
    [2, 4.5, 7.5].forEach((want, i) => expect(Math.abs(cuts[i]! - want)).toBeLessThan(0.3));
    expect(findGradual(edit, RATE, [2])).toEqual(gradual);
  });

  test("a slow pan across one textured picture gives none", () => {
    const wide = (x: number, y: number) => {
      const v = 128 + 90 * Math.sin(x / 9) * Math.cos(y / 11);
      return [v, v * 0.8, 255 - v].map(Math.round);
    };
    expect(
      findGradual(
        frames(10, (t) => (x, y) => wide(x + t * 4, y)),
        RATE,
        [],
      ),
    ).toEqual([]);
  });

  // A white bar sweeping 12 px a sample keeps the picture busy, so it is never steady outside a window.
  const withBar =
    (t: number, pic: Pic): Pic =>
    (x, y) => {
      const left = (t * 48) % 64;
      return x >= left && x < left + 8 ? [255, 255, 255] : pic(x, y);
    };

  test("a dissolve under a busy moving overlay gives one boundary", () => {
    const busy = frames(10, (t) => {
      const mix = Math.min(1, Math.max(0, t - 4.5));
      return withBar(t, (x, y) =>
        a!(x, y).map((v, i) => Math.round(v * (1 - mix) + b!(x, y)[i]! * mix)),
      );
    });
    const gradual = findGradual(busy, RATE, []);
    expect(gradual).toHaveLength(1);
    expect(Math.abs(gradual[0]! - 5)).toBeLessThan(0.5);
  });

  test("a slow zoom of one texture under the same overlay gives none", () => {
    const wide = (x: number, y: number) => {
      const v = 128 + 90 * Math.sin(x / 9) * Math.cos(y / 11);
      return [v, v * 0.8, 255 - v].map(Math.round);
    };
    const zoom = frames(10, (t) => {
      const z = 1 + 0.03 * t;
      return withBar(t, (x, y) => wide(32 + (x - 32) / z, 32 + (y - 32) / z));
    });
    expect(findGradual(zoom, RATE, [])).toEqual([]);
  });

  test("a taken cut near a wipe hides it, leaving the dissolve", () => {
    const gradual = findGradual(edit, RATE, [2, 4.5]);
    expect(gradual).toHaveLength(1);
    expect(Math.abs(gradual[0]! - 7.5)).toBeLessThan(0.3);
  });

  // Frame "values" on a line: the diff between two frames is how far apart their values are.
  const lineDiff =
    (values: number[]) =>
    (x: number, y: number): number =>
      Math.abs(values[x]! - values[y]!);

  test("gradualWindow tells steady, peak and no change apart", () => {
    const step = lineDiff([0, 0, 0, 0, 20, 40, 40, 40, 40]);
    expect(gradualWindow(step, 3, 2, 1, 9)).toBe("steady");
    expect(gradualWindow(lineDiff([0, 0, 0, 0, 5, 5, 5, 5, 5]), 3, 2, 1, 9)).toBeNull();
    // Busy before and after, but the window's change is well over 1.5x theirs.
    const busy = lineDiff([0, 19, 38, 57, 87, 117, 136, 155, 174]);
    expect(gradualWindow(busy, 3, 2, 1, 9)).toBe("peak");
    // Same busy change with no room for the comparison windows.
    expect(gradualWindow(busy, 1, 2, 1, 9)).toBeNull();
    expect(gradualWindow(busy, 3, 2, 1, 5)).toBeNull();
    // Busy everywhere at a steady rate: no peak.
    expect(gradualWindow(lineDiff([0, 10, 20, 30, 40, 50, 60, 70, 80]), 3, 2, 1, 9)).toBeNull();
  });

  test("gradualMidpoint finds the first frame nearer the end", () => {
    expect(gradualMidpoint(lineDiff([0, 10, 30, 40, 40]), 0, 4)).toBe(2);
    expect(gradualMidpoint(lineDiff([0, 20, 40]), 0, 2)).toBe(1);
    expect(gradualMidpoint(lineDiff([0, 0, 0, 40]), 0, 3)).toBe(3);
  });
});

describe("reference measurements with the pinned FFmpeg", () => {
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
  const measure = async (source: string, durationS: number) =>
    (await measureReference(tools.ffmpeg, source, { durationS, tmpDir: dir, decode: "cpu" }))
      .measure;
  const size = "s=160x90:r=25";
  let cuts: string;
  let twoColour: string;
  let moving: string;
  let colourful: string;
  let boxAppears: string;
  let cutsFirst: Awaited<ReturnType<typeof measure>>;
  // The cpu measure of the colourful clip, measured once for the tests that compare against it;
  // measures are deterministic ("two runs give identical output").
  let colourfulPlain: ReturnType<typeof measure> | undefined;
  const plainColourful = () => (colourfulPlain ??= measure(colourful, 3));
  let transitions: string;
  let busyDissolve: string;
  let busyZoom: string;

  beforeAll(async () => {
    tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    dir = mkdtempSync(join(tmpdir(), "ummea-reference-"));
    transitions = join(dir, "transitions.mp4");
    const plate = (c: string, d: number) => ["-f", "lavfi", "-i", `color=c=${c}:${size}:d=${d}`];
    const transitionsDone = runFfmpeg(
      tools.ffmpeg,
      [
        ...plate("0x202020", 2),
        ...plate("0xe0e0e0", 3),
        ...plate("0xc03030", 3.5),
        ...plate("0x60c0f0", 2.5),
        "-filter_complex",
        // Hard cut at 2 s, wipe 4-5 s, dissolve 6.5-7.5 s.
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
    // A white bar sweeping 97 px a second over everything, so no window has a steady picture outside it.
    const frozen = (src: string, loop: number) =>
      `${src}=${size},trim=end_frame=1,loop=loop=${loop}:size=1,setpts=N/25/TB`;
    const bar = ["-f", "lavfi", "-i", "color=c=white:s=24x90:r=25"];
    const sweep = "overlay=x='mod(t*97\\,160)':y=0:shortest=1,format=yuv420p[v]";
    const busy = (name: string, inputs: string[], graph: string) => {
      const out = join(dir, name);
      return runFfmpeg(
        tools.ffmpeg,
        [...inputs, ...bar, "-filter_complex", graph + sweep, "-map", "[v]"].concat([
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          out,
        ]),
        { label: "fixture" },
      ).then(() => out);
    };
    const busyDone = Promise.all([
      // Dissolve 3-4 s between two still textures.
      busy(
        "busy-dissolve.mp4",
        [
          "-f",
          "lavfi",
          "-i",
          frozen("mandelbrot", 99),
          "-f",
          "lavfi",
          "-i",
          frozen("testsrc2", 99),
        ],
        "[0][1]xfade=transition=fade:duration=1:offset=3[x];[x][2]",
      ),
      // One still texture zooming in slowly for 6 s.
      busy(
        "busy-zoom.mp4",
        ["-f", "lavfi", "-i", frozen("testsrc2", 0)],
        "[0]zoompan=z='1+0.002*on':d=150:s=160x90:fps=25:x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2'[x];[x][1]",
      ),
    ]);
    [cuts, twoColour, moving, colourful, boxAppears] = await Promise.all([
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
      clip("colourful.mp4", [
        "testsrc2=s=480x270:r=25:d=1",
        "smptebars=s=480x270:r=25:d=1",
        "mandelbrot=s=480x270:r=25,trim=duration=1",
      ]),
      // One animation beat: a box appears at 1.5 s on a still frame.
      clip("box.mp4", [
        "color=c=0x204060:s=480x270:r=25:d=3,drawbox=x=60:y=40:w=120:h=90:color=white:t=fill:enable='gte(t\\,1.5)'",
      ]),
    ]);
    await transitionsDone;
    [busyDissolve, busyZoom] = await busyDone;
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

  test("a 320-wide shrink before sampling keeps the swatches within ΔE76 5", async () => {
    const shrink: Runner = (exe, args, options) =>
      runFfmpeg(
        exe,
        args.map((a) => a.replace("[0:V:0]split=2", "[0:V:0]scale=320:-2,split=2")),
        options,
      );
    const plain = await plainColourful();
    const { measure: small } = await measureReference(tools.ffmpeg, colourful, {
      durationS: 3,
      tmpDir: dir,
      run: shrink,
      decode: "cpu",
    });
    expect(plain.swatches.length).toBeGreaterThan(3);
    expect(worstPair(plain.swatches, small.swatches)).toBeLessThan(5);
  });

  test("a hard cut, a wipe and a dissolve are three cuts", async () => {
    const m = await measure(transitions, 9);
    expect(m.cutsS).toHaveLength(3);
    [2, 4.5, 7].forEach((want, i) => expect(Math.abs(m.cutsS[i]! - want)).toBeLessThan(0.3));
  });

  test("a dissolve under a busy moving bar is one cut and a slow zoom under it is none", async () => {
    const m = await measure(busyDissolve, 7);
    expect(m.cutsS).toHaveLength(1);
    expect(Math.abs(m.cutsS[0]! - 3.5)).toBeLessThan(0.5);
    expect((await measure(busyZoom, 6)).cutsS).toEqual([]);
  });

  test("the default measure has no camera", async () => {
    expect(await plainColourful()).not.toHaveProperty("camera");
  });

  test("two runs give identical output", async () => {
    expect(await measure(cuts, 4.5)).toEqual(cutsFirst);
  });

  test("elements are opt-in and find a box that appears", async () => {
    const plain = await measure(boxAppears, 3);
    expect(plain.elements).toBeUndefined();
    const { measure: m } = await measureReference(tools.ffmpeg, boxAppears, {
      durationS: 3,
      tmpDir: dir,
      decode: "cpu",
      elements: { width: 480, height: 270 },
    });
    const box = m.elements?.[0]?.elements[0];
    expect(box?.colour).toBe(m.swatches.find((s) => s.lab[0] > 90)?.hex);
    // drawbox x=60 y=40 w=120 h=90 on 480x270, in permille.
    [125, 148, 375, 481].forEach((want, i) =>
      expect(Math.abs(box!.box[i]! - want)).toBeLessThan(4),
    );
    expect(Math.abs(box!.fromS - 1.5)).toBeLessThan(0.1);
    expect(box!.easing).toBeUndefined();
  });

  // Runs only where NVDEC works (skipped in CI and without NVIDIA).
  const onGpu = (source: string, cudaFrames: CudaFrames) =>
    measureReference(tools.ffmpeg, source, {
      durationS: 3,
      tmpDir: dir,
      decode: "cuda",
      run: (exe, args, options) =>
        runFfmpeg(exe, referenceArgs(source, 3, args.at(-1)!, "cuda", cudaFrames), options),
    });

  test.skipIf(!cudaWorks)(
    "shrink cuda decode gives the cpu cuts and swatches within ΔE76 5",
    async () => {
      const plain = await plainColourful();
      const gpu = await onGpu(colourful, "shrink");
      expect(gpu.decode).toBe("cuda");
      expect(gpu.measure.cutsS).toHaveLength(plain.cutsS.length);
      expect(worstPair(plain.swatches, gpu.measure.swatches)).toBeLessThan(5);
    },
  );

  test.skipIf(!cudaWorks)("exact cuda decode gives the cpu swatches and beats", async () => {
    const plain = await plainColourful();
    const gpu = await onGpu(colourful, "exact");
    expect(gpu.measure.cutsS).toHaveLength(plain.cutsS.length);
    // Sampled frames match cpu byte for byte, so everything but the hard cuts is identical.
    const { beatsS, beatS, swatches, accents, grade, energy } = plain;
    expect(gpu.measure).toMatchObject({ beatsS, beatS, swatches, accents, grade, energy });
    const box = await measure(boxAppears, 3);
    expect(box.beatsS).toHaveLength(1);
    expect((await onGpu(boxAppears, "exact")).measure.beatsS).toEqual(box.beatsS);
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

test("shrink cuda args decode with NVDEC and shrink on the GPU before the split", () => {
  const cpu = referenceArgs(join(tmpdir(), "in.mp4"), 10, "f.rgb");
  const cuda = referenceArgs(join(tmpdir(), "in.mp4"), 10, "f.rgb", "cuda", "shrink");
  expect(cpu).not.toContain("-hwaccel");
  expect(cuda.slice(0, 4)).toEqual(["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]);
  expect(cuda.indexOf("-i")).toBe(4);
  const gpuChain = "[0:V:0]scale_cuda=320:-2,hwdownload,format=nv12,split=2";
  expect(cuda.slice(4)).toEqual(cpu.map((a) => a.replace("[0:V:0]split=2", gpuChain)));
  expect(CUDA_FRAMES).toBe("shrink");
  expect(referenceArgs(join(tmpdir(), "in.mp4"), 10, "f.rgb", "cuda")).toEqual(cuda);
});

test("exact cuda args shrink the cut branch on the GPU and download sampled frames at full size", () => {
  const cpu = referenceArgs(join(tmpdir(), "in.mp4"), 10, "f.rgb");
  const cuda = referenceArgs(join(tmpdir(), "in.mp4"), 10, "f.rgb", "cuda", "exact");
  expect(cuda.slice(0, 4)).toEqual(["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]);
  const download = "hwdownload,format=nv12,";
  const toGpu = (a: string) =>
    a
      .replace("[a]scale=160", `[a]scale_cuda=320:-2,${download}scale=160`)
      .replace(/(\[b\]fps=[\d.]+,)/, `$1${download}`);
  expect(cuda.slice(4)).toEqual(cpu.map(toGpu));
  const graph = cuda[cuda.indexOf("-filter_complex") + 1]!;
  expect(graph).toStartWith(`[0:V:0]split=2[a][b];[a]scale_cuda=320:-2,${download}`);
  expect(graph).toContain(`[b]fps=4.000000,${download}scale=64:64:flags=area`);
});

test("a failed cuda run retries once on the cpu and cuda stays off for the launch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ummea-reference-fallback-"));
  const gpuRuns: boolean[] = [];
  const run: Runner = async (_exe, args, options) => {
    gpuRuns.push(args.includes("-hwaccel"));
    if (args.includes("-hwaccel"))
      throw new FfmpegError("failed", "ffmpeg reference failed (exit 1): no CUDA", "", "exit");
    writeFileSync(args.at(-1)!, new Uint8Array(64 * 64 * 3).fill(128));
    noCutFrames(args.at(-1)!);
    options.onStderr?.("[Parsed_metadata_4 @ 0] frame:0 pts:0 pts_time:0\n");
  };
  const lines: string[] = [];
  const options = { durationS: 2, tmpDir: dir, run, log: (l: string) => lines.push(l) };
  try {
    const result = await measureReference("ffmpeg", join(dir, "in.mp4"), {
      ...options,
      decode: "cuda",
    });
    expect(result.decode).toBe("cpu");
    expect(result.measure.shotsS).toEqual([2]);
    expect(gpuRuns).toEqual([true, false]);
    expect(lines).toEqual([
      "reference cuda decode failed, retrying on cpu: ffmpeg reference failed (exit 1): no CUDA",
    ]);
    expect(referenceDecode("win32")).toBe("cpu");
    // Without an explicit decode, the next reference goes straight to the cpu.
    gpuRuns.length = 0;
    expect((await measureReference("ffmpeg", join(dir, "in.mp4"), options)).decode).toBe("cpu");
    expect(gpuRuns).toEqual([false]);
  } finally {
    resetReferenceDecode();
    rmSync(dir, { recursive: true, force: true });
  }
  expect(referenceDecode("win32")).toBe("cuda");
  expect(referenceDecode("linux")).toBe("cpu");
});

test("a cancelled cuda run is not retried", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ummea-reference-cancel-"));
  let runs = 0;
  const run: Runner = async () => {
    runs++;
    throw new FfmpegError("cancelled", "ffmpeg reference cancelled");
  };
  try {
    const measured = measureReference("ffmpeg", join(dir, "in.mp4"), {
      durationS: 2,
      tmpDir: dir,
      run,
      decode: "cuda",
    });
    await expect(measured).rejects.toThrow("cancelled");
    expect(runs).toBe(1);
    expect(referenceDecode("win32")).toBe("cuda");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("lookDraft", () => {
  const sw = (hex: string, share: number, lab: [number, number, number]) => ({ hex, share, lab });
  const measure: ReferenceMeasure = {
    durationS: 10,
    cutsS: [1.5, 3, 6],
    shotsS: [1.5, 1.5, 3, 4],
    shotS: { p10: 1.5, median: 2.25, p90: 3.7 },
    beatsS: [],
    beatS: { p10: 0, median: 0, p90: 0 },
    swatches: [
      sw("#101820", 0.5, [8, 0, -6]),
      sw("#f0f0f0", 0.2, [95, 0, 0]),
      sw("#ff3030", 0.1, [55, 70, 50]),
      sw("#707070", 0.1, [47, 0, 0]),
      sw("#203040", 0.05, [19, -2, -12]),
      sw("#30c0ff", 0.05, [72, -20, -40]),
    ],
    accents: [],
    grade: { meanL: 30, spreadL: 30, meanChroma: 40, tintA: 0, warmthB: -6 },
    energy: { level: "high", meanDiff: 14 },
  };

  const notRead = "motion blur not read; pass elements: true to read it";

  test("sharp fast moves turn motion blur off; blurred, unclear and unread leave it, each with a note", () => {
    const draft = (verdict: "sharp" | "blurred" | "unclear") => {
      const { style, notes } = lookDraft({ ...measure, fastEdges: { verdict, moves: 7 } });
      return [style.motion, notes];
    };
    expect(draft("sharp")).toEqual([
      { entrance: "slam", blurSamples: 1 },
      ["fast moves stay sharp (7 read), so motion blur is off (blurSamples 1)"],
    ]);
    expect(draft("blurred")).toEqual([
      { entrance: "slam" },
      ["fast moves are motion-blurred (7 read); blur unchanged"],
    ]);
    expect(draft("unclear")).toEqual([
      { entrance: "slam" },
      ["can't tell if fast moves are sharp or blurred (7 read); blur unchanged"],
    ]);
    expect(lookDraft(measure).notes).toEqual([notRead]);
  });

  test("maps shots, swatches, grade and energy to preset fields", () => {
    const { style, notes } = lookDraft(measure);
    expect(style.pacing).toEqual({
      shotMinS: 1.5,
      shotDefaultS: 2.25,
      shotMaxS: 3.7,
      hookFirstCutS: 1.5,
    });
    expect(style.colour?.palette).toEqual({
      bg: "#101820",
      ink: "#f0f0f0",
      accent: "#ff3030",
      accent2: "#30c0ff",
      surface: "#203040",
      sub: "#707070",
    });
    expect(style.colour?.grade).toEqual({
      exposure: -0.4,
      contrast: 0.2,
      saturation: 0.5,
      temperature: -0.2,
      tint: 0,
    });
    expect(style.motion).toEqual({ entrance: "slam" });
    expect(notes).toEqual([notRead]);
    // The draft always resolves through the strict preset schema.
    expect(() => resolveStylePreset(style)).not.toThrow();
  });

  const lime = sw("#a0d33a", 0.02, [79, -40, 67]);
  const pinkAccent = sw("#f179b1", 0.013, [67, 52, -10]);

  test("an extra accent fills accent2 after one vivid swatch, and accent when there is none", () => {
    const palette = (swatches: Swatch[], accents: Swatch[]) =>
      lookDraft({ ...measure, swatches, accents }).style.colour?.palette;
    // #30c0ff (chroma about 45) is coloured but not vivid, so the pink goes ahead of it.
    expect(palette(measure.swatches, [pinkAccent])).toMatchObject({
      accent: "#ff3030",
      accent2: "#f179b1",
    });
    const noVivid = measure.swatches.map((s) =>
      s.hex === "#ff3030" ? sw("#806060", 0.1, [44, 12, 5]) : s,
    );
    expect(palette(noVivid, [pinkAccent, lime])).toMatchObject({
      accent: "#f179b1",
      accent2: "#a0d33a",
    });
    expect(palette(noVivid, [pinkAccent])).toMatchObject({
      accent: "#f179b1",
      accent2: "#30c0ff",
    });
  });

  test("an extra accent never displaces a vivid swatch", () => {
    const twoVivid = measure.swatches.map((s) =>
      s.hex === "#30c0ff" ? sw("#00c0ff", 0.05, [71, -20, -48]) : s,
    );
    expect(
      lookDraft({ ...measure, swatches: twoVivid, accents: [pinkAccent, lime] }).style.colour
        ?.palette,
    ).toMatchObject({ accent: "#ff3030", accent2: "#00c0ff" });
  });

  test("measured stroke, grain and timing fill the new groups; unmeasured ones stay out", () => {
    const { style, notes } = lookDraft({
      ...measure,
      surface: { strokeWidthPermille: 7.4, grain: true },
      timing: { moveSeconds: 0.4 },
    });
    expect(style.shape).toEqual({ strokeWidthPermille: 7.4 });
    expect(style.texture?.kind).toBe("noise");
    expect(style.motionFeel).toEqual({ moveSeconds: 0.4 });
    expect(notes.join(" ")).toContain("grain");
    expect(() => resolveStylePreset(style)).not.toThrow();
    const bare = lookDraft({ ...measure, surface: {}, timing: {} }).style;
    expect([bare.shape, bare.texture, bare.motionFeel]).toEqual([undefined, undefined, undefined]);
  });

  test("few shots and few colours leave fields unchanged, with a note", () => {
    const { style, notes } = lookDraft({
      ...measure,
      cutsS: [],
      shotsS: [10],
      swatches: [sw("#000000", 0.7, [0, 0, 0]), sw("#888888", 0.3, [57, 0, 0])],
      energy: { level: "calm", meanDiff: 1 },
    });
    expect(style.pacing).toBeUndefined();
    expect(style.colour?.palette).toEqual({ bg: "#000000", ink: "#888888" });
    expect(style.motion).toEqual({ entrance: "tiltIn" });
    expect(notes).toEqual([
      "pacing unchanged: 1 shot(s) is too few to read",
      "palette keeps current surface, sub, accent, accent2",
      notRead,
    ]);
  });

  test("beats add one note on their spacing and leave the style alone", () => {
    const beats = {
      ...measure,
      beatsS: [0.6, 2.2, 4, 7.6],
      beatS: { p10: 0.9, median: 1.65, p90: 1.75 },
    };
    const { style, notes } = lookDraft(beats);
    expect(notes).toEqual([
      notRead,
      "new element about every 1.7 s inside shots (0.9-1.8 s, 4 beats)",
    ]);
    expect(style).toEqual(lookDraft(measure).style);
  });

  test("pink beats violet as accent2 on a near tie, in either order (WEBTOON)", () => {
    const webtoon = [
      sw("#1f4e4c", 0.257, [30.1, -15.3, -3.2]),
      sw("#1d8b5a", 0.211, [51.3, -39.8, 17.8]),
      sw("#2cc757", 0.211, [71.6, -58, 44.6]),
      sw("#020303", 0.135, [1.2, -0.2, 0]),
      sw("#7f528d", 0.097, [42.4, 30.2, -24.6]),
      sw("#cdc6b3", 0.089, [80.1, 0, 11.1]),
    ];
    const pink = sw("#f179b1", 0.012, [66.1, 52.2, -8.4]);
    const violet = sw("#50318f", 0.012, [29.2, 36.4, -47.4]);
    for (const accents of [
      [pink, violet],
      [violet, pink],
    ]) {
      expect(
        lookDraft({ ...measure, swatches: webtoon, accents }).style.colour?.palette,
      ).toMatchObject({ accent: "#2cc757", accent2: "#f179b1" });
      expect([...accents].sort(byAccentRank(webtoon)).map((s) => s.hex)).toEqual([
        "#f179b1",
        "#50318f",
      ]);
    }
    // Outside the 0.2-point tie the bigger share still goes first.
    const bigViolet = { ...violet, share: 0.015 };
    expect([pink, bigViolet].sort(byAccentRank(webtoon))[0]).toBe(bigViolet);
  });

  test("diffStyle keeps only changed fields; mergeStyle layers over a saved style", () => {
    const draft = {
      pacing: { shotMinS: 1, shotDefaultS: 2 },
      motion: { entrance: "pop", exit: "none" },
      colour: { palette: { bg: DEFAULT_STYLE_PRESET.colour.palette.bg } },
    };
    expect(diffStyle(draft, DEFAULT_STYLE_PRESET)).toEqual({ pacing: { shotDefaultS: 2 } });
    const texture = { colors: ["bg", "surface"] };
    expect(diffStyle({ texture }, { texture: { colors: ["bg", "surface"] } })).toEqual({});
    expect(diffStyle({ texture }, { texture: { colors: ["bg", "text"] } })).toEqual({ texture });
    expect(
      mergeStyle(
        { pacing: { shotMinS: 0.5 }, mix: { duckUnderVoDb: 9 } },
        { pacing: { shotDefaultS: 2 } },
      ),
    ).toEqual({
      pacing: { shotMinS: 0.5, shotDefaultS: 2 },
      mix: { duckUnderVoDb: 9 },
    });
  });

  test("a drafted easing replaces the saved job easings, and still does when the draft is saved", () => {
    const saved = {
      motionFeel: { arriveEasing: "bouncy", leaveEasing: "bouncy", moveSeconds: 0.4 },
    };
    const draft = mergeStyle(saved, { motionFeel: { easing: "linear", leaveEasing: "easeIn" } });
    const want = { motionFeel: { easing: "linear", leaveEasing: "easeIn", moveSeconds: 0.4 } };
    expect(draft).toEqual(want);
    expect(patchStyle(saved, draft)).toEqual(want);
    expect(saved.motionFeel.arriveEasing).toBe("bouncy");
  });
});

describe("animation beats", () => {
  const RATE = 4;
  type Pic = (x: number, y: number) => number[];
  const frames = (seconds: number, at: (t: number) => Pic) => {
    const n = Math.round(seconds * RATE);
    const out = new Uint8Array(n * 64 * 64 * 3);
    for (let f = 0; f < n; f++) {
      const pic = at(f / RATE);
      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++) out.set(pic(x, y), ((f * 64 + y) * 64 + x) * 3);
    }
    return out;
  };
  const plate =
    (base: number): Pic =>
    (x, y) => {
      const v = base + (((x >> 3) * 7 + (y >> 3) * 13) % 5) * 12 - 24;
      return [v, v, v + 10];
    };
  const wide = (x: number, y: number) => {
    const v = 128 + 90 * Math.sin(x / 9) * Math.cos(y / 11);
    return [v, v * 0.8, 255 - v].map(Math.round);
  };
  const near = (got: number[], want: number[]) => {
    expect(got).toHaveLength(want.length);
    want.forEach((w, i) => expect(Math.abs(got[i]! - w)).toBeLessThan(0.3));
  };

  // Still plate, a stroke drawing on 2-3 s, a hold, a square appearing at 5 s, a hold to 7 s.
  const bg = plate(70);
  const drawOn = frames(7, (t) => (x, y) => {
    if (y >= 16 && y < 32 && t >= 2 && x < Math.min(1, t - 2) * 64) return [240, 230, 220];
    if (t >= 5 && x >= 40 && x < 56 && y >= 40 && y < 56) return [220, 60, 60];
    return bg(x, y);
  });

  test("a stroke drawing on and a shape appearing give two beats", () => {
    near(findBeats(drawOn, RATE, []), [2, 5]);
  });

  test("two runs give identical beats", () => {
    expect(findBeats(drawOn, RATE, [])).toEqual(findBeats(drawOn, RATE, []));
  });

  test("a steady slow pan or zoom gives none", () => {
    const pan = frames(10, (t) => (x, y) => wide(x + t * 4, y));
    expect(findBeats(pan, RATE, [])).toEqual([]);
    const zoom = frames(10, (t) => (x, y) => {
      const s = 1 + 0.04 * t;
      return wide(40 + (x - 32) / s, 30 + (y - 32) / s);
    });
    expect(findBeats(zoom, RATE, [])).toEqual([]);
  });

  test("a hard cut is not also a beat", () => {
    const other = plate(170);
    const cut = frames(6, (t) => (t < 3 ? bg : other));
    expect(findBeats(cut, RATE, [3])).toEqual([]);
  });

  test("a shape appearing mid-shot in 0.6 s shots gives one beat per shot", () => {
    const cuts = [0.6, 1.2, 1.8, 2.4];
    const plates = [40, 80, 120, 160, 200].map(plate);
    const short = frames(3, (t) => {
      const shot = cuts.filter((c) => c <= t).length;
      const inShot = t - (shot > 0 ? cuts[shot - 1]! : 0);
      return (x, y) =>
        inShot >= 0.3 && x >= 20 && x < 40 && y >= 20 && y < 40
          ? [250, 40, 90]
          : plates[shot]!(x, y);
    });
    near(findBeats(short, RATE, cuts), [0.375, 0.875, 1.375, 2.125, 2.625]);
  });

  test("a bright card bursting onto a constantly moving picture gives one beat", () => {
    const busy = frames(
      4,
      (t) => (x, y) =>
        t >= 2 && x >= 16 && x < 48 && y >= 16 && y < 48 ? [250, 250, 240] : wide(x + t * 8, y),
    );
    near(findBeats(busy, RATE, []), [1.875]);
  });

  test("onsets less than half a second apart merge into the first", () => {
    const twice = frames(4, (t) => (x, y) => {
      if (t >= 1.5 && x >= 0 && x < 24 && y >= 0 && y < 24) return [240, 230, 220];
      if (t >= 1.75 && x >= 40 && x < 64 && y >= 40 && y < 64) return [220, 60, 60];
      return bg(x, y);
    });
    near(findBeats(twice, RATE, []), [1.375]);
  });

  test("shot timing caps hold and cut gap at a quarter of short shots", () => {
    expect(beatShotTiming([], 2, 10, RATE)).toEqual({ hold: 2, gap: 0.75 });
    expect(beatShotTiming([1, 1.8], 1.4, 10, RATE)).toEqual({ hold: 1, gap: 0.2 });
    expect(beatShotTiming([1], 0.5, 2, RATE).gap).toBe(0.25);
  });

  test("a beat step is an onset from stillness when quiet, a burst when busy", () => {
    const step = { moving: 20, active: 20, onsets: 16, change: 25 };
    expect(isBeatStep(step, 0, Infinity)).toBe(true);
    expect(isBeatStep({ ...step, onsets: 15 }, 0, Infinity)).toBe(false);
    expect(isBeatStep({ ...step, moving: 160 }, 0, Infinity)).toBe(false);
    expect(isBeatStep(step, 0.25, 12.5)).toBe(true);
    expect(isBeatStep(step, 0.25, 13)).toBe(false);
    expect(isBeatStep({ ...step, change: 19 }, 0.25, 1)).toBe(false);
  });
});

describe("flat-colour elements", () => {
  const W = 480;
  const H = 270;
  const RATE = 15;
  const colour = (hex: string, r: number, g: number, b: number) => ({
    hex,
    lab: rgbToLab(r, g, b),
  });
  const colours = [colour("#102040", 16, 32, 64), colour("#e03030", 224, 48, 48)];
  const background = new Uint8Array(W * H * 3);
  for (let p = 0; p < W * H; p++) background.set([16, 32, 64], p * 3);
  // Red wherever `inside` holds, tested only within [x0, x1) x [y0, y1) to keep the tests fast.
  const paint = (
    [x0, y0, x1, y1]: number[],
    inside: (x: number, y: number) => boolean = () => true,
  ) => {
    const rgb = background.slice();
    for (let y = Math.max(0, y0!); y < Math.min(H, y1!); y++)
      for (let x = Math.max(0, x0!); x < Math.min(W, x1!); x++)
        if (inside(x + 0.5, y + 0.5)) rgb.set([224, 48, 48], (y * W + x) * 3);
    return rgb;
  };
  const square = (x: number, y = 100, side = 60) => paint([x, y, x + side, y + side]);
  const run = (frames: Uint8Array[], cutsS: number[] = []) => {
    const tracker = createElementTracker({
      width: W,
      height: H,
      rate: RATE,
      durationS: frames.length / RATE,
      cutsS,
      colours,
    });
    for (const f of frames) tracker.push(f);
    return tracker.finish();
  };
  // 5 still frames at x=40, 15 frames easing out to x=340, then 10 still.
  const slide = () =>
    Array.from({ length: 30 }, (_, f) => {
      const u = Math.min(1, Math.max(0, (f - 5) / 15));
      return square(Math.round(40 + 300 * (1 - (1 - u) ** 2)));
    });

  test("a square sliding with ease-out is one element with its start and end boxes", () => {
    const shots = run(slide());
    expect(shots).toHaveLength(1);
    const [el] = shots[0]!.elements;
    expect(shots[0]!.elements).toHaveLength(1);
    expect(el!.colour).toBe("#e03030");
    expect(el!.keys[0]!.box).toEqual([83, 370, 208, 593]);
    expect(el!.keys.at(-1)!.box).toEqual([708, 370, 833, 593]);
    expect(el!.keys.length).toBeLessThanOrEqual(5);
    expect(el!.easing).toBe("ease-out");
    expect([el!.fromS, el!.toS]).toEqual([0, 1.933]);
  });

  test("an overshoot followed by a slow drift still reads back-out", () => {
    const backOut = (u: number) => 1 + 2.70158 * (u - 1) ** 3 + 1.70158 * (u - 1) ** 2;
    // Moves right over 10 frames, then drifts on for 30, as a ring that springs back and floats.
    const slideThenDrift = (ease: (u: number) => number) =>
      run(
        Array.from({ length: 40 }, (_, f) => {
          const x = 40 + 200 * ease(Math.min(1, f / 10)) + 3 * Math.max(0, f - 10);
          return square(Math.round(x));
        }),
      )[0]!.elements[0]!.easing;
    expect(slideThenDrift(backOut)).toBe("back-out");
    expect(slideThenDrift((u) => 1 - (1 - u) ** 2)).not.toBe("back-out");
    // A box thrown off for one frame is not a spring-back.
    const spiked = slide();
    spiked[12] = square(200);
    expect(run(spiked)[0]!.elements[0]!.easing).not.toBe("back-out");
  });

  test("a ring of dots scaling up is one element with a growing box", () => {
    const frames = Array.from({ length: 20 }, (_, f) => {
      const r = 30 + 2.5 * f;
      const dot = r / 5;
      const centres = Array.from({ length: 12 }, (_, i) => [
        240 + r * Math.cos((i * Math.PI) / 6),
        135 + r * Math.sin((i * Math.PI) / 6),
      ]);
      const reach = Math.ceil(r + dot) + 1;
      return paint([240 - reach, 135 - reach, 240 + reach, 135 + reach], (x, y) =>
        centres.some(([cx, cy]) => (x - cx!) ** 2 + (y - cy!) ** 2 <= dot ** 2),
      );
    });
    const shots = run(frames);
    expect(shots[0]!.elements).toHaveLength(1);
    const el = shots[0]!.elements[0]!;
    const width = (b: number[]) => b[2]! - b[0]!;
    expect(width(el.keys[0]!.box)).toBeLessThan(width(el.keys.at(-1)!.box));
    // Last frame: r = 77.5, dots 15.5 wide, so x from 147 to 333 px.
    expect(Math.abs(el.keys.at(-1)!.box[0] - 306)).toBeLessThanOrEqual(4);
    expect(Math.abs(el.keys.at(-1)!.box[2] - 694)).toBeLessThanOrEqual(4);
    expect(el.centroid).toEqual([500, 500]);
  });

  const repeat = (frame: Uint8Array, n = 40) => Array.from({ length: n }, () => frame);
  const surfaceOf = (frames: Uint8Array[], keep?: (shot: number) => boolean) => {
    const tracker = createElementTracker({
      width: W,
      height: H,
      rate: RATE,
      durationS: frames.length / RATE,
      cutsS: [],
      colours,
    });
    for (const f of frames) tracker.push(f);
    tracker.finish();
    return tracker.surface(keep);
  };
  // Fixed-seed luma noise on every pixel.
  const grainy = (rgb: Uint8Array) => {
    let seed = 1;
    const out = rgb.slice();
    for (let p = 0; p < W * H; p++) {
      seed = (seed * 48271) % 2147483647;
      const d = (seed % 13) - 6;
      for (let c = 0; c < 3; c++) out[p * 3 + c] = Math.min(255, Math.max(0, out[p * 3 + c]! + d));
    }
    return out;
  };

  test("long thin lines give a stroke width; blocks and letter-sized marks don't", () => {
    const lines = paint([40, 60, 440, 64]);
    for (let y = 150; y < 154; y++)
      for (let x = 40; x < 440; x++) lines.set([224, 48, 48], (y * W + x) * 3);
    const reading = surfaceOf(repeat(lines));
    expect(reading.strokeWidthPermille).toBeGreaterThan(13);
    expect(reading.strokeWidthPermille).toBeLessThan(16);
    expect(reading.grain).toBeUndefined();
    expect(surfaceOf(repeat(square(100)))).toEqual({});
    expect(surfaceOf(repeat(paint([100, 100, 104, 130])))).toEqual({});
    expect(surfaceOf(repeat(lines), () => false)).toEqual({});
  });

  test("grain on the background is read; flat and smooth-gradient ones aren't", () => {
    expect(surfaceOf(repeat(grainy(square(100))))).toEqual({ grain: true });
    expect(surfaceOf(repeat(background))).toEqual({});
    const smooth = background.slice();
    for (let p = 0; p < W * H; p++) smooth[p * 3 + 2] = 48 + Math.round(((p % W) * 32) / W);
    expect(surfaceOf(repeat(smooth))).toEqual({});
  });

  test("motion timing needs enough moves and starts", () => {
    const element = (fromS: number) =>
      ({
        fromS,
        motions: [{ channel: "position", fromS, toS: fromS + 0.4 }],
      }) as unknown as ShotElements["elements"][number];
    const shot = (starts: number[]) => [
      { shot: 0, startS: 0, endS: 5, elements: starts.map(element) },
    ];
    expect(motionTiming(shot([0.2, 0.4, 0.6, 0.8, 1]))).toEqual({
      moveSeconds: 0.4,
      gapSeconds: 0.2,
    });
    expect(motionTiming(shot([0.2, 0.4]))).toEqual({});
  });

  test("a hard cut starts new elements", () => {
    const frames = Array.from({ length: 30 }, () => square(100));
    const shots = run(frames, [1]);
    expect(shots.map((s) => [s.shot, s.startS, s.endS])).toEqual([
      [0, 0, 1],
      [1, 1, 2],
    ]);
    expect(shots[1]!.elements[0]!.fromS).toBe(1);
    expect(shots[0]!.elements[0]!.toS).toBeLessThan(1);
  });

  test("two runs give identical output", () => {
    expect(JSON.stringify(run(slide()))).toBe(JSON.stringify(run(slide())));
  });

  const still = (frame: Uint8Array) => Array.from({ length: 5 }, () => frame);
  const boxes = (frames: Uint8Array[]) => run(frames)[0]?.elements.map((e) => e.box) ?? [];

  test("a U whose arms only meet at the bottom is one element", () => {
    // Arms 100 px apart, far past the grouping gap, so only the labelling can join them.
    const u = paint([100, 60, 260, 200], (x, y) => x < 130 || x > 230 || y > 170);
    expect(boxes(still(u))).toEqual([[208, 222, 542, 741]]);
  });

  test("two blocks first joined by a run below merge under the left one", () => {
    // The right block starts higher, so it is labelled first; the bar below joins both sets.
    const shape = paint([100, 40, 300, 160], (x, y) => (x < 150 && y > 60) || x > 250 || y > 140);
    expect(boxes(still(shape))).toEqual([[208, 148, 625, 593]]);
  });

  test("plates, edge bars and specks are not elements", () => {
    expect(boxes(still(paint([0, 0, 400, 200])))).toEqual([]);
    expect(boxes(still(paint([0, 0, W, 20])))).toEqual([]);
    expect(boxes(still(paint([200, 100, 202, 102])))).toEqual([]);
    // Two edges is still an element.
    expect(boxes(still(paint([0, 0, 60, 60])))).toEqual([[0, 0, 125, 222]]);
  });

  test("the most common colour is the background, whatever its index", () => {
    const flipped = colours.slice().reverse();
    const tracker = createElementTracker({
      width: W,
      height: H,
      rate: RATE,
      durationS: 5 / RATE,
      cutsS: [],
      colours: flipped,
    });
    for (const f of still(square(100))) tracker.push(f);
    const [el] = tracker.finish()[0]!.elements;
    expect(el!.colour).toBe("#e03030");
  });

  test("a grid of small dots is one element with a count", () => {
    const dots = paint([100, 80, 300, 180], (x, y) => (x - 100) % 40 < 10 && (y - 80) % 40 < 10);
    const [el] = run(still(dots))[0]!.elements;
    expect(run(still(dots))[0]!.elements).toHaveLength(1);
    expect(el!.count).toBe(15);
  });

  test("a grid of mixed-colour dots is one element", () => {
    const frame = paint([100, 80, 300, 180], (x, y) => (x - 100) % 40 < 10 && (y - 80) % 40 < 10);
    for (let p = 0; p < W * H; p++)
      if (frame[p * 3] === 224 && Math.floor(((p % W) - 100) / 40) % 2)
        frame.set([240, 240, 240], p * 3);
    const tracker = createElementTracker({
      width: W,
      height: H,
      rate: RATE,
      durationS: 5 / RATE,
      cutsS: [],
      colours: [...colours, colour("#f0f0f0", 240, 240, 240)],
    });
    for (const f of still(frame)) tracker.push(f);
    const { elements } = tracker.finish()[0]!;
    expect(elements.map((e) => [e.colour, e.count])).toEqual([["#e03030", 15]]);
  });

  test("a slanted hairline is one element", () => {
    const line = paint([100, 60, 220, 180], (x, y) => Math.floor(x - 100) === Math.floor(y - 60));
    expect(boxes(still(line))).toEqual([[208, 222, 458, 667]]);
  });

  test("a track that breaks for a few frames re-joins", () => {
    const gone = (n: number) => [
      ...still(square(100)),
      ...Array.from({ length: n }, () => background),
      ...still(square(100)),
    ];
    expect(run(gone(4))[0]!.elements).toHaveLength(1);
    expect(run(gone(8))[0]!.elements).toHaveLength(2);
  });

  test("a fade-out is reported as an opacity motion", () => {
    const frames = Array.from({ length: 15 }, (_, f) => {
      const a = 1 - 0.4 * Math.min(1, Math.max(0, (f - 4) / 6));
      const rgb = square(100);
      for (let p = 0; p < W * H; p++)
        if (rgb[p * 3] === 224)
          rgb.set([16 + a * 208, 32 + a * 16, 64 - a * 16].map(Math.round), p * 3);
      return rgb;
    });
    const fade = run(frames)[0]!.elements[0]!.motions?.find((m) => m.channel === "opacity");
    expect(fade?.from).toBe(1);
    expect(Math.abs((fade!.to as number) - 0.6)).toBeLessThan(0.05);
  });

  test("range keeps what is visible in it, and the compact list caps at 8 with no tracking detail", () => {
    const frames = Array.from({ length: 30 }, (_, f) =>
      paint([0, 0, W, H], (x, y) => {
        const i = Math.floor((x - 20) / 45);
        const inRow = y > 40 && y < 64 && (x - 20) % 45 < 24;
        return (i >= 0 && i < 10 && inRow) || (f >= 20 && x > 200 && x < 260 && y > 150 && y < 210);
      }),
    );
    const shots = run(frames);
    expect(shots[0]!.elements).toHaveLength(11);
    expect(elementsInRange(shots, 0, 1)[0]!.elements).toHaveLength(10);
    expect(elementsInRange(shots, 5, 6)).toEqual([]);
    const top = topElements(run(slide())).shots;
    expect(topElements(shots).shots[0]!.elements).toHaveLength(8);
    expect(run(slide())[0]!.elements[0]!.motions?.[0]?.channel).toBe("position");
    expect(top[0]!.elements[0]).not.toHaveProperty("motions");
    const dots = paint([100, 80, 300, 180], (x, y) => (x - 100) % 40 < 10 && (y - 80) % 40 < 10);
    expect(topElements(run(still(dots))).shots[0]!.elements[0]!.count).toBe(15);
  });

  // `count` shapes, biggest first as finish() returns them; shape i is visible for `span(i)`.
  const shotOf = (
    shot: number,
    startS: number,
    endS: number,
    count: number,
    span: (i: number) => [number, number],
    keys: ElementKey[] = [],
  ): ShotElements => ({
    shot,
    startS,
    endS,
    elements: Array.from({ length: count }, (_, i) => ({
      colour: "#e03030",
      box: [0, 0, 100, 100],
      centroid: [50, 50],
      area: 1000 - i,
      atS: span(i)[0],
      fromS: span(i)[0],
      toS: span(i)[1],
      keys,
    })),
  });
  const areas = (shots: ShotElements[]) => shots.flatMap((s) => s.elements.map((e) => e.area));

  test("a long single shot lists shapes from every stretch, each once, biggest first", () => {
    // 20 big shapes in the first 5 s, one of them held to the end, then 10 small ones in each later 5 s.
    const long = shotOf(0, 0, 30, 70, (i) => {
      if (i === 0) return [0, 30];
      if (i < 20) return [0, 4];
      const from = 5 + 5 * Math.floor((i - 20) / 10);
      return [from + 1, from + 4];
    });
    const { shots, total, leftOut } = topElements([long]);
    const listed = areas(shots);
    for (let from = 0; from < 30; from += 5)
      expect(elementsInRange(shots, from, from + 5)[0]!.elements).toHaveLength(8);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).toEqual([...listed].sort((a, b) => b - a));
    expect(listed).toHaveLength(8 + 5 * 7);
    expect([total, leftOut]).toEqual([70, 27]);
  });

  test("a shot under 10 s keeps its 8 biggest, whenever they show", () => {
    const short = shotOf(0, 3, 12.9, 12, (i) => (i < 10 ? [3, 5] : [11, 12]));
    expect(topElements([short])).toEqual({
      shots: [{ ...short, elements: short.elements.slice(0, 8) }],
      total: 12,
      leftOut: 4,
    });
  });

  const fullKeys = Array.from({ length: 5 }, (_, i): ElementKey => ({
    t: 10.123 + i,
    box: [101, 202, 303, 404 + i],
  }));
  const chars = (shots: ShotElements[]) => JSON.stringify(shots).length;

  test("a film's shape list stays within its size, trimming every shot evenly before dropping any", () => {
    const film = (cuts: number, each = 8) =>
      Array.from({ length: cuts }, (_, k) => shotOf(k, k, k + 1, each, () => [k, k + 1], fullKeys));
    // The most shots whose 8 shapes all fit: listed whole, and one more shot costs each its smallest.
    let cuts = 1;
    while (chars(film(cuts + 1)) <= MAX_LISTED_CHARS) cuts++;
    expect(topElements(film(cuts))).toEqual({ shots: film(cuts), total: cuts * 8, leftOut: 0 });
    const over = topElements(film(cuts + 1));
    expect(over).toEqual({ shots: film(cuts + 1, 7), total: (cuts + 1) * 8, leftOut: cuts + 1 });
    // Too many shots for one shape each: whole shapes go until the rest fits.
    const crowded = topElements(film(500));
    const listed = areas(crowded.shots).length;
    expect(crowded.shots).toEqual(film(listed, 1));
    expect(chars(crowded.shots)).toBeLessThanOrEqual(MAX_LISTED_CHARS);
    expect(chars(film(listed + 1, 1))).toBeGreaterThan(MAX_LISTED_CHARS);
    expect([crowded.total, crowded.leftOut]).toEqual([4000, 4000 - listed]);
  });

  test("a range's shape list keeps the biggest that fit, sized without the tracking detail", () => {
    const span = (i: number): [number, number] => (i < 490 ? [0, 2] : [3, 4]);
    const busy = (count: number) => shotOf(0, 0, 4, count, span, fullKeys);
    const tracked = busy(500);
    for (const e of tracked.elements) {
      e.rotation = 45;
      e.motions = [{ channel: "rotation", fromS: 0, toS: 2, from: 0, to: 45, easing: "linear" }];
    }
    const { shots, total, leftOut } = rangeElements([tracked], 0, 2);
    const listed = areas(shots).length;
    expect(shots).toEqual([busy(listed)]);
    expect(chars(shots)).toBeLessThanOrEqual(MAX_LISTED_CHARS);
    expect(chars([busy(listed + 1)])).toBeGreaterThan(MAX_LISTED_CHARS);
    expect([total, leftOut]).toEqual([490, 490 - listed]);
  });

  describe("busiestStretch", () => {
    const film = (...groups: [count: number, fromS: number, toS: number][]) =>
      groups.map(([count, fromS, toS]) => shotOf(0, 0, 10, count, () => [fromS, toS]));

    test("picks a burst over a bigger group that stays", () => {
      const at = busiestStretch(film([30, 0, 10], [10, 6.1, 6.6]), 0, 10)!;
      expect(at.startS).toBeLessThanOrEqual(6.1);
      expect(at.endS).toBeGreaterThanOrEqual(6.6);
      expect(at.endS - at.startS).toBeCloseTo(1);
    });

    test("stays inside the span at both ends", () => {
      expect(busiestStretch(film([5, 0, 0.2]), 0, 10)).toEqual({ startS: 0, endS: 1 });
      const late = busiestStretch(film([5, 9.9, 10.123]), 0.004, 10.123)!;
      expect(late.endS).toBeLessThanOrEqual(10.123);
      expect(late.startS).toBeCloseTo(9.12);
      expect(busiestStretch(film([5, 0, 0.1]), 0.004, 0.9)!.startS).toBe(0.004);
    });

    test("takes the earliest of equals and counts a shape seen in one frame", () => {
      expect(busiestStretch(film([5, 2, 2.5], [5, 7, 7.5]), 0, 10)!.endS).toBeLessThan(4);
      expect(busiestStretch(film([1, 8, 8]), 0, 10)).toEqual({ startS: 7, endS: 8 });
    });

    test("names nothing when the span is already short", () => {
      expect(busiestStretch(film([5, 1, 1.2]), 1, 1.2)).toBeUndefined();
      expect(busiestStretch(film([5, 0.6, 0.8]), 0.6, 0.8)).toBeUndefined();
      expect(busiestStretch(film([5, 1, 1.2]), 1, 1.3)).toEqual({ startS: 1, endS: 1.2 });
    });
  });

  test("a range's list too long loses keys before shapes", () => {
    // Keys on a bent path, so none can be dropped as straight.
    const keys = Array.from({ length: 12 }, (_, i): ElementKey => ({
      t: 10.123 + i,
      box: [101 + i * i, 202, 303 + i * i, 404],
    }));
    const busy = (count: number) => [shotOf(0, 0, 4, count, () => [0, 2], keys)];
    expect(rangeElements(busy(10), 0, 2).shots).toEqual(busy(10));
    const count = 60;
    expect(chars(busy(count))).toBeGreaterThan(MAX_LISTED_CHARS);
    const { shots, leftOut } = rangeElements(busy(count), 0, 2);
    expect(leftOut).toBe(0);
    for (const e of shots[0]!.elements) {
      expect(e.keys).toHaveLength(5);
      expect([e.keys[0], e.keys[4]]).toEqual([keys[0], keys[11]]);
    }
  });

  test("a range's moves take only the room left, biggest shapes first, and never cost a shape", () => {
    const move = {
      of: "position",
      fromS: 10.123,
      toS: 10.456,
      by: [310, -120],
      reach: [54, 80, 93],
      easing: "easeIn",
      misfit: 0.11,
    } as const;
    const keys: ElementKey[] = [{ t: 10.123, box: [101, 202, 303, 404] }];
    const film = (count: number, moves: number) => {
      const shot = shotOf(0, 0, 4, count, () => [0, 2], keys);
      return [
        { ...shot, elements: shot.elements.map((e) => ({ ...e, moves: Array(moves).fill(move) })) },
      ];
    };
    const roomy = rangeElements(film(10, 2), 0, 2);
    expect(roomy.movesLeftOut).toBe(0);
    expect(roomy.shots).toEqual(film(10, 2));
    const crowded = rangeElements(film(120, 2), 0, 2);
    const [listed] = crowded.shots;
    expect(chars(crowded.shots)).toBeLessThanOrEqual(MAX_LISTED_CHARS);
    const withMoves = listed!.elements.filter((e) => e.moves);
    expect(withMoves.length).toBeGreaterThan(0);
    expect(crowded.movesLeftOut).toBe(listed!.elements.length - withMoves.length);
    expect(crowded.movesLeftOut).toBeGreaterThan(0);
    const areas = (some: typeof withMoves) => some.map((e) => e.area);
    expect(Math.min(...areas(withMoves))).toBeGreaterThanOrEqual(
      Math.max(...areas(listed!.elements.filter((e) => !e.moves))),
    );
    // The shapes themselves are the ones a list without moves would hold.
    const plain = rangeElements(film(120, 0), 0, 2).shots[0]!.elements;
    expect(listed!.elements.map(({ moves: _moves, ...e }) => e)).toEqual(
      plain.map(({ moves: _moves, ...e }) => e),
    );
    expect(topElements(film(3, 2)).shots[0]!.elements.some((e) => e.moves)).toBe(false);
  });

  test("a close reading keeps a shape seen in every frame of a shot of two", () => {
    const frames = [square(40), square(60), background, background];
    const read = (close: boolean) => {
      const tracker = createElementTracker({
        width: W,
        height: H,
        rate: RATE,
        durationS: frames.length / RATE,
        cutsS: [2 / RATE],
        colours,
        close,
      });
      for (const f of frames) tracker.push(f);
      return tracker.finish().map((s) => [s.shot, s.elements.length]);
    };
    expect(read(false)).toEqual([]);
    expect(read(true)).toEqual([[0, 1]]);
  });

  test("an element's easing is the easing of the motion that changes it more", () => {
    // Slides 300 px easing out while growing 30 px at a steady rate, then the other way round.
    const clip = (travel: number, growth: number) =>
      Array.from({ length: 30 }, (_, f) => {
        const u = Math.min(1, Math.max(0, (f - 5) / 15));
        const eased = 1 - (1 - u) ** 2;
        const [x, side] = [Math.round(40 + travel * eased), Math.round(40 + growth * u)];
        return paint([x, 40, x + side, 40 + side], () => true);
      });
    for (const [frames, channel] of [
      [clip(300, 30), "position"],
      [clip(20, 150), "size"],
    ] as const) {
      const el = run([...frames])[0]!.elements[0]!;
      const motion = (name: string) => el.motions?.find((m) => m.channel === name);
      expect(motion("position")).toBeDefined();
      expect(motion("size")).toBeDefined();
      expect(el.easing).toBe(motion(channel)!.easing);
    }
  });

  test("a short smooth slide reports its position motion's easing", () => {
    const frames = Array.from({ length: 30 }, (_, f) => {
      const u = Math.min(1, Math.max(0, (f - 5) / 15));
      return square(Math.round(40 + 30 * u * u * (3 - 2 * u)));
    });
    const el = run(frames)[0]!.elements[0]!;
    expect(el.motions?.map((m) => [m.channel, m.easing])).toEqual([["position", "ease-in-out"]]);
    expect(el.easing).toBe("ease-in-out");
  });

  test("easing fit tells overshoot and bounce apart from plain curves", () => {
    const times = Array.from({ length: 16 }, (_, i) => i / 15);
    const bounce = [
      0, 0.034, 0.134, 0.303, 0.538, 0.84, 0.91, 0.79, 0.754, 0.785, 0.884, 0.985, 0.943, 0.97,
      0.99, 1,
    ];
    expect(fitEasing(bounce, times)).toBe("bounce");
    const overshoot = times.map((u) => 1 + 2.70158 * (u - 1) ** 3 + 1.70158 * (u - 1) ** 2);
    expect(fitEasing(overshoot, times)).toBe("back-out");
  });
});

describe("camera moves", () => {
  test("parseTrf reads each frame's fields as content motion", () => {
    const trf = [
      "VID.STAB 1",
      "#      accuracy = 15",
      "Frame 1 (List 0 [])",
      "Frame 2 (List 2 [(LM 1 -2 100 50 112 0.88 0.52),(LM 0 3 200 60 112 0.88 1.7)])",
    ].join("\n");
    expect(parseTrf(trf)).toEqual([
      [],
      [
        { dx: -1, dy: 2, x: 100, y: 50 },
        { dx: 0, dy: -3, x: 200, y: 60 },
      ],
    ]);
  });

  test("fitSimilarity recovers zoom, rotation and shift past outliers", () => {
    const [cx, cy, zoom, angle] = [320, 180, 1.01, (0.5 * Math.PI) / 180];
    const [a, b] = [zoom * Math.cos(angle) - 1, zoom * Math.sin(angle)];
    const fields = [];
    for (let j = 0; j < 6; j++)
      for (let i = 0; i < 8; i++) {
        const [x, y] = [40 + i * 80, 30 + j * 60];
        fields.push({
          x,
          y,
          dx: a * (x - cx) - b * (y - cy) + 3,
          dy: b * (x - cx) + a * (y - cy) - 2,
        });
      }
    fields[5]!.dx += 40;
    fields[20]!.dy -= 30;
    const step = fitSimilarity(fields, cx, cy)!;
    expect(step.a).toBeCloseTo(a, 4);
    expect(step.b).toBeCloseTo(b, 4);
    expect(step.tx).toBeCloseTo(3, 2);
    expect(step.ty).toBeCloseTo(-2, 2);
    expect(fitSimilarity(fields.slice(0, 5), cx, cy)).toBeNull();
  });

  const still: Step = { a: 0, b: 0, tx: 0, ty: 0 };
  const moves = (steps: (Step | null)[], cutsS: number[], flat: boolean[]) =>
    cameraMoves({ steps, rate: 6, width: 640, height: 360, cutsS, durationS: 3.5, flat });

  test("cameraMoves composes a pan into five keys per shot and skips flat shots", () => {
    const pan = Array.from({ length: 20 }, () => ({ ...still, tx: 2 }));
    const shots = moves(pan, [1.5], [false, true]);
    expect(shots).toHaveLength(1);
    expect(shots[0]!.shot).toBe(0);
    expect(shots[0]!.keys.map((k) => [k.t, k.x, k.y, k.scale, k.rotation])).toEqual([
      [0, 0, 0, 1000, 0],
      [0.333, 6, 0, 1000, 0],
      [0.667, 13, 0, 1000, 0],
      [1, 19, 0, 1000, 0],
      [1.333, 25, 0, 1000, 0],
    ]);
    expect(shots[0]!.easing).toBe("linear");
  });

  test("cameraMoves drops steps across a cut and leaves still shots out", () => {
    const jump = Array.from({ length: 20 }, (_, i) => (i === 8 ? { ...still, tx: 500 } : still));
    expect(moves(jump, [1.5], [false, false])).toEqual([]);
    expect(
      moves(
        Array.from({ length: 20 }, () => null),
        [],
        [false],
      ),
    ).toEqual([]);
  });
});

describe("camera moves with the pinned FFmpeg", () => {
  let tools: Tools;
  let dir: string;
  const camera: Record<string, ReferenceMeasure["camera"]> = {};

  beforeAll(async () => {
    tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    dir = mkdtempSync(join(tmpdir(), "ummea-camera-"));
    // Blobs of hashed colour, big enough to survive the 64x64 measure frames, so the shot is not flat.
    const texture = join(dir, "texture.png");
    const hash = (k: number) => `128+127*sin(X*${12.9898 * k}+Y*${78.233 / k})`;
    const blobs = `geq=r='${hash(1)}':g='${hash(2)}':b='${hash(3)}',scale=1280:720:flags=bicubic`;
    const plate = "color=c=black:s=64x36:d=1,format=rgb24";
    await runFfmpeg(
      tools.ffmpeg,
      ["-f", "lavfi", "-i", plate, "-vf", blobs, "-frames:v", "1", "-y", texture],
      { label: "fixture" },
    );
    const clip = async (name: string, input: string[], filter: string) => {
      const out = join(dir, `${name}.mp4`);
      const encode = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-y", out];
      await runFfmpeg(tools.ffmpeg, [...input, "-vf", filter, ...encode], { label: "fixture" });
      const { measure } = await measureReference(tools.ffmpeg, out, {
        durationS: 2,
        elements: { width: 640, height: 360 },
        tmpDir: dir,
        decode: "cpu",
      });
      camera[name] = measure.camera;
    };
    const still = ["-loop", "1", "-framerate", "25", "-t", "2", "-i", texture];
    await Promise.all([
      // Content grows about 14% by the last sampled frame.
      clip(
        "zoom",
        still,
        "zoompan=z='1+0.003*on':d=1:s=640x360:fps=25:x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2'",
      ),
      // Content slides left 60 px a second of 640, about 170 permille by the last sampled frame.
      clip("pan", still, "crop=640:360:x='100+60*t':y=180"),
      clip("still", still, "crop=640:360:x=100:y=180"),
      clip(
        "flat",
        ["-f", "lavfi", "-i", "color=c=0x203040:s=640x360:r=25:d=2"],
        "drawbox=x='40+100*t':y=100:w=120:h=120:color=0xe03030:t=fill",
      ),
    ]);
  }, 30_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("a slow zoom-in reads as scale growing to roughly the known amount", () => {
    const [shot] = camera.zoom!;
    expect(camera.zoom).toHaveLength(1);
    const last = shot!.keys.at(-1)!;
    expect(last.scale).toBeGreaterThan(1080);
    expect(last.scale).toBeLessThan(1220);
    expect(Math.abs(last.rotation)).toBeLessThan(1);
  });

  test("a pan reads as content moving left by roughly the known amount", () => {
    const [shot] = camera.pan!;
    expect(camera.pan).toHaveLength(1);
    const last = shot!.keys.at(-1)!;
    expect(last.x).toBeLessThan(-110);
    expect(last.x).toBeGreaterThan(-240);
    expect(Math.abs(last.y)).toBeLessThan(20);
    expect(Math.abs(last.scale - 1000)).toBeLessThan(20);
  });

  test("a still textured shot and a flat plate with a moving box have no camera move", () => {
    expect(camera.still).toEqual([]);
    expect(camera.flat).toEqual([]);
  });
});

describe("camera pass fallbacks", () => {
  // Grey frames for every output; the camera branch behaves like an FFmpeg without fileformat or without vidstab.
  const fake =
    (mode: "old" | "none", runs: string[]): Runner =>
    async (_exe, args) => {
      const joined = args.join(" ");
      runs.push(
        joined.includes("vidstabdetect") ? (joined.includes("fileformat") ? "ff" : "vs") : "plain",
      );
      if (joined.includes("vidstabdetect")) {
        if (mode === "none")
          throw new FfmpegError("failed", "failed", "No such filter: 'vidstabdetect'", "exit");
        if (joined.includes("fileformat"))
          throw new FfmpegError("failed", "failed", "Option 'fileformat' not found", "exit");
        const result = joined.match(/result=(.*?):shakiness/)![1]!.replace(/\\/g, "");
        writeFileSync(result, "VID.STAB 1\nFrame 1 (List 0 [])\n");
      }
      const big = args.includes("rawvideo") && joined.includes("480");
      writeFileSync(args.at(-1)!, new Uint8Array(big ? 480 * 270 * 3 : 64 * 64 * 3).fill(128));
      noCutFrames(args.at(-1)!);
    };
  const measureWith = async (mode: "old" | "none") => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-camera-fallback-"));
    const runs: string[] = [];
    const lines: string[] = [];
    try {
      const { measure } = await measureReference("ffmpeg", join(dir, "x.mp4"), {
        durationS: 1,
        elements: { width: 640, height: 360 },
        tmpDir: dir,
        decode: "cpu",
        run: fake(mode, runs),
        log: (line) => lines.push(line),
      });
      return { measure, runs, lines };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("an FFmpeg without the fileformat option retries without it", async () => {
    const { measure, runs } = await measureWith("old");
    expect(runs.filter((r) => r !== "plain")).toEqual(["ff", "vs"]);
    expect(measure.camera).toEqual([]);
  });

  test("an FFmpeg without vidstabdetect still returns elements and leaves camera out", async () => {
    const { measure, lines } = await measureWith("none");
    expect(measure.elements).toEqual([]);
    expect(measure).not.toHaveProperty("camera");
    expect(lines).toContain("reference camera skipped: no vidstabdetect in this FFmpeg");
  });
});

describe("element motion tracks from a synthetic clip", () => {
  const W = 320;
  const H = 180;
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "ummea-motion-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // 2.4 s at 15 fps: a square sliding in with overshoot (frames 3-18), a circle with an off-centre hole
  // turning 270 degrees (frames 6-30), and a dot appearing at frame 24.
  function frame(f: number) {
    const rgb = new Uint8Array(W * H * 3);
    const u = Math.min(1, Math.max(0, (f - 3) / 15));
    const left = 20 + 160 * (1 + 2.70158 * (u - 1) ** 3 + 1.70158 * (u - 1) ** 2);
    const turn = (270 * Math.min(1, Math.max(0, (f - 6) / 24)) * Math.PI) / 180;
    const hole = [80 + 17 * Math.cos(turn), 125 + 17 * Math.sin(turn)];
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const [px, py] = [x + 0.5, y + 0.5];
        let colour = [16, 32, 64];
        if (px >= left && px < left + 40 && py >= 30 && py < 70) colour = [224, 48, 48];
        if (Math.hypot(px - 80, py - 125) <= 30 && Math.hypot(px - hole[0]!, py - hole[1]!) > 8)
          colour = [48, 192, 96];
        if (f >= 24 && Math.hypot(px - 250, py - 130) <= 8) colour = [240, 208, 32];
        rgb.set(colour, (y * W + x) * 3);
      }
    return rgb;
  }

  test("finds when each element appears, its easing and the circle's rotation", async () => {
    const tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    const raw = join(dir, "frames.rgb");
    writeFileSync(raw, Buffer.concat(Array.from({ length: 36 }, (_, f) => frame(f))));
    const clip = join(dir, "motion.mkv");
    await runFfmpeg(
      tools.ffmpeg,
      ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-r", "15", "-i", raw].concat([
        "-c:v",
        "ffv1",
        clip,
      ]),
      { label: "fixture" },
    );
    const measure = await readReference(clip, {
      tools,
      cacheDir: join(dir, "cache"),
      decode: "cpu",
      elements: true,
    });
    const elements = measure.elements!.flatMap((s) => s.elements);
    // The one element of a painted colour (blended edges may add thin shades of their own).
    const painted = (r: number, g: number, b: number) => {
      const lab = rgbToLab(r, g, b);
      const off = (hex: string) => {
        const c = rgbToLab(
          ...([1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as Lab),
        );
        return Math.hypot(c[0] - lab[0], c[1] - lab[1], c[2] - lab[2]);
      };
      const found = elements.filter((e) => off(e.colour) < 16);
      expect(found).toHaveLength(1);
      return found[0]!;
    };
    const square = painted(224, 48, 48);
    const circle = painted(48, 192, 96);
    const dot = painted(240, 208, 32);
    const appears = (e: typeof dot) => Math.round(e!.fromS * 15);
    expect(appears(square)).toBeLessThanOrEqual(1);
    expect(appears(circle)).toBeLessThanOrEqual(1);
    expect(Math.abs(appears(dot) - 24)).toBeLessThanOrEqual(1);
    const motion = (e: typeof dot, channel: string) =>
      e!.motions?.find((m) => m.channel === channel);
    expect(motion(square, "position")?.easing).toBe("back-out");
    expect(motion(square, "rotation")).toBeUndefined();
    expect(motion(circle, "position")).toBeUndefined();
    const turn = motion(circle, "rotation")!;
    expect(Math.abs((turn.to as number) - (turn.from as number) - 270)).toBeLessThan(10);
    expect(turn.easing).toBe("linear");
  });
});

describe("faint shapes", () => {
  const [W, H, RATE] = [480, 270, 15];
  const PAPER = [240, 236, 228];
  const RED = [224, 48, 48];
  type Paint = (x: number, y: number) => number[] | number | undefined;
  const paper = new Uint8Array(W * H * 3);
  for (let p = 0; p < paper.length; p += 3) paper.set(PAPER, p);
  // Paints inside [x0, y0, x1, y1] only, to keep the tests fast; a number darkens by that many levels.
  const draw = (paint: Paint, [x0, y0, x1, y1] = [0, 0, W, H], from = paper) => {
    const rgb = from.slice();
    for (let y = y0!; y < y1!; y++)
      for (let x = x0!; x < x1!; x++) {
        const p = paint(x + 0.5, y + 0.5);
        if (p === undefined) continue;
        const at = (y * W + x) * 3;
        for (let c = 0; c < 3; c++)
          rgb[at + c] = typeof p === "number" ? Math.round(rgb[at + c]! - p) : p[c]!;
      }
    return rgb;
  };
  // Soft shadow around a box: 20 levels at its edge, gone 8 px out, over 2.5 levels for the first 5.
  const shadow = (px: number, py: number, [x0, y0, x1, y1]: number[]) => {
    const dx = Math.max(x0! - px, 0, px - x1!);
    const dy = Math.max(y0! - py, 0, py - y1!);
    const d = Math.sqrt(dx * dx + dy * dy);
    return d > 0 && d < 8 ? 20 * (1 - d / 8) ** 2 : undefined;
  };
  const sheet = (left: number, top = 90, from = paper) =>
    draw(
      (x, y) => shadow(x, y, [left, top, left + 140, top + 90]),
      [left - 8, top - 8, left + 148, top + 98],
      from,
    );
  const slide = () => Array.from({ length: 30 }, (_, f) => sheet(40 + 8 * Math.min(f, 20)));
  const still = (frame: Uint8Array, n = 12) => Array.from({ length: n }, () => frame);
  const colours = [
    { hex: "#f0ece4", lab: rgbToLab(240, 236, 228) },
    { hex: "#e03030", lab: rgbToLab(224, 48, 48) },
  ];
  const run = (frames: Uint8Array[], faint = true, palette = colours) => {
    const tracker = createElementTracker({
      width: W,
      height: H,
      rate: RATE,
      durationS: frames.length / RATE,
      cutsS: [],
      colours: palette,
      ...(faint && { faint: () => true }),
    });
    for (const f of frames) tracker.push(f);
    return tracker.finish().flatMap((s) => s.elements);
  };
  const near = (box: number[], want: number[]) =>
    box.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThanOrEqual(5));

  test("a paper-coloured sheet sliding on paper is found by its shadow and tracked", () => {
    const found = run(slide());
    expect(found).toHaveLength(1);
    const [el] = found;
    expect(el!.faint).toBe("darker");
    expect(el).not.toHaveProperty("role");
    // The visible shadow reaches 5 px past the sheet.
    const at = (left: number) => [
      ((left - 5) * 1000) / W,
      (85 * 1000) / H,
      ((left + 145) * 1000) / W,
      (185 * 1000) / H,
    ];
    near(el!.keys[0]!.box, at(40));
    near(el!.keys.at(-1)!.box, at(200));
    const move = el!.motions!.find((m) => m.channel === "position")!;
    expect([move.easing, move.fromS]).toEqual(["linear", 0]);
    expect(Math.abs(move.toS - 20 / RATE)).toBeLessThanOrEqual(1 / RATE);
    // The shadow's own colour: darker than the paper, never a swatch.
    const red = Number.parseInt(el!.colour.slice(1, 3), 16);
    expect(red).toBeGreaterThan(220);
    expect(red).toBeLessThan(240);
    expect(run(slide(), false)).toEqual([]);
  });

  test("a thin line and a card around coloured text are found", () => {
    const line = run(still(draw(() => 12, [60, 100, 400, 102])));
    expect(line.map((e) => e.faint)).toEqual(["darker"]);
    const text = (x: number, y: number) =>
      x > 130 && x < 350 && y > 115 && y < 150 && (x - 130) % 12 < 7 ? RED : undefined;
    const card = run(still(draw((x, y) => text(x, y) ?? shadow(x, y, [120, 105, 360, 160]))));
    expect(card.filter((e) => e.faint)).toHaveLength(1);
    near(card.at(-1)!.box, [240, 370, 760, 611]);
  });

  test("a band seen for under 5 frames is not listed", () => {
    expect(run([...still(sheet(100), 4), ...still(paper, 8)])).toEqual([]);
  });

  test("plain, gradient and grainy backgrounds have none", () => {
    expect(run(still(paper))).toEqual([]);
    expect(run(still(draw((x) => (x * 40) / W)))).toEqual([]);
    let seed = 1;
    const grainy = (amount: number) => {
      const rgb = new Uint8Array(paper.length);
      for (let p = 0; p < rgb.length; p += 3) {
        seed = (seed * 48271) % 2147483647;
        const d = (seed % (2 * amount + 1)) - amount;
        for (let c = 0; c < 3; c++) rgb[p + c] = paper[p + c]! + d;
      }
      return rgb;
    };
    for (const amount of [4, 6, 12]) {
      const faint = (frames: Uint8Array[]) => run(frames).filter((e) => e.faint);
      expect(faint(still(grainy(amount), 6))).toEqual([]);
      expect(faint(Array.from({ length: 6 }, () => grainy(amount)))).toEqual([]);
    }
  });

  test("a coloured shape's drop shadow and a band already read by colour are not listed", () => {
    // Cast 6 px down and right.
    const box = [156, 96, 306, 186];
    const inside = (x: number, y: number) => x > 150 && x < 300 && y > 90 && y < 180;
    const block = run(still(draw((x, y) => (inside(x, y) ? RED : shadow(x, y, box)))));
    expect(block.map((e) => e.colour)).toEqual(["#e03030"]);
    const grey = [...colours, { hex: "#dad6ce", lab: rgbToLab(218, 214, 206) }];
    const bar = draw(() => 22, [100, 120, 380, 126]);
    expect(run(still(bar), true, grey).map((e) => [e.colour, e.faint])).toEqual([
      ["#dad6ce", undefined],
    ]);
  });

  test("a faint sheet leaves the suggested motion timing alone", async () => {
    const measureWith = async (withSheet: boolean) => {
      const dir = mkdtempSync(join(tmpdir(), "ummea-faint-timing-"));
      // Six red squares start 0.2 s apart and four slide: one move short of a reading, which the sheet would add.
      const big = Array.from({ length: 30 }, (_, f) => {
        let rgb = withSheet && f > 6 ? sheet(40 + 6 * f, 120) : paper;
        for (let i = 0; i < 6 && f >= 3 + 3 * i; i++) {
          const top = 10 + (i < 4 ? 5 * Math.min(6, f - 3 - 3 * i) : 0);
          rgb = draw(() => RED, [10 + 78 * i, top, 34 + 78 * i, top + 24], rgb);
        }
        return rgb;
      });
      const small = new Uint8Array(8 * 64 * 64 * 3);
      for (let p = 0; p < small.length / 3; p++) small.set(p % 64 < 8 ? RED : PAPER, p * 3);
      const fake: Runner = async (_exe, args) => {
        if (args.join(" ").includes("vidstabdetect"))
          throw new FfmpegError("failed", "failed", "No such filter: 'vidstabdetect'", "exit");
        writeFileSync(args.at(-1)!, args.join(" ").includes("480") ? Buffer.concat(big) : small);
        noCutFrames(args.at(-1)!);
      };
      try {
        const { measure } = await measureReference("ffmpeg", join(dir, "x.mp4"), {
          durationS: 2,
          elements: { width: 640, height: 360 },
          tmpDir: dir,
          decode: "cpu",
          run: fake,
        });
        return measure;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const [plain, withSheet] = [await measureWith(false), await measureWith(true)];
    const faint = (m: ReferenceMeasure) =>
      m.elements!.flatMap((s) => s.elements).filter((e) => e.faint);
    expect([faint(plain).length, faint(withSheet).length]).toEqual([0, 1]);
    expect(plain.timing?.gapSeconds).toBe(0.2);
    expect(withSheet.timing).toEqual(plain.timing);
    expect(motionTiming(withSheet.elements!)).not.toEqual(plain.timing);
  });

  // Elements in finish() order: colour ones first, then faint, each biggest first.
  const listed = (shot: number, colour: number, faint: number, keys: ElementKey[] = []) => ({
    shot,
    startS: 4 * shot,
    endS: 4 * shot + 4,
    elements: Array.from({ length: colour + faint }, (_, i) => ({
      colour: "#e03030",
      ...(i >= colour && { faint: "darker" as const }),
      box: [0, 0, 100, 100] as [number, number, number, number],
      centroid: [50, 50] as [number, number],
      area: i < colour ? 900 - i : 20 - i + colour,
      atS: 4 * shot,
      fromS: 4 * shot,
      toS: 4 * shot + 4,
      keys,
    })),
  });
  const counts = (shots: ShotElements[]) => {
    const all = shots.flatMap((s) => s.elements);
    return [all.filter((e) => !e.faint).length, all.filter((e) => e.faint).length];
  };

  test("faint shapes get 4 places per stretch beside the 8 for colour", () => {
    const { shots, total, leftOut } = topElements([listed(0, 12, 9)]);
    expect(counts(shots)).toEqual([8, 4]);
    expect(shots[0]!.elements.slice(8).map((e) => e.area)).toEqual([20, 19, 18, 17]);
    expect([total, leftOut]).toEqual([21, 9]);
    expect(counts(topElements([listed(0, 0, 9)]).shots)).toEqual([0, 4]);
  });

  test("when the list is too long, faint shapes take at most a quarter of it", () => {
    const keys = Array.from({ length: 5 }, (_, i): ElementKey => ({
      t: 10.123 + i,
      box: [101, 202, 303, 404 + i],
    }));
    const size = (shots: ShotElements[]) => JSON.stringify(shots).length;
    const only = (shots: ShotElements[], faint: boolean) =>
      shots.flatMap((s) => {
        const elements = s.elements.filter((e) => !!e.faint === faint);
        return elements.length ? [{ ...s, elements }] : [];
      });
    const film = Array.from({ length: 60 }, (_, k) => listed(k, 8, 6, keys));
    for (const { shots } of [topElements(film), rangeElements(film, 0, 240)]) {
      expect(size(shots)).toBeLessThanOrEqual(MAX_LISTED_CHARS);
      expect(size(only(shots, true))).toBeLessThanOrEqual(MAX_LISTED_CHARS / 4);
      expect(size(only(shots, true))).toBeGreaterThan(MAX_LISTED_CHARS / 8);
      expect(size(only(shots, false))).toBeGreaterThan(MAX_LISTED_CHARS / 2);
    }
    // One faint shape uses little of its share, so the colour shapes are listed as if it weren't there.
    const colour = only(film, false);
    const few = topElements([listed(0, 8, 1, keys), ...colour.slice(1)]);
    expect(only(few.shots, false)).toEqual(topElements(colour).shots);
    expect(counts(few.shots)[1]).toBe(1);
  });
});

describe("a range read closely", () => {
  const [W, H, FRAMES] = [160, 90, 60];
  const NTSC = 30_000 / 1001;
  let dir: string;
  let tools: Tools;
  const clips = new Map<number, string>();
  const swatch = (hex: string): Swatch => ({
    hex,
    lab: rgbToLab(...([1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as Lab)),
    share: 0.33,
  });
  const basis = {
    swatches: [swatch("#103060"), swatch("#205020"), swatch("#f0f0f0")],
    accents: [],
    cutsS: [],
    width: W,
    height: H,
    rate: 15,
  };

  // A white square 2 px further right each frame, on blue, then on green from frame 30: its place names the frame.
  beforeAll(async () => {
    tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    dir = mkdtempSync(join(tmpdir(), "ummea-range-"));
    const raw = join(dir, "frames.rgb");
    const frames = Array.from({ length: FRAMES }, (_, f) => {
      const rgb = new Uint8Array(W * H * 3);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const inside = x >= 4 + 2 * f && x < 20 + 2 * f && y >= 40 && y < 56;
          rgb.set(inside ? [240, 240, 240] : f < 30 ? [16, 48, 96] : [32, 80, 32], (y * W + x) * 3);
        }
      return rgb;
    });
    writeFileSync(raw, Buffer.concat(frames));
    for (const [rate, name] of [
      [NTSC, "30000/1001"],
      [60, "60"],
    ] as const) {
      const out = join(dir, `${rate}.mp4`);
      await runFfmpeg(
        tools.ffmpeg,
        ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-r", name, "-i", raw].concat([
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-qp",
          "4",
          "-pix_fmt",
          "yuv420p",
          out,
        ]),
        { label: "fixture" },
      );
      clips.set(rate, out);
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const read = (startS: number, endS: number, rate = NTSC, cutsS: number[] = []) =>
    measureRange(
      tools.ffmpeg,
      clips.get(rate)!,
      { ...basis, cutsS },
      { startS, endS },
      {
        sourceRate: rate,
        tmpDir: dir,
      },
    );
  // Each key's frame, by where the square is; checks that its time says the same and is in the range.
  const framesOf = (shots: ShotElements[], startS: number, endS: number, rate = NTSC) =>
    shots.map((s) => {
      const big = s.elements.find((e) => e.colour === "#f0f0f0")!;
      return big.keys.map((k) => {
        const frame = Math.round(((k.box[0] / 1000) * W - 4) / 2);
        expect(Math.abs(k.t - frame / rate)).toBeLessThanOrEqual(0.0015);
        expect(k.t).toBeGreaterThanOrEqual(startS);
        expect(k.t).toBeLessThanOrEqual(endS);
        return frame;
      });
    });

  test("starts on the first frame inside the range and ends on the last", async () => {
    const [startS, endS] = [10.4 / NTSC, 15.2 / NTSC];
    const { elements, rate, reduced } = await read(startS, endS);
    const [frames] = framesOf(elements, startS, endS);
    expect([frames![0], frames!.at(-1)]).toEqual([11, 15]);
    expect([rate, reduced]).toEqual([29.97, false]);
  });

  test("a start on a frame, rounded to 3 dp, reads that frame", async () => {
    const [startS, endS] = [0.234, 0.334];
    const [frames] = framesOf((await read(startS, endS)).elements, startS, endS);
    expect([frames![0], frames!.at(-1)]).toEqual([7, 10]);
  });

  test("a cut inside the range splits shapes there, numbered as in the reference", async () => {
    const cut = 1.001;
    const { elements } = await read(0.9, 1.2, NTSC, [0.2, cut]);
    expect(elements.map((s) => [s.shot, s.startS, s.endS])).toEqual([
      [1, 0.901, cut],
      [2, cut, 1.2],
    ]);
    const [before, after] = framesOf(elements, 0.9, 1.2);
    expect([before![0], before!.at(-1), after![0], after!.at(-1)]).toEqual([27, 29, 30, 35]);
  });

  test("a range to the clip's end stops on its last frame; one past it says what to pass", async () => {
    const endS = FRAMES / NTSC;
    const [frames] = framesOf((await read(1.8, endS)).elements, 1.8, endS);
    expect([frames![0], frames!.at(-1)]).toEqual([54, 59]);
    await expect(read(1.99, endS)).rejects.toThrow("Pass a longer range");
    await expect(read(0.51, 0.53)).rejects.toThrow("No video frame between 0.51 and 0.53 s");
  });

  test("a shape first seen on the range's last frame is still listed", async () => {
    const [startS, endS] = [0.29, 0.3];
    const { elements } = await read(startS, endS);
    expect(framesOf(elements, startS, endS)).toEqual([[9]]);
    const { shots, leftOut } = rangeElements(elements, startS, endS);
    expect(framesOf(shots, startS, endS)).toEqual([[9]]);
    expect(leftOut).toBe(0);
  });

  test("a 60 fps source is read at 30", async () => {
    const { elements, rate, reduced } = await read(0.1, 0.4, 60);
    const [frames] = framesOf(elements, 0.1, 0.4, 60);
    expect([frames![0], frames!.at(-1)]).toEqual([6, 24]);
    expect([rate, reduced]).toEqual([30, false]);
  });
});
