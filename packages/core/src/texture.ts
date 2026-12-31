// Fill texture tiles as plain RGBA bytes, so the host turns them into canvas patterns. Every tile
// repeats seamlessly and comes from the texture settings and frame height alone. Gradients and
// cover images are the exceptions: they span their layer once.
import { captionColour } from "./caption-style";
import type { Canvas2D } from "./draw-types";
import { solidLayers } from "./form-ends";
import { hash32 } from "./particles";
import type { ReadonlyStylePreset } from "./style-preset";
import type { GraphicsLayer } from "./timeline";
import type { FillTexture } from "./timeline-items";

type Palette = ReadonlyStylePreset["colour"]["palette"];
export type Gradient = Extract<FillTexture, { kind: "linearGradient" | "radialGradient" }>;
type Bounds = { x: number; y: number; width: number; height: number };
export type GeneratedTexture = Exclude<FillTexture, Gradient | { kind: "image" }>;
// The pattern is drawn scaled by scaleX/scaleY, which brings a capped tile back to the asked size.
export type TextureTile = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  scaleX: number;
  scaleY: number;
};
export type Rgba = [number, number, number, number];

export const isGradient = (texture: FillTexture): texture is Gradient =>
  texture.kind === "linearGradient" || texture.kind === "radialGradient";
// One that flowPermille moves, in the fill, along the outline or in the halo; a still gradient does not count.
export const hasGradient = (whole: GraphicsLayer): boolean =>
  solidLayers(whole).some(({ layer }) => flows(layer));
const flows = (layer: GraphicsLayer): boolean =>
  (layer.kind === "shape" && layer.strokeColors !== undefined) ||
  ("shadow" in layer && layer.shadow?.colors !== undefined) ||
  ("texture" in layer &&
    layer.texture !== undefined &&
    isGradient(layer.texture) &&
    !layer.texture.still);

const TEXTURE_TILE_MAX = 1024;
// Image tiles may be larger: a full-frame 16:9 picture at 4K fits.
const IMAGE_TILE_MAX = 4096;
const NOISE_TILE_MIN = 256;
// Grain cells per tile side, so the repeat is far rarer than the grain.
const NOISE_CELLS = 128;
const OCTAVES = [
  { cells: 4, weight: 0.45 },
  { cells: 2, weight: 0.27 },
  { cells: 1, weight: 0.18 },
];
// Per-pixel grain on top, so value noise's square cells don't show.
const GRAIN_WEIGHT = 0.1;

// A texture length (permille of frame height) in whole pixels, at least 1.
const texturePixels = (permille: number, frameHeight: number) =>
  Math.max(1, Math.round((permille * frameHeight) / 1000));

// The tile an image texture is drawn into: scalePermille of the frame high, aspect kept. Past the
// cap both sides shrink together and the pattern is scaled back up, so it never squashes or tiles.
export function imageTileSize(
  scalePermille: number,
  imageWidth: number,
  imageHeight: number,
  frameHeight: number,
) {
  const logicalHeight = Math.max(1, Math.round((scalePermille * frameHeight) / 1000));
  const logicalWidth = Math.max(1, Math.round((imageWidth * logicalHeight) / imageHeight));
  const fit = Math.min(1, IMAGE_TILE_MAX / Math.max(logicalWidth, logicalHeight));
  const width = Math.max(1, Math.round(logicalWidth * fit));
  const height = Math.max(1, Math.round(logicalHeight * fit));
  return { width, height, scaleX: logicalWidth / width, scaleY: logicalHeight / height };
}

// A cover image's tile at one level: the picture, capped, then halved level times.
export function coverTileSize(imageWidth: number, imageHeight: number, level: number) {
  const cap = Math.min(1, IMAGE_TILE_MAX / Math.max(imageWidth, imageHeight));
  const side = (n: number) => Math.max(1, Math.round((n * cap) / 2 ** level));
  return { width: side(imageWidth), height: side(imageHeight) };
}

// Where a cover fill puts its picture: centred on the bounds and turned by the angle, at one scale
// that covers them. Each level's tile is half the last; the smallest one at least as large as it
// shows on screen is picked, so a big photo in a small circle doesn't shimmer. The pattern still
// repeats, so half a tile pixel per side hangs over, or the far edge would blend in as a thin line.
export function coverPlacement(
  bounds: Bounds,
  imageWidth: number,
  imageHeight: number,
  angleDeg = 0,
  onScreenScale = 1,
) {
  const rad = (angleDeg / 180) * Math.PI;
  const [cos, sin] = [Math.abs(Math.cos(rad)), Math.abs(Math.sin(rad))];
  const needWidth = Math.max(1, bounds.width * cos + bounds.height * sin);
  const needHeight = Math.max(1, bounds.width * sin + bounds.height * cos);
  const full = coverTileSize(imageWidth, imageHeight, 0);
  const plain = Math.max(needWidth / imageWidth, needHeight / imageHeight);
  // The tolerance keeps an exact 2:1 from flickering between two levels.
  const halvings = Math.floor(Math.log2(full.width / (imageWidth * plain * onScreenScale)) + 0.001);
  const smallest = Math.floor(Math.log2(Math.min(full.width, full.height)));
  const level = Math.max(0, Math.min(smallest, halvings));
  const tile = coverTileSize(imageWidth, imageHeight, level);
  const overhang = (n: number) => (n > 1 ? n / (n - 1) : 1);
  const scale = Math.max(
    (needWidth / imageWidth) * overhang(tile.width),
    (needHeight / imageHeight) * overhang(tile.height),
  );
  return {
    centreX: bounds.x + bounds.width / 2,
    centreY: bounds.y + bounds.height / 2,
    width: imageWidth * scale,
    height: imageHeight * scale,
    level,
  };
}

export function parseColour(ref: string, palette: Palette): Rgba {
  const hex = captionColour(ref, palette).slice(1);
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), hex.length >= 8 ? n(6) : 255];
}

// Blends a and b with alpha weighting (premultiplied), writing straight RGBA at i.
function put(out: Uint8ClampedArray, i: number, a: Rgba, b: Rgba, t: number) {
  const aw = a[3] * (1 - t);
  const bw = b[3] * t;
  const alpha = aw + bw;
  for (let c = 0; c < 3; c++) out[i + c] = alpha > 0 ? (a[c]! * aw + b[c]! * bw) / alpha : 0;
  out[i + 3] = alpha;
}

export function ramp(out: Uint8ClampedArray, i: number, colours: readonly Rgba[], v: number) {
  const p = Math.min(1, Math.max(0, v)) * (colours.length - 1);
  const k = Math.min(colours.length - 2, Math.floor(p));
  put(out, i, colours[k]!, colours[k + 1]!, p - k);
}

const smooth = (t: number) => t * t * (3 - 2 * t);

function noiseTile(t: Extract<FillTexture, { kind: "noise" }>, h: number, colours: Rgba[]) {
  const cell = (t.scalePermille * h) / 1000;
  const logical = Math.max(NOISE_TILE_MIN, Math.round(cell * NOISE_CELLS));
  const size = Math.min(TEXTURE_TILE_MAX, logical);
  const scale = logical / size;
  const data = new Uint8ClampedArray(size * size * 4);
  // Whole lattice points per side keep each octave periodic in the tile.
  const octaves = OCTAVES.map((o, salt) => {
    const n = Math.max(1, Math.round(logical / (cell * o.cells)));
    const values = new Float32Array(n * n);
    for (let k = 0; k < n * n; k++) values[k] = hash32(t.seed, k, salt + 1) / 4_294_967_296;
    return { n, values, weight: o.weight };
  });
  // Sum every octave into one field, row by row, with per-column lookups computed once.
  const field = new Float32Array(size * size);
  for (const { n, values, weight } of octaves) {
    const col0 = new Int32Array(size);
    const col1 = new Int32Array(size);
    const sxs = new Float32Array(size);
    for (let x = 0; x < size; x++) {
      const fx = ((x + 0.5) * n) / size;
      const x0 = Math.floor(fx);
      col0[x] = x0 % n;
      col1[x] = (x0 + 1) % n;
      sxs[x] = smooth(fx - x0);
    }
    for (let y = 0; y < size; y++) {
      const fy = ((y + 0.5) * n) / size;
      const y0 = Math.floor(fy);
      const sy = smooth(fy - y0);
      const c = (y0 % n) * n;
      const d = ((y0 + 1) % n) * n;
      const row = y * size;
      for (let x = 0; x < size; x++) {
        const a = col0[x]!;
        const b = col1[x]!;
        const sx = sxs[x]!;
        const top = values[c + a]! + (values[c + b]! - values[c + a]!) * sx;
        const bottom = values[d + a]! + (values[d + b]! - values[d + a]!) * sx;
        field[row + x]! += (top + (bottom - top) * sy) * weight;
      }
    }
  }
  // A scaled-up tile has scale-sized grain, so it fades (same mean) before it looks blocky.
  const grain = GRAIN_WEIGHT / scale;
  const lift = (GRAIN_WEIGHT - grain) / 2;
  for (let i = 0; i < field.length; i++)
    field[i]! += (hash32(t.seed, i, OCTAVES.length + 1) / 4_294_967_296) * grain + lift;
  // Summed octaves bunch near the middle; stretch so the ramp's ends show. 256 levels via a lookup.
  const lut = new Uint8ClampedArray(256 * 4);
  for (let k = 0; k < 256; k++) ramp(lut, k * 4, colours, (k / 255 - 0.5) * 2.2 + 0.5);
  for (let i = 0; i < field.length; i++) {
    const k = Math.min(255, Math.max(0, Math.round(field[i]! * 255))) * 4;
    data[i * 4] = lut[k]!;
    data[i * 4 + 1] = lut[k + 1]!;
    data[i * 4 + 2] = lut[k + 2]!;
    data[i * 4 + 3] = lut[k + 3]!;
  }
  return { width: size, height: size, data, scaleX: scale, scaleY: scale };
}

function halftoneTile(t: Extract<FillTexture, { kind: "halftone" }>, h: number, colours: Rgba[]) {
  const logical = Math.max(2, texturePixels(t.scalePermille, h));
  const size = Math.min(TEXTURE_TILE_MAX, logical);
  const scale = logical / size;
  const radius = (size * (t.dotPermille ?? 700)) / 2000;
  const ink = colours[0]!;
  const paper = colours[1] ?? [ink[0], ink[1], ink[2], 0];
  const data = new Uint8ClampedArray(size * size * 4);
  const mid = size / 2;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x + 0.5 - mid, y + 0.5 - mid);
      const cover = Math.min(1, Math.max(0, radius - dist + 0.5));
      put(data, (y * size + x) * 4, paper, ink, cover);
    }
  return { width: size, height: size, data, scaleX: scale, scaleY: scale };
}

// One period, one pixel tall: bands across x, each pixel blended by how much of it a band covers.
function stripesTile(t: Extract<FillTexture, { kind: "stripes" }>, h: number, colours: Rgba[]) {
  const logical = Math.max(colours.length, texturePixels(t.scalePermille, h));
  const size = Math.min(TEXTURE_TILE_MAX, logical);
  const band = size / colours.length;
  const data = new Uint8ClampedArray(size * 4);
  for (let x = 0; x < size; x++) {
    const k = Math.floor(x / band);
    const edge = (k + 1) * band;
    const next = colours[(k + 1) % colours.length]!;
    put(data, x * 4, colours[k]!, next, Math.min(1, Math.max(0, x + 1 - edge)));
  }
  return { width: size, height: 1, data, scaleX: logical / size, scaleY: 1 };
}

export function textureTile(
  texture: GeneratedTexture,
  frameHeight: number,
  palette: Palette,
): TextureTile {
  const colours = texture.colors.map((c) => parseColour(c, palette));
  if (texture.kind === "noise") return noiseTile(texture, frameHeight, colours);
  if (texture.kind === "halftone") return halftoneTile(texture, frameHeight, colours);
  return stripesTile(texture, frameHeight, colours);
}

// The gradient's line through the centre of bounds, just long enough that its end colours land on
// the corners.
export function gradientLine(bounds: Bounds, angleDeg = 0) {
  const a = (angleDeg / 180) * Math.PI;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  const half = (Math.abs(bounds.width * c) + Math.abs(bounds.height * s)) / 2;
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  return { x0: cx - c * half, y0: cy - s * half, x1: cx + c * half, y1: cy + s * half };
}

const hex8 = (c: ArrayLike<number>) =>
  `#${Array.from(c, (v) => v.toString(16).padStart(2, "0")).join("")}`;
const MIXED_STEPS = 16;
type Stop = { offset: number; colour: string };

// Canvas blends colour and alpha separately, which turns a fade to #00000000 grey. So a clear end
// takes its neighbour's colour, and a segment changing both gets alpha-weighted stops in between.
export function gradientStops(colors: readonly string[], palette: Palette): Stop[] {
  const rgba = colors.map((c) => parseColour(c, palette));
  const segments = rgba.length - 1;
  const stops: Stop[] = [];
  const add = (offset: number, c: ArrayLike<number>) => {
    const colour = hex8(c);
    const last = stops.at(-1);
    if (last?.offset !== offset || last.colour !== colour) stops.push({ offset, colour });
  };
  const mixed = new Uint8ClampedArray(4);
  for (let k = 0; k < segments; k++) {
    let a = rgba[k]!;
    let b = rgba[k + 1]!;
    if (a[3] === 0) a = [b[0], b[1], b[2], 0];
    else if (b[3] === 0) b = [a[0], a[1], a[2], 0];
    add(k / segments, a);
    if (a[3] !== b[3] && (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]))
      for (let i = 1; i < MIXED_STEPS; i++) {
        put(mixed, 0, a, b, i / MIXED_STEPS);
        add((k + i / MIXED_STEPS) / segments, mixed);
      }
    add((k + 1) / segments, b);
  }
  return stops;
}

// The colours as a loop that ends on its first.
export function closedColours(colors: readonly string[], palette: Palette): readonly string[] {
  const [first, last] = [colors[0]!, colors.at(-1)!].map((c) => hex8(parseColour(c, palette)));
  return first === last ? colors : [...colors, colors[0]!];
}

// Loops of the colours, flow (0 up to 1000) of the way through one. Offsets are along the still
// gradient, from 0 to 1. At flow 0 the listed colours sit where they do when still, and the blend back
// to the first lies past its end. A loop to spare each side covers text running past its box.
export function flowStops(colors: readonly string[], palette: Palette, flow: number): Stop[] {
  const loop = closedColours(colors, palette);
  const length = (loop.length - 1) / (colors.length - 1);
  const stops = gradientStops(loop, palette);
  return [-2, -1, 0, 1].flatMap((turn) =>
    stops.map(({ offset, colour }) => ({
      offset: (turn + offset + flow / 1000) * length,
      colour,
    })),
  );
}

// The part from 0 to 1, with the colours the cuts land on: a radius can't be negative.
export function clipStops(stops: readonly Stop[], palette: Palette): Stop[] {
  const mix = (a: Stop, b: Stop, at: number): Stop => {
    const [from, to] = [parseColour(a.colour, palette), parseColour(b.colour, palette)];
    const share = (at - a.offset) / (b.offset - a.offset);
    return { offset: at, colour: hex8(from.map((v, i) => Math.round(v + (to[i]! - v) * share))) };
  };
  return stops.flatMap((stop, i) => {
    const next = stops[i + 1];
    const cuts = next ? [0, 1].filter((at) => stop.offset < at && at < next.offset) : [];
    const kept = stop.offset >= 0 && stop.offset <= 1 ? [stop] : [];
    return [...kept, ...cuts.map((at) => mix(stop, next!, at))];
  });
}

// Skia sharpens glyph edges by the plain average of a gradient's colours, so letters would change
// weight as stops come and go. Each colour's opposite, from far on where nothing is drawn, keeps that
// average grey. They are spread out because Skia drops all but two stops at one offset, and every
// fourth brings a white, as Skia rounds brightness to steps and plain mid grey sits on an edge.
function steadyStops(stops: readonly Stop[], far: number, palette: Palette): Stop[] {
  const last = stops.at(-1)!;
  const balance = [...stops, last, last].flatMap(({ colour }, i) => {
    const [r, g, b, a] = parseColour(colour, palette);
    const opposite = hex8([255 - r, 255 - g, 255 - b, a]);
    return i % 4 === 0 ? [opposite, "#ffffffff"] : [opposite];
  });
  const hidden = balance.map((colour, i) => ({
    offset: far * (1 + (i + 1) / (balance.length + 1)),
    colour,
  }));
  return [...stops, { ...last, offset: far }, ...hidden, { ...last, offset: 2 * far }];
}

// flowPermille is ignored by a still gradient.
export function gradientFill(
  ctx: Canvas2D,
  texture: Gradient,
  bounds: Bounds,
  palette: Palette,
  flowPermille?: number,
): unknown {
  const flow = texture.still ? undefined : flowPermille;
  const round = texture.kind === "radialGradient";
  const radius = Math.min(bounds.width, bounds.height) / 2;
  let stops: Stop[];
  if (flow === undefined) stops = gradientStops(texture.colors, palette);
  else {
    const loops = flowStops(texture.colors, palette, ((flow % 1000) + 1000) % 1000);
    const far = round ? (10 * (bounds.width + bounds.height)) / radius : 20;
    stops = steadyStops(round ? clipStops(loops, palette) : loops, far, palette);
  }
  // The line or circle grows to hold every stop, so the listed colours are never rounded again.
  const [from, to] = [stops[0]!.offset, stops.at(-1)!.offset];
  let gradient: ReturnType<Canvas2D["createLinearGradient"]>;
  if (round) {
    const [cx, cy] = [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2];
    gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * to);
  } else {
    const { x0, y0, x1, y1 } = gradientLine(bounds, texture.angleDeg);
    const [dx, dy] = [x1 - x0, y1 - y0];
    gradient =
      flow === undefined
        ? ctx.createLinearGradient(x0, y0, x1, y1)
        : ctx.createLinearGradient(x0 + dx * from, y0 + dy * from, x0 + dx * to, y0 + dy * to);
  }
  for (const { offset, colour } of stops)
    gradient.addColorStop((offset - from) / (to - from), colour);
  return gradient;
}

export const opaqueGradient = (texture: Gradient, palette: Palette) =>
  texture.colors.every((c) => parseColour(c, palette)[3] === 255);

// The flat colour a textured fill falls back to when no painter is injected. A gradient's first
// colour may be invisible, so it gives its most opaque one.
export function textureFallback(
  texture: FillTexture,
  colour: string | undefined,
  palette: Palette,
): string {
  if (colour) return colour;
  if (texture.kind === "image") return "#808080";
  if (!isGradient(texture)) return texture.colors[0]!;
  const alpha = (c: string) => parseColour(c, palette)[3];
  return texture.colors.reduce((best, c) => (alpha(c) > alpha(best) ? c : best));
}
