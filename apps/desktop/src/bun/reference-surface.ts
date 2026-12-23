// Stroke width and background grain, sampled over a reference's frames.
import { round } from "./reference-element-motion";
import type { SurfaceReading } from "./reference-elements";
import type { Region } from "./reference-regions";

// A stroke: 2 x area / perimeter from 1.5 px (under that is an anti-aliased edge) to this share of the short
// side, long against both that width and the frame, so letters don't count.
const STROKE_MIN_PX = 1.5;
const STROKE_MAX = 0.02;
const STROKE_LONG = 12;
const STROKE_REACH = 0.2;
const STROKE_SAMPLES = 15;
// Grain: every this-many frames, background blocks whose mean second difference in luma (0-255) is in
// range. Gradients read about 0 and compression noise under GRAIN_MIN.

export const GRAIN_EVERY = 8;

const GRAIN_BLOCK = 8;
const GRAIN_MIN = 3;
const GRAIN_MAX = 40;
const GRAIN_BLOCKS = 20;
const GRAIN_FRAMES = 4;
const GRAIN_SHARE = 0.7;

export function createSurfaceSampler(options: {
  width: number;
  height: number;
  table: Uint8Array;
}) {
  const { width: w, height: h, table } = options;

  const strokes: { shot: number; px: number }[] = [];
  const grains: { shot: number; grainy: boolean }[] = [];

  function sampleStrokes(shot: number, list: Region[]) {
    const short = Math.min(w, h);
    for (const g of list) {
      const width = (2 * g.area) / g.edge;
      if (width < STROKE_MIN_PX || width > STROKE_MAX * short) continue;
      const length = g.area / width;
      if (length < STROKE_LONG * width || length < STROKE_REACH * short) continue;
      strokes.push({ shot, px: width });
    }
  }

  // Whether most of the frame's all-background blocks carry fine grain; too few blocks say nothing.
  function sampleGrain(shot: number, rgb: Uint8Array, ground: number) {
    const luma = (at: number) => (2 * rgb[at * 3]! + 5 * rgb[at * 3 + 1]! + rgb[at * 3 + 2]!) / 8;
    const isGround = (at: number) =>
      table[
        ((rgb[at * 3]! >> 3) << 10) | ((rgb[at * 3 + 1]! >> 3) << 5) | (rgb[at * 3 + 2]! >> 3)
      ] === ground;
    let blocks = 0;
    let grainy = 0;
    for (let by = 0; by + GRAIN_BLOCK <= h; by += GRAIN_BLOCK)
      block: for (let bx = 0; bx + GRAIN_BLOCK <= w; bx += GRAIN_BLOCK) {
        let sum = 0;
        for (let y = by; y < by + GRAIN_BLOCK; y++)
          for (let x = bx; x < bx + GRAIN_BLOCK; x++) {
            const at = y * w + x;
            if (!isGround(at)) continue block;
            if (x === bx || x === bx + GRAIN_BLOCK - 1) continue;
            sum += Math.abs(2 * luma(at) - luma(at - 1) - luma(at + 1));
          }
        const mean = sum / (GRAIN_BLOCK * (GRAIN_BLOCK - 2));
        blocks++;
        if (mean >= GRAIN_MIN && mean <= GRAIN_MAX) grainy++;
      }
    if (blocks >= GRAIN_BLOCKS) grains.push({ shot, grainy: grainy >= GRAIN_SHARE * blocks });
  }

  // Readings over the shots `keep` accepts (flat graphics; footage edges and texture would mislead).
  function surface(keep: (shot: number) => boolean = () => true): SurfaceReading {
    const widths = strokes.filter((s) => keep(s.shot)).map((s) => s.px);
    widths.sort((a, b) => a - b);
    const seenGrain = grains.filter((g) => keep(g.shot));
    const grainy = seenGrain.filter((g) => g.grainy).length;
    return {
      ...(widths.length >= STROKE_SAMPLES && {
        strokeWidthPermille: round((widths[widths.length >> 1]! * 1000) / h, 1),
      }),
      ...(seenGrain.length >= GRAIN_FRAMES &&
        grainy >= GRAIN_SHARE * seenGrain.length && { grain: true as const }),
    };
  }

  return { sampleStrokes, sampleGrain, surface };
}
