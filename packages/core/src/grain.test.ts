import { describe, expect, test } from "bun:test";
import { grainCrop, grainOffset, grainPlate } from "./grain";

const grain = { amount: 0.5, sizePermille: 20, seed: 7 };

function stats(values: Uint8Array) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
  return { mean, sd };
}

describe("grain plate", () => {
  test("is the frame plus a margin, noise in luma and flat chroma", () => {
    const { bytes, width, height } = grainPlate(160, 90, grain);
    expect([width, height]).toEqual([416, 346]);
    expect(bytes.length).toBe((width * height * 3) / 2);
    const { mean, sd } = stats(bytes.subarray(0, width * height));
    expect(mean).toBeCloseTo(128, 0);
    // amount 0.5 of 40 levels.
    expect(sd).toBeGreaterThan(18);
    expect(sd).toBeLessThan(22);
    expect(bytes.subarray(width * height).every((b) => b === 128)).toBe(true);
  });

  test("the same seed gives the same bytes; another seed does not", () => {
    const a = grainPlate(160, 90, grain).bytes;
    expect(Buffer.from(grainPlate(160, 90, grain).bytes).equals(a)).toBe(true);
    expect(Buffer.from(grainPlate(160, 90, { ...grain, seed: 8 }).bytes).equals(a)).toBe(false);
  });

  test("a bigger grain size makes neighbouring pixels alike", () => {
    const step = (sizePermille: number) => {
      const { bytes, width } = grainPlate(1_000, 1_000, { ...grain, sizePermille });
      let sum = 0;
      for (let x = 0; x < width - 1; x++) sum += Math.abs(bytes[x + 1]! - bytes[x]!);
      return sum / width;
    };
    expect(step(6)).toBeLessThan(step(1) / 2);
  });

  test("offsets stay in the margin, move every frame and match the crop filter", () => {
    const seen = new Set<string>();
    for (let n = 0; n < 3_000; n++) {
      const { x, y } = grainOffset(7, n);
      expect(x >= 0 && x <= 256 && y >= 0 && y <= 256).toBe(true);
      seen.add(`${x},${y}`);
    }
    expect(seen.size).toBe(3_000);
    const { x, y } = grainOffset(7, 0);
    expect(grainCrop(160, 90, 7)).toBe(
      `crop=160:90:x='mod(n*97+${x},251)':y='mod(n*151+${y},241)':exact=1`,
    );
  });
});
