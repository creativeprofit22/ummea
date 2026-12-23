// Film grain: one seeded noise plate drawn here, shifted by FFmpeg to a new offset every frame.
// Only integer hashing and + - * / sqrt, so the bytes match on every machine.
import { hash32, unit } from "./particles";
import type { GrainStyle } from "./style-preset";

export type GrainPlate = { bytes: Uint8Array; width: number; height: number };

// Luma levels of standard deviation at amount 1.
const MAX_SIGMA = 40;
// Coprime moduli and steps: an offset pair repeats only every MOD_X * MOD_Y frames.
const MOD_X = 251;
const MOD_Y = 241;
const STEP_X = 97;
const STEP_Y = 151;
// Spare pixels round the frame for the offsets to move in.
const MARGIN = 256;

const even = (n: number) => Math.ceil(n / 2) * 2;

// Sum of four bytes: roughly bell-shaped, scaled to standard deviation 1.
const BELL_SCALE = 1 / Math.sqrt((4 * (256 * 256 - 1)) / 12);
function bell(seed: number, x: number, y: number): number {
  const h = hash32(seed, x, y);
  return ((h & 255) + ((h >>> 8) & 255) + ((h >>> 16) & 255) + (h >>> 24) - 510) * BELL_SCALE;
}

// The lattice cell and weight of each pixel along one axis.
function axis(length: number, cell: number) {
  return Array.from({ length }, (_, p) => {
    const at = p / cell;
    const i = Math.floor(at);
    return { i, f: at - i };
  });
}

export const grainPlateSize = (frameWidth: number, frameHeight: number) => ({
  width: even(frameWidth + MARGIN),
  height: even(frameHeight + MARGIN),
});

// A yuv420p frame: bell noise around 128 in luma, flat 128 chroma.
export function grainPlate(
  frameWidth: number,
  frameHeight: number,
  grain: Readonly<GrainStyle>,
): GrainPlate {
  const { width, height } = grainPlateSize(frameWidth, frameHeight);
  const short = Math.min(frameWidth, frameHeight);
  const cell = Math.max(1, (grain.sizePermille * short) / 1_000);
  const sigma = grain.amount * MAX_SIGMA;
  const luma = width * height;
  const bytes = new Uint8Array(luma + luma / 2).fill(128);
  const cols = axis(width, cell);
  const rows = axis(height, cell);
  const across = cols.at(-1)!.i + 2;
  const down = rows.at(-1)!.i + 2;
  const lattice = new Float64Array(across * down);
  for (let y = 0; y < down; y++)
    for (let x = 0; x < across; x++) lattice[y * across + x] = bell(grain.seed, x, y);
  for (let y = 0; y < height; y++) {
    const { i: j, f: v } = rows[y]!;
    for (let x = 0; x < width; x++) {
      const { i, f: u } = cols[x]!;
      const at = j * across + i;
      const mixed =
        (1 - v) * ((1 - u) * lattice[at]! + u * lattice[at + 1]!) +
        v * ((1 - u) * lattice[at + across]! + u * lattice[at + across + 1]!);
      // Interpolating averages the noise away; dividing by the weights' length keeps the spread even.
      const norm = Math.sqrt(((1 - u) * (1 - u) + u * u) * ((1 - v) * (1 - v) + v * v));
      const level = Math.round(128 + (sigma * mixed) / norm);
      bytes[y * width + x] = level < 0 ? 0 : level > 255 ? 255 : level;
    }
  }
  return { bytes, width, height };
}

const shift = (seed: number) => ({
  x: Math.floor(unit(seed, 0, -1) * MOD_X),
  y: Math.floor(unit(seed, 0, -2) * MOD_Y),
});

// Where the frame is cut from the plate at sequence frame n.
export function grainOffset(seed: number, frame: number): { x: number; y: number } {
  const from = shift(seed);
  return { x: (frame * STEP_X + from.x) % MOD_X, y: (frame * STEP_Y + from.y) % MOD_Y };
}

// The same offsets as a crop filter, where n is the frame number.
export function grainCrop(width: number, height: number, seed: number): string {
  const from = shift(seed);
  return `crop=${width}:${height}:x='mod(n*${STEP_X}+${from.x},${MOD_X})':y='mod(n*${STEP_Y}+${from.y},${MOD_Y})':exact=1`;
}
