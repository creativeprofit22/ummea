import { describe, expect, test } from "bun:test";
import type { FormLayer } from "./form-ends";
import type { FlownGrain } from "./grain-streak";
import { type FormDots, type FormPoint, formDots, formFlown, formStage } from "./particle-form";
import { pathGrains, pathRests, sweeps } from "./path-form";

const [W, H] = [1_920, 1_080];
type Path = NonNullable<FormLayer["path"]>;
const swoop: Path = {
  points: [
    [1_050, -50, 200],
    [300, 250, 900],
    [750, 480, 500],
    [150, 700, 200],
    [900, 720, 300],
  ],
};
const ring: Path = {
  closed: true,
  points: [
    [150, 500, 300],
    [500, 150, 0],
    [850, 500, 500],
    [500, 850, 1_000],
  ],
};
const box = { xPermille: 200, yPermille: 600, widthPermille: 600, heightPermille: 200 };
const word = { kind: "text", box, text: "Go", color: "#ffffff", fontSizePermille: 90 } as const;
const old = { kind: "rect", box: { ...box, yPermille: 100 }, color: "#ffffff" } as const;
const pour = { kind: "area", box: { ...box, xPermille: 950, yPermille: 0 } } as const;

const form = (over: Partial<FormLayer> = {}) => {
  const layer: FormLayer = {
    kind: "particles",
    shape: "form",
    seed: 9,
    count: 400,
    from: pour,
    to: word,
    path: swoop,
    softnessPermille: 600,
    ...over,
  };
  if (!sweeps(layer)) throw new Error("A path was expected");
  return layer;
};
// An even spread of places on each end, blue on the new word and red on the old one.
const placesOn = (end: FormLayer["to"], count: number): FormPoint[] =>
  Array.from({ length: count }, (_, i) => ({
    x: 0.2 + (0.6 * (i + 0.5)) / count,
    y: (end.kind === "text" ? 0.6 : 0.1) + 0.2 * ((i * 0.618) % 1),
    r: 0.004,
    restR: 0.006,
    colour: end.kind === "text" ? [20, 40, 220, 255] : [220, 40, 20, 255],
  }));
const swarmOf = (layer: FormLayer) => formDots(layer, placesOn, W / H);
type Lone = { layer: ReturnType<typeof form>; swarm: FormDots };
const grains = (
  { layer, swarm }: Lone,
  open: number,
  close = open,
  [w, h] = [W, H] as [number, number],
  colours?: [number, number, number, number][],
) => pathGrains(layer, swarm, open, close, colours, w, h);
const made = (over: Partial<FormLayer> = {}): Lone => {
  const layer = form(over);
  return { layer, swarm: swarmOf(layer) };
};
const flightsOf = ({ swarm }: Lone) => swarm.flights!;
const alone = (one: Lone, n: number): Lone => ({
  ...one,
  swarm: { ...one.swarm, flights: [flightsOf(one)[n]!] },
});
const cases: [string, Partial<FormLayer>][] = [
  ["poured down an open path", { lingerPermille: 180 }],
  ["from word to word round a closed path", { from: old, path: ring, lingerPermille: 300 }],
  ["with no spare dots", { from: old }],
  ["scattering off a word", { from: word, to: pour }],
];
const endOf = ({ layer }: Lone) => formFlown(layer, 1_000);

describe.each(cases)("dots %s", (_name, over) => {
  const one = made(over);

  test("any moment can be asked for first, and the seed decides it", () => {
    const first = grains(one, 0.5, 0.51);
    for (let n = 0; n < 50; n++) grains(one, n / 100);
    expect(grains(made(over), 0.5, 0.51)).toEqual(first);
    expect(first.length).toBeGreaterThan(200);
    expect(grains(made({ ...over, seed: 8 }), 0.5, 0.51)).not.toEqual(first);
  });

  test("a draft and an export place, size and soften alike", () => {
    const [small, large] = [grains(one, 0.6, 0.61, [960, 540]), grains(one, 0.6, 0.61)];
    expect(small).toHaveLength(large.length);
    small.forEach((g, n) => {
      const big = large[n]!;
      for (const k of [0, 1] as const) {
        expect(g.from[k] * 2).toBeCloseTo(big.from[k], 6);
        expect(g.to[k] * 2).toBeCloseTo(big.to[k], 6);
      }
      expect(g.r * 2).toBeCloseTo(big.r, 6);
      expect([g.soft, g.opacity]).toEqual([big.soft, big.opacity]);
    });
  });

  test("each leaves and ends in its place without a jump, in place, size or strength", () => {
    const step = 0.001;
    for (let n = 0; n < 400; n += 23) {
      const lone = alone(one, n);
      const { from, to, starts, lands, spare } = flightsOf(lone)[0]!;
      let last: FlownGrain<readonly number[]> | undefined;
      const ends = spare?.gone ?? lands;
      for (let t = starts + 1e-7; t < ends; t += step) {
        const [g] = grains(lone, t);
        if (last) {
          // A full run along the nearest stretch is fast, but no faster than this.
          expect(Math.hypot(g!.from[0] - last.from[0], g!.from[1] - last.from[1])).toBeLessThan(
            0.06 * H,
          );
          expect(Math.abs(g!.r - last.r)).toBeLessThan(0.0015 * H);
          expect(Math.abs(g!.opacity - last.opacity)).toBeLessThan(0.06);
        } else expect(Math.hypot(g!.from[0] - from.x * W, g!.from[1] - from.y * H)).toBeLessThan(1);
        last = g;
      }
      const [landing] = grains(lone, lands - 1e-7);
      expect(landing!.from[0]).toBeCloseTo(to.x * W, 1);
      expect(landing!.from[1]).toBeCloseTo(to.y * H, 1);
      expect(landing!.r).toBeCloseTo(to.r * H, 2);
    }
  });

  test("none flies back along the path", () => {
    for (const { joins, leaves } of flightsOf(one)) {
      expect(joins).toBeGreaterThan(0);
      expect(leaves).toBeGreaterThan(joins);
      expect(leaves).toBeLessThanOrEqual(one.layer.path.closed ? 2 : 1);
    }
  });

  test("the last to land don't trail the others by a lap", () => {
    const first = (from: number, to: number) => {
      const joined = flightsOf(one).filter((f) => f.lands >= from && f.lands <= to);
      expect(joined.length).toBeGreaterThan(5);
      return Math.min(...joined.map((f) => f.joins));
    };
    expect(first(0.97, 1)).toBeGreaterThan(first(0, 0.8) + 0.05);
  });

  test("the whole swarm is off its old place late, and has landed by 1", () => {
    for (const { starts, lands } of flightsOf(one)) {
      expect(starts).toBeGreaterThanOrEqual(0);
      expect(starts).toBeLessThanOrEqual(0.36);
      expect(lands).toBeLessThanOrEqual(1);
      expect(lands - starts).toBeGreaterThanOrEqual(0.44 - 1e-9);
    }
  });

  test("the far and near copies together hold each dot in flight once", () => {
    let near = 0;
    for (let t = 0; t <= endOf(one); t += 0.02) {
      const shown = (show?: "far" | "near") =>
        grains({ ...one, layer: { ...one.layer, ...(show && { show }) } }, t, t + 0.01).map((g) =>
          JSON.stringify(g),
        );
      const whole = shown();
      expect([...shown("far"), ...shown("near")].join()).toBe(whole.join());
      near += shown("near").length;
      // All that is left by now rests or clings, so is far.
      if (t >= 1) expect(shown("near")).toEqual([]);
    }
    // Few at a time where the path comes near 1000, as it is crossed fast there.
    expect(near).toBeGreaterThan(30);
  });

  test("every dot is at rest or in flight, but for spare ones that have faded", () => {
    for (let t = 0; t <= 1; t += 0.05) {
      const resting = pathRests(one.swarm, t, W, H);
      const waiting = flightsOf(one).filter(
        (f) =>
          (one.swarm.looseFrom && t <= f.starts) ||
          (one.swarm.looseTo && t >= f.lands) ||
          (f.spare && t >= f.spare.gone),
      );
      expect(resting.length + waiting.length + grains(one, t).length).toBe(400);
    }
  });
});

describe("landing", () => {
  test("a dot takes its place's colour and loses its soft edge, in the layer's colour till then", () => {
    const green: [number, number, number, number] = [0, 255, 0, 255];
    const one = made({ from: old });
    const coloured = (t: number) => grains(one, t, t, [W, H], [green]);
    expect(coloured(0.5).some((g) => g.colour.join() === green.join())).toBe(true);
    flightsOf(one).forEach((flight, n) => {
      if (n % 40) return;
      const [g] = grains(alone(one, n), flight.lands - 1e-6, undefined, [W, H], [green]);
      expect(g!.colour).toEqual([20, 40, 220, 255]);
      expect(g!.soft).toBeLessThan(0.001);
    });
  });

  test("the new word fills from left to right, by and large", () => {
    const one = made();
    const middle = (t: number) => {
      const xs = pathRests(one.swarm, t, W, H).map((d) => d.x);
      return xs.reduce((sum, x) => sum + x, 0) / xs.length;
    };
    const [early, late] = [middle(0.65), middle(1)];
    expect(early).toBeLessThan(late - 0.1 * W);
  });

  test("near dots are larger and softer than far ones", () => {
    const sized = grains(made({ sizePermille: [2, 60] }), 0.5);
    const mean = (list: typeof sized, of: "r" | "soft") =>
      list.reduce((sum, g) => sum + g[of]!, 0) / list.length;
    const [far, near] = [sized.slice(0, 80), sized.slice(-80)];
    expect(mean(near, "r")).toBeGreaterThan(3 * mean(far, "r"));
    expect(mean(near, "soft")).toBeGreaterThan(mean(far, "soft"));
  });
});

describe.each([0, 1, 40, 79, 80, 180, 500])("a linger of %d", (lingerPermille) => {
  const one = made({ from: old, lingerPermille });
  const last = lingerPermille ? 1_000 - lingerPermille : 920;

  test("the new layer never shows before the last dot has landed", () => {
    for (let permille = 0; permille <= 1_000; permille += 0.5) {
      const { flown, real } = formStage(one.layer, permille);
      const landed = flightsOf(one).every((f) => f.lands <= flown);
      if (real?.end === one.layer.to) {
        expect(permille).toBeGreaterThan(last);
        expect(landed).toBe(true);
      } else expect(permille).toBeLessThanOrEqual(last + 1e-9);
    }
    const { real } = formStage(one.layer, last + 0.01);
    expect(real?.end).toBe(one.layer.to);
    expect(real!.share).toBeLessThan(0.01);
  });

  test("the swap takes 80, or all there is, and then the layer is whole", () => {
    const over = last + Math.min(80, lingerPermille || 80);
    for (const permille of [over, 1_000])
      expect(formStage(one.layer, permille).real?.share).toBe(1);
    expect(formStage(one.layer, (last + over) / 2).real?.share).toBeCloseTo(0.5, 9);
  });

  test("spare dots are gone by the end, one by one", () => {
    const spare = flightsOf(one).filter((f) => f.spare);
    expect(spare).toHaveLength(lingerPermille ? 72 : 0);
    expect(grains(one, endOf(one))).toEqual([]);
    if (!spare.length) return;
    const gone = spare.map((f) => f.spare!.gone).sort((a, b) => a - b);
    expect(gone.at(-1)!).toBeLessThanOrEqual(endOf(one) + 1e-12);
    // No more than a few go together, however little time is left.
    const room = endOf(one) - 1;
    for (let n = 8; n < gone.length; n++)
      expect(gone[n]! - gone[n - 8]!).toBeGreaterThan(Math.min(0.02, 0.02 * room));
    // With little time most have faded by the time the last dot lands.
    if (lingerPermille < 180) return;
    const midway = grains(one, 1 + room / 2).map((g) => g.opacity);
    expect(midway.length).toBeGreaterThan(20);
    expect(Math.max(...midway) - Math.min(...midway)).toBeGreaterThan(0.3);
  });
});

test("with no linger the stages are those of a form without a path", () => {
  const { path: _, ...plain } = form({ from: old });
  for (let permille = 0; permille <= 1_000; permille += 10)
    for (const over of [{}, { lingerPermille: 0 }])
      expect(formStage(form({ from: old, ...over }), permille)).toEqual(formStage(plain, permille));
});
