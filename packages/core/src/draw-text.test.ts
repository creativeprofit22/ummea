import { describe, expect, test } from "bun:test";
import type { Canvas2D } from "./draw-types";
import { layerBox, type BoxLayer } from "./draw-shape";
import { drawText, needsSave } from "./draw-text";
import { DEFAULT_STYLE_PRESET } from "./style-preset";

type TextLayer = Extract<BoxLayer, { kind: "text" }>;

const { type, layout, colour } = DEFAULT_STYLE_PRESET;
const box = { xPermille: 100, yPermille: 100, widthPermille: 500, heightPermille: 500 };
const layerOf = (extra: Partial<TextLayer>): TextLayer => ({
  kind: "text",
  box,
  color: "#ffffff",
  text: "Hi",
  fontSizePermille: 100,
  ...extra,
});

// Draws on a 1000 px square and returns each text call with the canvas state in force.
// A character is half the font size wide, except "1", which is a fifth.
function draw(extra: Partial<TextLayer>, countPermille?: number) {
  const calls: Record<string, unknown>[] = [];
  const state: Record<string, unknown> = {};
  const sizeNow = () => parseFloat(/([\d.]+)px/.exec(String(state.font))![1]!);
  const write = (method: string) => (text: string, x: number, y: number) => {
    calls.push({ ...state, method, text, x, y, size: sizeNow() });
  };
  const methods: Record<string, unknown> = {
    fillText: write("fill"),
    strokeText: write("stroke"),
    measureText: (text: string) => ({
      width: [...text].reduce((sum, c) => sum + sizeNow() * (c === "1" ? 0.2 : 0.5), 0),
      actualBoundingBoxAscent: sizeNow() * (state.textBaseline === "top" ? -0.1 : 0.7),
    }),
  };
  const ctx = new Proxy(state, {
    get: (_t, key: string) => methods[key] ?? state[key],
  }) as unknown as Canvas2D;
  const layer = layerOf(extra);
  const area = layerBox(layer, 1000, 1000);
  const scene = { width: 1000, height: 1000, font: "Inter", type, layout, palette: colour.palette };
  drawText(ctx, layer, area, { ...scene, count: countPermille });
  return calls;
}
const texts = (extra: Partial<TextLayer>) => draw(extra).map((c) => c.text);
const xs = (extra: Partial<TextLayer>, countPermille?: number) =>
  draw(extra, countPermille).map((c) => [c.text, c.x]);

test.each<[string, Partial<TextLayer>, boolean]>([
  ["plain", {}, false],
  ["weight and italic", { weight: 900, italic: true }, false],
  ["count", { count: { from: 0, to: 9 } }, false],
  ["role", { role: "text" }, true],
  ["step 0", { step: 0 }, true],
  ["width", { width: "expanded" }, true],
  ["outline", { outline: { color: "#ff0000", widthPermille: 50 } }, true],
  ["suffix", { suffix: { text: "HR", sizePermille: 250 } }, true],
])("needsSave: %s", (_name, extra, expected) => {
  expect(needsSave(layerOf(extra))).toBe(expected);
});

describe("fitting and wrapping", () => {
  test("text shrinks in 5% steps to the first size that fits", () => {
    const narrow = { ...box, widthPermille: 460 };
    // 500 px wide at 100, 475 at 95, 450 at 90.
    expect(draw({ text: "abcdefghij", box: narrow })).toMatchObject([{ size: 90 }]);
  });

  test("at the smallest size a long word breaks, keeping room for the suffix after its end", () => {
    // Ten characters a line at 20 px.
    const long = { text: "abcdefghijklmnopqrst", box: { ...box, widthPermille: 100 } };
    expect(texts(long)).toEqual(["abcdefghij", "klmnopqrst"]);
    expect(draw(long)[0]!.size).toBeCloseTo(20);
    expect(texts({ ...long, suffix: { text: "HR", sizePermille: 1000 } })).toEqual([
      "abcdefghij",
      "klmnopqrs",
      "t",
      "HR",
    ]);
  });

  test("an empty line keeps its height", () => {
    expect(draw({ text: "a\r\n\r\nb" }).map((c) => [c.text, c.y])).toEqual([
      ["a", 100],
      ["", 220],
      ["b", 340],
    ]);
  });

  test("the display role uses its own font and line height", () => {
    const [first, second] = draw({ text: "a\nb", role: "display" });
    expect(first!.font).toBe(`100px "${type.roles.display}"`);
    expect(second!.y).toBeCloseTo(100 + 100 * type.displayLineHeight);
  });

  test("a box crossing the frame edge keeps its text size and centre", () => {
    const crossing = { ...box, xPermille: 800, widthPermille: 400 };
    expect(draw({ text: "abcdef", align: "centre", box: crossing })).toMatchObject([
      { size: 100, x: 1000 },
    ]);
  });
});

test("a suffix scales tracking, stretch and stroke, and the fill pass starts back at full size", () => {
  const calls = draw({
    text: "359",
    role: "display",
    width: "expanded",
    suffix: { text: "HR", sizePermille: 250 },
    outline: { color: "accent", widthPermille: 50 },
  });
  const value = { text: "359", size: 100, letterSpacing: "-2px", textBaseline: "top" };
  const unit = { text: "HR", size: 25, letterSpacing: "-0.5px", textBaseline: "alphabetic" };
  expect(calls).toMatchObject([
    { ...value, method: "stroke", lineWidth: 10 },
    { ...unit, method: "stroke", lineWidth: 2.5 },
    { ...value, method: "fill" },
    { ...unit, method: "fill" },
  ]);
  expect(calls.every((c) => c.fontStretch === "expanded")).toBe(true);
  expect(calls[0]!.strokeStyle).toBe(colour.palette.accent);
});

describe("counting", () => {
  test("a narrow digit is centred in a cell as wide as the widest digit", () => {
    expect(xs({ text: "{count}", count: { from: 0, to: 111 } })).toEqual([
      ["1", 115],
      ["1", 165],
      ["1", 215],
    ]);
  });

  test("a countdown keeps the width of its wider start", () => {
    const down = { text: "{count}%", count: { from: 200, to: 5 } };
    expect(xs(down, 0).at(-1)).toEqual(["%", 250]);
    expect(xs(down, 1000)).toEqual([
      ["5", 200],
      ["%", 250],
    ]);
  });

  test("every placeholder on a line gets its own number", () => {
    expect(xs({ text: "{count}/{count}", count: { from: 0, to: 20 } }, 250)).toEqual([
      ["5", 150],
      ["/", 200],
      ["5", 300],
    ]);
  });

  test("a centred count and its suffix are centred as one, whatever the value", () => {
    const counting: Partial<TextLayer> = {
      text: "{count}",
      align: "centre",
      count: { from: 0, to: 359 },
      suffix: { text: "HR", sizePermille: 250 },
    };
    // 150 px of digits and 25 px of suffix, centred on 350.
    expect(xs(counting, 1000)).toEqual([
      ["3", 262.5],
      ["5", 312.5],
      ["9", 362.5],
      ["HR", 412.5],
    ]);
    expect(xs(counting, 0)).toEqual([
      ["0", 362.5],
      ["HR", 412.5],
    ]);
  });
});
