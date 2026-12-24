import { describe, expect, test } from "bun:test";
import { createShadingReader } from "./reference-shading";

const [W, H] = [160, 120];
type Rgb = readonly [number, number, number];
const grey = (v: number): Rgb => [v, v, v];
const RED: Rgb = [220, 30, 30];

function read(at: (x: number, y: number) => Rgb) {
  const rgb = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgb.set(at(x, y), (y * W + x) * 3);
  return createShadingReader({ width: W, height: H }).read(rgb);
}

// A 60x3 line with its top left at 50, 80.
const onLine = (x: number, y: number) => x >= 50 && x < 110 && y >= 80 && y < 83;
const LINE_BOX = [50, 80, 110, 83] as const;

describe("shading reader", () => {
  test("a flat background holds no bands", () => {
    expect(read(() => grey(200))).toEqual([]);
  });

  test("a frame whose background is all margin of coloured marks holds no bands", () => {
    expect(read((x, y) => ((x + y) % 3 === 0 ? RED : grey(200)))).toEqual([]);
  });

  test.each([
    ["darker than grey", 200, 190, false],
    ["lighter than grey", 100, 110, true],
    ["on pure black", 0, 12, true],
    ["on pure white", 255, 243, false],
  ])("a faint line %s is one band", (_, ground, line, lighter) => {
    const bands = read((x, y) => grey(onLine(x, y) ? line : ground));
    expect(bands).toHaveLength(1);
    expect(bands[0]).toMatchObject({ lighter, box: LINE_BOX, cx: 80, cy: 81.5 });
    expect(bands[0]!.px).toHaveLength(180);
    expect(bands[0]!.hex).toBe(`#${line.toString(16).padStart(2, "0").repeat(3)}`);
  });

  test("a gradual change of background is not a band, a line across it is", () => {
    const ramp = (x: number) => 180 + Math.floor(x / 16);
    expect(read((x) => grey(ramp(x)))).toEqual([]);
    const bands = read((x, y) => grey(ramp(x) - (onLine(x, y) ? 12 : 0)));
    expect(bands.map((b) => b.box)).toEqual([[...LINE_BOX]]);
  });

  test("cells wholly under a coloured block take the frame's level and add no band", () => {
    const bands = read((x, y) => (y < 60 && x < 100 ? RED : grey(onLine(x, y) ? 190 : 200)));
    expect(bands.map((b) => b.box)).toEqual([[...LINE_BOX]]);
  });
});
