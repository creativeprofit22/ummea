import { describe, expect, test } from "bun:test";
import { drawGraphicsItems, type Canvas2D, type LottieDrawer, type TexturePaint } from "./draw";
import type { GraphicsItem, GraphicsLayer } from "./timeline";

// A canvas that only writes down what is asked of it, so call order is assertable.
function recorder(canMove = true) {
  const log: string[] = [];
  const gradient = { addColorStop: () => {} };
  const state: Record<string, unknown> = { shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0 };
  const ctx = new Proxy(state, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key === "getTransform" && !canMove) return undefined;
      return (...args: unknown[]) => {
        log.push(`${key}(${args.map((a) => JSON.stringify(a)).join(",")})`);
        if (key === "getTransform") return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
        if (key === "measureText") return { width: 10 };
        return gradient;
      };
    },
    set(target, key: string, value) {
      target[key] = value;
      log.push(`${key}=${JSON.stringify(value)}`);
      return true;
    },
  }) as unknown as Canvas2D;
  return { ctx, log };
}

const box = { xPermille: 100, yPermille: 100, widthPermille: 500, heightPermille: 500 };
const rect = { kind: "rect", box, color: "#ff0000" } as const;
const text = { kind: "text", box, color: "#ff0000", text: "Hi", fontSizePermille: 100 } as const;
const shadow = { color: "#000000", blurPermille: 100, offsetXPermille: 10, offsetYPermille: 10 };
const texture = { kind: "grain" };

function paintAs(opaque?: boolean): TexturePaint {
  const paint: TexturePaint = () => "pattern";
  if (opaque !== undefined) paint.opaque = () => opaque;
  return paint;
}

interface Host {
  paint?: TexturePaint;
  lottie?: LottieDrawer;
  canMove?: boolean;
}

// The calls one layer makes, without the item's own save, transform and restore.
function calls(layer: object, { paint, lottie, canMove }: Host = {}) {
  const draw = (layers: object[]) => {
    const { ctx, log } = recorder(canMove);
    const item: GraphicsItem = {
      id: "00000000-0000-4000-8000-000000000001",
      kind: "graphics",
      range: {
        in: { value: 0, rateNumerator: 30, rateDenominator: 1 },
        out: { value: 30, rateNumerator: 30, rateDenominator: 1 },
      },
      transform: {
        positionXPermille: 0,
        positionYPermille: 0,
        scaleXPermille: 1_000,
        scaleYPermille: 1_000,
        rotationMilliDegrees: 0,
        opacityPermille: 1_000,
      },
      layers: layers as GraphicsLayer[],
    };
    drawGraphicsItems(
      ctx,
      [item],
      1000,
      1000,
      "Inter",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      lottie,
      paint,
    );
    return log;
  };
  const around = draw([]).length - 1;
  return draw([layer]).slice(around, -1);
}

const count = (log: string[], name: string) => log.filter((c) => c.startsWith(name)).length;

describe("drawing one layer", () => {
  test("a plain rect only sets its fill and fills", () => {
    expect(calls(rect)).toEqual(['fillStyle="#ff0000"', "fillRect(100,100,500,500)"]);
  });

  test("a turned or shadowed layer is wrapped in its own save and restore", () => {
    for (const extra of [{ rotationMilliDegrees: 90_000 }, { shadow }]) {
      const log = calls({ ...rect, ...extra });
      expect([log[0], log.at(-1)]).toEqual(["save()", "restore()"]);
    }
  });

  test("a texture fills only when the host can paint it", () => {
    expect(calls({ ...rect, texture }, { paint: paintAs() })[0]).toBe('fillStyle="pattern"');
    expect(calls({ ...rect, texture })[0]).toBe('fillStyle="#ff0000"');
  });

  test("an opaque textured card casts its shadow apart, without a clip", () => {
    const log = calls({ ...rect, shadow, texture }, { paint: paintAs(true) });
    expect(count(log, "setTransform(")).toBe(1);
    expect(count(log, "clip(")).toBe(0);
    expect(count(log, "fillRect(")).toBe(2);
  });

  test("a textured card that cannot cast apart is clipped", () => {
    const layer = { ...rect, shadow, texture };
    for (const paint of [paintAs(false), paintAs()])
      expect(count(calls(layer, { paint }), "clip(")).toBe(1);
    // Without getTransform there is nothing to clip with either: it just fills.
    const still = calls(layer, { paint: paintAs(true), canMove: false });
    expect(count(still, "clip(")).toBe(0);
    expect(count(still, "fillRect(")).toBe(1);
  });

  test("text saves for itself only when it changes state and is not already wrapped", () => {
    const tracked = { ...text, role: "display" };
    expect(count(calls(text), "save()")).toBe(0);
    expect(count(calls(tracked), "save()")).toBe(1);
    expect(count(calls({ ...tracked, shadow }), "save()")).toBe(1);
  });

  test("a lottie layer goes to the host's drawer with its pixel box", () => {
    const seen: unknown[] = [];
    const lottie: LottieDrawer = (_ctx, _layer, at, relFrame) => seen.push(at, relFrame);
    const layer = { kind: "lottie", box, mediaId: "m", shadow };
    expect(calls(layer, { lottie })).toEqual([]);
    expect(seen).toEqual([{ x: 100, y: 100, width: 500, height: 500 }, 0]);
    expect(calls(layer)).toEqual([]);
  });

  test("shape and particle layers go to their own painters", () => {
    const shape = {
      kind: "shape",
      geometry: { type: "ellipse", centre: [500, 500], rx: 100, ry: 100 },
      fill: "#00ff00",
      stroke: "#00ff00",
      strokeWidthPermille: 4,
    };
    expect(calls(shape)).toContain('fillStyle="#00ff00"');
    const particles = {
      kind: "particles",
      shape: "dot",
      seed: 1,
      source: { type: "area", box },
      ratePerSecond: 10,
      lifetimeMs: 1_000,
      speedPermille: 0,
      directionDeg: 0,
      spreadDeg: 0,
      sizePermille: [20, 20],
      opacityPermille: [1_000, 1_000, 1_000],
      colors: ["#0000ff"],
    };
    expect(calls(particles)).toContain('fillStyle="#0000ff"');
  });
});
