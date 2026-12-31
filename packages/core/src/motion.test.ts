import { describe, expect, test } from "bun:test";
import {
  cubicBezier,
  EASING_HELP,
  EASINGS,
  type Ease,
  easingExpression,
  easingSpec,
  exprNumber,
  parseEasing,
  type EasingName,
  spring,
  springParams,
  steps,
} from "./motion";

type Fixture = { name: string; descriptor: string; points: [number, number][] };
const fixtures = (await Bun.file(new URL("./motion.fixtures.json", import.meta.url)).json()) as {
  source: string;
  cases: Fixture[];
};

const resolve = (d: string): Ease => {
  const e = parseEasing(d);
  if (e === undefined) throw new Error(`unknown easing "${d}"`);
  return e;
};
const grid = (n: number): number[] => Array.from({ length: n + 1 }, (_, i) => i / n);
const peak = (e: Ease): number => Math.max(...grid(1000).map(e));
const presets = Object.keys(EASINGS) as EasingName[];

describe("easings", () => {
  test("match animejs 4.5.0 within 1e-3 on every fixture point (ports exact: worst < 1e-9)", () => {
    expect(fixtures.cases.length).toBeGreaterThanOrEqual(30);
    let worst = 0;
    for (const c of fixtures.cases) {
      const e = resolve(c.descriptor);
      for (const [t, want] of c.points) {
        const err = Math.abs(e(t) - want);
        worst = Math.max(worst, err);
        if (err > 1e-3) throw new Error(`${c.name} at t=${t}: got ${e(t)}, want ${want}`);
      }
    }
    expect(worst).toBeLessThan(1e-9);
  });

  test("every preset resolves and matches its fixture", () => {
    for (const name of presets) {
      const e = resolve(name);
      if (name === "linear") {
        expect(e(0.3)).toBe(0.3);
        continue;
      }
      const c = fixtures.cases.find((f) => f.name === name);
      if (c === undefined) throw new Error(`no fixture for ${name}`);
      for (const [t, want] of c.points) expect(Math.abs(e(t) - want)).toBeLessThanOrEqual(1e-3);
    }
  });

  test("the help says gentle and strong are springs that overshoot, by the real amounts", () => {
    const percent = (name: string) => Math.round((peak(resolve(name)) - 1) * 100);
    expect([percent("gentle"), percent("strong")]).toEqual([16, 31]);
    expect(EASING_HELP).toContain(
      "gentle and strong are springs that overshoot, by about 16% and 31%, not soft moves",
    );
  });

  test("endpoints: every curve type maps 0→0 and 1→1", () => {
    const curves: [string, Ease][] = [
      ["cubicBezier", cubicBezier(0.25, 0.1, 0.25, 1)],
      ["cubicBezier overshoot", cubicBezier(0.68, -0.6, 0.32, 1.6)],
      ["spring bounce 0", spring(0, 400)],
      ["spring bounce 0.9", spring(0.9, 400)],
      ["steps", steps(4)],
      ["steps fromStart", steps(4, true)],
      ...presets.map((p): [string, Ease] => [p, resolve(p)]),
    ];
    for (const [name, e] of curves) {
      expect([name, e(0)]).toEqual([name, 0]);
      expect([name, e(1)]).toEqual([name, 1]);
    }
  });

  test("cubicBezier: identity when x1===y1 and x2===y2, overshoot when y > 1", () => {
    const id = cubicBezier(0.3, 0.3, 0.7, 0.7);
    for (const t of grid(20)) expect(id(t)).toBe(t);
    expect(peak(cubicBezier(0.34, 1.56, 0.64, 1))).toBeGreaterThan(1.05);
    expect(Math.min(...grid(1000).map(cubicBezier(0.68, -0.6, 0.32, 1.6)))).toBeLessThan(-0.05);
  });

  test("spring: overshoots 1 when bounce > 0, never when bounce = 0", () => {
    for (const d of [100, 400, 1000, 2000]) {
      expect(peak(spring(0, d))).toBeLessThanOrEqual(1);
      expect(peak(spring(0.3, d))).toBeGreaterThan(1.01);
      expect(peak(spring(0.9, d))).toBeGreaterThan(peak(spring(0.3, d)));
    }
    expect(peak(resolve("bouncy"))).toBeGreaterThan(1);
  });

  test("steps: monotone, n distinct levels, jump-end vs jump-start", () => {
    const ys = grid(400).map(steps(4));
    for (let i = 1; i < ys.length; i++) expect(ys[i] ?? 0).toBeGreaterThanOrEqual(ys[i - 1] ?? 0);
    expect([...new Set(ys.slice(0, -1))]).toEqual([0, 0.25, 0.5, 0.75]);
    expect(steps(4)(0.1)).toBe(0);
    expect(steps(4, true)(0.1)).toBe(0.25);
  });

  test("parseEasing: whitespace stripped, unknown strings give undefined", () => {
    expect(resolve("cubicBezier(0.42, 0, 1, 1)")(0.5)).toBe(resolve("easeIn")(0.5));
    expect(parseEasing("outBack")).toBeUndefined();
  });
});

describe("easing as an FFmpeg expression", () => {
  test("easingSpec expands presets and springParams matches the spring curve", () => {
    expect(easingSpec("easeIn")).toEqual({ kind: "cubicBezier", x1: 0.42, y1: 0, x2: 1, y2: 1 });
    expect(easingSpec("gentle")).toEqual({ kind: "spring", bounce: 0.5, durationMs: 628 });
    expect(easingSpec("steps(3,true)")).toEqual({ kind: "steps", n: 3, fromStart: true });
    expect(easingSpec("outBack")).toBeUndefined();
    for (const bad of [
      "steps(0)",
      "spring(1-2,3)",
      "cubicBezier(0.4.2,0,1,1)",
      "cubicBezier(.,0,1,1)",
    ]) {
      expect(easingSpec(bad)).toBeUndefined();
    }
    const p = springParams(0.5, 628);
    expect(p.zeta).toBeLessThan(1);
    expect(p.duration).toBeGreaterThan(0);
  });

  test("linear and steps are closed forms of k", () => {
    expect(easingExpression("linear", "K")).toBe("(K)");
    expect(easingExpression("cubicBezier(0.3,0.3,0.6,0.6)", "K")).toBe("(K)");
    expect(easingExpression("steps(4)", "K")).toBe("(floor(clip(K,0,1)*4)*0.25)");
    expect(easingExpression("steps(1,true)", "K")).toBe("(ceil(clip(K,0,1)*1)*1)");
    expect(easingExpression("nope", "K")).toBeUndefined();
  });

  test("bezier stores k once, short-circuits 0 and 1, and loops at most 100 times", () => {
    const e = easingExpression("easeInOut", "K")!;
    expect(e.startsWith("(st(0,K);if(ld(0)*(1-ld(0)),")).toBe(true);
    expect(e.match(/K/g)).toHaveLength(1);
    expect(e).toContain("while(gt(abs(ld(5)),0.0000001)*lt(ld(3),100),");
    expect(e.endsWith(",ld(0)))")).toBe(true);
    expect(e).not.toMatch(/\d-\d|e-\d/);
  });

  test("an underdamped spring uses its solver constants", () => {
    const { zeta, w0, duration } = springParams(0.5, 628);
    const e = easingExpression("gentle", "K")!;
    expect(e).toContain(`exp(-ld(0)*${exprNumber(duration)}*${exprNumber(zeta * w0)})`);
    expect(e).toContain("cos(");
    expect(e.match(/K/g)).toHaveLength(1);
  });
});
