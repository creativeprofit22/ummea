import { describe, expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import {
  clipStops,
  coverPlacement,
  coverTileSize,
  flowStops,
  gradientFill,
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

describe("coverPlacement", () => {
  const box = { x: 100, y: 50, width: 400, height: 200 };

  test("a wide, tall or square picture covers the box, centred, at one scale", () => {
    for (const [w, h] of [
      [1920, 1080],
      [1080, 1920],
      [3000, 300],
      [500, 500],
    ] as const) {
      const p = coverPlacement(box, w, h);
      expect([p.centreX, p.centreY]).toEqual([300, 150]);
      expect(p.width / p.height).toBeCloseTo(w / h, 9);
      // Half a tile pixel hangs over on the tight sides, and no more.
      const tile = coverTileSize(w, h, p.level);
      const spareX = p.width - p.width / tile.width - box.width;
      const spareY = p.height - p.height / tile.height - box.height;
      expect(Math.min(spareX, spareY)).toBeCloseTo(0, 6);
      expect(Math.max(spareX, spareY)).toBeGreaterThanOrEqual(0);
    }
  });

  test("a turned picture still reaches every corner of the box", () => {
    for (const angle of [-200, 30, 45, 90]) {
      const p = coverPlacement(box, 1600, 900, angle);
      const rad = (-angle / 180) * Math.PI;
      for (const x of [-200, 200])
        for (const y of [-100, 100]) {
          expect(Math.abs(x * Math.cos(rad) - y * Math.sin(rad))).toBeLessThan(p.width / 2);
          expect(Math.abs(x * Math.sin(rad) + y * Math.cos(rad))).toBeLessThan(p.height / 2);
        }
    }
  });

  test("the picture is halved while it stays at least as large as it shows", () => {
    const square = { x: 0, y: 0, width: 100, height: 100 };
    const level = (side: number, onScreen = 1) =>
      coverPlacement(square, side, side, 0, onScreen).level;
    expect([50, 100, 199, 200, 399, 400, 800].map((s) => level(s))).toEqual([0, 0, 0, 1, 1, 2, 3]);
    expect(level(800, 4)).toBe(1);
    expect(level(800, 20)).toBe(0);
    // Past the cap the first tile is already smaller than the picture.
    expect(coverTileSize(8192, 4096, 0)).toEqual({ width: 4096, height: 2048 });
    expect(coverPlacement({ ...square, width: 200 }, 8192, 4096).level).toBe(4);
  });

  test("no width, a one-pixel picture and a zero scale stay finite", () => {
    const flat = coverPlacement({ x: 0, y: 0, width: 0, height: 0 }, 1, 1, 0, 0);
    expect(Object.values(flat).every(Number.isFinite)).toBe(true);
    expect(flat.width).toBeGreaterThan(0);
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
    const round = { kind: "radialGradient" as const, colors: ["accent", "#ff000000"] };
    expect(textureFallback(round, undefined, palette)).toBe("accent");
    expect(opaqueGradient(round, palette)).toBe(false);
    expect(opaqueGradient({ ...round, colors: ["accent", "ink"] }, palette)).toBe(true);
  });
});

describe("round and moving gradients", () => {
  const [RED, GREEN, BLUE] = ["#ff0000", "#00ff00", "#0000ff"] as const;
  const box = { x: 10, y: 20, width: 200, height: 100 };
  type Stop = { offset: number; colour: string };
  // The line or circle asked for, and its stops.
  const made = (texture: object, flow?: number) => {
    let line: number[] = [];
    const stops: Stop[] = [];
    const start = (...at: number[]) => {
      line = at;
      return { addColorStop: (offset: number, colour: string) => stops.push({ offset, colour }) };
    };
    const ctx = { createLinearGradient: start, createRadialGradient: start } as never;
    gradientFill(ctx, texture as Parameters<typeof gradientFill>[1], box, palette, flow);
    return { line, stops };
  };
  // Where each colour sits along the still gradient.
  const places = (list: Stop[]) => list.map((s) => [Number(s.offset.toFixed(6)), s.colour]);

  test("a round one runs from the centre to the nearest edge", () => {
    const { line, stops } = made({ kind: "radialGradient", colors: [RED, "#00000000"] });
    expect(line).toEqual([110, 70, 0, 110, 70, 50]);
    expect(stops).toEqual([
      { offset: 0, colour: "#ff0000ff" },
      { offset: 1, colour: "#ff000000" },
    ]);
  });

  test("the loop blends the last colour back into the first", () => {
    // Two colours fill half the loop, so half way through it they have swapped ends.
    expect(places(flowStops([RED, BLUE], palette, 500)).slice(3, 9)).toEqual([
      [-1, "#ff0000ff"],
      [0, "#0000ffff"],
      [1, "#ff0000ff"],
      [1, "#ff0000ff"],
      [2, "#0000ffff"],
      [3, "#ff0000ff"],
    ]);
  });

  test("a list that already ends on its first colour doesn't hold it twice", () => {
    const stops = flowStops([RED, BLUE, RED], palette, 250);
    expect(places(stops).slice(3, 9)).toEqual([
      [-0.75, "#ff0000ff"],
      [-0.25, "#0000ffff"],
      [0.25, "#ff0000ff"],
      [0.25, "#ff0000ff"],
      [0.75, "#0000ffff"],
      [1.25, "#ff0000ff"],
    ]);
  });

  test("whole loops look the same, and backwards is the rest of the way forwards", () => {
    for (const kind of ["linearGradient", "radialGradient"]) {
      const texture = { kind, colors: [RED, GREEN, "#0000ff40"] };
      for (const flow of [1_000, 3_000, -2_000])
        expect(made(texture, flow)).toEqual(made(texture, 0));
      expect(made(texture, -250)).toEqual(made(texture, 750));
      expect(made(texture, 2_100)).toEqual(made(texture, 100));
      expect(made(texture, 100)).not.toEqual(made(texture, 0));
    }
  });

  test("moving stops run from 0 to 1 in order, and a circle's are cut at its centre and edge", () => {
    for (const flow of [1, 333.3, 999]) {
      for (const kind of ["linearGradient", "radialGradient"]) {
        const { stops } = made({ kind, colors: [RED, "#00000000", BLUE] }, flow);
        expect([stops[0]!.offset, stops.at(-1)!.offset]).toEqual([0, 1]);
        stops.forEach((s, i) => expect(s.offset).toBeGreaterThanOrEqual(stops[i - 1]?.offset ?? 0));
      }
    }
    expect(
      clipStops(
        [
          { offset: -1, colour: "#000000ff" },
          { offset: 3, colour: "#c8c8c800" },
        ],
        palette,
      ),
    ).toEqual([
      { offset: 0, colour: "#323232bf" },
      { offset: 1, colour: "#64646480" },
    ]);
  });
});
