// The maths of a layer's glow, shared by the canvas and the graphics card (docs/research/gpu.md): which
// layers give off light and what covers it, the blur sizes it is built from, and how it ends up as 8 bits.
import type { GraphicsItem, GraphicsLayer } from "./timeline";
import type { OverlayItem } from "./draw-types";

type Drawn = Extract<OverlayItem, { kind: "graphics" }>;
type GlowLayer = GraphicsLayer & { glow: NonNullable<GraphicsLayer["glow"]> };

export const layerGlows = (layer: GraphicsLayer): layer is GlowLayer => layer.glow !== undefined;
export const hasGlow = (item: { kind: string }): boolean =>
  item.kind === "graphics" && (item as GraphicsItem).layers.some(layerGlows);

// strength and hot are shares: 1 is the natural strength, and all the way to white.
type Light = { strength: number; reachPermille: number; hot: number };
// Light from `source`, which falls on all below it and is hidden by the source itself and by `over`,
// what is drawn after it up to the next step.
export type GlowStep = { light: Light; source: Drawn[]; over: OverlayItem[] };

const partOf = (item: Drawn, from: number, to: number): Drawn => ({
  ...item,
  id: `${item.id}/${from}`,
  part: [from, to],
});

// The layer alone. Its shadow is left out, or that would shine too.
function sourceOf(item: Drawn, index: number): Drawn {
  const layers = item.layers.map((layer, n) => {
    if (n !== index || !("shadow" in layer)) return layer;
    const { shadow: _shadow, ...rest } = layer;
    return rest as GraphicsLayer;
  });
  return partOf({ ...item, layers }, index, index + 1);
}

const repeated = (item: Drawn) => (item.copy ? item.id.split("#")[0] : undefined);
// Copies of one item, one on the other, shine as one: a light each costs far more and looks the same.
function joins(last: GlowStep | undefined, item: Drawn, light: Light): last is GlowStep {
  const before = last?.source[0];
  return (
    before !== undefined &&
    last!.over.length === 0 &&
    repeated(item) !== undefined &&
    repeated(before) === repeated(item) &&
    last!.light.strength === light.strength &&
    last!.light.reachPermille === light.reachPermille &&
    last!.light.hot === light.hot
  );
}

// The shown items, bottom first, as the lights they give off. What lies below the first one doesn't matter.
export function glowSteps(shown: readonly OverlayItem[]): GlowStep[] {
  const steps: GlowStep[] = [];
  for (const item of shown) {
    const power = item.kind === "graphics" ? (item.transform.glowPermille ?? 1000) / 1000 : 0;
    if (item.kind !== "graphics" || power <= 0 || !hasGlow(item)) {
      steps.at(-1)?.over.push(item);
      continue;
    }
    let done = 0;
    const cover = (to: number) => {
      if (to > done) steps.at(-1)?.over.push(partOf(item, done, to));
      done = to;
    };
    item.layers.forEach((layer, n) => {
      if (!layerGlows(layer) || layer.glow.strengthPermille === 0) return;
      cover(n);
      const { strengthPermille, reachPermille, hotPermille = 0 } = layer.glow;
      const strength = (strengthPermille / 1000) * power;
      const light = { strength, reachPermille, hot: hotPermille / 1000 };
      const source = sourceOf(item, n);
      const last = steps.at(-1);
      if (joins(last, item, light)) last.source.push(source);
      else steps.push({ light, source: [source], over: [] });
      done = n + 1;
    });
    cover(item.layers.length);
  }
  return steps;
}

const WORK_LINES = 540;
// Light is drawn and blurred this many times smaller, so a draft and its export work on one grid.
export function glowShrink(height: number): number {
  let shrink = 1;
  while (height / (2 * shrink) >= WORK_LINES) shrink *= 2;
  return shrink;
}

// A size's share of the light is this much less than that of the size half as wide.
const FADE = 0.8;
// Makes 1000 look natural: a thin line's light is spread thin.
const GAIN = 2.2;

// The blur sizes for a reach in working pixels. Size n is made on a picture 2 ** n times smaller by the same
// few weights (a pixel's, then those to one side), so each is twice as wide as the one before; the
// widest has faded to nothing at the reach. Shares go from the narrowest to the widest.
export type GlowSizes = { weights: number[]; shares: number[] };
export function glowSizes(reach: number): GlowSizes {
  const count = 1 + Math.max(0, Math.floor(Math.log2(reach / 4)));
  // Shrinking and enlarging spread it by about a pixel more.
  const radius = Math.max(1.5, reach / 2 ** (count - 1) - 1);
  // Three plain averages in a row: it ends at exactly nothing, with no edge.
  const spread = (n: number) => {
    const u = (1.5 * n) / radius;
    return u < 0.5 ? 0.75 - u * u : u < 1.5 ? (1.5 - u) ** 2 / 2 : 0;
  };
  const side = Array.from({ length: Math.ceil(radius) }, (_, n) => spread(n));
  const total = side.reduce((sum, w, n) => sum + (n ? 2 * w : w), 0);
  const shares = Array.from({ length: count }, (_, n) => FADE ** n);
  const whole = shares.reduce((sum, w) => sum + w, 0);
  return { weights: side.map((w) => w / total), shares: shares.map((w) => (GAIN * w) / whole) };
}

// The picture light is made on: the frame at its working size with a margin on every side, as light from
// outside the frame shines in. Sides divide by the smallest size's shrink.
export type GlowRoom = { width: number; height: number; margin: number; w: number; h: number };
export function glowRoom(items: readonly OverlayItem[], width: number, height: number): GlowRoom {
  const shrink = glowShrink(height);
  const size = { width: width / shrink, height: height / shrink };
  const reaches = items.flatMap((i) =>
    i.kind === "graphics" ? i.layers.map((l) => l.glow?.reachPermille ?? 0) : [],
  );
  const reach = (Math.max(0, ...reaches) * size.height) / 1000;
  const grid = 2 ** (glowSizes(reach).shares.length - 1);
  const up = (n: number) => grid * Math.ceil(n / grid);
  const margin = up(reach + 1);
  return { ...size, margin, w: up(size.width + 2 * margin), h: up(size.height + 2 * margin) };
}

// White light that takes a spot `hot` of the way to white where it is brightest, from its narrowest blur:
// most in the middle, least at the edge. As softLimit will leave it.
export const hotAt = (brightness: number, hot: number): number => {
  const share = hot * (1 - Math.exp(-3 * brightness * brightness));
  return -Math.log(1 - 0.98 * toLinear(share));
};

export const toLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
export const fromLinear = (c: number): number =>
  c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;

// What all three colours are multiplied by, given the strongest of them: they near full together, so
// strong light keeps its colour.
export const softLimit = (most: number): number => (most > 0 ? (1 - Math.exp(-most)) / most : 1);

export const NOISE_SIDE = 256;
// 0 to 1, fixed by the place and colour. Added before rounding down it hides the steps between levels, and
// leaves black alone. The card works out the same.
export function glowNoise(x: number, y: number, colour: number): number {
  let n =
    Math.imul(x % NOISE_SIDE, 0x9e3779b1) ^
    Math.imul(y % NOISE_SIDE, 0x85ebca77) ^
    Math.imul(colour + 1, 0xc2b2ae3d);
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d);
  n = Math.imul(n ^ (n >>> 12), 0x297a2d39);
  return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
}
// Levels added where there is light, as steps in a wide dim glow show again once a video's own rounding
// has averaged the fine noise away: grey for its brightness, and two pixels wide for its colour, which
// video keeps at half size.
export const GRAIN = 2;
export function glowGrain(x: number, y: number, colour: number): number {
  const bell = (u: number, v: number, n: number) => glowNoise(u, v, n) + glowNoise(u, v, n + 1) - 1;
  const [u, v] = [x % NOISE_SIDE, y % NOISE_SIDE];
  return GRAIN * (bell(u, v, 3) + bell(u >> 1, v >> 1, 5 + 2 * colour));
}
