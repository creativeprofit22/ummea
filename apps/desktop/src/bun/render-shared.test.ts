import { expect, test } from "bun:test";
import { DEFAULT_STYLE_PRESET } from "@ummea/core";
import { ms, type RenderOptions, signed, STALL_MS } from "./render-shared";

const base: RenderOptions = {
  quality: "draft",
  outPath: "out.mp4",
  toolsDir: "tools",
  log: () => {},
};

test("signed keeps one decimal and always shows the sign", () => {
  expect(signed(3)).toBe("+3.0");
  expect(signed(0)).toBe("+0.0");
  expect(signed(-1.26)).toBe("-1.3");
  expect(signed(12.04)).toBe("+12.0");
});

test("ms rounds elapsed time to whole milliseconds", () => {
  const value = ms(performance.now() - 5.4);
  expect(Number.isInteger(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(5);
});

test("stall timeout stays at one minute", () => {
  expect(STALL_MS).toBe(60_000);
});

test("render options carry delivery frame, frame range and graphics reference", () => {
  const options = {
    ...base,
    quality: "export",
    style: DEFAULT_STYLE_PRESET,
    motionBlur: { samples: 8, shutter: 0.5, start: "centred" },
    cacheDir: "cache",
    frame: { aspect: "9:16", fit: "crop", focus: { xPermille: 500, yPermille: 400 } },
    range: { inFrame: 30, outFrame: 90 },
    graphicsReference: true,
  } satisfies RenderOptions;
  expect(options.frame.aspect).toBe("9:16");
  expect(options.range.outFrame - options.range.inFrame).toBe(60);
  // @ts-expect-error a delivery frame needs a known aspect
  const badAspect: RenderOptions = { ...base, frame: { aspect: "3:2", fit: "crop" } };
  // @ts-expect-error a range is in and out frames, not a count
  const badRange: RenderOptions = { ...base, range: { frames: 10 } };
  expect([badAspect, badRange]).toHaveLength(2);
});
