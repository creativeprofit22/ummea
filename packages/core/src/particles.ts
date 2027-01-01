// Seeded particles: every particle comes from (seed, index, time) alone, so any frame can be drawn
// straight away with no simulation history. Idea from openreel-video motion-particles.ts (MIT,
// d2b96d6e L79-174); the hash here is integer-only (Math.imul), never Math.sin.
import { type FlownGrain, partOfShutter } from "./grain-streak";
import { inDepth, pathPlacer } from "./path-stream";
import type { GraphicsLayer } from "./timeline";

export type ParticlesLayer = Exclude<
  Extract<GraphicsLayer, { kind: "particles" }>,
  { shape: "form" }
>;
export type PathStream = ParticlesLayer & { path: NonNullable<ParticlesLayer["path"]> };
type Sourced = "source" | "speedPermille" | "directionDeg" | "spreadDeg";
// A stream without a path, which starts somewhere and flies straight.
export type SourcedStream = ParticlesLayer & {
  [K in Sourced]-?: NonNullable<ParticlesLayer[K]>;
};
export const followsCurve = (l: ParticlesLayer): l is PathStream => l.path !== undefined;
// The schema lets no other stream through.
export const sourced = (l: ParticlesLayer): SourcedStream => {
  if (followsCurve(l)) throw new Error("A stream along a path has no source");
  return l as SourcedStream;
};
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
  // Lightning: pixel polylines [x0, y0, x1, y1, ...], the channel first, then branches.
  // Glass: the shard's triangle.
  points?: number[][];
};

// Live particles a layer may hold at once (rate × longest life); the schema enforces it.
export const PARTICLE_LIVE_MAX = 3_000;
// Glass shards all exist at once from the start; smoke draws one gradient per puff, so both cap lower.
export const GLASS_SHARDS_MAX = 600;
export const SMOKE_LIVE_MAX = 400;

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

const SALT = {
  life: 1,
  at: 2,
  speed: 3,
  dir: 4,
  colour: 5,
  angle: 6,
  spin: 7,
  alt: 8,
  sway: 9,
  branches: 10,
  jitterX: 11,
  jitterY: 12,
  diagonal: 13,
  tumble: 14,
  tumbleAt: 15,
  // Lightning flicker uses FLICKER + its 1/30 s bucket; bolt shapes use BOLT + a running count.
  flicker: 100,
  bolt: 1_000_000,
} as const;

const longestLifeSeconds = (l: {
  lifetimeMs: number;
  lifetimeSpreadPermille?: number | undefined;
}) => (l.lifetimeMs * (1 + (l.lifetimeSpreadPermille ?? 0) / 1000)) / 1000;

export const liveParticleMax = (l: {
  ratePerSecond: number;
  lifetimeMs: number;
  lifetimeSpreadPermille?: number | undefined;
  emitMs?: number | undefined;
  shape?: string;
}) =>
  l.shape === "glass"
    ? l.ratePerSecond
    : l.ratePerSecond * Math.min(longestLifeSeconds(l), (l.emitMs ?? Infinity) / 1000);

// The last particle born by then.
const lastBorn = ({ ratePerSecond: rate, emitMs }: ParticlesLayer, seconds: number): number => {
  const last = Math.floor(seconds * rate);
  return emitMs === undefined ? last : Math.min(last, Math.ceil((emitMs * rate) / 1000) - 1);
};

// Opacity at life share s (0..1) from stops spread evenly over life.
function stopAt(stops: readonly number[], s: number): number {
  const p = Math.min(1, Math.max(0, s)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(p));
  return (stops[i]! + (stops[i + 1]! - stops[i]!) * (p - i)) / 1000;
}

// Seeded midpoint displacement from (ax, ay) to (bx, by): 2^levels + 1 points, flat.
function boltLine(
  seed: number,
  index: number,
  salt: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  levels: number,
): number[] {
  let pts = [ax, ay, bx, by];
  let n = 0;
  for (let level = 0; level < levels; level++) {
    const next: number[] = [pts[0]!, pts[1]!];
    for (let k = 0; k + 3 < pts.length; k += 2) {
      const [x0, y0, x1, y1] = [pts[k]!, pts[k + 1]!, pts[k + 2]!, pts[k + 3]!];
      const dx = x1 - x0;
      const dy = y1 - y0;
      // Perpendicular kick, BOLT_KICK of the segment, so it shrinks as segments halve.
      const kick = (2 * unit(seed, index, salt + n++) - 1) * BOLT_KICK;
      next.push((x0 + x1) / 2 - dy * kick, (y0 + y1) / 2 + dx * kick, x1, y1);
    }
    pts = next;
  }
  return pts;
}

const BOLT_KICK = 0.22;
// A bolt draws on over its first two 30 fps frames, then flickers once per frame.
const BOLT_DRAW_SECONDS = 0.06;

function lightning(
  seed: number,
  i: number,
  age: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { points: number[][]; flicker: number } {
  const main = boltLine(seed, i, SALT.bolt, x0, y0, x1, y1, 5);
  const length = Math.hypot(x1 - x0, y1 - y0);
  const branches = 2 + Math.floor(unit(seed, i, SALT.branches) * 2);
  const reveal = Math.min(1, age / BOLT_DRAW_SECONDS);
  const count = main.length / 2;
  const cut = (pts: number[], share: number) =>
    pts.slice(0, 2 * Math.max(1, Math.ceil(share * (pts.length / 2 - 1)) + 1));
  const points = [cut(main, reveal)];
  for (let b = 0; b < branches; b++) {
    const r = (k: number) => unit(seed, i, SALT.bolt + 100 * (b + 1) + k);
    const at = 0.3 + 0.4 * r(0);
    if (reveal <= at) continue;
    const j = Math.min(count - 2, Math.round(at * (count - 1)));
    const bx = main[2 * j]!;
    const by = main[2 * j + 1]!;
    const heading = Math.atan2(y1 - y0, x1 - x0);
    const turn = (((20 + 30 * r(1)) * Math.PI) / 180) * (r(2) < 0.5 ? -1 : 1);
    const reach = length * (0.3 + 0.2 * r(3));
    const line = boltLine(
      seed,
      i,
      SALT.bolt + 100 * (b + 1) + 10,
      bx,
      by,
      bx + Math.cos(heading + turn) * reach,
      by + Math.sin(heading + turn) * reach,
      4,
    );
    points.push(cut(line, (reveal - at) / (1 - at)));
  }
  const bucket = Math.floor(age * 30);
  const flicker = bucket === 0 ? 1 : 0.3 + 0.7 * unit(seed, i, SALT.flicker + bucket);
  return { points, flicker };
}

// Glass: the area cut into a jittered grid, each cell split on a seeded diagonal, so the shards
// tile the area exactly at the start. Triangles relative to their centroid, plus the centroid.
function glassShards(
  layer: SourcedStream,
  width: number,
  height: number,
): { cx: number; cy: number; ox: number; oy: number; tri: number[] }[] {
  const src = layer.source;
  if (src.type !== "area") return [];
  const bx = (src.box.xPermille * width) / 1000;
  const by = (src.box.yPermille * height) / 1000;
  const bw = (src.box.widthPermille * width) / 1000;
  const bh = (src.box.heightPermille * height) / 1000;
  const cells = Math.max(1, Math.floor(layer.ratePerSecond / 2));
  const cols = Math.min(
    cells,
    Math.max(1, Math.round(Math.sqrt((cells * bw) / Math.max(bh, 1e-9)))),
  );
  const rows = Math.max(1, Math.floor(cells / cols));
  const cw = bw / cols;
  const ch = bh / rows;
  const seed = layer.seed;
  const vertex = (c: number, r: number): [number, number] => {
    const k = r * (cols + 1) + c;
    const jx = c > 0 && c < cols ? (2 * unit(seed, k, SALT.jitterX) - 1) * 0.35 * cw : 0;
    const jy = r > 0 && r < rows ? (2 * unit(seed, k, SALT.jitterY) - 1) * 0.35 * ch : 0;
    return [bx + c * cw + jx, by + r * ch + jy];
  };
  const out: { cx: number; cy: number; ox: number; oy: number; tri: number[] }[] = [];
  const half = Math.hypot(bw, bh) / 2 || 1;
  const push = (a: number[], b: number[], c: number[]) => {
    const cx = (a[0]! + b[0]! + c[0]!) / 3;
    const cy = (a[1]! + b[1]! + c[1]!) / 3;
    // Outward from the centre, 0 there and 1 at the corners.
    const ox = (cx - bx - bw / 2) / half;
    const oy = (cy - by - bh / 2) / half;
    out.push({
      cx,
      cy,
      ox,
      oy,
      tri: [a[0]! - cx, a[1]! - cy, b[0]! - cx, b[1]! - cy, c[0]! - cx, c[1]! - cy],
    });
  };
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const tl = vertex(c, r);
      const tr = vertex(c + 1, r);
      const br = vertex(c + 1, r + 1);
      const bl = vertex(c, r + 1);
      if (unit(seed, r * cols + c, SALT.diagonal) < 0.5) {
        push(tl, tr, br);
        push(tl, br, bl);
      } else {
        push(tl, tr, bl);
        push(tr, br, bl);
      }
    }
  return out;
}

function glassAt(layer: SourcedStream, seconds: number, width: number, height: number): Particle[] {
  const { seed } = layer;
  const px = (permille: number) => (permille * height) / 1000;
  const lifeSpread = (layer.lifetimeSpreadPermille ?? 0) / 1000;
  const speedSpread = (layer.speedSpreadPermille ?? 0) / 1000;
  const gx = px(layer.driftPermille ?? 0);
  const gy = px(layer.gravityPermille ?? 0);
  const [size0, size1] = layer.sizePermille;
  const grow = size0 > 0 ? size1 / size0 : 1;
  const age = seconds;
  const out: Particle[] = [];
  for (const [i, shard] of glassShards(layer, width, height).entries()) {
    const life = (layer.lifetimeMs / 1000) * (1 + lifeSpread * (2 * unit(seed, i, SALT.life) - 1));
    if (age >= life || life <= 0) continue;
    const s = age / life;
    const speed = px(layer.speedPermille) * (1 + speedSpread * (2 * unit(seed, i, SALT.speed) - 1));
    const dir =
      ((layer.directionDeg + layer.spreadDeg * (unit(seed, i, SALT.dir) - 0.5)) * Math.PI) / 180;
    // The usual throw plus a burst away from the centre, so it reads as an impact.
    const vx = (Math.cos(dir) + shard.ox) * speed;
    const vy = (Math.sin(dir) + shard.oy) * speed;
    const x = shard.cx + vx * age + 0.5 * gx * age * age;
    const y = shard.cy + vy * age + 0.5 * gy * age * age;
    const angle = (unit(seed, i, SALT.spin) - 0.5) * 4 * Math.PI * age;
    const k = 1 + (grow - 1) * s;
    const c = Math.cos(angle) * k;
    const sn = Math.sin(angle) * k;
    const t = shard.tri;
    const tri: number[] = [];
    for (let v = 0; v < 6; v += 2)
      tri.push(x + c * t[v]! - sn * t[v + 1]!, y + sn * t[v]! + c * t[v + 1]!);
    out.push({
      x,
      y,
      size: k,
      colour: layer.colors[Math.floor(unit(seed, i, SALT.colour) * layer.colors.length)]!,
      opacity: stopAt(layer.opacityPermille, s),
      angle,
      length: 0,
      points: [tri],
    });
  }
  return out;
}

const lifeOf = (layer: ParticlesLayer, i: number): number =>
  (layer.lifetimeMs / 1000) *
  (1 + ((layer.lifetimeSpreadPermille ?? 0) / 1000) * (2 * unit(layer.seed, i, SALT.life) - 1));

// Where a particle is born, in pixels, and how it sets off.
function startOf(layer: SourcedStream, i: number, width: number, height: number) {
  const { seed, source: src } = layer;
  const u = unit(seed, i, SALT.at);
  let x0: number, y0: number;
  if (src.type === "area") {
    x0 = ((src.box.xPermille + u * src.box.widthPermille) * width) / 1000;
    y0 = ((src.box.yPermille + unit(seed, i, SALT.alt) * src.box.heightPermille) * height) / 1000;
  } else {
    x0 = ((src.from[0] + u * (src.to[0] - src.from[0])) * width) / 1000;
    y0 = ((src.from[1] + u * (src.to[1] - src.from[1])) * height) / 1000;
  }
  const speedSpread = (layer.speedSpreadPermille ?? 0) / 1000;
  const speed =
    ((layer.speedPermille * height) / 1000) *
    (1 + speedSpread * (2 * unit(seed, i, SALT.speed) - 1));
  const dir =
    ((layer.directionDeg + layer.spreadDeg * (unit(seed, i, SALT.dir) - 0.5)) * Math.PI) / 180;
  return { x0, y0, speed, dir };
}

// A leaf seen edge-on keeps this share of its width.
const LEAF_EDGE = 0.2;

// Every particle alive at some time from `open` to `close` (seconds after the item starts), oldest first.
export function streamGrains(
  layer: ParticlesLayer,
  open: number,
  close: number,
  width: number,
  height: number,
): FlownGrain[] {
  if (!(close >= 0)) return [];
  const { seed, ratePerSecond: rate } = layer;
  const px = (permille: number) => (permille * height) / 1000;
  const [gx, gy] = [px(layer.driftPermille ?? 0), px(layer.gravityPermille ?? 0)];
  const [size0, size1] = layer.sizePermille;
  const first = Math.max(0, Math.ceil((open - longestLifeSeconds(layer)) * rate));
  const last = lastBorn(layer, close);
  const alongPath = followsCurve(layer)
    ? pathPlacer(layer, width, height, (salt) => unit(seed, 0, salt))
    : undefined;
  const out: { grain: FlownGrain; near: number }[] = [];
  for (let i = first; i <= last; i++) {
    const born = i / rate;
    const life = lifeOf(layer, i);
    const [from, to] = [Math.max(open, born), Math.min(close, born + life)];
    if (life <= 0 || from >= born + life || to < from || (to === from && close > open)) continue;
    const age = (from + to) / 2 - born;
    const s = age / life;
    const straight = () => {
      const { x0, y0, speed, dir } = startOf(sourced(layer), i, width, height);
      const at = (age: number): [number, number] => [
        x0 + Math.cos(dir) * speed * age + 0.5 * gx * age * age,
        y0 + Math.sin(dir) * speed * age + 0.5 * gy * age * age,
      ];
      const r = px(size0 + (size1 - size0) * s) / 2;
      return { from: at(from - born), to: at(to - born), r, near: 0 };
    };
    const { near, ...placed } = alongPath
      ? alongPath({
          own: (salt) => unit(seed, i, salt),
          life,
          ages: [from - born, to - born],
          times: [from, to],
        })
      : straight();
    const grain: FlownGrain = {
      ...placed,
      ...partOfShutter(open, close, from, to),
      colour: layer.colors[Math.floor(unit(seed, i, SALT.colour) * layer.colors.length)]!,
      opacity: stopAt(layer.opacityPermille, s),
    };
    if (layer.shape === "leaf") {
      const spin = (unit(seed, i, SALT.spin) - 0.5) * 4 * Math.PI;
      const tumble = (0.5 + unit(seed, i, SALT.tumble)) * Math.PI;
      const turnAt = (a: number) => unit(seed, i, SALT.angle) * 2 * Math.PI + spin * a;
      const flatAt = (a: number) =>
        LEAF_EDGE +
        (1 - LEAF_EDGE) * Math.cos((unit(seed, i, SALT.tumbleAt) + tumble * a) * Math.PI) ** 2;
      grain.turn = [turnAt(from - born), turnAt(to - born)];
      grain.flat = [flatAt(from - born), flatAt(to - born)];
    }
    out.push({ grain, near });
  }
  return alongPath ? inDepth(out, layer.show) : out.map(({ grain }) => grain);
}

// Every live particle at `seconds` after the item starts, in pixels, oldest first.
export function particlesAt(
  stream: ParticlesLayer,
  seconds: number,
  width: number,
  height: number,
): Particle[] {
  const layer = sourced(stream);
  if (!(seconds >= 0)) return [];
  if (layer.shape === "glass") return glassAt(layer, seconds, width, height);
  const { seed, ratePerSecond: rate } = layer;
  const px = (permille: number) => (permille * height) / 1000;
  const first = Math.max(0, Math.ceil((seconds - longestLifeSeconds(layer)) * rate));
  const last = lastBorn(layer, seconds);
  const gx = px(layer.driftPermille ?? 0);
  const gy = px(layer.gravityPermille ?? 0);
  const [size0, size1] = layer.sizePermille;
  const out: Particle[] = [];
  for (let i = first; i <= last; i++) {
    const age = seconds - i / rate;
    const life = lifeOf(layer, i);
    if (age < 0 || age >= life || life <= 0) continue;
    const s = age / life;
    const { x0, y0, speed, dir } = startOf(layer, i, width, height);
    const vx = Math.cos(dir) * speed + gx * age;
    const vy = Math.sin(dir) * speed + gy * age;
    const size = px(size0 + (size1 - size0) * s);
    const colour = layer.colors[Math.floor(unit(seed, i, SALT.colour) * layer.colors.length)]!;
    let x = x0 + Math.cos(dir) * speed * age + 0.5 * gx * age * age;
    let y = y0 + Math.sin(dir) * speed * age + 0.5 * gy * age * age;
    let opacity = stopAt(layer.opacityPermille, s);
    let angle = 0;
    let length = 0;
    let points: number[][] | undefined;
    if (layer.shape === "lightning") {
      // The bolt runs from birth to where a dot would be at death, fixed for its whole life.
      const bolt = lightning(
        seed,
        i,
        age,
        x0,
        y0,
        x0 + Math.cos(dir) * speed * life + 0.5 * gx * life * life,
        y0 + Math.sin(dir) * speed * life + 0.5 * gy * life * life,
      );
      points = bolt.points;
      opacity *= bolt.flicker;
      x = x0;
      y = y0;
    } else if (layer.shape === "smoke") {
      // Slow seeded sway so puffs curl instead of sliding in straight lines.
      x += Math.sin(age * 1.3 + unit(seed, i, SALT.sway) * 2 * Math.PI) * 0.25 * size;
    } else if (layer.shape === "streak") {
      angle = Math.atan2(vy, vx);
      // One 30 fps frame of travel, so faster sparks streak longer.
      length = size + Math.hypot(vx, vy) / 30;
    } else {
      const spin = (unit(seed, i, SALT.spin) - 0.5) * 4 * Math.PI;
      angle = unit(seed, i, SALT.angle) * 2 * Math.PI + spin * age;
    }
    const p: Particle = { x, y, size, colour, opacity, angle, length };
    if (points) p.points = points;
    out.push(p);
  }
  return out;
}

// Pixel extent of a particle source, for motion presets that place the layer.
export function particleSourceBounds(
  src: SourcedStream["source"],
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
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
