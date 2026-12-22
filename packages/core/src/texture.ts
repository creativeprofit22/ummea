// Fill texture tiles as plain RGBA bytes, so the host turns them into canvas patterns. Every tile
// repeats seamlessly and comes from the texture settings and frame height alone.
import { captionColour } from "./caption-style";
import { hash32 } from "./particles";
import type { ReadonlyStylePreset } from "./style-preset";
import type { FillTexture } from "./timeline-items";

type Palette = ReadonlyStylePreset["colour"]["palette"];
export type GeneratedTexture = Exclude<FillTexture, { kind: "image" }>;
// The pattern is drawn scaled by scaleX/scaleY, which brings a capped tile back to the asked size.
export type TextureTile = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  scaleX: number;
  scaleY: number;
};
type Rgba = [number, number, number, number];

export const TEXTURE_TILE_MAX = 1024;
// Image tiles may be larger: a full-frame 16:9 picture at 4K fits.
export const IMAGE_TILE_MAX = 4096;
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

function parseColour(ref: string, palette: Palette): Rgba {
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

function ramp(out: Uint8ClampedArray, i: number, colours: readonly Rgba[], v: number) {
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

// The flat colour a textured fill falls back to when no painter is injected.
export const textureFallback = (texture: FillTexture, colour: string | undefined) =>
  colour ?? (texture.kind === "image" ? "#808080" : texture.colors[0]!);
