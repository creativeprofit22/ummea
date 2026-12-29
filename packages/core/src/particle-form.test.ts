import { describe, expect, test } from "bun:test";
import type { FormLayer } from "./form-ends";
import { formAt, formDots, type FormPixels, type FormPoint, pickPoints } from "./particle-form";

const [W, H] = [240, 160];
// A ring and a bar beside it, solid where `inside` says.
const inside = (x: number, y: number) => {
  const r = Math.hypot(x + 0.5 - 80, y + 0.5 - 80);
  return (r > 30 && r < 55) || (x >= 160 && x < 200 && y >= 30 && y < 130);
};
const picture = (solid = inside, alpha = 255): FormPixels => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (solid(x, y)) data.set([x < 120 ? 200 : 20, 90, 40, alpha], (y * W + x) * 4);
  return { data, width: W, height: H };
};
// Share of the solid pixels some dot covers, and the furthest any dot sticks out, in pixels.
function landing(points: readonly FormPoint[]) {
  let [solid, covered, past] = [0, 0, 0];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let near = Infinity;
      for (const p of points)
        near = Math.min(near, Math.hypot(x + 0.5 - p.x * W, y + 0.5 - p.y * H) - p.r * H);
      if (inside(x, y)) {
        solid++;
        if (near <= 0) covered++;
      } else past = Math.max(past, -near);
    }
  return { share: covered / solid, past };
}

describe("dots on a target", () => {
  test("cover it closely and never leave it", () => {
    const { share, past } = landing(pickPoints(picture(), 900, 3)!);
    expect(share).toBeGreaterThan(0.95);
    expect(past).toBeLessThanOrEqual(0.5);
  });

  test("are as many as asked for, also when far fewer would do", () => {
    const small = picture((x, y) => x >= 100 && x < 104 && y >= 50 && y < 54);
    expect(pickPoints(small, 200, 1)).toHaveLength(200);
    expect(pickPoints(picture(), 40, 1)).toHaveLength(40);
  });

  test("come out the same for one seed and take the picture's colours exactly", () => {
    const points = pickPoints(picture(), 300, 5)!;
    expect(pickPoints(picture(), 300, 5)).toEqual(points);
    expect(pickPoints(picture(), 300, 6)).not.toEqual(points);
    for (const { x, colour } of points) expect(colour).toEqual([x < 0.5 ? 200 : 20, 90, 40, 255]);
  });

  test("a see-through target counts as solid, a clear one has none", () => {
    expect(pickPoints(picture(inside, 60), 300, 5)![0]!.colour[3]).toBe(60);
    expect(
      pickPoints(
        picture(() => false),
        300,
        5,
      ),
    ).toBeUndefined();
  });
});

describe("the flight", () => {
  const word = { kind: "text", box: {}, text: "Go", color: "#ffffff" };
  const bar = { kind: "rect", box: {}, color: "#ffffff" };
  const area = {
    kind: "area",
    box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
  };
  const layer = (over: object = {}) =>
    ({
      kind: "particles",
      shape: "form",
      seed: 9,
      count: 60,
      from: word,
      to: bar,
      ...over,
    }) as unknown as FormLayer;
  const at = (
    l: FormLayer,
    flown: number,
    swirl = 1,
    colours?: [number, number, number, number][],
  ) =>
    formAt(
      formDots(l, (end) =>
        pickPoints(
          picture((x, y) => inside(x, y) && (end.kind === "text") === x < 120),
          60,
          9,
        )!,
      ),
      flown,
      swirl,
      colours,
      W,
      H,
    );

  test("starts and ends on the targets, however much it swirls", () => {
    for (const flown of [0, 1]) {
      const straight = at(layer(), flown, 0);
      at(layer(), flown, 3).forEach((dot, i) => {
        expect(Math.hypot(dot.x - straight[i]!.x, dot.y - straight[i]!.y)).toBeLessThan(1e-9);
        expect(dot.r).toBeCloseTo(straight[i]!.r, 9);
        expect(inside(Math.floor(dot.x), Math.floor(dot.y))).toBe(true);
        expect(dot.x < 120).toBe(flown === 0);
      });
    }
  });

  test("swirl takes the dots off the straight way between", () => {
    const off = (swirl: number) => {
      const straight = at(layer(), 0.5, 0);
      return Math.max(
        ...at(layer(), 0.5, swirl).map((d, i) =>
          Math.hypot(d.x - straight[i]!.x, d.y - straight[i]!.y),
        ),
      );
    };
    expect(off(1)).toBeGreaterThan(20);
    expect(off(2)).toBeCloseTo(2 * off(1), 6);
  });

  test("dots fade at a loose end only", () => {
    const solid = (l: FormLayer, flown: number) => at(l, flown).every((d) => d.colour[3] === 255);
    expect(at(layer({ from: area }), 0).every((d) => d.colour[3] === 0)).toBe(true);
    expect(solid(layer({ from: area }), 1)).toBe(true);
    expect(solid(layer({ to: area }), 0)).toBe(true);
    expect(at(layer({ to: area }), 1).every((d) => d.colour[3] === 0)).toBe(true);
  });

  test("the layer's colours show midway and are gone at both ends", () => {
    const green: [number, number, number, number] = [0, 255, 0, 255];
    expect(at(layer(), 0.5, 1, [green]).some((d) => d.colour.join() === "0,255,0,255")).toBe(true);
    for (const flown of [0, 1]) expect(at(layer(), flown, 1, [green])).toEqual(at(layer(), flown));
  });
});
