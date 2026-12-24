import { describe, expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import {
  gradientLine,
  gradientStops,
  imageTileSize,
  opaqueGradient,
  textureFallback,
  textureTile,
} from "./texture";

const palette = DEFAULT_STYLE_PRESET.colour.palette;
const px = (tile: { width: number; data: Uint8ClampedArray }, x: number, y: number) => [
  ...tile.data.subarray((y * tile.width + x) * 4, (y * tile.width + x) * 4 + 4),
];

describe("imageTileSize", () => {
  test("a full-frame 16:9 image at 1080p keeps its size", () => {
    expect(imageTileSize(1000, 1920, 1080, 1080)).toEqual({
      width: 1920,
      height: 1080,
      scaleX: 1,
      scaleY: 1,
    });
  });

  test("past the cap both sides shrink together and scale back to the logical size", () => {
    for (const [w, h, frame] of [
      [8000, 1000, 2160],
      [100, 200, 4320],
    ]) {
      const tile = imageTileSize(1000, w!, h!, frame!);
      expect(Math.max(tile.width, tile.height)).toBe(4096);
      expect(tile.width / tile.height).toBeCloseTo(w! / h!, 1);
      expect(tile.width * tile.scaleX).toBeCloseTo(Math.round((w! * frame!) / h!), 6);
      expect(tile.height * tile.scaleY).toBeCloseTo(frame!, 6);
    }
  });
});

describe("textureTile", () => {
  test("a halftone tile is one dot spacing with ink at the centre and paper at the corner", () => {
    const tile = textureTile(
      { kind: "halftone", scalePermille: 20, colors: ["#ff0000", "#0000ff"] },
      1000,
      palette,
    );
    expect([tile.width, tile.height]).toEqual([20, 20]);
    expect(px(tile, 10, 10)).toEqual([255, 0, 0, 255]);
    expect(px(tile, 0, 0)).toEqual([0, 0, 255, 255]);
  });

  test("a halftone without paper is see-through between dots", () => {
    const tile = textureTile(
      { kind: "halftone", scalePermille: 20, colors: ["ink"] },
      1000,
      palette,
    );
    expect(px(tile, 0, 0)[3]).toBe(0);
    expect(px(tile, 10, 10)[3]).toBe(255);
  });

  test("noise is the same for one seed and different for another", () => {
    const noise = (seed: number) =>
      textureTile(
        { kind: "noise", seed, scalePermille: 3, colors: ["#000000", "#ffffff"] },
        1080,
        palette,
      );
    const a = noise(7);
    expect(a.width).toBe(a.height);
    expect(a.width).toBeGreaterThanOrEqual(256);
    expect(Bun.hash(a.data)).toBe(Bun.hash(noise(7).data));
    expect(Bun.hash(a.data)).not.toBe(Bun.hash(noise(8).data));
    // The ramp's ends both show.
    const reds = a.data.filter((_, i) => i % 4 === 0);
    expect(Math.min(...reds)).toBeLessThan(40);
    expect(Math.max(...reds)).toBeGreaterThan(215);
  });

  test("past the cap a tile stops at 1024 px and scales back to the asked length", () => {
    for (const kind of ["halftone", "stripes"] as const) {
      const tile = textureTile(
        { kind, scalePermille: 1000, colors: ["#ff0000", "#00ff00"] },
        2160,
        palette,
      );
      expect(tile.width).toBe(1024);
      expect(tile.width * tile.scaleX).toBeCloseTo(2160, 6);
      expect(tile.scaleY).toBe(kind === "halftone" ? tile.scaleX : 1);
    }
    const noise = (frame: number) =>
      textureTile(
        { kind: "noise", seed: 7, scalePermille: 20, colors: ["#000000", "#ffffff"] },
        frame,
        palette,
      );
    // Cell 7.2 px fits; cell 21.6 px wants 2765 px of the same 128 cells.
    expect([noise(360).width, noise(360).scaleX]).toEqual([922, 1]);
    const large = noise(1080);
    expect(large.width).toBe(1024);
    expect(large.width * large.scaleX).toBeCloseTo(2765, 6);
    expect(large.scaleY).toBe(large.scaleX);
  });

  test("a stripes tile is one period split into equal bands", () => {
    const tile = textureTile(
      { kind: "stripes", scalePermille: 40, colors: ["#ff0000", "#00ff00"] },
      1000,
      palette,
    );
    expect([tile.width, tile.height]).toEqual([40, 1]);
    expect(px(tile, 5, 0)).toEqual([255, 0, 0, 255]);
    expect(px(tile, 25, 0)).toEqual([0, 255, 0, 255]);
  });
});

describe("linear gradients", () => {
  const stops = (...colors: string[]) => gradientStops(colors, palette);

  test("the line runs through the centre and its ends reach the corners", () => {
    const box = { x: 10, y: 20, width: 200, height: 100 };
    const near = (angle: number, want: number[]) => {
      const { x0, y0, x1, y1 } = gradientLine(box, angle);
      [x0, y0, x1, y1].forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 6));
    };
    near(0, [10, 70, 210, 70]);
    near(90, [110, 20, 110, 120]);
    near(180, [210, 70, 10, 70]);
    // At 45 degrees the top-left corner projects exactly onto the start.
    near(45, [35, -5, 185, 145]);
  });

  test("solid colours are spaced evenly, palette names resolved", () => {
    expect(stops("#ff0000", "#00ff00", "#0000ff")).toEqual([
      { offset: 0, colour: "#ff0000ff" },
      { offset: 0.5, colour: "#00ff00ff" },
      { offset: 1, colour: "#0000ffff" },
    ]);
    expect(stops("accent", "ink")[0]!.colour.slice(0, 7)).toBe(palette.accent.slice(0, 7));
  });

  test("a clear end borrows its neighbour's colour, on both sides when it is in the middle", () => {
    expect(stops("#00000000", "#ff0000")).toEqual([
      { offset: 0, colour: "#ff000000" },
      { offset: 1, colour: "#ff0000ff" },
    ]);
    expect(stops("#ff0000", "#00000000", "#0000ff")).toEqual([
      { offset: 0, colour: "#ff0000ff" },
      { offset: 0.5, colour: "#ff000000" },
      { offset: 0.5, colour: "#0000ff00" },
      { offset: 1, colour: "#0000ffff" },
    ]);
  });

  test("a change of colour and alpha together gets alpha-weighted stops in between", () => {
    const mixed = stops("#ff0000", "#0000ff40");
    expect(mixed).toHaveLength(17);
    // Halfway, red carries 255 / (255 + 64) of the colour.
    expect(mixed[8]).toEqual({ offset: 0.5, colour: "#cc0033a0" });
  });

  test("the flat fallback is the most opaque colour, and only solid colours count as opaque", () => {
    const fade = { kind: "linearGradient" as const, colors: ["#00000000", "#ff000080", "accent"] };
    expect(textureFallback(fade, undefined, palette)).toBe("accent");
    expect(textureFallback(fade, "#123456", palette)).toBe("#123456");
    expect(opaqueGradient(fade, palette)).toBe(false);
    expect(opaqueGradient({ ...fade, colors: ["accent", "#ff0000"] }, palette)).toBe(true);
  });
});
