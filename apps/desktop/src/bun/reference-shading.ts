// Finds shapes that match their background by the soft shadow or thin line around them (docs/research/detail.md,
// DETAIL-R2): each pixel's brightness minus the typical background near it, joined into bands.
import type { Box } from "./reference-elements";

// A pixel this far (any channel) from the ground colour is a coloured shape, not background.
const COLOUR_REACH = 44;
// Grey levels from the background: a band needs one pixel at STRONG, and keeps those joined to it over WEAK.
const STRONG = 5;
const WEAK = 2.5;
// Lengths as shares of the long side: margin kept clear around coloured shapes, background grid cell, shortest
// band, and how close to a coloured shape a band is that shape's own shadow.
const GUARD = 0.006;
const CELL = 0.034;
const MIN_SIDE = 0.045;
const BESIDE = 0.021;
const BESIDE_SHARE = 0.6;
const MIN_PX = 14;
// The wider background estimate looks this many cells each way.
const WIDE_CELLS = 4;
// A coloured mark this far (px) past a band's box still counts as inside it.
const INSIDE_SLACK = 2;
// Grain over this many levels (standard deviation) is averaged down, and what is left raises both limits.
const GRAIN_LEVELS = 1.5;
const WEAK_GRAIN = 2;
const STRONG_GRAIN = 4;
// Standard deviations from medians of normally spread values: of the value, and of its second difference.
const MEDIAN_TO_SD = 0.6745;
const MEDIAN_TO_SD_BEND = MEDIAN_TO_SD * Math.sqrt(6);

export type Band = {
  // Pixel indexes.
  px: Int32Array;
  lighter: boolean;
  box: Box;
  cx: number;
  cy: number;
  hex: string;
};

// The levels counted per cell: the first one, how many, and the length of one row of cells in `totals`.
type LevelSpan = { base: number; levels: number; stride: number };

// Square dilation by `r`; `rows` is scratch of the same size.
function grow(src: Uint8Array, dst: Uint8Array, rows: Uint8Array, w: number, h: number, r: number) {
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let last = -1e9;
    for (let x = 0; x < w + r; x++) {
      if (x < w && src[o + x]) last = x;
      if (x >= r) rows[o + x - r] = x - last <= 2 * r ? 1 : 0;
    }
  }
  const last = new Int32Array(w).fill(-1e9);
  for (let y = 0; y < h + r; y++) {
    if (y < h) for (let x = 0, i = y * w; x < w; x++, i++) if (rows[i]) last[x] = y;
    if (y >= r)
      for (let x = 0, i = (y - r) * w; x < w; x++, i++) dst[i] = y - last[x]! <= 2 * r ? 1 : 0;
  }
}

// The value half the counts sit at or under.
function median(counts: Int32Array, total: number): number {
  let seen = 0;
  for (let q = 0; q < counts.length; q++) if ((seen += counts[q]!) * 2 >= total) return q;
  return counts.length - 1;
}

// The level most pixels sit at, each level weighed with its neighbours; `base` is the first count's level.
// Pure black and white don't count; undefined when nothing else is there.
function commonest(counts: Int32Array, base: number): number | undefined {
  let best = 0;
  let at: number | undefined;
  const last = Math.min(counts.length - 1, 254 - base);
  for (let q = Math.max(0, 1 - base); q <= last; q++) {
    const count = (counts[q - 1] ?? 0) + 2 * counts[q]! + (counts[q + 1] ?? 0);
    if (count > best) [best, at] = [count, q + base];
  }
  return at;
}

// Owns the buffers of one frame size; read() returns that frame's bands in raster order.
export function createShadingReader({ width: w, height: h }: { width: number; height: number }) {
  const px = w * h;
  const side = Math.max(w, h);
  const guard = Math.max(1, Math.round(GUARD * side));
  const beside = Math.round(BESIDE * side);
  const cell = Math.max(4, Math.round(CELL * side));
  const [gw, gh] = [Math.ceil(w / cell), Math.ceil(h / cell)];
  const cellKey = new Uint16Array(px);
  const sum = new Uint16Array(px);
  const grey = new Float32Array(px);
  // grey, rounded.
  const level = new Uint8Array(px);
  const diff = new Float32Array(px);
  const far = new Uint8Array(px);
  // 1 = coloured shape or its margin.
  const covered = new Uint8Array(px);
  const besideColour = new Uint8Array(px);
  const rows = new Uint8Array(px);
  const seen = new Uint8Array(px);
  const stack = new Int32Array(px);
  const joined = new Int32Array(px);
  const strong = new Int32Array(px);
  const greyOf = Float32Array.from({ length: 766 }, (_, q) => q / 3);
  const levelOf = Uint8Array.from({ length: 766 }, (_, q) => Math.round(q / 3));
  const coverCount = new Int32Array(32768);
  const totals = new Int32Array((gw + 1) * (gh + 1) * 256);

  // The commonest 5-bit colour cell, refined to the mean of its pixels.
  function groundColour(rgb: Uint8Array) {
    coverCount.fill(0);
    for (let i = 0, j = 0; i < px; i++, j += 3) {
      const r = rgb[j]!;
      const g = rgb[j + 1]!;
      const b = rgb[j + 2]!;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      cellKey[i] = key;
      sum[i] = r + g + b;
      coverCount[key]!++;
    }
    let best = 0;
    for (let k = 1; k < coverCount.length; k++) if (coverCount[k]! > coverCount[best]!) best = k;
    let [r, g, b] = [0, 0, 0];
    for (let i = 0, j = 0; i < px; i++, j += 3) {
      if (cellKey[i] !== best) continue;
      r += rgb[j]!;
      g += rgb[j + 1]!;
      b += rgb[j + 2]!;
    }
    return [r, g, b].map((v) => v / coverCount[best]!);
  }

  function markColour(rgb: Uint8Array) {
    // Per channel, which of the 256 values are too far; a look-up beats three subtractions a pixel.
    const [r, g, b] = groundColour(rgb).map((v) =>
      Uint8Array.from({ length: 256 }, (_, q) => (Math.abs(q - v) > COLOUR_REACH ? 1 : 0)),
    ) as [Uint8Array, Uint8Array, Uint8Array];
    for (let i = 0, j = 0; i < px; i++, j += 3)
      far[i] = r[rgb[j]!]! | g[rgb[j + 1]!]! | b[rgb[j + 2]!]!;
    grow(far, covered, rows, w, h, guard);
  }

  // Pixel-to-pixel noise of the background in grey levels: how sharply brightness bends along every
  // fourth row.
  function grainLevels(): number {
    const bends = new Int32Array(4 * 765 + 1);
    let n = 0;
    for (let y = 0; y < h; y += 4)
      for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
        if (covered[i - 1] || covered[i] || covered[i + 1]) continue;
        bends[Math.abs(2 * sum[i]! - sum[i - 1]! - sum[i + 1]!)]!++;
        n++;
      }
    return n ? median(bends, n) / 3 / MEDIAN_TO_SD_BEND : 0;
  }

  // Replaces each background pixel by the mean of the background pixels in its 3x3.
  function smooth() {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (covered[i]) continue;
        let total = 0;
        let n = 0;
        for (let b = Math.max(0, y - 1); b <= Math.min(h - 1, y + 1); b++)
          for (let a = Math.max(0, x - 1); a <= Math.min(w - 1, x + 1); a++)
            if (!covered[b * w + a]) {
              total += sum[b * w + a]!;
              n++;
            }
        grey[i] = total / n / 3;
        level[i] = Math.round(grey[i]!);
      }
  }

  // The grey levels the background uses, with one empty level each end; undefined with no background.
  function levelSpan(): LevelSpan | undefined {
    let lo = 256;
    let hi = -1;
    for (let i = 0; i < px; i++) {
      if (covered[i]) continue;
      const q = level[i]!;
      if (q < lo) lo = q;
      if (q > hi) hi = q;
    }
    if (hi < 0) return undefined;
    const levels = hi - lo + 3;
    return { base: lo - 1, levels, stride: (gw + 1) * levels };
  }

  // Counts each cell's background pixels per level into `totals`; returns the whole frame's median level.
  function countCells({ base, levels, stride }: LevelSpan): number {
    totals.fill(0, 0, stride * (gh + 1));
    const whole = new Int32Array(levels);
    let backgroundPx = 0;
    for (let y = 0; y < h; y++) {
      const row = (((y / cell) | 0) + 1) * stride;
      for (let c = 0, i = y * w; c < gw; c++) {
        const at = row + (c + 1) * levels - base;
        for (const end = Math.min(w, (c + 1) * cell) + y * w; i < end; i++) {
          if (covered[i]) continue;
          totals[at + level[i]!]!++;
          whole[level[i]! - base]!++;
          backgroundPx++;
        }
      }
    }
    return median(whole, backgroundPx) + base;
  }

  // Running totals per level, so any window of cells is four look-ups.
  function accumulate({ levels, stride }: LevelSpan) {
    for (let y = 1; y <= gh; y++)
      for (let k = y * stride + levels; k < (y + 1) * stride; k++)
        totals[k]! += totals[k - levels]!;
    for (let k = 2 * stride; k < (gh + 1) * stride; k++) totals[k]! += totals[k - stride]!;
  }

  // Fills `window` with the pixels per level within `r` cells of a cell; returns how many there are.
  function countAround(
    window: Int32Array,
    { levels, stride }: LevelSpan,
    x: number,
    y: number,
    r: number,
  ): number {
    const [x0, x1] = [Math.max(0, x - r) * levels, Math.min(gw, x + r + 1) * levels];
    const [y0, y1] = [Math.max(0, y - r) * stride, Math.min(gh, y + r + 1) * stride];
    let n = 0;
    for (let q = 0; q < levels; q++)
      n += window[q] =
        totals[y1 + x1 + q]! - totals[y0 + x1 + q]! - totals[y1 + x0 + q]! + totals[y0 + x0 + q]!;
    return n;
  }

  // The background's level at each grid cell, two ways: the median of 3x3 cells (a narrow band can't pull it), and
  // the commonest level of 9x9 (flat background piles up on one level, shadows spread out).
  function cellLevels(): { near: Float32Array; wide: Float32Array } | undefined {
    const span = levelSpan();
    if (!span) return undefined;
    const all = countCells(span);
    accumulate(span);
    const window = new Int32Array(span.levels);
    const near = new Float32Array(gw * gh);
    const wide = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < gw; x++) {
        const n = countAround(window, span, x, y, 1);
        near[y * gw + x] = n ? median(window, n) + span.base : all;
        countAround(window, span, x, y, WIDE_CELLS);
        wide[y * gw + x] = commonest(window, span.base) ?? all;
      }
    return { near, wide };
  }

  // Where along the grid each pixel sits: the cells before and after it, and how far between them.
  const between = (length: number, cells: number) =>
    Array.from({ length }, (_, i) => {
      const f = Math.min(cells - 1, Math.max(0, (i + 0.5) / cell - 0.5));
      const a = f | 0;
      return { a, b: Math.min(cells - 1, a + 1), t: f - a };
    });
  const acrossX = between(w, gw);
  const acrossY = between(h, gh);
  const stretched = (levels: Float32Array) => {
    const out = new Float64Array(gh * w);
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < w; x++) {
        const { a, b, t } = acrossX[x]!;
        out[y * w + x] = levels[y * gw + a]! * (1 - t) + levels[y * gw + b]! * t;
      }
    return out;
  };

  // Each background pixel's difference from both estimates: the smaller, or 0 where they disagree on its sign.
  function subtractBackground(near: Float32Array, wide: Float32Array) {
    const [n, d] = [stretched(near), stretched(wide)];
    for (let y = 0; y < h; y++) {
      const { a, b, t } = acrossY[y]!;
      const [ra, rb] = [a * w, b * w];
      for (let x = 0, i = y * w; x < w; x++, i++) {
        if (covered[i]) {
          diff[i] = 0;
          continue;
        }
        const g = grey[i]!;
        const fromNear = g - Math.fround(n[ra + x]! * (1 - t) + n[rb + x]! * t);
        const fromWide = g - Math.fround(d[ra + x]! * (1 - t) + d[rb + x]! * t);
        diff[i] =
          fromNear * fromWide <= 0
            ? 0
            : Math.abs(fromNear) < Math.abs(fromWide)
              ? fromNear
              : fromWide;
      }
    }
  }

  // Spread of what is left on the background after smoothing.
  function leftover(): number {
    const counts = new Int32Array(2561);
    let n = 0;
    for (let i = 0; i < px; i++) {
      if (covered[i]) continue;
      counts[Math.round(Math.abs(diff[i]!) * 10)]!++;
      n++;
    }
    return median(counts, n) / 10 / MEDIAN_TO_SD;
  }

  // Fills from pixel `at` over 8-connected pixels `joins` accepts into `joined`; returns their count and box.
  function fill(at: number, joins: (i: number) => boolean): { n: number; box: Box } {
    let top = 0;
    let n = 0;
    let [x0, y0, x1, y1] = [w, h, 0, 0];
    stack[top++] = at;
    seen[at] = 1;
    while (top) {
      const i = stack[--top]!;
      const x = i % w;
      const y = (i / w) | 0;
      joined[n++] = i;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x + 1 > x1) x1 = x + 1;
      if (y + 1 > y1) y1 = y + 1;
      for (let b = y > 0 ? y - 1 : 0; b <= y + 1 && b < h; b++)
        for (let a = x > 0 ? x - 1 : 0; a <= x + 1 && a < w; a++) {
          const k = b * w + a;
          if (seen[k] || !joins(k)) continue;
          seen[k] = 1;
          stack[top++] = k;
        }
    }
    return { n, box: [x0, y0, x1, y1] };
  }

  function findBands(high: number, low: number) {
    let strongCount = 0;
    for (let i = 0; i < px; i++) if (Math.abs(diff[i]!) >= high) strong[strongCount++] = i;
    seen.fill(0);
    const out: { px: Int32Array; lighter: boolean; box: Box }[] = [];
    for (let s = 0; s < strongCount; s++) {
      const at = strong[s]!;
      if (seen[at]) continue;
      const lighter = diff[at]! > 0;
      const { n, box } = fill(at, lighter ? (i) => diff[i]! >= low : (i) => -diff[i]! >= low);
      if (n >= MIN_PX && Math.max(box[2] - box[0], box[3] - box[1]) >= MIN_SIDE * side)
        out.push({ px: joined.slice(0, n), lighter, box });
    }
    return out;
  }

  // Coloured marks wholly inside `box` (a card's text) as pixel lists.
  function marksInside(box: Box): Int32Array[] {
    const [x0, y0, x1, y1] = [
      Math.max(0, box[0] - INSIDE_SLACK),
      Math.max(0, box[1] - INSIDE_SLACK),
      Math.min(w, box[2] + INSIDE_SLACK),
      Math.min(h, box[3] + INSIDE_SLACK),
    ];
    seen.fill(0);
    const out: Int32Array[] = [];
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const at = y * w + x;
        if (!covered[at] || seen[at]) continue;
        const { n, box: b } = fill(at, (i) => covered[i] === 1);
        const inside = b[0] >= x0 && b[1] >= y0 && b[2] <= x1 && b[3] <= y1;
        if (inside) out.push(joined.slice(0, n));
      }
    return out;
  }

  // Whether a band is the shadow or glow of a coloured shape; marks inside its own box don't count,
  // so an even shadow all round a coloured shape reads as a card's rim and is kept.
  function hugsColour({ px: band, box }: { px: Int32Array; box: Box }): boolean {
    const limit = BESIDE_SHARE * band.length;
    const hits = (mask: Uint8Array, at: (i: number) => number) => {
      let n = 0;
      for (const i of band) n += mask[at(i)]!;
      return n >= limit;
    };
    if (!hits(besideColour, (i) => i)) return false;
    const marks = marksInside(box);
    if (!marks.length) return true;
    // Again without those marks, in the band's own area.
    const [x0, y0] = [Math.max(0, box[0] - beside), Math.max(0, box[1] - beside)];
    const [bw, bh] = [Math.min(w, box[2] + beside) - x0, Math.min(h, box[3] + beside) - y0];
    const local = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++)
      local.set(covered.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + bw), y * bw);
    const at = (i: number) => (((i / w) | 0) - y0) * bw + (i % w) - x0;
    for (const mark of marks) for (const i of mark) local[at(i)] = 0;
    grow(local, local, new Uint8Array(bw * bh), bw, bh, beside);
    return hits(local, at);
  }

  function described(rgb: Uint8Array, band: { px: Int32Array; lighter: boolean; box: Box }): Band {
    const n = band.px.length;
    let [cx, cy] = [0, 0];
    const total = [0, 0, 0];
    for (const i of band.px) {
      cx += i % w;
      cy += (i / w) | 0;
      for (let c = 0; c < 3; c++) total[c]! += rgb[i * 3 + c]!;
    }
    const hex = `#${total
      .map((v) =>
        Math.round(v / n)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
    return { ...band, cx: cx / n + 0.5, cy: cy / n + 0.5, hex };
  }

  function read(rgb: Uint8Array): Band[] {
    markColour(rgb);
    const grainy = grainLevels() > GRAIN_LEVELS;
    if (grainy) smooth();
    else
      for (let i = 0; i < px; i++) {
        grey[i] = greyOf[sum[i]!]!;
        level[i] = levelOf[sum[i]!]!;
      }
    const levels = cellLevels();
    if (!levels) return [];
    subtractBackground(levels.near, levels.wide);
    const noise = grainy ? leftover() : 0;
    const bands = findBands(
      Math.max(STRONG, STRONG_GRAIN * noise),
      Math.max(WEAK, WEAK_GRAIN * noise),
    );
    if (!bands.length) return [];
    grow(covered, besideColour, rows, w, h, beside);
    return bands.filter((b) => !hugsColour(b)).map((b) => described(rgb, b));
  }

  return { read };
}
