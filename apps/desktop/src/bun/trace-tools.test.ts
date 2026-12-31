import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { DEFAULT_BUILD, DEFAULT_STYLE_PRESET } from "@ummea/core";
import type { Runner } from "./analyse";
import { toolsFor } from "./ffmpeg";
import { traceNotes, traceShape, type TraceResult } from "./trace-tools";

const tmpDir = mkdtempSync(join(tmpdir(), "ummea-trace-"));
afterAll(() => rmSync(tmpDir, { recursive: true, force: true }));

const W = 100;
const H = 60;
// Dark frame; red 50x40 block with a 10x10 hole, plus four 6x6 red dots.
function frame(): Uint8Array {
  const rgba = new Uint8Array(W * H * 4).fill(16);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const red = (x0: number, y0: number, w: number, h: number, on = true) => {
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++)
        rgba.set(on ? [224, 48, 42] : [16, 16, 16], (y * W + x) * 4);
  };
  red(5, 5, 50, 40);
  red(25, 20, 10, 10, false);
  for (const [x, y] of [
    [62, 5],
    [75, 5],
    [62, 20],
    [75, 20],
  ] as const)
    red(x, y, 6, 6);
  return rgba;
}
const fakeRun =
  (bytes: Uint8Array): Runner =>
  async (_exe, args) => {
    writeFileSync(args.at(-1)!, bytes);
  };
const base = {
  ffmpeg: "ffmpeg",
  path: join(tmpDir, "in.png"),
  size: { width: W, height: H },
  seconds: 0,
  region: { x: 0, y: 0, width: W, height: H },
  colour: "#e0302a",
  palette: DEFAULT_STYLE_PRESET.colour.palette,
  tmpDir,
};

describe("traceShape", () => {
  test("traces the largest shapes with their holes, and notes both", async () => {
    const result = await traceShape({ ...base, run: fakeRun(frame()) });
    expect(result.shapes).toHaveLength(4);
    // All but the fifth shape, a dot of 36 px; the hole's 100 px count as clear.
    expect(result.precision).toBeGreaterThan(0.98);
    expect(result.recall).toBeGreaterThan(0.95);
    expect(result.shapes[0]!.points).toBe(result.shapes[0]!.geometry.points.length);
    expect(result.notes).toEqual([
      "1 hole kept see-through: use fill with stroke #00000000, as a visible line shows the cut to each hole.",
      "1 smaller shapes left out (largest 4 kept).",
    ]);
  });

  test("an opaque picture keeps the points it had before transparency was read", async () => {
    const { shapes } = await traceShape({ ...base, run: fakeRun(frame()) });
    expect(shapes.map((s) => s.geometry.points)).toEqual([
      [
        [547.81, 738.02],
        [542.81, 746.35],
        [514.98, 749.97],
        [57.19, 746.35],
        [52.19, 738.02],
        [50.02, 691.63],
        [52.19, 95.31],
        [57.19, 86.98],
        [85.02, 83.37],
        [252.19, 345.31],
        [250.22, 375.36],
        [252.19, 488.02],
        [257.19, 496.35],
        [275.21, 499.64],
        [342.81, 496.35],
        [347.81, 488.02],
        [349.78, 457.98],
        [347.81, 345.31],
        [342.81, 336.98],
        [324.79, 333.69],
        [257.19, 336.98],
        [252.19, 345.31],
        [85.02, 83.37],
        [542.81, 86.98],
        [547.81, 95.31],
        [549.98, 141.7],
      ],
      [
        [627.19, 336.98],
        [664.08, 334.86],
        [677.81, 345.31],
        [679.08, 406.8],
        [672.81, 429.69],
        [635.92, 431.8],
        [622.19, 421.35],
        [620.92, 359.86],
      ],
      [
        [627.19, 86.98],
        [664.08, 84.86],
        [677.81, 95.31],
        [679.08, 156.8],
        [672.81, 179.69],
        [635.92, 181.8],
        [622.19, 171.35],
        [620.92, 109.86],
      ],
      [
        [757.19, 86.98],
        [794.08, 84.86],
        [807.81, 95.31],
        [809.08, 156.8],
        [802.81, 179.69],
        [765.92, 181.8],
        [752.19, 171.35],
        [750.92, 109.86],
      ],
    ]);
  });

  // Black ring of radius 90 to 150 on a transparent 400x400 PNG, read by the real FFmpeg.
  async function traceRing(name: string, extra?: string) {
    const canvas = createCanvas(400, 400);
    const g = canvas.getContext("2d");
    g.strokeStyle = "#000000";
    g.lineWidth = 60;
    g.beginPath();
    g.arc(200, 200, 120, 0, 7);
    g.stroke();
    if (extra) {
      g.fillStyle = extra;
      g.fillRect(180, 180, 40, 40);
    }
    const path = join(tmpDir, name);
    writeFileSync(path, canvas.toBuffer("image/png"));
    const { ffmpeg } = await toolsFor(
      DEFAULT_BUILD,
      resolve(import.meta.dir, "../../../../.gg/tools"),
    );
    const size = { width: 400, height: 400 };
    const region = { x: 0, y: 0, ...size };
    return traceShape({ ...base, ffmpeg, path, size, region, colour: "#000000", seconds: null });
  }
  function expectRing({ shapes, notes, precision, recall }: TraceResult) {
    expect(shapes).toHaveLength(1);
    expect(notes[0]).toStartWith("1 hole kept see-through");
    expect(precision).toBeGreaterThan(0.95);
    expect(recall).toBeGreaterThan(0.95);
    // Half a pixel is 1.25 permille here.
    const radii = shapes[0]!.geometry.points.map(([x, y]) => Math.hypot(x - 500, y - 500));
    for (const r of radii)
      expect(Math.min(Math.abs(r - 375), Math.abs(r - 225))).toBeLessThan(1.25);
    expect(Math.max(...radii)).toBeGreaterThan(373);
    expect(Math.min(...radii)).toBeLessThan(227);
  }

  test("a black ring on a transparent PNG is traced, not its see-through black", async () => {
    expectRing(await traceRing("clear.png"));
  });

  test("another colour in the picture doesn't move the ring's soft edge", async () => {
    expectRing(await traceRing("clear-two.png", "#ffffff"));
  });

  test("an untagged HD source is read as BT.709; others keep the plain crop", async () => {
    const filters: string[] = [];
    const run: Runner = async (exe, args, options) => {
      filters.push(args[args.indexOf("-vf") + 1]!);
      await fakeRun(frame())(exe, args, options);
    };
    await traceShape({ ...base, run });
    await traceShape({ ...base, run, assumeBt709: true });
    const plain =
      "crop=100:60:0:0,split[c][a];[c]format=rgb24,format=rgba[c];[a]format=rgba,alphaextract[a];[c][a]alphamerge,format=rgba";
    expect(filters).toEqual([plain, `setparams=colorspace=bt709,${plain}`]);
  });

  test("rejects an unknown colour, a region off the frame, a missing frame and no match", async () => {
    const run = fakeRun(frame());
    await expect(traceShape({ ...base, colour: "nope", run })).rejects.toThrow(
      "Unknown colour nope. Pass #rrggbb or a palette name from the style.",
    );
    await expect(
      traceShape({ ...base, region: { x: W, y: 0, width: 5, height: 5 }, run }),
    ).rejects.toThrow("region starts outside the frame (100x60). Pick x < 100 and y < 60.");
    await expect(
      traceShape({ ...base, seconds: 2.5, run: fakeRun(new Uint8Array(3)) }),
    ).rejects.toThrow("No frame at 2.5 s. Pick a time inside the media.");
    await expect(traceShape({ ...base, colour: "#00ff00", tolerance: 5, run })).rejects.toThrow(
      "No #00ff00 shape in the region.",
    );
  });
});

test("a frame file that can't be read isn't reported as a missing frame", async () => {
  const traced = (run: Runner) => traceShape({ ...base, run }).then(String, String);
  expect(await traced(async () => {})).toContain("No frame at 0 s");
  const unreadable = await traced(async (_exe, args) => void mkdirSync(args.at(-1)!));
  expect(unreadable).toContain("Error");
  expect(unreadable).not.toContain("No frame");
});

test("traceNotes pluralises holes and stays empty with nothing to say", () => {
  expect(traceNotes(0, 0)).toEqual([]);
  expect(traceNotes(2, 0)[0]).toStartWith("2 holes kept see-through: use fill");
  expect(traceNotes(0, 3)).toEqual(["3 smaller shapes left out (largest 4 kept)."]);
});
