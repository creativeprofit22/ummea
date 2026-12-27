// Items and canvas helpers shared by the draw tests.
import { createCanvas } from "@napi-rs/canvas";
import { drawGraphicsFrame, type OverlayItem } from "./index";
import type { GraphicsItem } from "./timeline";

export const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
export const item: GraphicsItem = {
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

export function render(width: number, height: number, items: GraphicsItem[]) {
  const canvas = createCanvas(width, height);
  drawGraphicsFrame(canvas.getContext("2d"), items, width, height);
  const data = canvas.data();
  return (x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
}

export function renderAt(items: OverlayItem[], frame?: number, width = 64, height = 36) {
  const canvas = createCanvas(width, height);
  drawGraphicsFrame(canvas.getContext("2d"), items, width, height, { frame });
  return canvas.data();
}
export const pixel = (data: Uint8Array, x: number, y: number, width = 64) => [
  ...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4),
];

export const textItem = (layer: object): GraphicsItem => ({
  ...item,
  layers: [
    {
      kind: "text",
      box: { xPermille: 50, yPermille: 50, widthPermille: 900, heightPermille: 900 },
      text: "Type scale",
      color: "#ffffff",
      fontSizePermille: 120,
      ...layer,
    },
  ],
});
