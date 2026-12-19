import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "@ummea/core";
import { runFfmpeg } from "./ffmpeg";
import {
  compareArgs,
  compareNotes,
  compareRate,
  compareReference,
  curveMotion,
  formatCompare,
  GREY_H,
  GREY_W,
  type ShotCompare,
} from "./reference-compare";
import { resolveTools, type Tools } from "./toolchain";

const PIXELS = GREY_W * GREY_H;
// Curves are summed differences; MEAN(n) is a mean of n grey levels per pixel.
const MEAN = (n: number) => n * PIXELS;

describe("curveMotion", () => {
  test("hold then pop: one moving pair, spread 1", () => {
    const m = curveMotion([0, 0, 0, 0, MEAN(40), 0, 0], 30);
    expect(m).toEqual({ pairs: 7, moving: 1, onsetS: 0.17, peakS: 0.17, spread: 1 });
  });

  test("eased change spreads over the pairs at half the peak or more", () => {
    const m = curveMotion([0, MEAN(2), MEAN(5), MEAN(8), MEAN(10), MEAN(7), MEAN(4), 0], 30);
    expect(m.spread).toBe(4);
    expect(m.onsetS).toBe(0.07);
    expect(m.peakS).toBe(0.17);
    expect(m.moving).toBe(6);
  });

  test("a still shot has no onset, peak or spread", () => {
    expect(curveMotion([0, MEAN(0.5), 0], 30)).toEqual({
      pairs: 3,
      moving: 0,
      onsetS: null,
      peakS: 0.07,
      spread: 1,
    });
    expect(curveMotion([0, 0], 30)).toEqual({
      pairs: 2,
      moving: 0,
      onsetS: null,
      peakS: null,
      spread: 0,
    });
  });
});

describe("compareNotes", () => {
  const eased = curveMotion(
    [0, MEAN(2), MEAN(5), MEAN(8), MEAN(10), MEAN(7), MEAN(4), 0, 0, 0],
    30,
  );
  const popped = curveMotion([0, 0, 0, 0, 0, 0, 0, 0, 0, MEAN(40)], 30);
  const shot = (draft: ShotCompare["draft"], pixels = 0): ShotCompare => ({
    shot: 3,
    startS: 1,
    endS: 1.33,
    ref: eased,
    draft,
    pixels,
  });

  test("identical shots give no notes", () => {
    expect(compareNotes([shot(eased)], 60, 60, 30)).toEqual([]);
  });

  test("hold then pop against an eased reference", () => {
    expect(compareNotes([shot(popped, 0.3)], 60, 60, 30)).toEqual([
      "shot 3: draft still 90% of frames, reference 40%; draft change spread over 1 frame, reference over 4; motion starts at 0.33 s in the draft, 0.07 s in the reference; middle frame differs on 30% of pixels",
    ]);
  });

  test("length and missing draft frames", () => {
    expect(compareNotes([shot(null)], 60, 30, 30)).toEqual([
      "shot 3: draft has no frames here",
      "draft ends at 1 s, reference at 2 s",
    ]);
    expect(compareNotes([shot(eased)], 60, 59, 30)).toEqual([]);
  });
});

test("compareRate keeps long videos under 3600 frames", () => {
  expect(compareRate(59.4)).toBe(30);
  expect(compareRate(240)).toBe(15);
});

test("compareArgs decodes 96x54 grey frames", () => {
  const args = compareArgs(join(tmpdir(), "in.mp4"), 30, "out.grey");
  expect(args.join(" ")).toContain("fps=30.000000,scale=96:54,format=gray");
  expect(args.slice(-4)).toEqual(["-f", "rawvideo", "-y", "out.grey"]);
});

describe("compareReference with the pinned FFmpeg", () => {
  const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
  let tools: Tools;
  let dir: string;
  let eased: string;
  let popped: string;
  // A white box slides 120 px on black: over 0.8 s (eased stand-in) or in one frame (hold then pop).
  const clip = async (name: string, x: string) => {
    const out = join(dir, name);
    await runFfmpeg(
      tools.ffmpeg,
      [
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=192x108:r=30:d=2",
        "-f",
        "lavfi",
        "-i",
        "color=c=white:s=48x48:r=30:d=2",
        "-filter_complex",
        `[0][1]overlay=x='${x}':y=30,format=yuv420p[v]`,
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

  beforeAll(async () => {
    tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    dir = mkdtempSync(join(tmpdir(), "ummea-compare-"));
    [eased, popped] = await Promise.all([
      clip("eased.mp4", "if(lt(t\\,0.5)\\,0\\,if(lt(t\\,1.3)\\,(t-0.5)*150\\,120))"),
      clip("popped.mp4", "if(lt(t\\,1.3)\\,0\\,120)"),
    ]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const compare = (ref: string, draft: string) =>
    compareReference(tools.ffmpeg, ref, draft, { cutsS: [], durationS: 2, tmpDir: dir });

  test("a draft that holds then pops gets still-share and spread notes", async () => {
    const c = await compare(eased, popped);
    expect(c.shots).toHaveLength(1);
    const s = c.shots[0]!;
    expect(s.draft!.spread).toBeLessThanOrEqual(2);
    expect(s.ref.spread).toBeGreaterThanOrEqual(6);
    expect(c.notes).toHaveLength(1);
    expect(c.notes[0]).toStartWith("shot 1: draft still ");
    expect(c.notes[0]).toContain("draft change spread over 1 frame, reference over");
  });

  test("identical inputs give no differences and no notes", async () => {
    const c = await compare(eased, eased);
    const s = c.shots[0]!;
    expect(s.draft).toEqual(s.ref);
    expect(s.pixels).toBe(0);
    expect(c.notes).toEqual([]);
    expect(formatCompare(c)).toContain("no differences past the note limits");
  });

  test("two runs give identical output", async () => {
    const [a, b] = await Promise.all([compare(eased, popped), compare(eased, popped)]);
    expect(formatCompare(a)).toBe(formatCompare(b));
  });

  test("a window compares the draft from the window start", async () => {
    const c = await compareReference(tools.ffmpeg, eased, eased, {
      cutsS: [1],
      durationS: 2,
      window: { startS: 1, endS: 2 },
      tmpDir: dir,
    });
    // The draft's frame 0 is the reference's 1 s: shot 2 only, and the frames no longer line up.
    expect(c.shots.map((s) => s.shot)).toEqual([2]);
    expect(c.notes.at(-1)).toBe("draft ends at 2 s, reference at 1 s");
  });
});
