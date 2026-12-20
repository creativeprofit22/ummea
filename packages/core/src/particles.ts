// Seeded particles: every particle comes from (seed, index, time) alone, so any frame can be drawn
// straight away with no simulation history. Idea from openreel-video motion-particles.ts (MIT,
// d2b96d6e L79-174); the hash here is integer-only (Math.imul), never Math.sin.
import type { GraphicsLayer } from "./timeline";

export type ParticlesLayer = Extract<GraphicsLayer, { kind: "particles" }>;
export type Particle = {
  x: number;
  y: number;
  size: number;
  colour: string;
  opacity: number;
  // Radians: a streak's heading, a shard's spin.
  angle: number;
  // Streaks only: pixels from head to tail.
  length: number;
};

// Live particles a layer may hold at once (rate × longest life); the schema enforces it.
export const PARTICLE_LIVE_MAX = 3_000;

// murmur3 finaliser.
function fmix(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function hash32(seed: number, index: number, salt: number): number {
  let h = fmix((seed ^ 0x9e3779b9) >>> 0);
  h = fmix((h ^ Math.imul(index | 0, 0xcc9e2d51)) >>> 0);
  return fmix((h ^ Math.imul(salt | 0, 0x1b873593)) >>> 0);
}

// In [0, 1).
export const unit = (seed: number, index: number, salt: number) =>
  hash32(seed, index, salt) / 4_294_967_296;

const SALT = { life: 1, at: 2, speed: 3, dir: 4, colour: 5, angle: 6, spin: 7, alt: 8 } as const;

export const longestLifeSeconds = (l: { lifetimeMs: number; lifetimeSpreadPermille?: number }) =>
  (l.lifetimeMs * (1 + (l.lifetimeSpreadPermille ?? 0) / 1000)) / 1000;

export const liveParticleMax = (l: {
  ratePerSecond: number;
  lifetimeMs: number;
  lifetimeSpreadPermille?: number;
}) => l.ratePerSecond * longestLifeSeconds(l);

// Opacity at life share s (0..1) from stops spread evenly over life.
function stopAt(stops: readonly number[], s: number): number {
  const p = Math.min(1, Math.max(0, s)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(p));
  return (stops[i]! + (stops[i + 1]! - stops[i]!) * (p - i)) / 1000;
}

// Every live particle at `seconds` after the item starts, in pixels, oldest first.
export function particlesAt(
  layer: ParticlesLayer,
  seconds: number,
  width: number,
  height: number,
): Particle[] {
  if (!(seconds >= 0)) return [];
  const { seed, ratePerSecond: rate } = layer;
  const px = (permille: number) => (permille * height) / 1000;
  const first = Math.max(0, Math.ceil((seconds - longestLifeSeconds(layer)) * rate));
  const last = Math.floor(seconds * rate);
  const lifeSpread = (layer.lifetimeSpreadPermille ?? 0) / 1000;
  const speedSpread = (layer.speedSpreadPermille ?? 0) / 1000;
  const gx = px(layer.driftPermille ?? 0);
  const gy = px(layer.gravityPermille ?? 0);
  const [size0, size1] = layer.sizePermille;
  const src = layer.source;
  const out: Particle[] = [];
  for (let i = first; i <= last; i++) {
    const age = seconds - i / rate;
    const life = (layer.lifetimeMs / 1000) * (1 + lifeSpread * (2 * unit(seed, i, SALT.life) - 1));
    if (age < 0 || age >= life || life <= 0) continue;
    const s = age / life;
    const u = unit(seed, i, SALT.at);
    let x0: number, y0: number;
    if (src.type === "area") {
      x0 = ((src.box.xPermille + u * src.box.widthPermille) * width) / 1000;
      y0 = ((src.box.yPermille + unit(seed, i, SALT.alt) * src.box.heightPermille) * height) / 1000;
    } else {
      x0 = ((src.from[0] + u * (src.to[0] - src.from[0])) * width) / 1000;
      y0 = ((src.from[1] + u * (src.to[1] - src.from[1])) * height) / 1000;
    }
    const speed = px(layer.speedPermille) * (1 + speedSpread * (2 * unit(seed, i, SALT.speed) - 1));
    const dir =
      ((layer.directionDeg + layer.spreadDeg * (unit(seed, i, SALT.dir) - 0.5)) * Math.PI) / 180;
    const vx = Math.cos(dir) * speed + gx * age;
    const vy = Math.sin(dir) * speed + gy * age;
    const size = px(size0 + (size1 - size0) * s);
    const colour = layer.colors[Math.floor(unit(seed, i, SALT.colour) * layer.colors.length)]!;
    let angle: number;
    let length = 0;
    if (layer.shape === "streak") {
      angle = Math.atan2(vy, vx);
      // One 30 fps frame of travel, so faster sparks streak longer.
      length = size + Math.hypot(vx, vy) / 30;
    } else {
      const spin = (unit(seed, i, SALT.spin) - 0.5) * 4 * Math.PI;
      angle = unit(seed, i, SALT.angle) * 2 * Math.PI + spin * age;
    }
    out.push({
      x: x0 + Math.cos(dir) * speed * age + 0.5 * gx * age * age,
      y: y0 + Math.sin(dir) * speed * age + 0.5 * gy * age * age,
      size,
      colour,
      opacity: stopAt(layer.opacityPermille, s),
      angle,
      length,
    });
  }
  return out;
}

// Pixel extent of a particle source, for motion presets that place the layer.
export function particleSourceBounds(
  layer: ParticlesLayer,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
  const src = layer.source;
  if (src.type === "area")
    return {
      x: (src.box.xPermille * width) / 1000,
      y: (src.box.yPermille * height) / 1000,
      width: (src.box.widthPermille * width) / 1000,
      height: (src.box.heightPermille * height) / 1000,
    };
  const xs = [src.from[0], src.to[0]].map((v) => (v * width) / 1000);
  const ys = [src.from[1], src.to[1]].map((v) => (v * height) / 1000);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
