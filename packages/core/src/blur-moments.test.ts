import { describe, expect, test } from "bun:test";
import { blurNeed } from "./blur-moments";
import type { OverlayItem } from "./draw-types";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import type { CaptionItem, GraphicsItem, GraphicsLayer } from "./timeline";
import { typeSize } from "./type-scale";

const at = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const range = { in: at(0), out: at(60) };
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1000,
  scaleYPermille: 1000,
  rotationMilliDegrees: 0,
  opacityPermille: 1000,
};
const card: GraphicsLayer = {
  kind: "rect",
  box: { xPermille: 300, yPermille: 300, widthPermille: 400, heightPermille: 400 },
  color: "#ffffff",
};
const shown = (extra: Partial<GraphicsItem> = {}): OverlayItem =>
  ({ id: "card", kind: "graphics", range, transform, layers: [card], ...extra }) as GraphicsItem;
// Goes `by` a frame, evenly.
const keyed = (property: string, by: number, from = 0) =>
  [
    { property, frame: 0, value: from, easing: "linear" },
    { property, frame: 60, value: from + 60 * by },
  ] as NonNullable<GraphicsItem["keyframes"]>;

// The eight middles of a half-open shutter at frame 30.
const times = Array.from({ length: 8 }, (_, s) => 30 + 0.5 * ((s + 0.5) / 8 - 0.5));
const HD = { width: 1_920, height: 1_080 };
const need = (item: OverlayItem, size = HD, most = 64) =>
  blurNeed(item, times, most, size, DEFAULT_STYLE_PRESET);
const slide = (by: number, extra: Partial<GraphicsItem> = {}) =>
  shown({ keyframes: keyed("positionXPermille", by), ...extra });

describe("how many blur moments an item needs", () => {
  test("still and slow items keep the usual ones", () => {
    expect(need(shown())).toBe(8);
    expect(need(slide(1))).toBe(8);
    expect(need(shown({ keyframes: keyed("rotationMilliDegrees", 100) }))).toBe(8);
  });

  test("it doubles with the distance, and stops at the most", () => {
    const counts = [1, 5, 10, 20, 40, 80, 160, 900].map((by) => need(slide(by)));
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(new Set(counts)).toEqual(new Set([8, 16, 32, 64]));
    expect(need(slide(900), HD, 32)).toBe(32);
  });

  test("a draft-sized and a 4K frame need as many as HD", () => {
    for (const by of [5, 20, 40, 80]) {
      const hd = need(slide(by));
      expect(need(slide(by), { width: 960, height: 540 })).toBe(hd);
      expect(need(slide(by), { width: 3_840, height: 2_160 })).toBe(hd);
    }
  });

  test.each<[string, Partial<GraphicsItem>]>([
    ["a zoom", { keyframes: keyed("scaleXPermille", 150, -3_500) }],
    ["a flat turn", { keyframes: keyed("rotationMilliDegrees", 40_000) }],
    ["a tilt", { keyframes: keyed("rotationYMilliDegrees", 40_000) }],
    ["a leader's move", { follow: { itemId: "up" }, leader: slide(150) } as object],
    [
      "the camera's move",
      { depthPermille: 0, camera: { keyframes: keyed("xPermille", 150) } } as object,
    ],
    ["a shape's turn", { ...lineLayers(), keyframes: keyed("rotationMilliDegrees", 40_000) }],
  ])("%s counts", (_, extra) => {
    expect(need(shown(extra))).toBeGreaterThan(8);
  });

  test("words travelling along a path count, and more the faster they go", () => {
    const words = {
      kind: "text",
      onPath: { along: { type: "ellipse", centre: [500, 500], rx: 300, ry: 300 } },
      text: "round and round",
      color: "#ffffff",
      fontSizePermille: 60,
    } as GraphicsLayer;
    const spin = (by: number) =>
      need(shown({ layers: [words], keyframes: keyed("textPathPermille", by) }));
    expect(spin(1)).toBe(8);
    expect(spin(20)).toBeGreaterThan(8);
    expect(spin(80)).toBeGreaterThan(spin(20));
    expect(need(shown({ keyframes: keyed("textPathPermille", 80) }))).toBe(8);
  });

  test("words sized by a step count at the size the project's style draws them", () => {
    const type = { ...DEFAULT_STYLE_PRESET.type, baseWide: 0.06 };
    const fontSizePermille = (typeSize(5, type, HD.width, HD.height) / HD.height) * 1000;
    const spin = (size: { step: number } | { fontSizePermille: number }, by: number) => {
      const along = { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 };
      const words = { kind: "text", text: "round", color: "#ffffff", onPath: { along }, ...size };
      const layers = [words as GraphicsLayer];
      const item = shown({ layers, keyframes: keyed("textPathPermille", by) });
      return blurNeed(item, times, 256, HD, { ...DEFAULT_STYLE_PRESET, type });
    };
    const speeds = [20, 40, 80, 160];
    const needs = speeds.map((by) => spin({ fontSizePermille }, by));
    expect(new Set(needs).size).toBeGreaterThan(1);
    expect(speeds.map((by) => spin({ step: 5 }, by))).toEqual(needs);
  });

  test("a caption counts too", () => {
    const caption = (by: number) =>
      ({
        id: "words",
        kind: "caption",
        range,
        text: "hello there",
        keyframes: keyed("positionYPermille", by),
      }) as CaptionItem;
    expect(need(caption(1))).toBe(8);
    expect(need(caption(150))).toBeGreaterThan(8);
  });

  test("a huge zoom counts by what is in the frame, not by its corners far outside it", () => {
    const zoom = shown({
      transform: { ...transform, scaleYPermille: 100_000 },
      keyframes: keyed("scaleXPermille", 60, 100_000),
    });
    expect(need(zoom)).toBe(8);
  });

  test("a big zoom counts up to the frame's edge, between the lines its box is followed on", () => {
    // The box's own lines lie 1.3 frames apart, off centre; the frame's edges go 6.6 pixels a time.
    const zoom = shown({
      transform: { ...transform, positionXPermille: 300 },
      keyframes: keyed("scaleXPermille", 900, 13_000 - 30 * 900),
    });
    expect(need(zoom)).toBeGreaterThan(16);
  });

  test("an item that can't be seen, or that changes only in its drawing, keeps the usual ones", () => {
    const hidden = { ...transform, opacityPermille: 0 };
    expect(need(slide(900, { transform: hidden }))).toBe(8);
    for (const property of ["drawPermille", "lettersPermille", "maskScalePermille"])
      expect(need(shown({ keyframes: keyed(property, 16) }))).toBe(8);
  });
});

function lineLayers(): Partial<GraphicsItem> {
  const layer = {
    kind: "shape",
    geometry: {
      type: "line",
      points: [
        [200, 500],
        [800, 500],
      ],
    },
    stroke: "#ffffff",
    strokeWidthPermille: 6,
  };
  return { layers: [layer as unknown as GraphicsLayer] };
}
