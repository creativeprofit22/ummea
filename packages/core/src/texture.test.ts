import { describe, expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import { textureTile } from "./texture";

const palette = DEFAULT_STYLE_PRESET.colour.palette;
const px = (tile: { width: number; data: Uint8ClampedArray }, x: number, y: number) => [
  ...tile.data.subarray((y * tile.width + x) * 4, (y * tile.width + x) * 4 + 4),
];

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
