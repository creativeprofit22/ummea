import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, DEFAULT_STYLE_PRESET, parseEasing, projectSchema } from "@ummea/core";
import { rgbToLab, type Swatch } from "./reference-colour";
import { bounce } from "./reference-element-motion";
import type { Box } from "./reference-elements";
import { EDITOR_EASING, readMoves } from "./reference-moves";
import { measureRange } from "./reference-range";
import { render } from "./render";
import { resolveTools } from "./toolchain";

// The stated tolerance: each reach number is within this many points of the exact curve. Named easings fit
// within NAMED; a curve that is none of them misses by at least ODD.
const REACH_POINTS = 5;
const NAMED = 0.03;
const ODD = 0.07;
// Curves so soft that their first or last fifth covers under a pixel read short by up to this many points.
const SOFT_POINTS = 10;

const RATE = 30;
const LEAVE = "cubicBezier(0.3,0,0.8,0.15)";
const LAND = "cubicBezier(0.16,1,0.3,1)";
const RUSH = "cubicBezier(0.7,0,0.84,0)";
const curve = (name: string) => (name === "bounce" ? bounce : parseEasing(name)!);
const clamp = (u: number) => Math.min(1, Math.max(0, u));

// A 40 px square with its top left corner at x(t), y(t), in whole pixels as the tracker gives them.
function slide(seconds: number, x: (t: number) => number, y: (t: number) => number = () => 100) {
  const times = Array.from({ length: Math.round(seconds * RATE) + 1 }, (_, f) => f / RATE);
  const boxes = times.map((t): Box => {
    const [left, top] = [Math.round(x(t)), Math.round(y(t))];
    return [left, top, left + 40, top + 40];
  });
  return { boxes, times };
}
const read = ({ boxes, times }: { boxes: Box[]; times: number[] }, turning = false) =>
  readMoves(boxes, times, { width: 480, height: 270, turning });
const eased = (name: string, travel = 300, seconds = 0.8) =>
  read(slide(seconds + 0.8, (t) => 60 + travel * curve(name)(clamp((t - 0.4) / seconds))));

// When the exact curve first covers 20, 50 and 80%, in % of its time.
const exact = (name: string) =>
  [0.2, 0.5, 0.8].map((want) => {
    let u = 0;
    while (curve(name)(u) < want) u += 0.0005;
    return u * 100;
  });
const worst = (reach: number[], name: string) =>
  Math.max(...exact(name).map((want, i) => Math.abs(want - reach[i]!)));

describe("readMoves on known curves", () => {
  test.each(Object.values(EDITOR_EASING))("%s is named and timed", (name) => {
    for (const [travel, seconds] of [
      [300, 0.8],
      [100, 0.5],
      [300, 1.5],
    ] as const) {
      const moves = eased(name, travel, seconds);
      expect(moves).toHaveLength(1);
      const [m] = moves;
      expect(m!.easing).toBe(name);
      expect(m!.misfit).toBeLessThanOrEqual(NAMED);
      expect(worst(m!.reach, name)).toBeLessThanOrEqual(REACH_POINTS);
      expect(Math.abs(m!.fromS - 0.4)).toBeLessThanOrEqual(0.05);
      expect(Math.abs(m!.toS - 0.4 - seconds)).toBeLessThanOrEqual(0.05);
      expect(m!.by).toEqual([Math.round(travel / 0.48), 0]);
      expect(m).not.toHaveProperty("cut");
      expect(m).not.toHaveProperty("frames");
    }
  });

  test.each([
    [LEAVE, REACH_POINTS],
    [LAND, SOFT_POINTS],
    [RUSH, SOFT_POINTS],
  ])("%s shows as unusual, its times within %d points", (name, points) => {
    for (const [travel, seconds] of [
      [300, 0.8],
      [100, 0.5],
    ] as const) {
      const [m, ...rest] = eased(name, travel, seconds);
      expect(rest).toEqual([]);
      expect(m!.misfit).toBeGreaterThanOrEqual(ODD);
      expect(worst(m!.reach, name)).toBeLessThanOrEqual(points);
    }
  });

  test("a spring that is no named overshoot is a run and a give-back", () => {
    const moves = eased("spring(0.4,500)");
    expect(moves).toHaveLength(2);
    expect(moves[0]!.by[0]).toBeGreaterThan(625);
    expect(moves[1]!.by[0]).toBeLessThan(0);
  });
});

describe("readMoves on a shape's path", () => {
  const ramp = (t: number, from: number, to: number) => clamp((t - from) / (to - from));

  test("a run, a slow give-back and a second push are three moves", () => {
    const x = (t: number) => 60 + 200 * ramp(t, 0.3, 0.6) - 60 * ramp(t, 0.6, 1.1);
    const moves = read(slide(2, (t) => x(t) + 100 * ramp(t, 1.1, 1.3)));
    expect(moves.map((m) => m.by[0])).toEqual([417, -125, 208]);
    expect(moves.map((m) => [m.fromS, m.toS])).toEqual([
      [0.3, 0.6],
      [0.6, 1.1],
      [1.1, 1.3],
    ]);
  });

  test("a sharp turn keeps its peak", () => {
    const moves = read(slide(1, (t) => 60 + 100 * ramp(t, 0.3, 0.5) - 100 * ramp(t, 0.5, 0.7)));
    expect(moves).toMatchObject([
      { fromS: 0.3, toS: 0.5, by: [208, 0], misfit: 0 },
      { fromS: 0.5, toS: 0.7, by: [-208, 0], misfit: 0 },
    ]);
  });

  test("a rest splits a path that keeps its direction", () => {
    const moves = read(slide(2, (t) => 60 + 100 * ramp(t, 0.3, 0.6) + 100 * ramp(t, 1, 1.4)));
    expect(moves.map((m) => [m.fromS, m.toS])).toEqual([
      [0.3, 0.6],
      [1, 1.4],
    ]);
  });

  test("an arc is one move, timed along its path", () => {
    const turn = (t: number) => Math.PI * ramp(t, 0.3, 1.3);
    const moves = read(
      slide(
        1.6,
        (t) => 200 - 100 * Math.cos(turn(t)),
        (t) => 150 - 100 * Math.sin(turn(t)),
      ),
    );
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ easing: "linear", by: [417, 0] });
    moves[0]!.reach.forEach((v, i) => expect(Math.abs(v - [20, 50, 80][i]!)).toBeLessThan(3));
  });

  test("a shape sliding out keeps its speed: the side still in view is followed", () => {
    const { boxes, times } = slide(1.4, (t) => 300 - 330 * ramp(t, 0.4, 1.4));
    const seen = boxes.map(([a, b, c, d]): Box => [Math.max(0, a), b, c, d]);
    const [m, ...rest] = read({ boxes: seen, times });
    expect(rest).toEqual([]);
    expect(m).toMatchObject({ of: "position", easing: "linear", cut: "end", by: [-687, 0] });
    expect(m!.misfit).toBeLessThanOrEqual(NAMED);
  });

  test("a move cut at full speed says so, and one that lands on the last frame does not", () => {
    const ease = curve("easeIn");
    const cut = read(slide(1, (t) => 60 + 300 * ease(clamp((t - 0.3) / 1))));
    expect(cut).toHaveLength(1);
    expect(cut[0]!.cut).toBe("end");
    const started = read(slide(1, (t) => 60 + 300 * ramp(t, -0.5, 0.5)));
    expect(started[0]!.cut).toBe("start");
    const out = curve("easeOut");
    expect(read(slide(1, (t) => 60 + 300 * out(clamp((t - 0.3) / 0.7))))[0]).not.toHaveProperty(
      "cut",
    );
  });

  test("stillness, shakes of a pixel, jumps and tiny moves list nothing", () => {
    expect(read(slide(1, () => 100))).toEqual([]);
    expect(read(slide(1, (t) => 100 + (Math.round(t * RATE) % 2)))).toEqual([]);
    // One frame out and back, and a jump with no frame in between.
    expect(read(slide(1, (t) => (Math.round(t * RATE) === 12 ? 200 : 100)))).toEqual([]);
    expect(read(slide(1, (t) => (t > 0.5 ? 200 : 100)))).toEqual([]);
    expect(read(slide(1, (t) => 100 + 3 * ramp(t, 0.3, 0.6)))).toEqual([]);
    expect(read({ boxes: [[0, 0, 9, 9]], times: [0] })).toEqual([]);
  });

  test("a landing whose one side wobbles by a pixel ends where it lands", () => {
    const { boxes, times } = slide(1.6, (t) => 60 + 300 * curve("easeIn")(ramp(t, 0.4, 1.2)));
    const wobbly = boxes.map(([a, b, c, d], f): Box => [a, b, f > 37 ? c + 1 : c, d]);
    expect(read({ boxes: wobbly, times })).toMatchObject([{ easing: "easeIn", toS: 1.2 }]);
  });

  test("a move with too few frames says how many it had", () => {
    expect(read(slide(1, (t) => 100 + 200 * ramp(t, 0.3, 0.4)))[0]).toMatchObject({ frames: 2 });
  });

  test("growth is read as size, but not for a shape that turns", () => {
    const { times } = slide(1.4, () => 0);
    const boxes = times.map((t): Box => {
      const half = Math.round(20 + 60 * curve("easeOut")(ramp(t, 0.3, 1.1)));
      return [240 - half, 135 - half, 240 + half, 135 + half];
    });
    expect(read({ boxes, times })).toMatchObject([
      { of: "size", easing: "easeOut", by: [250, 444] },
    ]);
    expect(read({ boxes, times }, true)).toEqual([]);
  });
});

// Seven blocks, each on its own row and curve (well apart, as near neighbours can blur into one), drawn by ummea and read back from the video file.
describe("curves drawn by ummea itself", () => {
  const names = [...Object.values(EDITOR_EASING).filter((n) => n !== "bounce"), LEAVE, LAND];
  const colours = ["#e03030", "#30c040", "#f0f0f0", "#e0c020", "#20c0d0", "#d040d0", "#f08020"];
  const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
  const time = (value: number) => ({ value, rateNumerator: RATE, rateDenominator: 1 });
  const range = { in: time(0), out: time(48) };
  const transform = {
    positionXPermille: 0,
    positionYPermille: 0,
    scaleXPermille: 1000,
    scaleYPermille: 1000,
    rotationMilliDegrees: 0,
    opacityPermille: 1000,
  };
  const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
  const dir = mkdtempSync(join(tmpdir(), "ummea-moves-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let shapes: Awaited<ReturnType<typeof measureRange>>["elements"][number]["elements"];

  beforeAll(async () => {
    const block = (n: number, box: object, color: string, keyframes?: object[]) => ({
      id: id(n),
      kind: "graphics",
      range,
      transform,
      motionBlur: false,
      layers: [{ kind: "rect", box, color }],
      ...(keyframes && { keyframes }),
    });
    const full = { xPermille: 0, yPermille: 0, widthPermille: 1000, heightPermille: 1000 };
    const rows = names.map((easing, i) => ({
      id: id(50 + i),
      kind: "graphics",
      items: [
        block(
          70 + i,
          { xPermille: 80, yPermille: 30 + i * 138, widthPermille: 60, heightPermille: 45 },
          colours[i]!,
          [
            { property: "positionXPermille", frame: 12, value: 0, easing },
            { property: "positionXPermille", frame: 36, value: 700 },
          ],
        ),
      ],
    }));
    const project = projectSchema.parse({
      id: id(1),
      name: "Curves",
      assets: [],
      sequences: [
        {
          id: id(2),
          name: "S",
          rate: { numerator: RATE, denominator: 1 },
          width: 960,
          height: 540,
          audioSampleRate: 48_000,
          tracks: [{ id: id(3), kind: "graphics", items: [block(4, full, "#101828")] }, ...rows],
        },
      ],
      activeSequenceId: id(2),
    });
    const outPath = join(dir, "curves.mp4");
    await render(project, id(2), {
      quality: "draft",
      outPath,
      toolsDir,
      log: () => {},
      style: DEFAULT_STYLE_PRESET,
    });
    const swatch = (hex: string): Swatch => {
      const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
      return { hex, lab: rgbToLab(r!, g!, b!), share: 0.1 };
    };
    const { ffmpeg } = await resolveTools(DEFAULT_BUILD, toolsDir);
    const { elements } = await measureRange(
      ffmpeg,
      outPath,
      {
        swatches: ["#101828", ...colours].map(swatch),
        accents: [],
        cutsS: [],
        width: 480,
        height: 270,
        rate: 15,
      },
      { startS: 0, endS: 1.6 },
      { sourceRate: RATE, tmpDir: dir },
    );
    shapes = elements[0]!.elements;
  }, 60_000);

  test.each(names)("%s is read back", (name) => {
    const colour = colours[names.indexOf(name)];
    const moves = shapes.find((e) => e.colour === colour)!.moves!;
    expect(moves).toHaveLength(1);
    const [m] = moves;
    expect(Math.abs(m!.by[0] - 700)).toBeLessThanOrEqual(5);
    expect(worst(m!.reach, name)).toBeLessThanOrEqual(name === LAND ? SOFT_POINTS : REACH_POINTS);
    if (name === LEAVE || name === LAND) return expect(m!.misfit).toBeGreaterThanOrEqual(ODD);
    expect(m!.easing).toBe(name);
    expect(m!.misfit).toBeLessThanOrEqual(NAMED);
  });
});
