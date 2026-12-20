import { expect, test } from "bun:test";
import { hash32, particlesAt, unit, type ParticlesLayer } from "./particles";

const embers: ParticlesLayer = {
  kind: "particles",
  seed: 7,
  source: { type: "line", from: [0, 300], to: [0, 900] },
  ratePerSecond: 120,
  lifetimeMs: 1_500,
  lifetimeSpreadPermille: 400,
  speedPermille: 600,
  speedSpreadPermille: 500,
  directionDeg: 0,
  spreadDeg: 30,
  gravityPermille: -80,
  driftPermille: 20,
  sizePermille: [6, 2],
  opacityPermille: [0, 1_000, 800, 0],
  colors: ["#ffb347", "#ff5e1a", "accent"],
  shape: "streak",
};

test("the same inputs give the same particles; another seed gives others", () => {
  const a = particlesAt(embers, 2.4, 1920, 1080);
  expect(a.length).toBeGreaterThan(50);
  expect(particlesAt(embers, 2.4, 1920, 1080)).toEqual(a);
  expect(particlesAt({ ...embers, seed: 8 }, 2.4, 1920, 1080)).not.toEqual(a);
});

test("seeking straight to a time equals stepping there", () => {
  let last = particlesAt(embers, 0, 1920, 1080);
  for (let f = 1; f <= 90; f++) last = particlesAt(embers, f / 30, 1920, 1080);
  expect(particlesAt(embers, 3, 1920, 1080)).toEqual(last);
});

test("live particles never pass rate × longest life", () => {
  const cap = 120 * 1.5 * 1.4 + 1;
  for (let t = 0; t < 6; t += 0.37)
    expect(particlesAt(embers, t, 1920, 1080).length).toBeLessThanOrEqual(cap);
  expect(particlesAt(embers, -1, 1920, 1080)).toEqual([]);
});

test("the hash is a 32-bit integer and spreads evenly", () => {
  const buckets = Array.from({ length: 10 }, () => 0);
  for (let i = 0; i < 10_000; i++) {
    const h = hash32(3, i, 1);
    expect(Number.isInteger(h) && h >= 0 && h < 2 ** 32).toBe(true);
    buckets[Math.floor(unit(3, i, 1) * 10)]!++;
  }
  for (const n of buckets) expect(Math.abs(n - 1_000)).toBeLessThan(150);
  expect(hash32(3, 0, 1)).not.toBe(hash32(3, 0, 2));
});

test("still particles stay on their source", () => {
  const still = { ...embers, speedPermille: 0, gravityPermille: 0, driftPermille: 0 };
  for (const p of particlesAt(still, 1, 1000, 1000)) {
    expect(p.x).toBeCloseTo(0);
    expect(p.y).toBeGreaterThanOrEqual(300);
    expect(p.y).toBeLessThanOrEqual(900);
  }
  const area: ParticlesLayer = {
    ...still,
    source: {
      type: "area",
      box: { xPermille: 100, yPermille: 200, widthPermille: 300, heightPermille: 100 },
    },
  };
  const ps = particlesAt(area, 1, 1000, 1000);
  expect(ps.length).toBeGreaterThan(0);
  for (const p of ps) {
    expect(p.x >= 100 && p.x <= 400 && p.y >= 200 && p.y <= 300).toBe(true);
  }
});

test("size and opacity follow life", () => {
  const steady = { ...embers, lifetimeSpreadPermille: 0, opacityPermille: [1_000, 0] };
  // Particle 0 is born at 0 and lives 1.5 s: at 0.75 s it is half way.
  const p = particlesAt(steady, 0.75, 1000, 1000)[0]!;
  expect(p.size).toBeCloseTo(4);
  expect(p.opacity).toBeCloseTo(0.5);
});
