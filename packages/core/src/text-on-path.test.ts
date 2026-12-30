import { describe, expect, test } from "bun:test";
import { layerBounds, layerBox, type PathTextLayer } from "./draw-shape";
import { drawText } from "./draw-text";
import type { Canvas2D, ShadowGroup } from "./draw-types";
import { DEFAULT_STYLE_PRESET } from "./style-preset";
import { wordPathPoints } from "./text-on-path";

const { type, layout, colour } = DEFAULT_STYLE_PRESET;
const LINE = {
  type: "line" as const,
  points: [
    [100, 500],
    [900, 500],
  ] as [number, number][],
};
const CIRCLE = {
  type: "ellipse" as const,
  centre: [500, 500] as [number, number],
  rx: 300,
  ry: 300,
};
type Extra = Partial<Omit<PathTextLayer, "onPath">> & { onPath?: Partial<PathTextLayer["onPath"]> };
const layerOf = ({ onPath, ...extra }: Extra = {}): PathTextLayer => ({
  kind: "text",
  text: "ab",
  color: "#ffffff",
  fontSizePermille: 100,
  align: "left",
  ...extra,
  onPath: { along: LINE, ...onPath },
});

// Half the size, "i" a fifth and "W" the whole of it, with "AV" kerned a tenth closer.
const widthOf = (text: string, size: number) =>
  [...text].reduce((sum, c) => sum + size * (c === "W" ? 1 : c === "i" ? 0.2 : 0.5), 0) -
  text.split("AV").length * 0.1 * size +
  0.1 * size;

type Call = { text: string; x: number; y: number; turn: number; size: number; alpha: number };
// Each letter's middle on the baseline and its turn in degrees, drawn on a 1000 px square whose capitals
// are 0.7 of their size.
function draw(extra: Extra = {}, scene: { travel?: number; letters?: number } = {}) {
  const calls: (Call & { method: string })[] = [];
  let state: Record<string, unknown> = { globalAlpha: 1 };
  let [m, stack]: [number[], { state: typeof state; m: number[] }[]] = [[1, 0, 0, 1, 0, 0], []];
  const sizeNow = () => parseFloat(/([\d.]+)px/.exec(String(state.font))![1]!);
  const by = (a: number, b: number, c: number, d: number, e: number, f: number) => {
    const [A, B, C, D, E, F] = m as [number, number, number, number, number, number];
    m = [
      A * a + C * b,
      B * a + D * b,
      A * c + C * d,
      B * c + D * d,
      A * e + C * f + E,
      B * e + D * f + F,
    ];
  };
  const write = (method: string) => (text: string, x: number, y: number) => {
    const middle = x + widthOf(text, sizeNow()) / 2;
    calls.push({
      method,
      text,
      x: m[0]! * middle + m[2]! * y + m[4]!,
      y: m[1]! * middle + m[3]! * y + m[5]!,
      turn: (Math.atan2(m[1]!, m[0]!) * 180) / Math.PI,
      size: sizeNow(),
      alpha: Number(state.globalAlpha),
    });
  };
  const methods: Record<string, unknown> = {
    save: () => stack.push({ state: { ...state }, m }),
    restore: () => ({ state, m } = stack.pop()!),
    translate: (x: number, y: number) => by(1, 0, 0, 1, x, y),
    rotate: (a: number) => by(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0),
    fillText: write("fill"),
    strokeText: write("stroke"),
    fillRect: () => {},
    measureText: (text: string) => ({
      width: widthOf(text, sizeNow()),
      actualBoundingBoxAscent: sizeNow() * 0.7,
    }),
  };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_t, key: string) => methods[key] ?? state[key],
    set: (_t, key: string, value) => {
      state[key] = value;
      return true;
    },
  }) as unknown as Canvas2D;
  const layer = layerOf(extra);
  const group: ShadowGroup = (c, _bounds, _reach, paint) => paint(c);
  const size = { width: 1000, height: 1000 };
  drawText(ctx, layer, layerBox(layer, 1000, 1000), {
    ...size,
    font: "Inter",
    type,
    layout,
    palette: colour.palette,
    group,
    ...scene,
  });
  return calls;
}
const near = (n: number) => Math.round(n * 10) / 10;
const middles = (calls: Call[]) => calls.map((c) => [c.text, near(c.x), near(c.y)]);
const angleRound = ({ x, y }: Call) => ((Math.atan2(x - 500, 500 - y) * 180) / Math.PI + 360) % 360;
const radius = ({ x, y }: Call) => Math.hypot(x - 500, y - 500);

describe("along a straight line", () => {
  test("letters stand on it at their own widths and kerning", () => {
    expect(middles(draw({ text: "WiAVi" }))).toEqual([
      ["W", 150, 500],
      ["i", 210, 500],
      ["A", 245, 500],
      ["V", 285, 500],
      ["i", 320, 500],
    ]);
  });

  test("under hangs their tops from it, and a gap moves them off on their own side", () => {
    expect(draw({ onPath: { side: "under" } })[0]!.y).toBeCloseTo(570, 0);
    expect(draw({ onPath: { gapPermille: 20 } })[0]!.y).toBeCloseTo(480, 0);
    expect(draw({ onPath: { gapPermille: 20, side: "under" } })[0]!.y).toBeCloseTo(590, 0);
  });

  test("centre sits on its middle; start and travel shift by its length", () => {
    const first = (extra: Extra, travel?: number) =>
      near(draw({ align: "centre", ...extra }, { ...(travel !== undefined && { travel }) })[0]!.x);
    expect(first({})).toBe(475);
    expect(first({ onPath: { startPermille: 250 } })).toBe(675);
    expect(first({}, -250)).toBe(275);
    expect(first({ onPath: { startPermille: 250 } }, -250)).toBe(475);
  });

  test("reverse runs it backwards, upside down", () => {
    const [a, b] = draw({ onPath: { reverse: true } });
    expect([near(a!.x), near(b!.x)]).toEqual([875, 825]);
    expect(Math.abs(a!.turn)).toBeCloseTo(180, 0);
  });

  test("a level letter gets a turn too small to see, so it isn't snapped to pixels", () => {
    const [a] = draw();
    expect(Math.abs(a!.turn)).toBeGreaterThan(0.05);
    expect(Math.abs(a!.turn)).toBeLessThan(0.06);
  });

  test("a suffix follows letter by letter on the same baseline", () => {
    const calls = draw({ suffix: { text: "km", sizePermille: 500 } });
    expect(middles(calls)).toEqual([
      ["a", 125, 500],
      ["b", 175, 500],
      ["k", 212.5, 500],
      ["m", 237.5, 500],
    ]);
    expect(calls.map((c) => c.size)).toEqual([100, 100, 50, 50]);
  });

  test("Hebrew reads from the right", () => {
    expect(draw({ text: "אבג" }).map((c) => [c.text, near(c.x)])).toEqual([
      ["א", 225],
      ["ב", 175],
      ["ג", 125],
    ]);
  });
});

describe("text too long for its path", () => {
  test("shrinks in 5% steps to the first size that fits", () => {
    // 900 px at 100, 810 at 90 and 765 at 85, on 800.
    expect(draw({ text: "o".repeat(18) })[0]!.size).toBe(85);
  });

  test("at the smallest size it runs straight on past an open end", () => {
    const short = {
      ...LINE,
      points: [
        [100, 500],
        [200, 500],
      ] as [number, number][],
    };
    const calls = draw({ text: "o".repeat(20), onPath: { along: short } });
    expect(calls).toHaveLength(20);
    expect(calls[0]!.size).toBeCloseTo(20);
    expect(near(calls.at(-1)!.x)).toBe(295);
    expect(near(calls.at(-1)!.y)).toBe(500);
  });

  test("on a closed path the letters of a second lap are left out", () => {
    const small = { ...CIRCLE, rx: 40, ry: 40 };
    const calls = draw({
      text: "o".repeat(40),
      onPath: { along: small },
    });
    // 2π × 42.1 px round the letters' feet holds 26 of 10 px.
    expect(calls).toHaveLength(26);
    const last = angleRound(calls.at(-1)!);
    expect(last).toBeLessThan(360 - 180 / 26.5);
  });
});

describe("round a circle", () => {
  // Capitals are 70 px high: gaps are true 10.5 px above the feet on an outer bend, 45.5 on an inner one.
  test.each<[string, PathTextLayer["onPath"], number, number]>([
    ["outside", { along: CIRCLE }, 300, 310.5],
    ["inside, hanging", { along: CIRCLE, side: "under" }, 230, 240.5],
    ["the other way, inside", { along: CIRCLE, reverse: true }, 300, 254.5],
    ["the other way, hanging", { along: CIRCLE, reverse: true, side: "under" }, 370, 324.5],
  ])("%s, gaps are true where letters come closest", (_name, onPath, baseline, middle) => {
    const calls = draw({ text: "WimWim", onPath });
    if (onPath.reverse) calls.reverse();
    for (const call of calls) expect(radius(call)).toBeCloseTo(baseline, 0);
    const step = (n: number) =>
      ((angleRound(calls[n]!) - angleRound(calls[n - 1]!)) * Math.PI) / 180;
    // W to i is half of each: 60 px; i to m 35; m to W 75.
    const gaps = [60, 35, 75, 60, 35];
    if (onPath.reverse) gaps.reverse();
    gaps.forEach((px, n) => expect(step(n + 1) * middle).toBeCloseTo(px, 0));
  });

  test("centred it starts at the top, and one lap of travel changes nothing", () => {
    const at = (travel: number) => draw({ align: "centre", onPath: { along: CIRCLE } }, { travel });
    const [a, b] = at(0);
    expect(near(a!.x + b!.x)).toBe(1_000);
    expect(a!.y).toBeLessThan(205);
    expect(middles(at(1_000))).toEqual(middles(at(0)));
    expect(middles(at(-3_000))).toEqual(middles(at(0)));
    const [c] = at(500);
    expect(c!.y).toBeGreaterThan(795);
  });

  test("a badge's lower words, reversed from half-way, stand upright inside the ring", () => {
    const calls = draw({
      align: "centre",
      onPath: { along: CIRCLE, reverse: true, startPermille: 500 },
    });
    expect(calls[0]!.x).toBeLessThan(calls[1]!.x);
    expect(Math.abs(calls[0]!.turn)).toBeLessThan(10);
    expect(radius(calls[0]!)).toBeCloseTo(300, 0);
    const outside = draw({
      align: "centre",
      onPath: { along: CIRCLE, reverse: true, startPermille: 500, side: "under" },
    });
    expect(radius(outside[0]!)).toBeCloseTo(370, 0);
  });
});

describe("moving letters", () => {
  const onPath = { along: CIRCLE };

  test("a rising letter comes from below, in its own turned frame", () => {
    const rise = { move: "rise" as const, stagger: 0, easing: "linear" };
    const [rest, half] = [draw({ onPath }), draw({ onPath, letters: rise }, { letters: 500 })];
    half.forEach((call, n) => {
      expect(radius(call)).toBeCloseTo(300 - 35, 0);
      expect(angleRound(call)).toBeCloseTo(angleRound(rest[n]!), 1);
      expect(call.alpha).toBeCloseTo(0.8, 5);
    });
  });

  test("by word, its letters keep their places beside each other", () => {
    const by = { move: "scatter" as const, by: "word" as const, seed: 2 };
    const text = "abc de";
    const [rest, out] = [
      draw({ text, onPath }),
      draw({ text, onPath, letters: by }, { letters: 0 }),
    ];
    const apart = (calls: Call[], i: number, j: number) =>
      Math.hypot(calls[i]!.x - calls[j]!.x, calls[i]!.y - calls[j]!.y);
    for (const [i, j] of [
      [0, 1],
      [0, 2],
      [3, 4],
    ] as const)
      expect(apart(out, i, j)).toBeCloseTo(apart(rest, i, j), 1);
    expect(Math.abs(apart(out, 2, 3) - apart(rest, 2, 3))).toBeGreaterThan(5);
  });

  test("a stretch pushes the rest along the path", () => {
    const letters = { move: "stretch" as const, letter: "a", stagger: 0, easing: "linear" };
    const calls = draw({ onPath, letters }, { letters: 0 });
    expect(calls.map((c) => c.text).join("")).toBe("aaaab");
    for (const call of calls) expect(radius(call)).toBeCloseTo(300, 0);
    const angles = calls.map(angleRound);
    expect(angles).toEqual([...angles].sort((a, b) => a - b));
  });
});

describe("bounds", () => {
  test("are the path's, grown evenly by the letters and the gap", () => {
    const at = (extra: Extra) => layerBounds(layerOf(extra), 1000, 1000);
    expect(at({ onPath: { along: CIRCLE } })).toEqual({ x: 100, y: 100, width: 800, height: 800 });
    const arc = { type: "arc" as const, centre: [500, 500] as [number, number], radius: 300 };
    const top = { ...arc, startDeg: -60, endDeg: 60 };
    expect(at({ onPath: { along: top, gapPermille: 20 } })).toEqual({
      x: 80,
      y: 80,
      width: 840,
      height: 840,
    });
    expect(at({})).toEqual({ x: 0, y: 400, width: 1_000, height: 200 });
  });

  test("points along the letters' edge travel, and turn with the layer", () => {
    const layer = layerOf({ onPath: { along: CIRCLE } });
    const [top] = wordPathPoints(layer, 0, "letters", 4, 1000, 1000);
    const [right] = wordPathPoints(layer, 250, "letters", 4, 1000, 1000);
    const turned = { ...layer, rotationMilliDegrees: 90_000 };
    const [same] = wordPathPoints(turned, 0, "letters", 4, 1000, 1000);
    expect(top!.map(Math.round)).toEqual([500, 100]);
    expect(right!.map(Math.round)).toEqual([900, 500]);
    expect(same!.map(Math.round)).toEqual([900, 500]);
  });
});
