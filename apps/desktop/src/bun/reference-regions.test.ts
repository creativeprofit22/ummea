import { describe, expect, test } from "bun:test";
import { createRegionFinder } from "./reference-regions";

const width = 480;
const height = 270;
// Black is the ground; pixel value picks white (1) or red (2).
const table = new Uint8Array(32768);
table[32767] = 1;
table[31 << 10] = 2;
const paint = [
  [0, 0, 0],
  [255, 255, 255],
  [255, 0, 0],
];

type Square = [x: number, y: number, side?: number, colour?: number];

function find(squares: Square[], close = false) {
  const rgb = new Uint8Array(width * height * 3);
  for (const [x, y, side = 6, colour = 1] of squares)
    for (let j = y; j < y + side; j++)
      for (let i = x; i < x + side; i++) rgb.set(paint[colour]!, (j * width + i) * 3);
  return createRegionFinder({ width, height, table, colourCount: 3, close }).find(rgb);
}

const row = (n: number, colours: number[] = []): Square[] =>
  Array.from({ length: n }, (_, i) => [20 + i * 30, 40, 6, colours[i] ?? 1]);

const grids = (squares: Square[]) => find(squares).list.filter((r) => r.count);

describe("dot grids", () => {
  test("six evenly spaced dots make one grid", () => {
    const { list, found } = find(row(6));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ count: 6, area: 216, x0: 20, x1: 176, y0: 40, y1: 46 });
    expect(list[0]!.roots).toHaveLength(6);
    // The ungrouped regions are left as they were.
    expect(found.map((r) => [r.area, r.x0])).toEqual(row(6).map(([x]) => [36, x]));
  });

  test("five dots are not a grid", () => {
    expect(grids(row(5))).toEqual([]);
  });

  test("the grid takes the commonest colour, the lower one on a tie", () => {
    expect(grids(row(6, [2, 2, 2, 2, 1, 1]))[0]!.colour).toBe(2);
    expect(grids(row(6, [2, 2, 2, 1, 1, 1]))[0]!.colour).toBe(1);
  });

  test("dots of another size, too large or too far apart are left out", () => {
    expect(grids([...row(5), [170, 40, 14]])).toEqual([]);
    expect(grids(row(6).map(([x, y]) => [x, y, 20]))).toEqual([]);
    expect(grids(row(6).map((_, i) => [10 + i * 70, 40]))).toEqual([]);
  });

  test("an uneven grid joins both axes", () => {
    const squares = [0, 1, 2].flatMap((i): Square[] => [
      [20 + i * 30, 40],
      [20 + i * 30, 85],
    ]);
    expect(grids(squares).map((g) => g.count)).toEqual([6]);
  });
});

test("a close reading keeps a shape over most of the frame, apart from a mark beside it", () => {
  // 79% of the frame in the same colour as the mark 10 px to its right; black runs round the edge.
  const squares: Square[] = [
    [20, 10, 250],
    [180, 10, 250],
    [440, 100, 12],
  ];
  const boxes = (close: boolean) => find(squares, close).list.map((r) => [r.x0, r.y0, r.x1, r.y1]);
  expect(boxes(false)).toEqual([]);
  expect(boxes(true)).toEqual([
    [20, 10, 430, 260],
    [440, 100, 452, 112],
  ]);
});
