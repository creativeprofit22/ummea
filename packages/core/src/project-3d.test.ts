import { expect, test } from "bun:test";
import { project, rotation3d, type Pt3 } from "./project-3d";

const pivot: Pt3 = [960, 540, 0];
const at = (x: number, y: number, z: number, angles: [number, number, number], d = 1000) =>
  project([[x, y, z]], { matrix: rotation3d(...angles), pivot, distance: d })![0]!;

test("a cube corner turned 90 degrees about Y lands where hand-computed", () => {
  // (100, 100, -100) from the pivot: x' = -z = 100, z' = x = 100, scale 1000 / 1100.
  const [x, y] = at(1060, 640, -100, [0, 90_000, 0]);
  expect(x).toBeCloseTo(960 + 100000 / 1100, 9);
  expect(y).toBeCloseTo(540 + 100000 / 1100, 9);
});

test("axis signs: +Y right edge away, +X top edge away, +Z clockwise", () => {
  const right = project([[1060, 540, 0]], {
    matrix: rotation3d(0, 30_000, 0),
    pivot,
    distance: 1000,
  })!;
  // Away from the viewer means pulled toward the pivot.
  expect(right[0]![0]).toBeLessThan(960 + 100 * Math.cos(Math.PI / 6));
  const top = at(960, 440, 0, [30_000, 0, 0]);
  expect(top[1]).toBeGreaterThan(540 - 100 * Math.cos(Math.PI / 6));
  const spun = at(1060, 540, 0, [0, 0, 90_000]);
  expect(spun[0]).toBeCloseTo(960, 9);
  expect(spun[1]).toBeCloseTo(640, 9);
});

test("zero angles on flat points give the input points exactly", () => {
  const points: Pt3[] = [
    [100, 200, 0],
    [1700, 900, 0],
    [960, 540, 0],
  ];
  const out = project(points, { matrix: rotation3d(0, 0, 0), pivot, distance: 2160 });
  expect(out).toEqual(points.map(([x, y]) => [x, y]));
});

test("a point at or behind the eye hides the shape", () => {
  expect(
    project([[960, 540, -999.5]], { matrix: rotation3d(0, 0, 0), pivot, distance: 1000 }),
  ).toBe(undefined);
});
