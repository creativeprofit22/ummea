import { expect, test } from "bun:test";
import { curved } from "./shape-morph";
import { smoothCurve } from "./smooth-curve";

type P = [number, number];
const wave: P[] = [
  [0, 0],
  [100, 80],
  [200, -40],
  [320, 60],
];
const turn = (a: P, b: P, c: P) => {
  const d = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
  return Math.abs((Math.atan2(Math.sin(d), Math.cos(d)) * 180) / Math.PI);
};

test("listed point i is sample i * steps, open or closed, whichever points repeat", () => {
  const corner: P[] = [wave[0]!, wave[1]!, wave[1]!, wave[2]!, wave[3]!];
  for (const points of [wave, corner, [...wave, wave[0]!], [wave[0]!, ...wave]])
    for (const closed of [false, true]) {
      const curve = smoothCurve(points, closed, 8);
      expect(curve).toHaveLength((closed ? points.length : points.length - 1) * 8 + 1);
      points.forEach((p, i) => expect(curve[i * 8]).toEqual(p));
      if (closed) expect(curve.at(-1)).toEqual(points[0]!);
    }
});

test("a repeated point is a sharp corner, and each side curves as if it ended there", () => {
  const [a, b, c, d] = wave as [P, P, P, P];
  expect(turn(...(smoothCurve([a, b, c], false).slice(31, 34) as [P, P, P]))).toBeLessThan(10);
  const curve = smoothCurve([a, b, c, c, d, a], false);
  expect(curve.slice(0, 65)).toEqual(smoothCurve([a, b, c], false));
  expect(curve.slice(96)).toEqual(smoothCurve([c, d, a], false));
  expect(turn(curve[63]!, curve[64]!, curve[97]!)).toBeGreaterThan(60);
});

test("two corners in a row have a straight edge between them", () => {
  const curve = smoothCurve<P>(
    [
      [0, 50],
      [100, 0],
      [100, 0],
      [300, 0],
      [300, 0],
      [400, 90],
    ],
    false,
  );
  for (const [x, y] of curve.slice(64, 97)) {
    expect(y).toBe(0);
    expect(x).toBeGreaterThanOrEqual(100);
    expect(x).toBeLessThanOrEqual(300);
  }
});

test("a closing repeat is no corner; the first point listed twice at the start is", () => {
  const loop = smoothCurve(wave, true);
  const closing = smoothCurve([...wave, wave[0]!], true);
  expect(closing.slice(0, loop.length)).toEqual(loop);
  const seam = (curve: P[], before: P) => turn(before, curve[0]!, curve[1]!);
  expect(seam(loop, loop.at(-2)!)).toBeLessThan(10);
  const sharp = smoothCurve([wave[0]!, ...wave], true);
  expect(turn(sharp.at(-2)!, sharp[32]!, sharp[33]!)).toBeGreaterThan(20);
});

test("depth curves like x and y", () => {
  const deep = wave.map(([x, y]): [number, number, number] => [x, y, y]);
  const curve = smoothCurve(deep, false);
  expect(curve.map(([x, y]): P => [x, y])).toEqual(smoothCurve(wave, false));
  for (const [, y, z] of curve) expect(z).toBe(y);
});

test("many points take fewer steps, so an outline never outgrows a morph", () => {
  for (const count of [3, 64, 65, 500, 1000]) {
    const points = Array.from({ length: count }, (_, i): P => [i, i % 7]);
    for (const closed of [false, true]) {
      const outline = curved(points, closed);
      expect(outline.length + (closed ? 1 : 0)).toBeLessThanOrEqual(2048);
      expect(outline.length).toBeGreaterThan(count);
    }
  }
});
