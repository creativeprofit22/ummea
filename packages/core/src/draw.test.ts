import { expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import { drawGraphicsFrame, type GraphicsItem } from "./index";

const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const item: GraphicsItem = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "graphics",
  range: { in: t(0), out: t(30) },
  transform: {
    positionXPermille: 0,
    positionYPermille: 0,
    scaleXPermille: 1_000,
    scaleYPermille: 1_000,
    rotationMilliDegrees: 0,
    opacityPermille: 1_000,
  },
  layers: [
    {
      kind: "rect",
      box: { xPermille: 250, yPermille: 500, widthPermille: 250, heightPermille: 250 },
      color: "#ff0000",
    },
  ],
};

function render(width: number, height: number, items: GraphicsItem[]) {
  const canvas = createCanvas(width, height);
  drawGraphicsFrame(canvas.getContext("2d"), items, width, height);
  const data = canvas.data();
  return (x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
}

test("a rect lands where its permille box says, and nothing else is drawn", () => {
  const px = render(64, 36, [item]);
  expect(px(20, 22)).toEqual([255, 0, 0, 255]); // inside x 16..32, y 18..27
  expect(px(10, 22)).toEqual([0, 0, 0, 0]);
  expect(px(20, 30)).toEqual([0, 0, 0, 0]);
});

test("draft and full canvases draw the same relative layout", () => {
  const moved = {
    ...item,
    transform: { ...item.transform, positionXPermille: 250, opacityPermille: 500 },
  };
  const full = render(128, 72, [moved]);
  const draft = render(64, 36, [moved]);
  for (const [x, y] of [
    [24, 13],
    [40, 22],
    [60, 30],
    [5, 5],
  ] as const)
    expect(draft(x, y)).toEqual(full(x * 2 + 1, y * 2 + 1));
  expect(draft(40, 22)[3]).toBe(128);
});
