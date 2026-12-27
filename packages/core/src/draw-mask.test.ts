import { describe, expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import { drawGraphicsFrame, type OverlayItem } from "./index";
import { leaderAttacher } from "./follow";
import { timelineItemSchema } from "./timeline";
import type { GraphicsItem } from "./timeline";
import { item } from "./draw-fixtures";

describe("shape masks", () => {
  const S = 200;
  const white: GraphicsItem = {
    ...item,
    layers: [
      {
        kind: "rect",
        box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
        color: "#ffffff",
      },
    ],
  };
  // Radius 500 permille of height = 100 px about the frame centre.
  const masked = (maskScalePermille: number, extra: Partial<GraphicsItem> = {}): GraphicsItem => ({
    ...white,
    mask: { type: "ellipse", centre: [500, 500], rx: 500, ry: 500 },
    transform: { ...white.transform, maskScalePermille },
    ...extra,
  });
  const alphas = (it: GraphicsItem) => {
    const canvas = createCanvas(S, S);
    drawGraphicsFrame(canvas.getContext("2d"), [it], S, S);
    const data = canvas.data();
    return (x: number, y: number) => data[(y * S + x) * 4 + 3]!;
  };
  const distance = (x: number, y: number) => Math.hypot(x + 0.5 - 100, y + 0.5 - 100);

  test("a half-way circle wipe has a sharp edge and nothing outside it", () => {
    const a = alphas(masked(500));
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const d = distance(x, y);
        if (d < 48) expect(a(x, y)).toBe(255);
        else if (d > 52) expect(a(x, y)).toBe(0);
      }
  });

  test("an inverted mask shows only the outside", () => {
    const a = alphas(masked(500, { maskInvert: true }));
    for (let y = 0; y < S; y += 3)
      for (let x = 0; x < S; x += 3) {
        const d = distance(x, y);
        if (d < 48) expect(a(x, y)).toBe(0);
        else if (d > 52) expect(a(x, y)).toBe(255);
      }
  });

  test("scale 0 draws nothing; inverted at scale 0 draws everything", () => {
    const hidden = alphas(masked(0));
    const shown = alphas(masked(0, { maskInvert: true }));
    for (let y = 0; y < S; y += 5)
      for (let x = 0; x < S; x += 5) {
        expect(hidden(x, y)).toBe(0);
        expect(shown(x, y)).toBe(255);
      }
  });

  test("a chevron mask clips to its outline, scaled about its centre", () => {
    // Chevron spanning x 40..160, y 50..150; notch at (80, 100), tip at (160, 100).
    const chevron: GraphicsItem = {
      ...white,
      mask: {
        type: "polygon",
        points: [
          [200, 250],
          [600, 250],
          [800, 500],
          [600, 750],
          [200, 750],
          [400, 500],
        ],
      },
    };
    const full = alphas(chevron);
    for (const [x, y] of [
      [100, 100],
      [150, 100],
      [50, 55],
    ] as const)
      expect(full(x, y)).toBe(255);
    for (const [x, y] of [
      [70, 100],
      [170, 100],
      [100, 40],
    ] as const)
      expect(full(x, y)).toBe(0);
    // Half size about the box centre (100, 100): tip at 130, notch at 90.
    const half = alphas({
      ...chevron,
      transform: { ...chevron.transform, maskScalePermille: 500 },
    });
    expect(half(120, 100)).toBe(255);
    expect(half(135, 100)).toBe(0);
    expect(half(85, 100)).toBe(0);
  });

  test("a masked frame draws byte-identically across two runs", () => {
    const once = () => {
      const canvas = createCanvas(S, S);
      drawGraphicsFrame(canvas.getContext("2d"), [masked(437, { maskInvert: true })], S, S);
      return Buffer.from(canvas.data());
    };
    expect(once().equals(once())).toBe(true);
  });

  test("a mask parses on graphics items; open shapes are rejected", () => {
    expect(timelineItemSchema.safeParse(masked(500)).success).toBe(true);
    const line = {
      type: "line",
      points: [
        [0, 0],
        [1_000, 1_000],
      ],
    };
    expect(timelineItemSchema.safeParse({ ...white, mask: line }).success).toBe(false);
    const arc = { type: "arc", centre: [500, 500], radius: 100, startDeg: 0, endDeg: 90 };
    expect(timelineItemSchema.safeParse({ ...white, mask: arc }).success).toBe(false);
  });
});

describe("a mask held still", () => {
  const S = 200;
  const key = (property: string, value: number, frame = 0) => ({ property, frame, value });
  const keys = (...list: [string, number][]) =>
    list.flatMap(([property, value]) => [
      key(property, 0),
      key(property, value, 20),
    ]) as unknown as NonNullable<GraphicsItem["keyframes"]>;
  const square = (from: number, to: number): [number, number][] => [
    [from, from],
    [to, from],
    [to, to],
    [from, to],
  ];
  // A wide bar, so every move below leaves part of it outside the window.
  const bar: GraphicsItem = {
    ...item,
    layers: [
      {
        kind: "shape",
        geometry: {
          type: "polygon",
          points: [
            [100, 400],
            [900, 400],
            [900, 600],
            [100, 600],
          ],
        },
        fill: "#ff8800",
        stroke: "#ff8800",
        strokeWidthPermille: 10,
      },
    ],
  };
  // The window: pixels 50 to 150 both ways.
  const mask = { type: "polygon" as const, points: square(250, 750) };
  const held = (it: GraphicsItem): GraphicsItem => ({ ...it, mask, maskStill: true });
  const draw = (it: OverlayItem, frame = 10) => {
    const canvas = createCanvas(S, S);
    drawGraphicsFrame(canvas.getContext("2d"), [it], S, S, { frame });
    return canvas.data();
  };
  // The unmasked picture with everything outside (or inside) pixels lo..hi removed.
  const cropped = (data: Uint8Array, lo = 50, hi = 150, invert = false) => {
    const out = Buffer.from(data);
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const inside = x >= lo && x < hi && y >= lo && y < hi;
        if (inside === invert) out.fill(0, (y * S + x) * 4, (y * S + x) * 4 + 4);
      }
    return out;
  };
  const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

  const leader: GraphicsItem = {
    ...bar,
    id: "00000000-0000-4000-8000-000000000002",
    layers: [],
    transform: { ...bar.transform, scaleXPermille: 800, rotationMilliDegrees: 20_000 },
    keyframes: keys(["positionXPermille", 300], ["positionYPermille", 200]),
  };
  const following = (upright: boolean, lead: GraphicsItem, it: GraphicsItem) =>
    leaderAttacher([lead, it])({
      ...it,
      follow: { itemId: lead.id, ...(upright ? { upright } : {}) },
    }) as GraphicsItem;
  const route = { type: "line" as const, points: [square(200, 700)[0]!, square(200, 700)[2]!] };
  const cases: [string, (it: GraphicsItem) => GraphicsItem][] = [
    ["moving", (it) => ({ ...it, keyframes: keys(["positionXPermille", 300]) })],
    [
      "scaling",
      (it) => ({
        ...it,
        transform: { ...it.transform, scaleYPermille: 3_000 },
        keyframes: keys(["scaleXPermille", 1_600]),
      }),
    ],
    ["turning", (it) => ({ ...it, keyframes: keys(["rotationMilliDegrees", 90_000]) })],
    ["following", (it) => following(false, leader, it)],
    ["following upright", (it) => following(true, leader, it)],
    [
      "on a path",
      (it) => ({
        ...it,
        path: { along: route, face: true },
        keyframes: keys(["pathPermille", 900]),
      }),
    ],
    [
      "repeated",
      (it) => ({
        ...it,
        repeat: {
          count: 3,
          step: [90, 220],
          sizes: [
            [1_000, 1_000],
            [500, 700],
          ],
        },
      }),
    ],
    [
      "drifting",
      (it) => ({
        ...it,
        drift: {
          startFrame: 0,
          endFrame: 20,
          easing: "linear",
          scalePermille: 1_500,
          xPermille: 200,
          yPermille: 100,
          pivotXPermille: 0,
          pivotYPermille: 0,
        },
      }),
    ],
    [
      "turning in 3D",
      (it) => ({
        ...it,
        keyframes: keys(["rotationYMilliDegrees", 80_000], ["rotationXMilliDegrees", 60_000]),
      }),
    ],
  ];
  for (const [name, moved] of cases)
    test(`${name}: the item moves and the window stays`, () => {
      const plain = draw(moved(bar));
      const window = cropped(plain);
      expect(window.some((b) => b !== 0)).toBe(true);
      expect(same(window, plain)).toBe(false);
      const shown = draw(moved(held(bar)));
      expect(same(cropped(shown), shown)).toBe(true);
      // Skia smooths slanted edges a little differently under a clip (27 of 255 at most).
      expect(shown.every((b, i) => Math.abs(b - window[i]!) <= 32)).toBe(true);
    });

  test("its size keys and maskInvert work about its own centre in the frame", () => {
    const moved = { ...bar, keyframes: keys(["positionXPermille", 300]) };
    const sized = {
      ...held(moved),
      keyframes: [...moved.keyframes, ...keys(["maskScalePermille", 1_000])],
    };
    const plain = draw(moved);
    expect(same(draw(sized), cropped(plain, 75, 125))).toBe(true);
    expect(same(draw({ ...sized, maskInvert: true }), cropped(plain, 75, 125, true))).toBe(true);
    // Closed: nothing shows, or everything when inverted.
    expect(draw(sized, 0).every((b) => b === 0)).toBe(true);
    expect(same(draw({ ...sized, maskInvert: true }, 0), draw(moved, 0))).toBe(true);
  });

  test("delayed copies open the shared window on their own time", () => {
    const own = { ...held(bar), keyframes: keys(["maskScalePermille", 1_000]) };
    const two = {
      ...own,
      repeat: { count: 2, step: [0, 200] as [number, number], delayFrames: 10 },
    };
    // At frame 10 the first copy's window is half open and the second's still closed.
    expect(same(draw(two), draw(own))).toBe(true);
    expect(same(draw(two, 20), draw(own, 20))).toBe(false);
  });

  test("a leader's held mask does not cut its follower", () => {
    const follower = following(false, held(leader), bar);
    expect(same(draw(follower), draw(following(false, leader, bar)))).toBe(true);
  });

  test("without it a mask travels with its item, and it does nothing without a mask", () => {
    const moved = { ...bar, keyframes: keys(["positionXPermille", 300]) };
    const travelling = draw({ ...moved, mask });
    // Halfway: the window has moved 150 permille, 30 pixels.
    const alpha = (x: number) => travelling[(100 * S + x) * 4 + 3];
    expect([79, 80, 179, 180].map(alpha)).toEqual([0, 255, 255, 0]);
    expect(same(draw({ ...moved, mask, maskStill: false }), travelling)).toBe(true);
    expect(same(draw({ ...moved, maskStill: true }), draw(moved))).toBe(true);
  });
});
