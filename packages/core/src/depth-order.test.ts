import { describe, expect, test } from "bun:test";
import { inDepthOrder } from "./depth-order";
import type { OverlayItem } from "./draw-types";
import { leaderAttacher } from "./follow";
import { IDENTITY_TRANSFORM } from "./keyframes";
import { copiesOf } from "./repeat";
import type { Camera } from "./scene-camera";
import type { GraphicsItem, Transform } from "./timeline";

const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const item = (
  name: string,
  extra: Partial<GraphicsItem> = {},
  transform: Partial<Transform> = {},
): GraphicsItem => ({
  id: name,
  kind: "graphics",
  range: { in: t(0), out: t(30) },
  transform: { ...IDENTITY_TRANSFORM, ...transform },
  layers: [
    {
      kind: "rect",
      box: { xPermille: 400, yPermille: 400, widthPermille: 200, heightPermille: 200 },
      color: "#ffffff",
    },
  ],
  ...extra,
});
const at = (name: string, depthPermille: number, transform?: Partial<Transform>) =>
  item(name, { depthPermille }, transform);
const order = (items: GraphicsItem[], camera: Camera = {}, frame = 0) => {
  const drawn = items.map(leaderAttacher(items, camera)) as OverlayItem[];
  return inDepthOrder(drawn.flatMap(copiesOf), frame, 1_920, 1_080)
    .map((i) => i.id)
    .join(" ");
};

describe("depth order", () => {
  test("the furthest is drawn first, and editing a depth swaps two items", () => {
    expect(order([at("a", 0), at("b", 500)])).toBe("b a");
    expect(order([at("a", 800), at("b", 500)])).toBe("a b");
  });

  test("a camera turning past them swaps two items", () => {
    const pair = [
      at("left", 0, { positionXPermille: -200 }),
      at("right", 0, { positionXPermille: 200 }),
    ];
    const camera: Camera = {
      keyframes: [
        { property: "rotationYMilliDegrees", frame: 0, value: -40_000, easing: "linear" },
        { property: "rotationYMilliDegrees", frame: 20, value: 40_000 },
      ],
    };
    expect([0, 9, 11, 20].map((frame) => order(pair, camera, frame))).toEqual([
      "left right",
      "left right",
      "right left",
      "right left",
    ]);
  });

  test("equal distances keep track order, also with rounding noise", () => {
    const row = [-300, 0, 300].map((x, i) => at(`${i}`, 200, { positionXPermille: x }));
    expect(order(row)).toBe("0 1 2");
    expect(order(row, { xPermille: 333, zPermille: 777, rotationZMilliDegrees: 33_333 })).toBe(
      "0 1 2",
    );
    // 1080 px of frame: a depth of 1 permille is 17 steps of a sixteenth.
    expect(order([at("a", 200), at("b", 201)])).toBe("b a");
  });

  test("items fixed to the frame keep their place in the stack", () => {
    const items = [item("back"), at("a", 0), item("logo"), at("b", 900), item("top")];
    expect(order(items)).toBe("back b logo a top");
  });

  test("followers go with their top leader, upright or not", () => {
    const follow = { itemId: "a" };
    // Drawn on its own the badge, on the card's far side, would be behind the card.
    const badge = item("badge", { follow }, { positionXPermille: 90 });
    const pin = item("pin", { follow: { itemId: "badge", upright: true } });
    const items = [at("a", 0), badge, pin, at("b", 900), at("c", -200)];
    expect(order(items, { rotationYMilliDegrees: 30_000 })).toBe("b a badge pin c");
  });

  test("repeat copies are ordered one by one", () => {
    const row = item("r", { depthPermille: 0, repeat: { count: 3, step: [200, 0] } });
    expect(order([row], { rotationYMilliDegrees: 30_000 })).toBe("r#2 r#1 r#0");
    expect(order([row], { rotationYMilliDegrees: -30_000 })).toBe("r#0 r#1 r#2");
  });

  test("without a camera nothing is moved", () => {
    const items = [at("a", 0), at("b", 900)] as OverlayItem[];
    expect(inDepthOrder(items, 0, 1_920, 1_080)).toBe(items);
  });
});
