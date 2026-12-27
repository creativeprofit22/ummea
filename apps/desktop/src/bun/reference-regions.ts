// Cuts one labelled frame into connected same-colour regions, then groups them into elements and dot grids.
import { rgbToLab } from "./reference-colour";
import type { ElementColour } from "./reference-elements";

// A region over this share of the frame, or touching 3+ edges, is a background plate.
const PLATE_SHARE = 0.4;
const PLATE_EDGES = 3;
// In a close reading, a region over this share of the frame is never grouped with a neighbour.
const ALONE_SHARE = 0.1;
// Regions under this share of the frame are anti-aliasing fringes; groups under the speck share are noise.
// A ring dot on the template is about 15 px of 480x270, so the fringe floor sits well below it.
const FRINGE_SHARE = 0.00004;
const SPECK_SHARE = 0.0005;
const MAX_REGIONS = 256;
// Dot grids: this many same-size dots (any colours; the grid takes the commonest) no wider than DOT_SIDE, evenly spaced at most DOT_PITCH apart.
const DOT_MIN = 6;
const DOT_SIDE = 0.04;
const DOT_PITCH = 0.12;
const DOT_LIMIT = 600;

// Same-colour regions whose boxes are this close (share of the long side) are one element, so a ring of dots
// stays whole. Tuned on the template: its dot ring has 9-23 px gaps at 480 wide; 0.04 merges its tile icon
// with nearby lines.
const GROUP_GAP = 0.035;

// 5-bit RGB cell to the nearest colour in Lab, so a pixel is labelled with one lookup.
export function colourTable(colours: ElementColour[]): Uint8Array {
  const table = new Uint8Array(32768);
  for (let i = 0; i < table.length; i++) {
    const [L, a, b] = rgbToLab(
      ((i >> 10) << 3) + 4,
      (((i >> 5) & 31) << 3) + 4,
      ((i & 31) << 3) + 4,
    );
    let best = 0;
    let bestD = Infinity;
    colours.forEach((c, j) => {
      const d = (L - c.lab[0]) ** 2 + (a - c.lab[1]) ** 2 + (b - c.lab[2]) ** 2;
      if (d < bestD) [best, bestD] = [j, d];
    });
    table[i] = best;
  }
  return table;
}

export type Region = {
  colour: number;
  area: number;
  sx: number;
  sy: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  sxx: number;
  syy: number;
  sxy: number;
  // Outline length in pixel edges.
  edge: number;
  // Labelling roots of the connected parts; one root = one connected shape.
  roots: number[];
  count?: number;
};

// Union-find root with path halving.
export const root = (parent: Int32Array, i: number) => {
  while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
  return i;
};

// Squares of 0 to n summed; 0 for n = -1.
const squares = (n: number) => (n * (n + 1) * (2 * n + 1)) / 6;

function absorb(g: Region, r: Region) {
  g.area += r.area;
  g.edge += r.edge;
  g.sx += r.sx;
  g.sy += r.sy;
  g.sxx += r.sxx;
  g.syy += r.syy;
  g.sxy += r.sxy;
  g.x0 = Math.min(g.x0, r.x0);
  g.y0 = Math.min(g.y0, r.y0);
  g.x1 = Math.max(g.x1, r.x1);
  g.y1 = Math.max(g.y1, r.y1);
  g.roots.push(...r.roots);
}

const alike = (a: number, b: number) => Math.abs(a - b) <= Math.max(2, 0.35 * Math.max(a, b));

const sameSize = (a: Region, b: Region) =>
  alike(a.x1 - a.x0, b.x1 - b.x0) && alike(a.y1 - a.y0, b.y1 - b.y0);

// Pairs of same-size dots within reach, and each dot's distance to its nearest such neighbour.
function dotPairs(dots: Region[], reach: number) {
  const order = dots
    .map((_, i) => i)
    .sort((i, j) => dots[i]!.x0 + dots[i]!.x1 - dots[j]!.x0 - dots[j]!.x1);
  const pairs: [number, number, number][] = [];
  const near = new Float64Array(dots.length).fill(Infinity);
  for (let m = 0; m < order.length; m++) {
    const i = order[m]!;
    const a = dots[i]!;
    for (let n = m + 1; n < order.length; n++) {
      const j = order[n]!;
      const b = dots[j]!;
      const dx = (b.x0 + b.x1 - a.x0 - a.x1) / 2;
      if (dx > reach) break;
      const dy = (b.y0 + b.y1 - a.y0 - a.y1) / 2;
      if (Math.abs(dy) > reach || !sameSize(a, b)) continue;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > reach) continue;
      pairs.push([i, j, d]);
      near[i] = Math.min(near[i]!, d);
      near[j] = Math.min(near[j]!, d);
    }
  }
  return { pairs, near };
}

// Joins dots whose spacing is even; returns the joined sets in the order of their first dot.
function dotClusters(dots: Region[], pitch: number): Region[][] {
  // Only dots within reach in x and y are compared; a link is never longer than 1.75 pitches.
  const { pairs, near } = dotPairs(dots, 1.75 * pitch);
  const parent = Int32Array.from(dots, (_, i) => i);
  for (const [i, j, d] of pairs) {
    const lo = Math.min(near[i]!, near[j]!);
    const hi = Math.max(near[i]!, near[j]!);
    // 1.75 takes in the other axis of an uneven grid.
    if (hi <= pitch && hi <= 1.25 * lo && d <= 1.75 * lo) parent[root(parent, j)] = root(parent, i);
  }
  const clusters = new Map<number, Region[]>();
  dots.forEach((d, i) => {
    const k = root(parent, i);
    const c = clusters.get(k);
    if (c) c.push(d);
    else clusters.set(k, [d]);
  });
  return [...clusters.values()];
}

// The lower colour index wins a tie.
function commonestColour(dots: Region[]): number {
  const uses = (colour: number) => dots.filter((d) => d.colour === colour).length;
  return dots
    .map((d) => d.colour)
    .reduce((a, b) => (uses(b) > uses(a) || (uses(b) === uses(a) && b < a) ? b : a));
}

function mergeDots(dots: Region[]): Region {
  const grid = { ...dots[0]!, roots: [...dots[0]!.roots], count: dots.length };
  for (const d of dots.slice(1)) absorb(grid, d);
  grid.colour = commonestColour(dots);
  return grid;
}

// Takes evenly spaced small dots out of the list, one group per grid. `side` is the frame's long side.
function dotGrids(list: Region[], side: number): { grids: Region[]; rest: Region[] } {
  const limit = DOT_SIDE * side;
  const dots = list.filter((r) => r.x1 - r.x0 <= limit && r.y1 - r.y0 <= limit).slice(0, DOT_LIMIT);
  const clusters = dotClusters(dots, DOT_PITCH * side).filter((c) => c.length >= DOT_MIN);
  const taken = new Set(clusters.flat());
  return { grids: clusters.map(mergeDots), rest: list.filter((r) => !taken.has(r)) };
}

// Owns the run buffers of one frame; `runs` is read by the shape readings after find().
export function createRegionFinder(options: {
  width: number;
  height: number;
  table: Uint8Array;
  colourCount: number;
  // Close reading: the background is the outer edge's commonest colour, and big regions of others are kept.
  close?: boolean;
  // Colour index that is always the background, whatever covers most.
  background?: number;
  // Smallest region kept, in pixels; by default a share of the frame.
  smallest?: number;
}) {
  const { width: w, height: h, table, colourCount, close, background, smallest } = options;
  const px = w * h;
  const side = Math.max(w, h);
  const runStart = new Int32Array(px);
  const runEnd = new Int32Array(px);
  const runRow = new Int32Array(px);
  const runParent = new Int32Array(px);
  const runColour = new Uint8Array(px);
  // Pixel edges each run shares with its own colour in the row above.
  const runShared = new Int32Array(px);
  const coverage = new Float64Array(colourCount);
  const gap = GROUP_GAP * side;
  const minArea = Math.max(1, SPECK_SHARE * px);
  const minRegion = smallest ?? Math.max(1, FRINGE_SHARE * px);

  // Run-length labelling: each row is cut into same-colour runs, and runs touching a same-colour run
  // in the row above are joined. Returns the run count.
  function labelRuns(rgb: Uint8Array): number {
    let n = 0;
    let above = 0;
    for (let y = 0; y < h; y++) {
      const row = n;
      let x = 0;
      while (x < w) {
        let i = (y * w + x) * 3;
        const c = table[((rgb[i]! >> 3) << 10) | ((rgb[i + 1]! >> 3) << 5) | (rgb[i + 2]! >> 3)]!;
        const s = x;
        for (x++, i += 3; x < w; x++, i += 3)
          if (table[((rgb[i]! >> 3) << 10) | ((rgb[i + 1]! >> 3) << 5) | (rgb[i + 2]! >> 3)] !== c)
            break;
        runStart[n] = s;
        runEnd[n] = x;
        runColour[n] = c;
        runParent[n] = n;
        runRow[n] = y;
        runShared[n] = 0;
        coverage[c]! += x - s;
        // Runs above that touch this one (8-connected, so a slanted hairline stays whole) join its set.
        while (above < row && runEnd[above]! < s) above++;
        for (let a = above; a < row && runStart[a]! <= x; a++) {
          if (runColour[a] !== c) continue;
          runShared[n]! += Math.max(0, Math.min(runEnd[a]!, x) - Math.max(runStart[a]!, s));
          const ra = root(runParent, a);
          const rn = root(runParent, n);
          if (ra < rn) runParent[rn] = ra;
          else if (rn < ra) runParent[ra] = rn;
        }
        n++;
      }
      // The last run above may also touch the next row's first runs, so step back to this row's start.
      above = row;
    }
    return n;
  }

  // One region per root, in first-run order (raster order of each region's first pixel).
  function collectRegions(n: number): Region[] {
    const byRoot = new Map<number, Region>();
    for (let k = 0; k < n; k++) {
      const s = runStart[k]!;
      const e = runEnd[k]!;
      const y = runRow[k]!;
      const len = e - s;
      const r = root(runParent, k);
      const g = byRoot.get(r);
      const sx = ((s + e - 1) * len) / 2;
      const sxx = squares(e - 1) - squares(s - 1);
      const edge = 2 + 2 * len - 2 * runShared[k]!;
      if (!g) {
        byRoot.set(r, {
          colour: runColour[k]!,
          area: len,
          sx,
          sy: y * len,
          x0: s,
          y0: y,
          x1: e,
          y1: y + 1,
          sxx,
          syy: y * y * len,
          sxy: y * sx,
          edge,
          roots: [r],
        });
        continue;
      }
      g.area += len;
      g.edge += edge;
      g.sx += sx;
      g.sy += y * len;
      g.sxx += sxx;
      g.syy += y * y * len;
      g.sxy += y * sx;
      if (s < g.x0) g.x0 = s;
      if (e > g.x1) g.x1 = e;
      g.y1 = y + 1;
    }
    return [...byRoot.values()];
  }

  // Pixels of each colour along the frame's outer edge.
  function edgeCoverage(n: number): Float64Array {
    const along = new Float64Array(colourCount);
    for (let k = 0; k < n; k++) {
      const [s, e, y] = [runStart[k]!, runEnd[k]!, runRow[k]!];
      along[runColour[k]!]! += y === 0 || y === h - 1 ? e - s : +(s === 0) + +(e === w);
    }
    return along;
  }

  // The most common colour is the background, never an element (lowest index on a tie).
  function groundColour(n: number): number {
    const counts = close ? edgeCoverage(n) : coverage;
    let ground = 0;
    for (let c = 1; c < colourCount; c++) if (counts[c]! > counts[ground]!) ground = c;
    return ground;
  }

  const touchesMost = (g: Region) =>
    +(g.x0 === 0) + +(g.y0 === 0) + +(g.x1 === w) + +(g.y1 === h) >= PLATE_EDGES;

  // Background, fringe and plate regions are not elements.
  const isElementRegion = (g: Region, ground: number) =>
    g.colour !== ground &&
    g.area >= minRegion &&
    (close || (g.area <= PLATE_SHARE * px && !touchesMost(g)));

  const staysAlone = (g: Region) => close && (g.area > ALONE_SHARE * px || touchesMost(g));

  // Same-colour regions within the gap become one group; kept in the order of their largest region.
  function groups(list: Region[]): Region[] {
    const parent = Int32Array.from(list, (_, i) => i);
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (a.colour !== b.colour || staysAlone(a) || staysAlone(b)) continue;
        const dx = Math.max(0, a.x0 - b.x1, b.x0 - a.x1);
        const dy = Math.max(0, a.y0 - b.y1, b.y0 - a.y1);
        if (dx <= gap && dy <= gap) parent[root(parent, j)] = root(parent, i);
      }
    const merged = new Map<number, Region>();
    list.forEach((r, i) => {
      const k = root(parent, i);
      const g = merged.get(k);
      if (!g) merged.set(k, { ...r, roots: [...r.roots] });
      else absorb(g, r);
    });
    return [...merged.values()].filter((g) => g.area >= minArea).sort((a, b) => b.area - a.area);
  }

  // Elements of one frame, largest first; raster order breaks ties. `found` is every ungrouped region.
  function find(rgb: Uint8Array): {
    list: Region[];
    found: Region[];
    ground: number;
    count: number;
  } {
    coverage.fill(0);
    const count = labelRuns(rgb);
    const ground = background ?? groundColour(count);
    const found = collectRegions(count).filter((g) => isElementRegion(g, ground));
    const { grids, rest } = dotGrids(found, side);
    // Stable sort, so raster order breaks area ties.
    const capped = rest.sort((a, b) => b.area - a.area).slice(0, MAX_REGIONS);
    const list = [...groups(capped), ...grids.filter((g) => g.area >= minArea)];
    return { list: list.sort((a, b) => b.area - a.area), found, ground, count };
  }

  const runs = { start: runStart, end: runEnd, row: runRow, parent: runParent, colour: runColour };
  return { find, runs };
}
