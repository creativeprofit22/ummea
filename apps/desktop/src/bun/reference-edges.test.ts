import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD, projectSchema, resolveStylePreset } from "@ummea/core";
import * as ffmpeg from "./ffmpeg";
import { lookDraft, measureReference, rgbToLab } from "./reference";
import {
  type EdgeReading,
  edgeVerdict,
  edgeWidth,
  edgeWindows,
  readEdges,
} from "./reference-edges";
import { render } from "./render";
import { resolveTools } from "./toolchain";

const SIZE = { width: 320, height: 60 };
const colours = [
  { hex: "#101820", lab: rgbToLab(0x10, 0x18, 0x20) },
  { hex: "#ff5030", lab: rgbToLab(0xff, 0x50, 0x30) },
];
const [GROUND, SHAPE] = [
  [0x10, 0x18, 0x20],
  [0xff, 0x50, 0x30],
];

// A 60 px block whose left edge is at `x`, averaged over `smear` px of travel.
function block(x: number, smear: number): Uint8Array {
  const rgb = new Uint8Array(SIZE.width * SIZE.height * 3);
  const n = 16;
  for (let px = 0; px < SIZE.width; px++) {
    let cover = 0;
    for (let k = 0; k < n; k++) {
      const left = x + smear * ((k + 0.5) / n - 0.5);
      cover += Math.max(0, Math.min(px + 1, left + 60) - Math.max(px, left)) / n;
    }
    for (let y = 0; y < SIZE.height; y++)
      for (let c = 0; c < 3; c++) {
        const inside = y >= 10 && y < 50 ? cover : 0;
        rgb[(y * SIZE.width + px) * 3 + c] = Math.round(
          GROUND![c]! + (SHAPE![c]! - GROUND![c]!) * inside,
        );
      }
  }
  return rgb;
}

const STEP = 16;
// Rest, ten steps of STEP px, rest; `hold` repeats each moving picture.
function slide(shutter: number, hold = 1): Uint8Array[] {
  const still = (x: number) => Array.from({ length: 5 }, () => block(x, 0));
  const moving = Array.from({ length: 9 }, (_, i) => block(30 + STEP * (i + 1), STEP * shutter));
  return [
    ...still(30),
    ...moving.flatMap((f) => Array.from({ length: hold }, () => f)),
    ...still(30 + STEP * 10),
  ];
}
const five = (frames: Uint8Array[]) =>
  Array.from({ length: 5 }, () => readEdges(frames, SIZE, colours));

describe("edgeVerdict", () => {
  test("reads a crisp slide as sharp and a half-frame shutter as blurred", () => {
    expect(edgeVerdict(five(slide(0)))).toEqual({ verdict: "sharp", moves: 5 });
    expect(edgeVerdict(five(slide(0.5)))).toEqual({ verdict: "blurred", moves: 5 });
  });

  test("a full-frame shutter is never sharp", () => {
    expect(edgeVerdict(five(slide(1))).verdict).not.toBe("sharp");
  });

  test("frames held for two or three don't change the answer", () => {
    for (const hold of [2, 3]) {
      expect(edgeVerdict(five(slide(0, hold))).verdict).toBe("sharp");
      expect(edgeVerdict(five(slide(0.5, hold))).verdict).toBe("blurred");
    }
  });

  test("with nothing at rest to compare with, it is unclear", () => {
    const moving = readEdges(slide(0), SIZE, colours).filter((r) => r.travel > 0);
    expect(moving.length).toBeGreaterThan(0);
    expect(edgeVerdict(Array.from({ length: 5 }, () => moving))).toEqual({
      verdict: "unclear",
      moves: 0,
    });
  });

  test("too few separate moves, or mixed ones, are unclear", () => {
    const [sharp, blurred] = [slide(0), slide(0.5)].map((f) => readEdges(f, SIZE, colours)) as [
      EdgeReading[],
      EdgeReading[],
    ];
    expect(edgeVerdict([sharp, sharp]).verdict).toBe("unclear");
    expect(edgeVerdict([blurred, blurred]).verdict).toBe("unclear");
    expect(edgeVerdict([sharp, sharp, sharp, sharp, blurred]).verdict).toBe("unclear");
    expect(edgeVerdict([]).verdict).toBe("unclear");
  });
});

describe("edgeWidth", () => {
  const size = { width: 64, height: 48 };
  const box: [number, number, number, number] = [20, 14, 44, 34];
  type Paint = (outside: number, x: number, y: number) => number[];
  const mixed = (u: number) => SHAPE!.map((v, c) => Math.round(v + (GROUND![c]! - v) * u));
  // `outside`: px from the pixel's middle to the box's nearest side, negative inside.
  const paint = (colour: Paint) => {
    const rgb = new Uint8Array(size.width * size.height * 3);
    for (let y = 0; y < size.height; y++)
      for (let x = 0; x < size.width; x++) {
        const [px, py] = [x + 0.5, y + 0.5];
        const outside = Math.max(box[0] - px, px - box[2], box[1] - py, py - box[3]);
        rgb.set(colour(outside, x, y), (y * size.width + x) * 3);
      }
    return rgb;
  };
  const crisp: Paint = (outside) => mixed(outside > 0 ? 1 : 0);
  const ramp: Paint = (outside) => mixed(Math.max(0, Math.min(1, outside / 5 + 0.5)));
  const width = (colour: Paint, side = 0, at = box, travel = 0, own = SHAPE!) =>
    edgeWidth(paint(colour), size, at, side, travel, own);

  test("reads a crisp edge and a 5 px ramp on all four sides", () => {
    for (const side of [0, 1, 2, 3]) {
      expect(width(crisp, side)).toBeCloseTo(0.8, 5);
      expect(width(ramp, side)).toBeCloseTo(4, 1);
    }
  });

  test("needs room for the read on both sides of the edge", () => {
    expect(width(crisp, 0, [5, 14, 44, 34])).toBeUndefined();
    expect(width(crisp, 2, [20, 14, 60, 34])).toBeUndefined();
    expect(width(crisp, 1, [20, 5, 44, 34])).toBeUndefined();
    expect(width(crisp, 3, [20, 14, 44, 44])).toBeUndefined();
    expect(width(crisp, 0, [20, 14, 27, 34])).toBeUndefined();
    expect(width(crisp, 0, box, 40)).toBeUndefined();
  });

  test("needs the shape's own colour inside and contrast outside", () => {
    expect(width(crisp, 0, box, 0, GROUND!)).toBeUndefined();
    expect(width((outside) => mixed(outside > 0 ? 0.1 : 0))).toBeUndefined();
  });

  test("a third colour on the way is not an edge", () => {
    expect(
      width((outside, x, y) => (outside > 0 && outside < 2 ? [0, 255, 0] : crisp(outside, x, y))),
    ).toBeUndefined();
  });

  test("needs five scanlines that agree", () => {
    const rows = (n: number): Paint => {
      return (outside, x, y) => (y < box[1] + n ? crisp(outside, x, y) : GROUND!);
    };
    expect(width(rows(4))).toBeUndefined();
    expect(width(rows(5))).toBeCloseTo(0.8, 5);
  });

  test("an edge away from the box's side is not measured", () => {
    expect(width(crisp, 0, [23, 14, 44, 34])).toBeUndefined();
  });
});

test("edgeWindows takes the fastest moves across the film and stays inside their shots", () => {
  // A shape moving `step` px a frame for four frames from frame `f`.
  const move = (shot: number, f: number, step: number) => ({
    colour: 1,
    shot,
    samples: Array.from({ length: 5 }, (_, i) => ({
      f: f + i,
      area: 400,
      cx: 20 + i * step,
      cy: 20,
      box: [10 + i * step, 10, 30 + i * step, 30] as [number, number, number, number],
      opacity: 1,
    })),
  });
  const film = { rate: 10, cutsS: [5, 80], durationS: 100 };
  const found = (tracks: ReturnType<typeof move>[]) => edgeWindows(tracks, film);
  // The 3 px drift is too slow, and the move just after the cut starts at the cut.
  expect(found([move(0, 10, 30), move(0, 30, 3), move(1, 50, 20)])).toEqual([
    { startS: 0.8, endS: 1.5 },
    { startS: 5, endS: 5.5 },
  ]);
  // One slow move early on still gets a place beside many fast ones.
  const late = Array.from({ length: 12 }, (_, i) => move(2, 810 + i * 10, 40));
  const windows = found([move(0, 10, 10), ...late]);
  expect(windows).toHaveLength(8);
  expect(windows[0]).toEqual({ startS: 0.8, endS: 1.5 });
});

describe("a rendered slide", () => {
  const dir = mkdtempSync(join(tmpdir(), "ummea-edges-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
  const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
  const FRAMES = 100;
  const rect = (n: number, color: string, box: number[], keyframes?: unknown[]) => ({
    id: id(n),
    kind: "graphics",
    range: { in: t(0), out: t(FRAMES) },
    transform: {
      positionXPermille: 0,
      positionYPermille: 0,
      scaleXPermille: 1_000,
      scaleYPermille: 1_000,
      rotationMilliDegrees: 0,
      opacityPermille: 1_000,
    },
    layers: [
      {
        kind: "rect",
        box: {
          xPermille: box[0],
          yPermille: box[1],
          widthPermille: box[2],
          heightPermille: box[3],
        },
        color,
      },
    ],
    ...(keyframes && { keyframes }),
  });
  // Four fast slides there and back, each followed by a hold.
  const keyframes = [0, 1, 2, 3].flatMap((k) => {
    const [from, to] = k % 2 ? [500, 0] : [0, 500];
    const frame = 8 + k * 24;
    return [
      { property: "positionXPermille", frame, value: from, easing: "linear" },
      { property: "positionXPermille", frame: frame + 8, value: to },
    ];
  });
  const project = projectSchema.parse({
    id: id(99),
    name: "P",
    assets: [],
    sequences: [
      {
        id: id(10),
        name: "S",
        rate: { numerator: 30, denominator: 1 },
        width: 320,
        height: 180,
        audioSampleRate: 48_000,
        tracks: [
          ["#101820", [0, 0, 1000, 1000]],
          ["#ff5030", [100, 100, 200, 250], keyframes],
          ["#f0f0f0", [100, 600, 200, 250], keyframes],
        ].map(([color, box, keys], i) => ({
          id: id(20 + i),
          kind: "graphics",
          items: [rect(30 + i, color as string, box as number[], keys as unknown[])],
        })),
      },
    ],
    activeSequenceId: id(10),
  });

  test("reads as sharp with blurSamples 1 and blurred with 8, and drafts blur off only when sharp", async () => {
    const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
    const tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
      encoder: "libx264",
      build: DEFAULT_BUILD,
      tools,
      results: [],
    });
    const read = async (blurSamples: number) => {
      const outPath = join(dir, `slide-${blurSamples}.mp4`);
      const style = resolveStylePreset({ motion: { blurSamples } });
      await render(project, id(10), { quality: "export", outPath, toolsDir, log: () => {}, style });
      const { measure } = await measureReference(tools.ffmpeg, outPath, {
        durationS: FRAMES / 30,
        elements: { width: 320, height: 180 },
        sourceRate: 30,
        tmpDir: dir,
        decode: "cpu",
      });
      return [measure.fastEdges?.verdict, lookDraft(measure).style.motion?.blurSamples];
    };
    try {
      expect(await Promise.all([read(1), read(8)])).toEqual([
        ["sharp", 1],
        ["blurred", undefined],
      ]);
    } finally {
      choose.mockRestore();
    }
  }, 30_000);
});
