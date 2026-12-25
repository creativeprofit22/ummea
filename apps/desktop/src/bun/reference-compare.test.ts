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
  draftFrameAt,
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
  const shot = (draft: ShotCompare["draft"], worst = 0): ShotCompare => ({
    shot: 3,
    startS: 1,
    endS: 1.33,
    ref: eased,
    draft,
    worst: { share: worst, frame: 41 },
    empty: null,
  });

  test("identical shots give no notes", () => {
    expect(compareNotes([shot(eased)], 60, 60, 30)).toEqual([]);
  });

  test("hold then pop against an eased reference", () => {
    expect(compareNotes([shot(popped, 0.3)], 60, 60, 30)).toEqual([
      "shot 3: 30% of pixels differ at draft frame 41 (worst); draft still 90% of frames, reference 40%; draft change spread over 1 frame, reference over 4; motion starts at 0.33 s in the draft, 0.07 s in the reference",
    ]);
  });

  test("biggest difference first: missing, empty stretch, worst share, motion; ties keep shot order", () => {
    const empty = { from: 90, to: 97, seconds: 0.33, draftFill: 0.08, refFill: 0.67 };
    const shots: ShotCompare[] = [
      { ...shot(popped), shot: 1 },
      { ...shot(eased, 0.3), shot: 2 },
      { ...shot(eased, 0.9), shot: 3 },
      { ...shot(eased, 0.9), shot: 4 },
      { ...shot(eased, 0.3), shot: 5, empty: { ...empty, side: "draft" } },
      { ...shot(null), shot: 6 },
    ];
    const notes = compareNotes(shots, 100, 50, 30);
    expect(notes.map((n) => n.split(/[:;(]/)[0])).toEqual([
      "shot 6",
      "shot 5",
      "shot 3",
      "shot 4",
      "draft ends at 1.67 s, reference at 3.33 s",
      "shot 2",
      "shot 1",
    ]);
    expect(notes[1]).toBe(
      "shot 5: draft mostly empty at frames 90-97 (8% of the frame filled, reference 67%); 30% of pixels differ at draft frame 41 (worst)",
    );
  });

  test("length and missing draft frames", () => {
    expect(compareNotes([shot(null)], 60, 30, 30)).toEqual([
      "shot 3: draft has no frames here",
      "draft ends at 1 s, reference at 2 s",
    ]);
    expect(compareNotes([shot(eased)], 60, 59, 30)).toEqual([]);
  });
});

test("draftFrameAt names the draft's own frame", () => {
  expect([0, 7, 59].map((k) => draftFrameAt(k, 30, { fps: 30 }))).toEqual([0, 7, 59]);
  expect([108, 117].map((k) => draftFrameAt(k, 30, { fps: 25 }))).toEqual([90, 97]);
  expect(draftFrameAt(10, 30, { fps: 60, startFrame: 100 })).toBe(120);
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
  let still: string;
  let flash: string;
  let full: string;
  let emptied: string;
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

  // Lossless, so frames that should match do, and the worst frame is exact.
  const drawn = async (name: string, source: string, filter = "null") => {
    const out = join(dir, name);
    await runFfmpeg(
      tools.ffmpeg,
      [
        "-f",
        "lavfi",
        "-i",
        source,
        "-vf",
        `${filter},format=yuv420p`,
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-qp",
        "0",
        out,
      ],
      { label: "fixture" },
    );
    return out;
  };
  const RIGHT_HALF = "drawbox=x=96:y=0:w=96:h=108:color=white:t=fill";

  beforeAll(async () => {
    tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    dir = mkdtempSync(join(tmpdir(), "ummea-compare-"));
    [eased, popped] = await Promise.all([
      clip("eased.mp4", "if(lt(t\\,0.5)\\,0\\,if(lt(t\\,1.3)\\,(t-0.5)*150\\,120))"),
      clip("popped.mp4", "if(lt(t\\,1.3)\\,0\\,120)"),
    ]);
    const black = "color=c=black:s=192x108:r=30:d=2";
    const bars = "smptebars=s=192x108:r=30:d=2";
    [still, flash, full, emptied] = await Promise.all([
      drawn("still.mp4", black),
      drawn("flash.mp4", black, `${RIGHT_HALF}:enable='between(n,10,15)'`),
      drawn("full.mp4", bars),
      drawn(
        "emptied.mp4",
        bars,
        "drawbox=x=24:y=0:w=168:h=108:color=black:t=fill:enable='gte(n,40)'",
      ),
    ]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const compare = (ref: string, draft: string) =>
    compareReference(tools.ffmpeg, ref, draft, {
      cutsS: [],
      durationS: 2,
      clock: { fps: 30 },
      tmpDir: dir,
    });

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
    expect(s.worst!.share).toBe(0);
    expect(c.notes).toEqual([]);
    expect(formatCompare(c)).toEndWith(
      "- no differences past the note limits in motion or picture; shapes not checked (elements: true checks them)",
    );
    expect(formatCompare(c, true)).toEndWith(
      "- no differences past the note limits in motion or picture",
    );
  });

  test("two runs give identical output", async () => {
    const [a, b] = await Promise.all([compare(eased, popped), compare(eased, popped)]);
    expect(formatCompare(a)).toBe(formatCompare(b));
  });

  test("a draft wrong only away from the middle frame names its worst frame", async () => {
    const c = await compare(still, flash);
    expect(c.notes).toHaveLength(1);
    expect(c.notes[0]).toContain("of pixels differ at draft frame 10 (worst)");
  });

  test("a mostly empty draft against a full reference says so, and the other way round", async () => {
    const empty = await compare(full, emptied);
    expect(empty.notes).toHaveLength(1);
    expect(empty.notes[0]).toStartWith("shot 1: draft mostly empty at frames 40-59 (");
    const reversed = await compare(emptied, full);
    expect(reversed.notes[0]).toStartWith("shot 1: reference mostly empty at draft frames 40-59 (");
  });

  test("changes 2 frames late are not a different picture; 8 frames late are", async () => {
    const at = (n: number) =>
      drawn(
        `cut-${n}.mp4`,
        "color=c=black:s=192x108:r=30:d=2",
        `${RIGHT_HALF}:enable='gte(n,${n})'`,
      );
    const [ref, near, far] = await Promise.all([at(20), at(22), at(28)]);
    expect((await compare(ref, near)).notes).toEqual([]);
    // Draft frames 20-22 still match the reference just before its change.
    expect((await compare(ref, far)).notes[0]).toContain("at draft frame 23 (worst)");
  });

  test("a 25 fps range draft is named by its own frame numbers", async () => {
    const draft = await drawn(
      "range-25.mp4",
      "color=c=black:s=192x108:r=25:d=1",
      `${RIGHT_HALF}:enable='between(n,10,15)'`,
    );
    const c = await compareReference(tools.ffmpeg, still, draft, {
      cutsS: [],
      durationS: 2,
      clock: { fps: 25, startFrame: 25 },
      window: { startS: 1, endS: 2 },
      tmpDir: dir,
    });
    expect(c.notes).toHaveLength(1);
    expect(c.notes[0]).toContain("at draft frame 35 (worst)");
  });

  test("a window compares the draft from the window start", async () => {
    const c = await compareReference(tools.ffmpeg, eased, eased, {
      cutsS: [1],
      durationS: 2,
      clock: { fps: 30, startFrame: 30 },
      window: { startS: 1, endS: 2 },
      tmpDir: dir,
    });
    // The draft's frame 0 is the reference's 1 s: shot 2 only, and the frames no longer line up.
    expect(c.shots.map((s) => s.shot)).toEqual([2]);
    expect(c.notes[0]).toBe("draft ends at 2 s, reference at 1 s");
  });
});
