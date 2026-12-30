import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "@ummea/core";
import { analyseVideo, withMatchedCuts, type Runner } from "./analyse";
import { runFfmpeg } from "./ffmpeg";
import { measureReference, referenceArgs } from "./reference";
import {
  CUT_FRAME,
  cutFiles,
  findMatchedCuts,
  parseFrameTimes,
  readMatchedCuts,
} from "./reference-cuts";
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
const cutFrames = async (frames: Uint8Array[]) => {
  const times = frames.map((_, f) => f / RATE);
  const cuts = await findMatchedCuts({ count: frames.length, at: (f) => frames[f]! }, times);
  return cuts.map((t) => Math.round(t * RATE));
};

describe.each([
  ["pale", 240],
  ["dark", 18],
])("on one %s ground", (_name, ground) => {
  const other = ground > 128 ? 18 : 240;
  const [first, second] = [scene(11, "fine"), scene(3, "bold")];

  test("a cut between two scenes is found on its exact frame, still or moving", async () => {
    expect(await cutFrames(clip(30, (f) => draw(ground, f < 14 ? first : second)))).toEqual([14]);
    const moving = clip(30, (f) =>
      draw(ground, f < 14 ? move(first, -1.5 * f) : zoom(second, 1.6 - 0.03 * (f - 14))),
    );
    expect(await cutFrames(moving)).toEqual([14]);
  });

  test("a fast slide is not a cut", async () => {
    // Two scenes side by side: 14 px (a sixth of the width) a frame, or one 34 px step.
    const strip = [...second, ...move(first, W)];
    const steady = (f: number) => -14 * Math.min(5, Math.max(0, f - 8));
    expect(await cutFrames(clip(24, (f) => draw(ground, move(strip, steady(f)))))).toEqual([]);
    expect(await cutFrames(clip(24, (f) => draw(ground, move(strip, f < 12 ? 0 : -34))))).toEqual(
      [],
    );
  });

  test("a flash is not a cut, plain or with a picture in it", async () => {
    for (const flash of [draw(other, []), draw(other, scene(53, "bold"))])
      expect(
        await cutFrames(clip(26, (f) => (f >= 12 && f < 15 ? flash : draw(ground, first)))),
      ).toEqual([]);
  });

  test("a quick zoom is not a cut", async () => {
    const at = (f: number) => 1 + 1.4 * Math.min(1, Math.max(0, (f - 8) / 5));
    expect(await cutFrames(clip(24, (f) => draw(ground, zoom(first, at(f)))))).toEqual([]);
  });

  test("a hard-moving particle burst is not a cut", async () => {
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
    expect(await cutFrames(clip(24, (f) => draw(ground, burst(f - 8))))).toEqual([]);
    // The same burst out of a scene that stays.
    const small = scene(3, "bold", 2);
    expect(await cutFrames(clip(24, (f) => draw(ground, [...small, ...burst(f - 8)])))).toEqual([]);
  });

  test("drawings held for three frames each are not cuts", async () => {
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
    expect(await cutFrames(clip(45, (f) => draw(ground, drawing(Math.floor(f / 3)))))).toEqual([]);
  });

  test("a title popping onto an empty ground is not a cut", async () => {
    expect(await cutFrames(clip(20, (f) => draw(ground, f < 10 ? [] : first)))).toEqual([]);
  });
});

test("frame times come from metadata=print, uneven ones included", () => {
  expect(
    parseFrameTimes("frame:0 pts:0 pts_time:0\nx=1\nframe:1 pts:7 pts_time:0.0333667\n"),
  ).toEqual([0, 0.0333667]);
});

test("a source over 20 minutes skips the every-frame pictures and says so", async () => {
  const lines: string[] = [];
  expect(await readMatchedCuts("missing.rgb", 1201, (l) => lines.push(l))).toEqual([]);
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

describe("a long search", () => {
  // Every frame a new busy scene, the slowest case; drawn once and repeated.
  const busy = Array.from({ length: 8 }, (_, i) => draw(240, scene(21 + i, "fine")));
  const long = (count: number) => {
    const read = { last: 0 };
    const at = (f: number) => busy[(read.last = f) % busy.length]!;
    return {
      read,
      frames: { count, at },
      times: Array.from({ length: count }, (_, f) => f / RATE),
    };
  };

  test("lets timers fire while it runs", async () => {
    const { frames, times } = long(1000);
    let fired = 0;
    const timer = setInterval(() => fired++, 5);
    await findMatchedCuts(frames, times);
    clearInterval(timer);
    expect(fired).toBeGreaterThan(0);
  });

  test("stops soon after it is cancelled", async () => {
    const { frames, times, read } = long(3000);
    const controller = new AbortController();
    const reason = new Error("stopped");
    setTimeout(() => controller.abort(reason), 30);
    const error = await findMatchedCuts(frames, times, controller.signal).catch((e: unknown) => e);
    expect(error).toBe(reason);
    expect(read.last).toBeGreaterThan(0);
    expect(read.last).toBeLessThan(1500);
  });

  test("is cancelled through both the measure tool and the reference reading", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-cuts-stop-"));
    try {
      for (const read of [analyseVideo, measureReference]) {
        const controller = new AbortController();
        const reason = new Error("stopped");
        let runs = 0;
        // The decode finishes, then Stop arrives before the search.
        const run: Runner = async (_exe, args) => {
          runs++;
          const out = args.at(-1)!;
          writeFileSync(out, new Uint8Array(32 * 32 * 3 * 8));
          writeFileSync(cutFiles(out).grey, "");
          writeFileSync(cutFiles(out).times, "");
          controller.abort(reason);
        };
        const options = { durationS: 2, tmpDir: dir, run, signal: controller.signal };
        const error = await read("ffmpeg", "/in.mp4", { ...options, decode: "cuda" }).catch(
          (e: unknown) => e,
        );
        expect(error).toBe(reason);
        // Not taken for a graphics-card failure, which would run again on the CPU.
        expect(runs).toBe(1);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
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
