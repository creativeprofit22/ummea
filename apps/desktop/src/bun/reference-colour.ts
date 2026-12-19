// Reference colour maths: sRGB to Lab, pixel sampling, Wu + k-means swatches, extra accents and grade hints.

const MAX_PIXELS = 60_000;
const SWATCHES = 6;
const KMEANS_MAX_ROUNDS = 30;
// Extra accents (LOOK-12): small vivid colours the six share-sorted swatches absorb. Lab chroma that
// reads as vivid, ΔE76 from every kept colour, gather radius, mean-shift rounds and minimum share.
export const VIVID_CHROMA = 45;
const ACCENT_MIN_DE = 25;
const ACCENT_RADIUS = 15;
const ACCENT_ROUNDS = 3;
const ACCENT_MIN_SHARE = 0.01;
const MAX_ACCENTS = 2;
// Accent shares this close are a tie; the colour furthest from every main swatch goes first.
const ACCENT_TIE = 0.002;
// Seeds tried per accent: the fullest 5-bit RGB cells, so the cost stays bounded on busy footage.
const ACCENT_SEEDS = 64;
// Wu histogram: 5 bits per channel, plus a zero row so prefix sums need no bounds checks.
const WU_SIDE = 33;

export type Lab = [number, number, number];
export type Swatch = { hex: string; share: number; lab: Lab };
export type GradeHints = {
  meanL: number;
  spreadL: number;
  meanChroma: number;
  tintA: number;
  warmthB: number;
};

export const round = (n: number, places: number) => {
  const f = 10 ** places;
  return Math.round(n * f) / f + 0;
};

const LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const labF = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 16 / 116);

// sRGB (8-bit) to CIE Lab, D65 white.
export function rgbToLab(r: number, g: number, b: number): Lab {
  const R = LINEAR[r]!;
  const G = LINEAR[g]!;
  const B = LINEAR[b]!;
  const x = labF((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const y = labF(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const z = labF((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export const lightness = (r: number, g: number, b: number) =>
  116 * labF(0.2126729 * LINEAR[r]! + 0.7151522 * LINEAR[g]! + 0.072175 * LINEAR[b]!) - 16;

// Sampled pixels: Lab triples plus their sRGB bytes, in a fixed stride order.
export type Pixels = { lab: Float64Array; rgb: Uint8Array; count: number };

export function samplePixels(rgb: Uint8Array, max = MAX_PIXELS): Pixels {
  const total = Math.floor(rgb.length / 3);
  const step = Math.max(1, Math.ceil(total / max));
  const count = Math.ceil(total / step);
  const lab = new Float64Array(count * 3);
  const out = new Uint8Array(count * 3);
  for (let i = 0, p = 0; p < total; i++, p += step) {
    const [L, a, b] = rgbToLab(rgb[p * 3]!, rgb[p * 3 + 1]!, rgb[p * 3 + 2]!);
    lab.set([L, a, b], i * 3);
    out.set(rgb.subarray(p * 3, p * 3 + 3), i * 3);
  }
  return { lab, rgb: out, count };
}

const hex = (n: number) => Math.round(n).toString(16).padStart(2, "0");

// Unique sRGB colours sorted by packed value, with pixel counts and Lab.
type Histogram = { rgb: Uint8Array; lab: Float64Array; counts: Float64Array; size: number };

function colourHistogram({ rgb, count }: Pixels): Histogram {
  const keys = new Uint32Array(count);
  for (let i = 0; i < count; i++)
    keys[i] = (rgb[i * 3]! << 16) | (rgb[i * 3 + 1]! << 8) | rgb[i * 3 + 2]!;
  keys.sort();
  const out = {
    rgb: new Uint8Array(count * 3),
    lab: new Float64Array(count * 3),
    counts: new Float64Array(count),
    size: 0,
  };
  for (let i = 0; i < count; i++) {
    if (i > 0 && keys[i] === keys[i - 1]) {
      out.counts[out.size - 1]!++;
      continue;
    }
    const key = keys[i]!;
    const r = key >>> 16;
    const g = (key >>> 8) & 255;
    const b = key & 255;
    out.rgb.set([r, g, b], out.size * 3);
    out.lab.set(rgbToLab(r, g, b), out.size * 3);
    out.counts[out.size++] = 1;
  }
  return out;
}

// Wu (1991) colour quantiser, written from the paper: cumulative moments over a 32³ grid,
// then repeatedly split the box with the largest variance at the cut that lowers it most.
// Box: [r0, r1, g0, g1, b0, b1], lower bounds exclusive, upper inclusive, in grid units.
type Box = number[];
type Moments = Float64Array[]; // weight, r, g, b sums, sum of squares

const wuIndex = (r: number, g: number, b: number) => (r * WU_SIDE + g) * WU_SIDE + b;

function wuMoments(hist: Histogram): Moments {
  const m = Array.from({ length: 5 }, () => new Float64Array(WU_SIDE ** 3));
  for (let i = 0; i < hist.size; i++) {
    const [r, g, b] = [hist.rgb[i * 3]!, hist.rgb[i * 3 + 1]!, hist.rgb[i * 3 + 2]!];
    const at = wuIndex((r >> 3) + 1, (g >> 3) + 1, (b >> 3) + 1);
    const w = hist.counts[i]!;
    m[0]![at]! += w;
    m[1]![at]! += w * r;
    m[2]![at]! += w * g;
    m[3]![at]! += w * b;
    m[4]![at]! += w * (r * r + g * g + b * b);
  }
  // 3D prefix sums: one pass per axis.
  const step = [WU_SIDE * WU_SIDE, WU_SIDE, 1];
  for (const arr of m) {
    for (const s of step) {
      for (let i = 0; i < arr.length; i++)
        if (Math.floor(i / s) % WU_SIDE > 0) arr[i]! += arr[i - s]!;
    }
  }
  return m;
}

// Sum of one moment inside a box, by inclusion-exclusion on the prefix sums.
function boxSum(box: Box, m: Float64Array) {
  const [r0, r1, g0, g1, b0, b1] = box as [number, number, number, number, number, number];
  return (
    m[wuIndex(r1, g1, b1)]! -
    m[wuIndex(r1, g1, b0)]! -
    m[wuIndex(r1, g0, b1)]! +
    m[wuIndex(r1, g0, b0)]! -
    m[wuIndex(r0, g1, b1)]! +
    m[wuIndex(r0, g1, b0)]! +
    m[wuIndex(r0, g0, b1)]! -
    m[wuIndex(r0, g0, b0)]!
  );
}

const boxStats = (box: Box, m: Moments) => m.map((arr) => boxSum(box, arr));

// Weighted squared distance of a box's colours to their mean; single-cell boxes can't split.
function boxVariance(box: Box, m: Moments) {
  if (box[1]! - box[0]! + box[3]! - box[2]! + box[5]! - box[4]! <= 3) return 0;
  const [w, r, g, b, sq] = boxStats(box, m) as [number, number, number, number, number];
  return w > 0 ? sq - (r * r + g * g + b * b) / w : 0;
}

// Best cut over all three axes, or null when every cut leaves one side empty. Ties: lower axis, lower cut.
function bestCut(box: Box, m: Moments): [Box, Box] | null {
  const whole = boxStats(box, m);
  let best = 0;
  let split: [Box, Box] | null = null;
  for (let axis = 0; axis < 3; axis++) {
    for (let cut = box[axis * 2]! + 1; cut < box[axis * 2 + 1]!; cut++) {
      const low = [...box];
      low[axis * 2 + 1] = cut;
      const [w, r, g, b] = boxStats(low, m) as [number, number, number, number];
      const ow = whole[0]! - w;
      if (w === 0 || ow === 0) continue;
      const or = whole[1]! - r;
      const og = whole[2]! - g;
      const ob = whole[3]! - b;
      const score = (r * r + g * g + b * b) / w + (or * or + og * og + ob * ob) / ow;
      if (score > best) {
        best = score;
        const high = [...box];
        high[axis * 2] = cut;
        split = [low, high];
      }
    }
  }
  return split;
}

function wuBoxes(hist: Histogram, k: number): Lab[] {
  const m = wuMoments(hist);
  const boxes: Box[] = [[0, 32, 0, 32, 0, 32]];
  const variance = [boxVariance(boxes[0]!, m)];
  while (boxes.length < k) {
    let next = -1;
    for (let j = 0; j < boxes.length; j++)
      if (variance[j]! > 0 && (next < 0 || variance[j]! > variance[next]!)) next = j;
    if (next < 0) break;
    const split = bestCut(boxes[next]!, m);
    if (!split) {
      variance[next] = 0;
      continue;
    }
    boxes[next] = split[0];
    boxes.push(split[1]);
    variance[next] = boxVariance(split[0], m);
    variance.push(boxVariance(split[1], m));
  }
  return boxes.map((box) => {
    const [w, r, g, b] = boxStats(box, m) as [number, number, number, number];
    return rgbToLab(Math.round(r / w), Math.round(g / w), Math.round(b / w));
  });
}

function nearestCentre(lab: Float64Array, i: number, centres: Lab[]) {
  let best = 0;
  let bestD = Infinity;
  for (let j = 0; j < centres.length; j++) {
    const c = centres[j]!;
    const d =
      (lab[i * 3]! - c[0]) ** 2 + (lab[i * 3 + 1]! - c[1]) ** 2 + (lab[i * 3 + 2]! - c[2]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = j;
    }
  }
  return best;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Biggest share first; ties by hex so the order never depends on cluster numbering.
const bySwatchOrder = (a: Swatch, b: Swatch) => b.share - a.share || compareText(a.hex, b.hex);

// Accents on near-equal shares: larger ΔE76 to the nearest main swatch first, so decode noise can't flip them.
export const byAccentTie = (main: Swatch[]) => {
  const distance = (s: Swatch) =>
    Math.min(Infinity, ...main.map((m) => Math.hypot(...s.lab.map((v, i) => v - m.lab[i]!))));
  return (a: Swatch, b: Swatch) =>
    Math.abs(a.share - b.share) <= ACCENT_TIE + 1e-9 ? distance(b) - distance(a) : 0;
};
export const byAccentRank = (main: Swatch[]) => {
  const tie = byAccentTie(main);
  return (a: Swatch, b: Swatch) => tie(a, b) || bySwatchOrder(a, b);
};

// Swatches (docs/research/look.md "Stable swatches"): Wu boxes as seeds, then weighted k-means
// in Lab over unique colours until nothing moves or 30 rounds. No random numbers.
export function kmeansLab(pixels: Pixels, k = SWATCHES): Swatch[] {
  if (pixels.count === 0) return [];
  const hist = colourHistogram(pixels);
  const centres = wuBoxes(hist, k);
  const owner = new Int32Array(hist.size).fill(-1);
  // Per cluster: Lab sums in slots 0-2, sRGB sums in slots 3-5, then weight.
  const sums = new Float64Array(centres.length * 7);
  for (let round = 0; round < KMEANS_MAX_ROUNDS; round++) {
    let moved = false;
    sums.fill(0);
    for (let i = 0; i < hist.size; i++) {
      const j = nearestCentre(hist.lab, i, centres);
      if (j !== owner[i]) moved = true;
      owner[i] = j;
      const w = hist.counts[i]!;
      for (let c = 0; c < 3; c++) {
        sums[j * 7 + c]! += w * hist.lab[i * 3 + c]!;
        sums[j * 7 + 3 + c]! += w * hist.rgb[i * 3 + c]!;
      }
      sums[j * 7 + 6]! += w;
    }
    if (!moved) break;
    // Empty clusters keep their old centre; they are dropped below.
    centres.forEach((centre, j) => {
      const n = sums[j * 7 + 6]!;
      if (n > 0) for (let c = 0; c < 3; c++) centre[c] = sums[j * 7 + c]! / n;
    });
  }
  const swatches: Swatch[] = [];
  for (let j = 0; j < centres.length; j++) {
    const n = sums[j * 7 + 6]!;
    if (n === 0) continue;
    const mean = (c: number) => sums[j * 7 + c]! / n;
    swatches.push({
      hex: `#${hex(mean(3))}${hex(mean(4))}${hex(mean(5))}`,
      share: round(n / pixels.count, 3),
      lab: [round(mean(0), 1), round(mean(1), 1), round(mean(2), 1)],
    });
  }
  return swatches.sort(bySwatchOrder);
}

// Squared ΔE76: this runs over every vivid pixel per seed, and Math.hypot is slow.
const labDistance2 = (lab: Float64Array, i: number, c: Lab) =>
  (lab[i * 3]! - c[0]) ** 2 + (lab[i * 3 + 1]! - c[1]) ** 2 + (lab[i * 3 + 2]! - c[2]) ** 2;

// Up to two vivid colours with a small share that no main swatch is near (docs/research/look.md
// "Stable swatches"): seed at the densest of the fullest 5-bit RGB cells of the vivid leftovers,
// then a few fixed mean-shift rounds in Lab. No random numbers, so it is as stable as kmeansLab.
export function accentSwatches(pixels: Pixels, main: Swatch[]): Swatch[] {
  const { lab, rgb, count } = pixels;
  const kept = main.map((s) => s.lab);
  const minDe2 = ACCENT_MIN_DE ** 2;
  const radius2 = ACCENT_RADIUS ** 2;
  let candidates: number[] = [];
  for (let i = 0; i < count; i++) {
    if (lab[i * 3 + 1]! ** 2 + lab[i * 3 + 2]! ** 2 < VIVID_CHROMA ** 2) continue;
    if (kept.every((c) => labDistance2(lab, i, c) >= minDe2)) candidates.push(i);
  }
  const out: Swatch[] = [];
  const cell = (i: number) =>
    ((rgb[i * 3]! >> 3) << 10) | ((rgb[i * 3 + 1]! >> 3) << 5) | (rgb[i * 3 + 2]! >> 3);
  const meanOf = (idx: number[], arr: ArrayLike<number>) =>
    [0, 1, 2].map((c) => idx.reduce((sum, i) => sum + arr[i * 3 + c]!, 0) / idx.length);
  const near = (centre: Lab) => candidates.filter((i) => labDistance2(lab, i, centre) < radius2);
  const countNear = (centre: Lab) => {
    let n = 0;
    for (const i of candidates) if (labDistance2(lab, i, centre) < radius2) n++;
    return n;
  };
  while (out.length < MAX_ACCENTS && candidates.length > 0) {
    const groups = new Map<number, number[]>();
    for (const i of candidates) {
      const at = cell(i);
      const group = groups.get(at);
      if (group) group.push(i);
      else groups.set(at, [i]);
    }
    // A spread-out colour (a lit gradient) fills many cells thinly, so rank seeds by neighbours.
    const seeds = [...groups]
      .sort((x, y) => y[1].length - x[1].length || x[0] - y[0])
      .slice(0, ACCENT_SEEDS);
    let best = seeds[0]![1];
    let bestCount = 0;
    for (const [, group] of seeds) {
      const n = countNear(meanOf(group, lab) as Lab);
      if (n > bestCount) [best, bestCount] = [group, n];
    }
    let gathered = near(meanOf(best, lab) as Lab);
    for (let round = 0; round < ACCENT_ROUNDS; round++) {
      const next = near(meanOf(gathered, lab) as Lab);
      if (next.length === 0) break;
      gathered = next;
    }
    if (gathered.length / count < ACCENT_MIN_SHARE) break;
    const [L, a, b] = meanOf(gathered, lab) as Lab;
    const [r, g, bl] = meanOf(gathered, rgb);
    const accent: Lab = [round(L, 1), round(a, 1), round(b, 1)];
    out.push({
      hex: `#${hex(r!)}${hex(g!)}${hex(bl!)}`,
      share: round(gathered.length / count, 3),
      lab: accent,
    });
    const taken = new Set(gathered);
    candidates = candidates.filter((i) => !taken.has(i) && labDistance2(lab, i, accent) >= minDe2);
  }
  return out.sort(byAccentRank(main));
}

export function gradeHints({ lab, count }: Pixels): GradeHints {
  if (count === 0) return { meanL: 0, spreadL: 0, meanChroma: 0, tintA: 0, warmthB: 0 };
  let L = 0;
  let L2 = 0;
  let chroma = 0;
  let a = 0;
  let b = 0;
  for (let i = 0; i < count; i++) {
    const l = lab[i * 3]!;
    L += l;
    L2 += l * l;
    a += lab[i * 3 + 1]!;
    b += lab[i * 3 + 2]!;
    chroma += Math.hypot(lab[i * 3 + 1]!, lab[i * 3 + 2]!);
  }
  const meanL = L / count;
  return {
    meanL: round(meanL, 1),
    spreadL: round(Math.sqrt(Math.max(0, L2 / count - meanL * meanL)), 1),
    meanChroma: round(chroma / count, 1),
    tintA: round(a / count, 1),
    warmthB: round(b / count, 1),
  };
}
