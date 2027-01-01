import { expect, test } from "bun:test";
import { hash32, particlesAt, streamGrains, unit, type ParticlesLayer } from "./particles";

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

const bolts: ParticlesLayer = {
  ...embers,
  source: { type: "line", from: [400, 100], to: [600, 100] },
  ratePerSecond: 3,
  lifetimeMs: 300,
  lifetimeSpreadPermille: 0,
  speedPermille: 2_000,
  speedSpreadPermille: 300,
  directionDeg: 90,
  spreadDeg: 30,
  gravityPermille: 0,
  driftPermille: 0,
  sizePermille: [4, 4],
  opacityPermille: [1_000, 1_000, 0],
  colors: ["#8fd3ff"],
  shape: "lightning",
};
const glass: ParticlesLayer = {
  ...embers,
  source: {
    type: "area",
    box: { xPermille: 300, yPermille: 300, widthPermille: 400, heightPermille: 400 },
  },
  ratePerSecond: 120,
  lifetimeMs: 1_500,
  speedPermille: 300,
  spreadDeg: 360,
  gravityPermille: 600,
  sizePermille: [10, 4],
  opacityPermille: [1_000, 1_000, 0],
  colors: ["#cfe8ff"],
  shape: "glass",
};
const smoke: ParticlesLayer = {
  ...embers,
  source: {
    type: "area",
    box: { xPermille: 400, yPermille: 700, widthPermille: 200, heightPermille: 50 },
  },
  ratePerSecond: 40,
  lifetimeMs: 2_500,
  lifetimeSpreadPermille: 200,
  speedPermille: 60,
  directionDeg: -90,
  gravityPermille: -40,
  driftPermille: 30,
  sizePermille: [40, 160],
  opacityPermille: [0, 600, 0],
  colors: ["#9a9aa6"],
  shape: "smoke",
};

for (const layer of [bolts, glass, smoke])
  test(`${layer.shape}: same seed same output, other seed other output, seek equals stepping`, () => {
    const a = particlesAt(layer, 0.9, 1000, 1000);
    expect(a.length).toBeGreaterThan(0);
    expect(particlesAt(layer, 0.9, 1000, 1000)).toEqual(a);
    expect(particlesAt({ ...layer, seed: 99 }, 0.9, 1000, 1000)).not.toEqual(a);
    let last = a;
    for (let f = 0; f <= 27; f++) last = particlesAt(layer, f / 30, 1000, 1000);
    expect(last).toEqual(a);
  });

test("lightning stays within its source plus its reach", () => {
  const reach = 2 * 1.3 * 0.3 * 1.5;
  for (let f = 0; f < 90; f++)
    for (const p of particlesAt(bolts, f / 30, 1000, 1000)) {
      expect(p.points!.length).toBeGreaterThanOrEqual(1);
      for (const pts of p.points!)
        for (let k = 0; k < pts.length; k += 2) {
          expect(pts[k]!).toBeGreaterThanOrEqual(400 - reach * 1000);
          expect(pts[k]!).toBeLessThanOrEqual(600 + reach * 1000);
          expect(pts[k + 1]!).toBeGreaterThanOrEqual(100 - reach * 1000);
          expect(pts[k + 1]!).toBeLessThanOrEqual(100 + reach * 1000);
        }
    }
});

test("lightning draws on, then flickers", () => {
  const born = particlesAt(bolts, 0.01, 1000, 1000)[0]!;
  const full = particlesAt(bolts, 0.1, 1000, 1000)[0]!;
  expect(born.points![0]!.length).toBeLessThan(full.points![0]!.length);
  expect(born.opacity).toBe(1);
  const later = [0.1, 0.13, 0.17, 0.2].map((t) => particlesAt(bolts, t, 1000, 1000)[0]!.opacity);
  expect(new Set(later).size).toBeGreaterThan(1);
});

test("glass tiles its area exactly at the start", () => {
  const shards = particlesAt(glass, 0, 1000, 1000);
  expect(shards.length).toBeLessThanOrEqual(120);
  expect(shards.length).toBeGreaterThan(100);
  let area = 0;
  for (const p of shards) {
    const [ax, ay, bx, by, cx, cy] = p.points![0]!;
    area += Math.abs((bx! - ax!) * (cy! - ay!) - (cx! - ax!) * (by! - ay!)) / 2;
    for (let k = 0; k < 6; k += 2) {
      expect(p.points![0]![k]!).toBeGreaterThanOrEqual(300 - 1e-6);
      expect(p.points![0]![k]!).toBeLessThanOrEqual(700 + 1e-6);
      expect(p.points![0]![k + 1]!).toBeGreaterThanOrEqual(300 - 1e-6);
      expect(p.points![0]![k + 1]!).toBeLessThanOrEqual(700 + 1e-6);
    }
  }
  expect(Math.abs(area - 400 * 400) / (400 * 400)).toBeLessThan(0.005);
  expect(particlesAt(glass, 1.5 * 1.4, 1000, 1000)).toEqual([]);
});

test("smoke centres stay near the source, carried by drift and sway", () => {
  const life = 2.5 * 1.2;
  const reach = 60 * life + 0.5 * (40 + 30) * life * life + 0.25 * 160;
  for (let f = 0; f < 120; f += 5)
    for (const p of particlesAt(smoke, f / 30, 1000, 1000)) {
      expect(p.x).toBeGreaterThanOrEqual(400 - reach);
      expect(p.x).toBeLessThanOrEqual(600 + reach);
      expect(p.y).toBeGreaterThanOrEqual(700 - reach);
      expect(p.y).toBeLessThanOrEqual(750 + reach);
    }
});

const dust: ParticlesLayer = { ...embers, shape: "dot", softnessPermille: 500 };

test("a grain runs from where its dot is as the shutter opens to where it is as it closes", () => {
  const [open, close] = [2, 2 + 1 / 60];
  const grains = streamGrains(dust, open, close, 1920, 1080);
  const [starts, ends] = [open, close].map((s) => particlesAt(dust, s, 1920, 1080));
  const whole = grains.filter((g) => g.began === 0 && g.ended === 1);
  expect(whole.length).toBeGreaterThan(50);
  for (const { from, to } of whole) {
    expect(starts!.some((p) => Math.hypot(p.x - from[0], p.y - from[1]) < 1e-6)).toBe(true);
    expect(ends!.some((p) => Math.hypot(p.x - to[0], p.y - to[1]) < 1e-6)).toBe(true);
  }
});

test("with no shutter the grains are the dots", () => {
  const dots = particlesAt(dust, 2, 1920, 1080);
  const grains = streamGrains(dust, 2, 2, 1920, 1080);
  expect(grains.map((g) => [...g.from, g.r * 2, g.colour, g.opacity])).toEqual(
    dots.map((p) => [p.x, p.y, p.size, p.colour, p.opacity]),
  );
  expect(grains.every((g) => g.from.join() === g.to.join())).toBe(true);
});

test("a grain born or dying while the shutter is open covers only the time it lives", () => {
  const one: ParticlesLayer = {
    ...dust,
    ratePerSecond: 1,
    lifetimeMs: 500,
    lifetimeSpreadPermille: 0,
    speedPermille: 100,
    speedSpreadPermille: 0,
    spreadDeg: 0,
    gravityPermille: 0,
    driftPermille: 0,
  };
  // Born at 1 s, gone at 1.5 s, going 100 pixels a second.
  const [born] = streamGrains(one, 0.9, 1.1, 1000, 1000);
  expect([born!.began, born!.ended].map((n) => n.toFixed(6))).toEqual(["0.500000", "1.000000"]);
  expect(born!.to[0] - born!.from[0]).toBeCloseTo(10, 6);
  const [dying] = streamGrains(one, 1.4, 1.8, 1000, 1000);
  expect([dying!.began, dying!.ended].map((n) => n.toFixed(6))).toEqual(["0.000000", "0.250000"]);
  expect(dying!.to[0] - dying!.from[0]).toBeCloseTo(10, 6);
  expect(streamGrains(one, 1.5, 1.9, 1000, 1000)).toEqual([]);
  // Before the item starts nothing lives.
  expect(streamGrains(one, -0.2, -0.1, 1000, 1000)).toEqual([]);
  expect(streamGrains(one, -0.1, 0.1, 1000, 1000)).toHaveLength(1);
});

test("leaves turn and tumble by seed and age, whatever is drawn first", () => {
  const leaves: ParticlesLayer = { ...dust, shape: "leaf" };
  const at = (f: number, layer = leaves) => streamGrains(layer, f / 30, (f + 0.5) / 30, 1920, 1080);
  const alone = at(45);
  for (let f = 60; f >= 0; f--) at(f);
  expect(at(45)).toEqual(alone);
  expect(at(45, { ...leaves, seed: 8 })).not.toEqual(alone);
  expect(alone.some((g) => Math.abs(g.turn![1] - g.turn![0]) > 0.05)).toBe(true);
  expect(alone.some((g) => Math.abs(g.flat![1] - g.flat![0]) > 0.02)).toBe(true);
  for (const { flat } of alone)
    for (const share of flat!) {
      expect(share).toBeGreaterThanOrEqual(0.2 - 1e-9);
      expect(share).toBeLessThanOrEqual(1);
    }
});

test.each<[string, ParticlesLayer]>([
  ["dots", embers],
  ["smoke", smoke],
])("%s: births stop, and those born live out their lives", (_name, layer) => {
  const { lifetimeSpreadPermille: _, ...steady } = { ...layer, ratePerSecond: 30, lifetimeMs: 900 };
  const short = { ...steady, emitMs: 500 };
  const at = (l: ParticlesLayer, seconds: number) => particlesAt(l, seconds, 1000, 1000);
  expect(at(short, 0.45)).toEqual(at(steady, 0.45));
  // 15 were born, the last at 467 ms.
  expect(at(short, 0.8)).toHaveLength(15);
  expect(at(short, 0.8)).toEqual(at(steady, 0.8).slice(0, 15));
  expect(at(short, 1.36)).toHaveLength(1);
  expect(at(short, 1.37)).toEqual([]);
  expect(streamGrains({ ...short, softnessPermille: 0 }, 0.8, 0.8, 1000, 1000)).toHaveLength(15);
});
