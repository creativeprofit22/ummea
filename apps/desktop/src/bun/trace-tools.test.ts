import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_STYLE_PRESET } from "@ummea/core";
import type { Runner } from "./analyse";
import { traceNotes, traceShape } from "./trace-tools";

const tmpDir = mkdtempSync(join(tmpdir(), "ummea-trace-"));
afterAll(() => rmSync(tmpDir, { recursive: true, force: true }));

const W = 100;
const H = 60;
// Dark frame; red 50x40 block with a 10x10 hole, plus four 6x6 red dots.
function frame(): Uint8Array {
  const rgb = new Uint8Array(W * H * 3).fill(16);
  const red = (x0: number, y0: number, w: number, h: number, on = true) => {
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++) rgb.set(on ? [224, 48, 42] : [16, 16, 16], (y * W + x) * 3);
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
  return rgb;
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

  test("an untagged HD source is read as BT.709; others keep the plain crop", async () => {
    const filters: string[] = [];
    const run: Runner = async (exe, args, options) => {
      filters.push(args[args.indexOf("-vf") + 1]!);
      await fakeRun(frame())(exe, args, options);
    };
    await traceShape({ ...base, run });
    await traceShape({ ...base, run, assumeBt709: true });
    const plain = "crop=100:60:0:0,format=rgb24";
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
