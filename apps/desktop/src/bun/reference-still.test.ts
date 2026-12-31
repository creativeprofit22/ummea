import { describe, expect, test } from "bun:test";
import { readStill, type InPlace } from "./reference-still";
import { compareInPlace } from "./reference-still-notes";

const [W, H] = [240, 136];
type RGB = [number, number, number];
type Paint = (x: number, y: number, t: number) => RGB;

// The same noise every run.
function grain(level: number) {
  let seed = 7;
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return level * ((seed / 0x7fffffff) * 2 - 1);
  };
}

function read(paint: Paint, options: { count?: number; noise?: number; cutsS?: number[] } = {}) {
  const { count = 30, noise = 0, cutsS = [] } = options;
  const add = grain(noise);
  return readStill({
    width: W,
    height: H,
    rate: 30,
    count,
    cutsS,
    at: (t) => Math.round((t + 10) * 1000) / 1000,
    frame: (i) => {
      const out = new Uint8Array(W * H * 3);
      for (let y = 0, p = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const colour = paint(x, y, i / (count - 1));
          for (const v of colour) out[p++] = Math.min(255, Math.max(0, Math.round(v + add())));
        }
      return out;
    },
  });
}

const GROUND: RGB = [240, 240, 240];
const INK: RGB = [30, 30, 60];
const mix = (a: RGB, b: RGB, u: number) => a.map((v, k) => v + (b[k]! - v) * u) as RGB;
const clamp = (u: number) => Math.min(1, Math.max(0, u));
// How much of a pixel five rings cover, so edges are soft and corners run every way.
function rings(x: number, y: number) {
  let most = 0;
  for (let k = 0; k < 5; k++) {
    const d = Math.hypot(x - (64 + k * 28), y - 68);
    most = Math.max(most, clamp(5 - Math.abs(d - 9)));
  }
  return most;
}
const zoomed = (x: number, y: number, scale: number, dx = 0) =>
  rings((x - 120 - dx) / scale + 120, (y - 68) / scale + 68);
const word =
  (scale: (t: number) => number, dx: (t: number) => number = () => 0): Paint =>
  (x, y, t) =>
    mix(GROUND, INK, zoomed(x, y, scale(t), dx(t)));
const of = <K extends InPlace["kind"]>(list: InPlace[], kind: K) =>
  list.filter((n): n is Extract<InPlace, { kind: K }> => n.kind === kind);

describe("readStill", () => {
  test.each([0, 12])("a still picture reads as still, with grain %d", (noise) => {
    const { inPlace, notRead } = read(
      word(() => 1),
      { noise },
    );
    expect(inPlace).toEqual([]);
    expect(notRead).toEqual([]);
  });

  test("finds a 1.5% shrink, also under grain", () => {
    for (const noise of [0, 6]) {
      const { inPlace } = read(
        word((t) => 1 - 0.015 * t),
        { noise },
      );
      expect(inPlace.map((n) => n.kind)).toEqual(["drift"]);
      const [drift] = of(inPlace, "drift");
      expect(drift!.sizePercent).toBeGreaterThan(-1.9);
      expect(drift!.sizePercent).toBeLessThan(-1.1);
      expect(drift!.afterLanding).toBe(false);
      const [x0, y0, x1, y1] = drift!.box;
      expect(x0).toBeLessThan(310);
      expect(x1).toBeGreaterThan(690);
      expect(y0).toBeLessThan(460);
      expect(y1).toBeGreaterThan(540);
    }
  });

  test("drift after a fast move starts at the landing", () => {
    const slide = (t: number) => (t < 0.3 ? -60 * (1 - t / 0.3) : 4 * ((t - 0.3) / 0.7));
    const [drift] = of(
      read(
        word(() => 1, slide),
        { count: 45 },
      ).inPlace,
      "drift",
    );
    expect(drift!.afterLanding).toBe(true);
    expect(drift!.fromS).toBeGreaterThan(10.35);
    expect(drift!.fromS).toBeLessThan(10.6);
    expect(drift!.shift[0]).toBeGreaterThan(8);
    expect(Math.abs(drift!.shift[1])).toBeLessThan(1);
  });

  test("a move that lands and stops is not drift", () => {
    const slide = (t: number) => (t < 0.4 ? -60 * (1 - t / 0.4) : 0);
    expect(
      read(
        word(() => 1, slide),
        { count: 45 },
      ).inPlace,
    ).toEqual([]);
  });

  test("a thing that only starts to leave at the end is not drift", () => {
    const leave = (t: number) => (t < 0.85 ? 0 : 8 * (t - 0.85));
    const { inPlace, notRead } = read(word(() => 1, leave));
    expect(inPlace).toEqual([]);
    expect(notRead).toEqual(["drift in 1 of 1 thing: starts to move only at the end"]);
  });

  test("a slide hidden by shake is not read as drift, never called still", () => {
    const slide = (t: number) => 2.5 * t;
    const shake = (t: number) => (Math.round(t * 29) % 2 ? 0.2 : -0.2);
    const steady = read(word(() => 1, slide));
    const shaky = read(
      word(
        () => 1,
        (t) => slide(t) + shake(t),
      ),
    );
    expect(steady.inPlace.map((n) => n.kind)).toEqual(["drift"]);
    expect(shaky.inPlace).toEqual([]);
    expect(shaky.notRead).toEqual(["drift in 1 of 1 thing: shakes too much to tell drift"]);
    expect(shaky.read.map((c) => c.kind)).toEqual(["colour", "background"]);
    const frameAt = (s: number) => Math.round(s * 30);
    for (const lines of [
      compareInPlace(steady, shaky, frameAt),
      compareInPlace(shaky, steady, frameAt),
    ]) {
      expect(lines.join("\n")).not.toContain("holds still");
      expect(lines.at(-1)).toContain("shakes too much to tell drift");
    }
  });

  test("colour travelling through a still word, with its direction", () => {
    const blue: RGB = [40, 60, 230];
    const red: RGB = [230, 40, 60];
    const run =
      (way: (x: number) => number): Paint =>
      (x, y, t) =>
        mix(GROUND, mix(blue, red, clamp((t * 200 - way(x) + 30) / 60)), rings(x, y));
    const right = read(run((x) => x - 40)).inPlace;
    expect(right.map((n) => n.kind)).toEqual(["colour"]);
    expect(of(right, "colour")[0]!.how).toBe("travels right");
    expect(of(read(run((x) => 200 - x)).inPlace, "colour")[0]!.how).toBe("travels left");
  });

  test("a colour change everywhere at once is not called travel", () => {
    const { inPlace } = read((x, y, t) =>
      mix(GROUND, mix([40, 60, 230], [230, 40, 60], t), rings(x, y)),
    );
    expect(of(inPlace, "colour")[0]!.how).toBe("all of it at once");
  });

  test("a changing background, with its colours, and the word on it left still", () => {
    const { inPlace } = read((x, y, t) =>
      mix(mix([20, 30, 90], [20, 90, 200], t), [250, 250, 250], rings(x, y)),
    );
    expect(inPlace.map((n) => n.kind)).toEqual(["background"]);
    const [ground] = of(inPlace, "background");
    expect(ground!.share).toBeGreaterThan(0.9);
    expect(ground!.from).toMatch(/^#14[12]/);
    expect(ground!.fromS).toBeLessThan(10.2);
    expect(ground!.toS).toBeGreaterThan(10.75);
  });

  test("a slight background change it reports is not under the limit it names", () => {
    const { inPlace, smallest } = read((x, y, t) =>
      mix(mix([120, 60, 60], [112, 52, 52], t), [250, 250, 250], rings(x, y)),
    );
    const [ground] = of(inPlace, "background");
    const [from, to] = [ground!.from, ground!.to].map((hex) =>
      [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)),
    );
    const size = Math.hypot(...from!.map((v, k) => v - to![k]!));
    expect(size).toBeGreaterThanOrEqual(smallest.background);
    expect(size).toBeLessThan(smallest.colour);
  });

  test("a soft grey shadow passing over part of the ground is no background change", () => {
    const { inPlace, notRead } = read((x, y, t) => {
      const dark = 25 * Math.exp(-(((x - 30 - 40 * t) / 14) ** 2));
      return mix([240 - dark, 240 - dark, 240 - dark], INK, zoomed(x, y, 1));
    });
    expect(of(inPlace, "background")).toEqual([]);
    expect(notRead).toEqual(["background: part of it changes only in lightness, maybe a shadow"]);
  });

  test("part of the ground fading only in lightness is not read, never called unchanged", () => {
    const fading =
      (to: RGB): Paint =>
      (x, y, t) =>
        mix(x < 90 ? mix(GROUND, to, t) : GROUND, INK, rings(x, y));
    const grey = read(fading([150, 150, 150]));
    const tint = read(fading([240, 170, 120]));
    const why = "background: part of it changes only in lightness, maybe a shadow";
    expect(of(grey.inPlace, "background")).toEqual([]);
    expect(grey.read.map((c) => c.kind)).not.toContain("background");
    expect(grey.notRead).toContain(why);
    expect(of(tint.inPlace, "background")).toHaveLength(1);
    for (const [ref, draft] of [
      [tint, grey],
      [grey, tint],
    ] as const) {
      const lines = compareInPlace(ref, draft, (s) => Math.round(s * 30));
      expect(lines.join("\n")).not.toContain("stays the same");
      expect(lines.at(-1)).toContain(why);
    }
  });

  test("a small quick step of the whole ground is not read, never called unchanged", () => {
    const step = read((x, y, t) => mix(t < 0.5 ? GROUND : [232, 232, 232], INK, rings(x, y)));
    expect(step.inPlace).toEqual([]);
    expect(step.read.map((c) => c.kind)).not.toContain("background");
    expect(step.notRead).toEqual(["background: a small quick step, maybe compression"]);
  });

  test("says what it can't tell", () => {
    expect(read(() => GROUND).notRead).toEqual([
      "drift and colour inside things: nothing with clear edges",
    ]);
    expect(
      read(
        word(() => 1),
        { count: 4 },
      ).notRead,
    ).toEqual(["10-10.1 s: too short to tell"]);
    expect(
      read(
        word(
          () => 1,
          (t) => 80 * t,
        ),
      ).notRead,
    ).toEqual(["drift and colour in 1 of 1 thing: moving or only just landed"]);
    const busy: Paint = (x, y) => (((x >> 3) + (y >> 3)) % 2 ? [20, 20, 20] : [230, 230, 230]);
    expect(read(busy).notRead).toContain("background: no clear background");
  });

  // A still word at the top, and two rings lower down at `at(t)`, gone when null.
  const withMark =
    (at: (t: number) => number | null, still = true): Paint =>
    (x, y, t) => {
      const cx = at(t);
      const ring = (dx: number) => clamp(5 - Math.abs(Math.hypot(x - cx! - dx, y - 104) - 9));
      const mark = cx === null ? 0 : Math.max(ring(-14), ring(14));
      return mix(GROUND, INK, Math.max(still ? rings(x, y + 36) : 0, mark));
    };
  const MOVING = "moving or only just landed";

  test.each([
    ["beside a still word", true],
    ["alone", false],
  ])("a moving thing gone before the end is named once, %s", (_, still) => {
    const { inPlace, notRead } = read(withMark((t) => (t < 0.7 ? 40 + 200 * t : null), still));
    expect(inPlace).toEqual([]);
    expect(notRead).toEqual([`drift and colour in 1 thing gone before the end: ${MOVING}`]);
  });

  test("a moving thing that lands and stays gains no extra reason", () => {
    for (const stop of [0.4, 0.6, 0.7])
      expect(read(withMark((t) => 40 + 200 * Math.min(t, stop))).notRead).toEqual([]);
    // Eased in, and landing too late to be read: said once, from the last look.
    const late = (t: number) => 190 - 150 * (1 - Math.min(1, t / 0.95)) ** 2;
    expect(read(withMark(late)).notRead).toEqual([`drift and colour in 1 of 2 things: ${MOVING}`]);
  });

  test("a thing read while it stood still gains no reason for flying off", () => {
    const off = (t: number) => (t < 0.4 ? 50 : t < 0.7 ? 50 + 400 * (t - 0.4) : null);
    const { inPlace, notRead } = read(withMark(off));
    expect(inPlace).toEqual([]);
    expect(notRead).toEqual([]);
  });

  test("a thing that keeps changing in one place is not also called gone", () => {
    const { notRead } = read((x, y, t) => {
      const turn = Math.round(t * 29) * 1.3;
      const d = Math.hypot(x - 120, y - 68);
      const on = d < 40 && Math.sin(5 * Math.atan2(y - 68, x - 120) + turn * d) > 0;
      return on ? INK : GROUND;
    });
    expect(notRead).toEqual(["drift and colour in 1 of 1 thing: changing too much to follow"]);
  });

  test("colour in a thing too pale to tell from its ground is not read, never called unchanged", () => {
    const {
      inPlace,
      read: covered,
      notRead,
    } = read((x, y, t) =>
      mix(
        GROUND,
        mix([200, 215, 240], [240, 205, 205], clamp((t * 200 - x + 70) / 60)),
        rings(x, y),
      ),
    );
    expect(of(inPlace, "colour")).toEqual([]);
    expect(covered.map((c) => c.kind)).not.toContain("colour");
    expect(notRead).toContain("colour in 1 of 1 thing: too thin or too close to the background");
  });

  // Colour going right through the same rings, strong enough to read.
  const strong: Paint = (x, y, t) =>
    mix(
      [200, 200, 200],
      mix([40, 60, 230], [230, 40, 60], clamp((t * 200 - x + 70) / 60)),
      rings(x, y),
    );

  test("colour too close to a grey ground is named as not read, and compare claims nothing", () => {
    const faint = read((x, y, t) =>
      mix(
        [200, 200, 200],
        mix([150, 175, 195], [195, 175, 150], clamp((t * 200 - x + 70) / 60)),
        rings(x, y),
      ),
    );
    const why = "colour in 1 of 1 thing: too thin or too close to the background";
    expect(faint.inPlace).toEqual([]);
    expect(faint.read.map((c) => c.kind)).toEqual(["drift", "background"]);
    expect(faint.notRead).toEqual([why]);
    const lines = compareInPlace(read(strong), faint, (s) => Math.round(s * 30));
    expect(lines.join("\n")).not.toContain("keeps its colours");
    expect(lines.at(-1)).toContain(why);
  });

  test("colour whose light and dark pattern flips is not read, never called unchanged", () => {
    const shine = read((x, y, t) =>
      mix(
        [128, 128, 128],
        mix([20, 20, 90], [250, 240, 120], clamp(14 - Math.abs(x - 30 - 180 * t))),
        rings(x, y),
      ),
    );
    const why = "colour in 1 of 1 thing: its light and dark parts change too much to tell colour";
    expect(shine.inPlace).toEqual([]);
    expect(shine.read.map((c) => c.kind)).toEqual(["drift", "background"]);
    expect(shine.notRead).toEqual([why]);
    const lines = compareInPlace(read(strong), shine, (s) => Math.round(s * 30));
    expect(lines.join("\n")).not.toContain("keeps its colours");
    expect(lines.at(-1)).toContain(why);
  });

  test.each([
    ["listed", [0.5]],
    ["not listed", []],
  ])("does not read across a cut, %s", (_, cutsS) => {
    const scenes: Paint = (x, y, t) =>
      t < 0.5 ? mix(GROUND, INK, rings(x, y)) : mix([10, 10, 10], [250, 200, 0], rings(x, y - 36));
    const { inPlace, notRead } = read(scenes, { cutsS });
    expect(inPlace).toEqual([]);
    expect(notRead.some((n) => n.startsWith("possible cut at 10.5 s"))).toBe(!cutsS.length);
  });
});
