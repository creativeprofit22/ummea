// Dots that fly from one word, shape or picture to another. Where each is comes from the seed, its index
// and how far the flight has gone, so any frame can be drawn by itself. Places are shares of the frame.
import { type FormEnd, type FormLayer, isTarget } from "./form-ends";
import { type FlownGrain, partOfShutter } from "./grain-streak";
import { hash32, PARTICLE_LIVE_MAX, unit } from "./particles";
import { type PathFlight, pathFlights, sweeps } from "./path-form";

// Red, green, blue and alpha, 0 to 255.
export type Rgba = readonly [number, number, number, number];
// A dot resting on a target: x and y of the frame's width and height, r of its height. At rest it shows the
// target within restR, so that the dots together show all of it.
export type FormPoint = { x: number; y: number; r: number; restR: number; colour: Rgba };
export type FormPixels = {
  // Straight alpha, four bytes a pixel.
  data: ArrayLike<number>;
  width: number;
  height: number;
};

const SALT = {
  shuffle: 20,
  spareAt: 21,
  spareSize: 22,
  looseX: 23,
  looseY: 24,
  pairFrom: 25,
  pairTo: 26,
  span: 27,
  delay: 28,
  reach: 29,
  turn: 30,
  size: 31,
  colour: 32,
} as const;

// The part of the picture that is solid, one pixel of room round it.
type Solid = { x: number; y: number; w: number; h: number; inside: Uint8Array; area: number };

function solidPart({ data, width, height }: FormPixels): Solid | undefined {
  let strongest = 0;
  for (let i = 3; i < width * height * 4; i += 4) strongest = Math.max(strongest, data[i]!);
  if (strongest === 0) return undefined;
  const least = strongest / 2;
  let [x0, y0, x1, y1] = [width, height, -1, -1];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]! < least) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  const [w, h] = [x1 - x0 + 3, y1 - y0 + 3];
  const inside = new Uint8Array(w * h);
  let area = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++)
      if (data[(y * width + x) * 4 + 3]! >= least) {
        inside[(y - y0 + 1) * w + x - x0 + 1] = 1;
        area++;
      }
  return { x: x0 - 1, y: y0 - 1, w, h, inside, area };
}

// How far each solid pixel is from the nearest one that isn't, middle to middle: Felzenszwalb and
// Huttenlocher's exact squared distances, columns first, then rows.
function depths({ w, h, inside }: Solid): Float64Array {
  const far = (w + h) ** 2;
  const out = Float64Array.from(inside, (v) => (v ? far : 0));
  const longest = Math.max(w, h);
  const line = new Float64Array(longest);
  const at = new Int32Array(longest);
  const edge = new Float64Array(longest + 1);
  const pass = (start: number, step: number, n: number) => {
    for (let q = 0; q < n; q++) line[q] = out[start + q * step]!;
    let k = 0;
    at[0] = 0;
    edge[0] = -Infinity;
    edge[1] = Infinity;
    for (let q = 1; q < n; q++) {
      const meets = () => (line[q]! + q * q - line[at[k]!]! - at[k]! ** 2) / (2 * (q - at[k]!));
      let s = meets();
      while (s <= edge[k]!) {
        k--;
        s = meets();
      }
      at[++k] = q;
      edge[k] = s;
      edge[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (edge[k + 1]! < q) k++;
      out[start + q * step] = (q - at[k]!) ** 2 + line[at[k]!]!;
    }
  };
  for (let x = 0; x < w; x++) pass(x, w, h);
  for (let y = 0; y < h; y++) pass(y * w, 1, w);
  return out.map(Math.sqrt);
}

// The dots with their colours read anew from a picture of their target, each where it is.
export function recolour(
  points: readonly Omit<FormPoint, "colour">[],
  { data, width, height }: FormPixels,
): FormPoint[] {
  // Nearly the same colours count as one, so a picture's dots draw in few fills; a plain one stays exact.
  const colours = new Map<number, Rgba>();
  return points.map(({ x, y, r, restR }) => {
    const i = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
    const own: Rgba = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
    const key = own.reduce((k, v) => k * 32 + (v >> 3), 0);
    let colour = colours.get(key);
    if (!colour) colours.set(key, (colour = own));
    return { x, y, r, restR, colour };
  });
}

// How far past its own edge a dot at rest shows its target, in pixels: over the outline's soft edge.
const REST_ROOM = 1.5;

// How large each dot must be at rest for none of the target to be missed. owners holds each pixel's dot, from 1,
// and 0 where there is none: dots spread from pixel to pixel over those, and grow to what they reach first,
// though by no more than `most`, so too few dots to cover it stay dots.
function restSizes(
  picked: readonly { p: number; r: number }[],
  { w, h, inside }: Solid,
  owners: Uint16Array,
  most: number,
): number[] {
  const sizes = picked.map(({ r }) => r);
  const queue = new Int32Array(w * h);
  let end = 0;
  for (let q = 0; q < owners.length; q++) if (owners[q]) queue[end++] = q;
  for (let k = 0; k < end; k++) {
    const q = queue[k]!;
    const x = q % w;
    for (const next of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, q - w, q + w]) {
      if (next < 0 || next >= owners.length || owners[next]) continue;
      const n = (owners[next] = owners[q]!) - 1;
      queue[end++] = next;
      if (!inside[next]) continue;
      const { p, r } = picked[n]!;
      const far = Math.hypot((next % w) - (p % w), Math.floor(next / w) - Math.floor(p / w));
      sizes[n] = Math.max(sizes[n]!, Math.min(far, r + most));
    }
  }
  return sizes.map((r) => r + REST_ROOM);
}

// Share of the target its dots should cover before they stop getting larger.
const COVER = 0.98;

// `count` dots that together cover the solid part of the picture, none past its outline: large ones deep
// inside, ever smaller ones towards the edge. Undefined when nothing in it is solid.
export function pickPoints(
  pixels: FormPixels,
  count: number,
  seed: number,
): FormPoint[] | undefined {
  const solid = solidPart(pixels);
  if (!solid) return undefined;
  const { w, area, inside } = solid;
  const depth = depths(solid);
  // The outline runs half a pixel short of the nearest clear one.
  const roomAt = (p: number) => Math.max(0.5, depth[p]! - 0.5);
  const shuffled = new Int32Array(area);
  for (let p = 0, n = 0; p < inside.length; p++) if (inside[p]) shuffled[n++] = p;
  let state = hash32(seed, 0, SALT.shuffle);
  for (let n = area - 1; n > 0; n--) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const k = Math.floor((state / 4_294_967_296) * (n + 1));
    const held = shuffled[n]!;
    shuffled[n] = shuffled[k]!;
    shuffled[k] = held;
  }
  let deepest = 0;
  for (const p of shuffled) deepest = Math.max(deepest, roomAt(p));

  // The deepest first, in half pixels; past the cap all are alike, so those are in shuffled order.
  const orderFor = (cap: number) => {
    const bins = Math.ceil(cap * 2) + 1;
    const binOf = (p: number) => bins - 1 - Math.floor(Math.min(cap, roomAt(p)) * 2);
    const starts = new Int32Array(bins + 1);
    for (const p of shuffled) starts[binOf(p) + 1]!++;
    for (let b = 0; b < bins; b++) starts[b + 1]! += starts[b]!;
    const order = new Int32Array(area);
    for (const p of shuffled) order[starts[binOf(p)]!++] = p;
    return order;
  };
  const coverWith = (cap: number) => {
    const owners = new Uint16Array(inside.length);
    const picked: { p: number; r: number }[] = [];
    let left = area;
    for (const p of orderFor(cap)) {
      if (picked.length === count) break;
      if (owners[p]) continue;
      const r = Math.min(cap, roomAt(p));
      picked.push({ p, r });
      const reach = Math.floor(r);
      for (let dy = -reach; dy <= reach; dy++) {
        const half = Math.floor(Math.sqrt(r * r - dy * dy));
        for (let q = p + dy * w - half; q <= p + dy * w + half; q++)
          if (inside[q] && !owners[q]) {
            owners[q] = picked.length;
            left--;
          }
      }
    }
    return { picked, owners, share: 1 - left / area };
  };
  // Dots this large just about cover it when scattered evenly; an outline with much edge needs larger ones.
  let cap = Math.max(0.5, Math.min(deepest, Math.sqrt((0.6 * area) / count)));
  let best = coverWith(cap);
  while (best.share < COVER && cap < deepest) {
    cap = Math.min(deepest, cap * 1.15);
    const next = coverWith(cap);
    if (next.share > best.share) best = next;
  }
  const { picked, owners } = best;
  const rest = restSizes(picked, solid, owners, cap);
  // A small target is full before all have landed: the rest land on top of those.
  for (let n = picked.length; n < count; n++) {
    const p = shuffled[Math.floor(unit(seed, n, SALT.spareAt) * area)]!;
    picked.push({
      p,
      r: Math.min(cap, roomAt(p)) * (0.5 + 0.5 * unit(seed, n, SALT.spareSize)),
    });
  }

  const { width, height } = pixels;
  const places = picked.map(({ p, r }, n) => ({
    x: (solid.x + (p % w) + 0.5) / width,
    y: (solid.y + Math.floor(p / w) + 0.5) / height,
    r: r / height,
    // Those that landed on top of others have nothing to add.
    restR: (rest[n] ?? r) / height,
  }));
  return recolour(places, pixels);
}

type FormDot = {
  from: FormPoint;
  to: FormPoint;
  // When it leaves and how long it flies, as shares of the whole flight.
  delay: number;
  span: number;
  // Its loop: how far out, where on it the dot starts and how far round it goes.
  reach: number;
  angle: number;
  turn: number;
  // Its radius midway, of the frame's height.
  midSize: number;
  flight: number;
};
// looseFrom, looseTo: an end that is no picture, where dots fade.
// seeThrough: a real end is, so dots that overlap must be filled as one.
export type FormDots = {
  dots: FormDot[];
  looseFrom: boolean;
  looseTo: boolean;
  seeThrough: boolean;
  // Instead of dots, on a path.
  flights?: PathFlight[];
};

// A solid end's outline is see-through too, but only the smallest dots sit on it, and a stray larger one
// where parts of a letter meet.
const EDGE_DOT = 0.001;
const STRAY_SHARE = 0.01;
const isSeeThrough = (points: readonly FormPoint[]): boolean =>
  points.every((p) => p.colour[3] < 255) ||
  points.filter((p) => p.r > EDGE_DOT && p.colour[3] < 255).length > STRAY_SHARE * points.length;

// Along a path more begin to blur together.
const PATH_COUNT = 2_000;
export const formCount = (layer: FormLayer): number =>
  layer.count ?? (layer.path ? PATH_COUNT : PARTICLE_LIVE_MAX);

// The share of a path form's grains that settle beside the finished layer and thin out.
const SPARE = 0.18;
const spareCount = (layer: FormLayer): number =>
  layer.lingerPermille ? Math.min(formCount(layer) - 1, Math.round(SPARE * formCount(layer))) : 0;

const lerp = (a: number, b: number, s: number) => a + (b - a) * s;
const smooth = (s: number) => s * s * (3 - 2 * s);
const clamp = (s: number) => Math.min(1, Math.max(0, s));

const placeIn = (
  end: Exclude<FormEnd, { kind: "text" | "rect" | "shape" }>,
  u: number,
  v: number,
) =>
  end.kind === "area"
    ? {
        x: (end.box.xPermille + u * end.box.widthPermille) / 1000,
        y: (end.box.yPermille + v * end.box.heightPermille) / 1000,
      }
    : {
        x: lerp(end.from[0], end.to[0], u) / 1000,
        y: lerp(end.from[1], end.to[1], u) / 1000,
      };

// Each dot's two ends and its way between them. Dots are paired left to left, loosely, and leave and land
// in that order, so the swarm streams from one end to the other. points finds so many places on an end, and
// aspect is the frame's width over its height.
export function formDots(
  layer: FormLayer,
  points: (
    end: Extract<FormEnd, { kind: "text" | "rect" | "shape" }>,
    count: number,
  ) => FormPoint[],
  aspect: number,
): FormDots {
  const { seed, from, to } = layer;
  const count = formCount(layer);
  const ranked = (end: FormEnd, salt: number, places = count) => {
    if (!isTarget(end)) return undefined;
    const all = points(end, places);
    const xs = all.map((p) => p.x);
    const wide = Math.max(...xs) - Math.min(...xs);
    return all
      .map((point, i) => ({ point, at: point.x + (unit(seed, i, salt) - 0.5) * 0.3 * wide, i }))
      .sort((a, b) => a.at - b.at || a.i - b.i)
      .map(({ point }) => point);
  };
  const starts = ranked(from, SALT.pairFrom);
  const spare = spareCount(layer);
  const lands = ranked(to, SALT.pairTo, count - spare);
  const loose = (end: FormEnd, other: FormPoint, i: number): FormPoint => {
    if (isTarget(end)) throw new Error("A loose end has no picture");
    return { ...other, ...placeIn(end, unit(seed, i, SALT.looseX), unit(seed, i, SALT.looseY)) };
  };
  const seeThrough = [starts, lands].some((end) => end && isSeeThrough(end));
  const ends = { looseFrom: !starts, looseTo: !lands, seeThrough };
  if (sweeps(layer)) {
    const sides = {
      count,
      spare,
      from: (i: number, land: number) => starts?.[i] ?? loose(from, lands![land]!, i),
      to: (i: number, land: number) => lands?.[land] ?? loose(to, starts![i]!, i),
    };
    return {
      dots: [],
      ...ends,
      flights: pathFlights(layer, sides, aspect, formFlown(layer, 1000)),
    };
  }
  const all = (starts ?? lands)!;
  const middle = all.reduce((sum, p) => sum + p.r, 0) / all.length;
  const dots = Array.from({ length: count }, (_, i): FormDot => {
    const rank = count > 1 ? i / (count - 1) : 0.5;
    const span = 0.5 + 0.2 * unit(seed, i, SALT.span);
    const reach = 0.1 + 0.4 * unit(seed, i, SALT.reach) ** 1.4;
    return {
      from: starts?.[i] ?? loose(from, lands![i]!, i),
      to: lands?.[i] ?? loose(to, starts![i]!, i),
      delay: (1 - span) * (0.65 * rank + 0.35 * unit(seed, i, SALT.delay)),
      span,
      reach,
      angle: (0.75 + 0.9 * rank + 0.3 * (unit(seed, i, SALT.turn) - 0.5)) * Math.PI,
      turn: (1.25 + 0.4 * unit(seed, i, SALT.turn)) * Math.PI,
      // Those that go furthest out are the largest, as if nearer. They are the fastest too, and small ones
      // would blur into rows of beads.
      midSize: (0.5 + 0.7 * unit(seed, i, SALT.size)) * (0.6 * middle + 0.018 * reach),
      flight: hash32(seed, i, SALT.colour),
    };
  });
  return { dots, ...ends };
}

// The share of the flight at each real end in which the dots, all at rest there, swap with the real layer.
export const FORM_SWAP = 0.08;

const flightOf = ({ from, to, lingerPermille }: FormLayer) => ({
  first: isTarget(from) ? FORM_SWAP : 0,
  last: lingerPermille ? 1 - lingerPermille / 1000 : isTarget(to) ? 1 - FORM_SWAP : 1,
});

// How far the swarm has flown, on past 0 and 1 while it swaps with a real end.
export function formFlown(layer: FormLayer, permille: number): number {
  const { first, last } = flightOf(layer);
  return (clamp(permille / 1000) - first) / (last - first);
}

// What a form shows at formPermille: how far the dots are, and how much of a real end is laid over them.
// thinned: the share of lingerPermille gone, all dots but the spare ones having landed.
export function formStage(
  layer: FormLayer,
  permille: number,
): { flown: number; thinned: number; real?: { end: FormEnd; share: number } } {
  const f = clamp(permille / 1000);
  const { from, to, lingerPermille } = layer;
  const { first, last } = flightOf(layer);
  const flown = clamp((f - first) / (last - first));
  if (f < first)
    return { flown, thinned: 0, real: { end: from, share: smooth(1 - f / FORM_SWAP) } };
  if (f <= last) return { flown, thinned: 0 };
  if (!lingerPermille)
    return { flown, thinned: 0, real: { end: to, share: smooth(1 - (1 - f) / FORM_SWAP) } };
  const swapped = clamp((f - last) / Math.min(FORM_SWAP, 1 - last));
  // Sums of thousandths fall a hair short of a whole swap.
  const share = swapped > 1 - 1e-9 ? 1 : smooth(swapped);
  return { flown, thinned: (f - last) / (1 - last), real: { end: to, share } };
}

// Whether dots show at formPermille, rather than one end alone.
export const formFlies = (permille: number): boolean => permille > 0 && permille < 1000;

// Loops are wider than tall, as frames are.
const LOOP = { x: 1.4, y: 0.75 };
const COLOUR_STEPS = 16;
const FADE_STEPS = 32;
// The share of a dot's way over which its edge softens, and hardens again.
const SOFTENS = 0.25;

// Every dot in pixels once the swarm has flown this far, 0 to 1. colours replace the dots' own midway.
// rests: the real end it has not left yet, or has landed on, which it then shows.
export function formAt(
  { dots, looseFrom, looseTo }: FormDots,
  flown: number,
  swirl: number,
  colours: readonly Rgba[] | undefined,
  width: number,
  height: number,
): { x: number; y: number; r: number; colour: Rgba; rests?: "from" | "to" }[] {
  return dots.map((dot) =>
    dotAt(
      dot,
      clamp((flown - dot.delay) / dot.span),
      { looseFrom, looseTo },
      swirl,
      colours,
      width,
      height,
    ),
  );
}

// The dots in flight at some time between two shares of the flight, as the shutter opens and closes. Their
// soft edge narrows to nothing at both ends, where they become the real layer's.
export function formGrains(
  swarm: FormDots,
  open: number,
  close: number,
  swirl: number,
  colours: readonly Rgba[] | undefined,
  softness: number,
  width: number,
  height: number,
): FlownGrain<Rgba>[] {
  const out: FlownGrain<Rgba>[] = [];
  for (const dot of swarm.dots) {
    const [u0, u1] = [(open - dot.delay) / dot.span, (close - dot.delay) / dot.span];
    const [low, high] = [Math.min(u0, u1), Math.max(u0, u1)];
    if (high <= 0 || low >= 1) continue;
    const [from, to] = [clamp(u0), clamp(u1)];
    const at = (u: number) => dotAt(dot, u, swarm, swirl, colours, width, height);
    const [start, middle, end] = [at(from), at((from + to) / 2), at(to)];
    const easing = smooth(clamp(Math.min(from + to, 2 - from - to) / 2 / SOFTENS));
    out.push({
      from: [start.x, start.y],
      to: [end.x, end.y],
      // Counted from the shutter's opening whichever way they fly.
      ...(u1 >= u0 ? partOfShutter(u0, u1, from, to) : partOfShutter(-u0, -u1, -from, -to)),
      r: middle.r,
      colour: middle.colour,
      opacity: 1,
      soft: softness * easing,
    });
  }
  return out;
}

// One dot in pixels, u of its own way along.
function dotAt(
  { from, to, reach, angle, turn, midSize, flight }: FormDot,
  u: number,
  { looseFrom, looseTo }: Pick<FormDots, "looseFrom" | "looseTo">,
  swirl: number,
  colours: readonly Rgba[] | undefined,
  width: number,
  height: number,
): { x: number; y: number; r: number; colour: Rgba; rests?: "from" | "to" } {
  const e = smooth(u);
  // Nothing at either end, and no speed there, so a dot eases out of its place and into the next.
  const away = Math.sin(Math.PI * u) ** 2;
  const out = away * swirl * reach * height;
  const a = angle + turn * u;
  // Most of the way in its new colour, as two far apart are muddy between.
  const step = (s: number) => Math.round(s * COLOUR_STEPS) / COLOUR_STEPS;
  const [blend, own] = [step(clamp(e * 1.5)), step(clamp(away * 1.6))];
  const mid = colours && colours[flight % colours.length]!;
  const fade = (looseFrom ? clamp(u / 0.25) : 1) * (looseTo ? clamp((1 - u) / 0.35) : 1);
  const at = (n: 0 | 1 | 2 | 3) => {
    const between = lerp(from.colour[n], to.colour[n], blend);
    return Math.round(mid ? lerp(between, mid[n], own) : between);
  };
  const rests = u === 0 && !looseFrom ? "from" : u === 1 && !looseTo ? "to" : undefined;
  return {
    ...(rests && { rests }),
    x: lerp(from.x, to.x, e) * width + LOOP.x * out * Math.cos(a),
    y: lerp(from.y, to.y, e) * height + LOOP.y * out * Math.sin(a),
    r:
      (rests ? (rests === "from" ? from : to).restR : lerp(lerp(from.r, to.r, e), midSize, away)) *
      height,
    colour: [at(0), at(1), at(2), at(3) * (Math.round(fade * FADE_STEPS) / FADE_STEPS)],
  };
}
