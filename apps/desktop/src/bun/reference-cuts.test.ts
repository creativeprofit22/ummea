import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "@ummea/core";
import { analyseVideo, withMatchedCuts } from "./analyse";
import { runFfmpeg } from "./ffmpeg";
import { measureReference, referenceArgs } from "./reference";
import { CUT_FRAME, findMatchedCuts, parseFrameTimes, readMatchedCuts } from "./reference-cuts";
import { resolveTools, type Tools } from "./toolchain";

const { width: W, height: H } = CUT_FRAME;
const RATE = 25;
// A slanted stroke: centre, half length, half thickness, angle, and how far its grey is from the ground.
type Stroke = { x: number; y: number; long: number; thick: number; turn: number; ink: number };
type Picture = Stroke[];

// A small fixed random sequence, so every made-up clip is the same on every run.
function random(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

// Fine marks like small text, or a few bold shapes. A cut between two scenes of one style can go unseen:
// their blocks look alike by chance, and the finder keeps quiet rather than guess.
function scene(seed: number, style: "fine" | "bold", count = style === "fine" ? 60 : 6): Picture {
  const next = random(seed);
  const [long, thick] = style === "fine" ? [1, 0.4] : [8, 3];
  return Array.from({ length: count }, () => ({
    x: 8 + next() * (W - 16),
    y: 6 + next() * (H - 12),
    long: long * (1 + next()),
    thick: thick * (1 + next()),
    turn: next() * Math.PI,
    ink: 80 + next() * 120,
  }));
}

const move = (p: Picture, dx: number) => p.map((s) => ({ ...s, x: s.x + dx }));
const zoom = (p: Picture, k: number) =>
  p.map((s) => ({
    ...s,
    x: W / 2 + (s.x - W / 2) * k,
    y: H / 2 + (s.y - H / 2) * k,
    long: s.long * k,
    thick: s.thick * k,
  }));

// Ink darkens a pale ground and lightens a dark one; edges fade over a pixel, so slow moves stay smooth.
function draw(ground: number, picture: Picture): Uint8Array {
  const px = new Uint8Array(W * H).fill(ground);
  const sign = ground > 128 ? -1 : 1;
  for (const s of picture) {
    const [cos, sin] = [Math.cos(s.turn), Math.sin(s.turn)];
    const reach = s.long + s.thick + 1;
    for (let y = Math.max(0, Math.floor(s.y - reach)); y < Math.min(H, s.y + reach); y++)
      for (let x = Math.max(0, Math.floor(s.x - reach)); x < Math.min(W, s.x + reach); x++) {
        const [dx, dy] = [x + 0.5 - s.x, y + 0.5 - s.y];
        const along = s.long - Math.abs(dx * cos + dy * sin);
        const across = s.thick - Math.abs(dy * cos - dx * sin);
        const cover = Math.max(0, Math.min(1, Math.min(along, across) + 0.5));
        const at = y * W + x;
        px[at] = Math.round(px[at]! + (ground + sign * s.ink - px[at]!) * cover);
      }
  }
  return px;
}

const clip = (count: number, frame: (f: number) => Uint8Array) =>
  Array.from({ length: count }, (_, f) => frame(f));
const cutFrames = (frames: Uint8Array[]) =>
  findMatchedCuts(
    { count: frames.length, at: (f) => frames[f]! },
    frames.map((_, f) => f / RATE),
  ).map((t) => Math.round(t * RATE));

describe.each([
  ["pale", 240],
  ["dark", 18],
])("on one %s ground", (_name, ground) => {
  const other = ground > 128 ? 18 : 240;
  const [first, second] = [scene(11, "fine"), scene(3, "bold")];

  test("a cut between two scenes is found on its exact frame, still or moving", () => {
    expect(cutFrames(clip(30, (f) => draw(ground, f < 14 ? first : second)))).toEqual([14]);
    const moving = clip(30, (f) =>
      draw(ground, f < 14 ? move(first, -1.5 * f) : zoom(second, 1.6 - 0.03 * (f - 14))),
    );
    expect(cutFrames(moving)).toEqual([14]);
  });

  test("a fast slide is not a cut", () => {
    // Two scenes side by side: 14 px (a sixth of the width) a frame, or one 34 px step.
    const strip = [...second, ...move(first, W)];
    const steady = (f: number) => -14 * Math.min(5, Math.max(0, f - 8));
    expect(cutFrames(clip(24, (f) => draw(ground, move(strip, steady(f)))))).toEqual([]);
    expect(cutFrames(clip(24, (f) => draw(ground, move(strip, f < 12 ? 0 : -34))))).toEqual([]);
  });

  test("a flash is not a cut, plain or with a picture in it", () => {
    for (const flash of [draw(other, []), draw(other, scene(53, "bold"))])
      expect(cutFrames(clip(26, (f) => (f >= 12 && f < 15 ? flash : draw(ground, first))))).toEqual(
        [],
      );
  });

  test("a quick zoom is not a cut", () => {
    const at = (f: number) => 1 + 1.4 * Math.min(1, Math.max(0, (f - 8) / 5));
    expect(cutFrames(clip(24, (f) => draw(ground, zoom(first, at(f)))))).toEqual([]);
  });

  test("a hard-moving particle burst is not a cut", () => {
    const next = random(7);
    const dots = Array.from({ length: 90 }, () => {
      const turn = next() * Math.PI * 2;
      const speed = 2 + next() * 9;
      const size = 0.6 + next();
      return { turn, speed, stroke: { long: size, thick: size, turn, ink: 200 } };
    });
    const burst = (age: number): Picture =>
      (age < 0 ? [] : dots).map(({ turn, speed, stroke }) => ({
        ...stroke,
        x: W / 2 + Math.cos(turn) * speed * age,
        y: H / 2 + Math.sin(turn) * speed * age,
      }));
    expect(cutFrames(clip(24, (f) => draw(ground, burst(f - 8))))).toEqual([]);
    // The same burst out of a scene that stays.
    const small = scene(3, "bold", 2);
    expect(cutFrames(clip(24, (f) => draw(ground, [...small, ...burst(f - 8)])))).toEqual([]);
  });

  test("drawings held for three frames each are not cuts", () => {
    // One figure redrawn: its strokes stay roughly in place, but turn and change size every time.
    const drawing = (n: number) => {
      const next = random(100 + n);
      return second.map((s) => ({
        ...s,
        x: s.x + next() * 4 - 2,
        y: s.y + next() * 4 - 2,
        turn: s.turn + next() * 2.4 - 1.2,
        thick: s.thick * (0.6 + next() * 0.9),
      }));
    };
    expect(cutFrames(clip(45, (f) => draw(ground, drawing(Math.floor(f / 3)))))).toEqual([]);
  });

  test("a title popping onto an empty ground is not a cut", () => {
    expect(cutFrames(clip(20, (f) => draw(ground, f < 10 ? [] : first)))).toEqual([]);
  });
});

test("frame times come from metadata=print, uneven ones included", () => {
  expect(
    parseFrameTimes("frame:0 pts:0 pts_time:0\nx=1\nframe:1 pts:7 pts_time:0.0333667\n"),
  ).toEqual([0, 0.0333667]);
});

test("a source over 20 minutes skips the every-frame pictures and says so", () => {
  const lines: string[] = [];
  expect(readMatchedCuts("missing.rgb", 1201, (l) => lines.push(l))).toEqual([]);
  expect(lines).toEqual(["matched cuts skipped: source is over 20 minutes"]);
  expect(referenceArgs("/in.mp4", 1201, "f.rgb").join(" ")).not.toContain("f.rgb.grey");
  expect(referenceArgs("/in.mp4", 1200, "f.rgb").join(" ")).toContain("f.rgb.grey");
});

test("look-alike cuts join scdet's: soft becomes hard, hard stays, the rest is added", () => {
  const cuts = [
    { t: 1, score: 7, kind: "soft" as const },
    { t: 2, score: 20, kind: "hard" as const },
    { t: 3, score: 8, kind: "soft" as const },
  ];
  expect(withMatchedCuts(cuts, [1, 2.04, 4.00004])).toEqual([
    { t: 1, score: 7, kind: "hard" },
    { t: 2, score: 20, kind: "hard" },
    { t: 3, score: 8, kind: "soft" },
    { t: 4, score: 0, kind: "hard" },
  ]);
});

describe("with the pinned FFmpeg", () => {
  let tools: Tools;
  let dir: string;

  beforeAll(async () => {
    tools = await resolveTools(DEFAULT_BUILD, resolve(import.meta.dir, "../../../../.gg/tools"));
    dir = mkdtempSync(join(tmpdir(), "ummea-cuts-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("the measure tool and the reference reading both mark a look-alike cut", async () => {
    const pictures = clip(50, (f) => draw(240, f < 27 ? scene(11, "fine") : scene(3, "bold")));
    const raw = join(dir, "clip.raw");
    const source = join(dir, "clip.mp4");
    writeFileSync(raw, Buffer.concat(pictures));
    const input = ["-f", "rawvideo", "-pix_fmt", "gray", "-s", `${W}x${H}`, "-r", String(RATE)];
    const encode = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p"];
    await runFfmpeg(
      tools.ffmpeg,
      [...input, "-i", raw, "-vf", "scale=640:360:flags=neighbor", ...encode, source],
      { label: "fixture" },
    );
    const options = { durationS: 2, tmpDir: dir };
    const { sceneCuts } = await analyseVideo(tools.ffmpeg, source, options);
    expect(sceneCuts.filter((c) => c.kind !== "soft").map((c) => c.t)).toEqual([1.08]);
    const { measure } = await measureReference(tools.ffmpeg, source, { ...options, decode: "cpu" });
    expect(measure.cutsS).toEqual([1.08]);
  });
});
