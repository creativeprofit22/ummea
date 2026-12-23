// Flat-colour elements per reference shot (LOOK-17, decision (a) in docs/research/reference-motion.md):
// each small frame is labelled with the measure's colours, cut into connected regions, nearby
// same-colour regions grouped, and groups linked frame to frame by nearest centroid inside a shot.
import { rgbToLab, type Lab } from "./reference-colour";

// Long side of the frames the elements pass reads.
const ELEMENT_SIDE = 480;
// A region over this share of the frame, or touching 3+ edges, is a background plate.
const PLATE_SHARE = 0.4;
const PLATE_EDGES = 3;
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
// A broken track re-joins one this many frames later at the same place (share of the long side) and size.
const REJOIN_FRAMES = 6;
const REJOIN_DISTANCE = 0.03;
const REJOIN_RATIO = 1.5;
// Rotation: smallest box side measured (px), the axis elongation needed, and the share of frames that must read.
const ROTATE_SIDE = 10;
const AXIS_RATIO = 1.5;
const MARK_OFFSET = 0.12;
const ROTATE_SHARE = 0.8;
// Same-colour regions whose boxes are this close (share of the long side) are one element, so a ring of dots
// stays whole. Tuned on the template: its dot ring has 9-23 px gaps at 480 wide; 0.04 merges its tile icon
// with nearby lines.
const GROUP_GAP = 0.035;
// Furthest a centroid may jump between linked frames (share of the long side).
const MAX_JUMP = 0.12;
// A fast start (back-out covers a third of its travel in one frame) may jump this far if the size holds.
const FAST_JUMP = 0.25;
const FAST_RATIO = 1.3;
// A track may miss this many frames and still continue.
const MAX_MISSED = 1;
const MIN_FRAMES = 3;
const PER_SHOT = 8;
// Smallest change that counts as motion, per channel: permille, permille, degrees, opacity.
const THRESHOLD = { position: 3, size: 4, rotation: 5, opacity: 0.08 } as const;
const MAX_KEYS = 5;
// A spring-back returns at least this far (permille); a box jumping for one or two frames is taken out first.
const SPRING_BACK = 15;
const SPRING_WINDOW = 5;
// A box that changes size by more than this on the way back has gained or lost parts instead.
const SPRING_SIZE = 1.25;
// Box change (permille) that counts as moving.
const MOVE_PERMILLE = 2;
// A stroke: 2 x area / perimeter from 1.5 px (under that is an anti-aliased edge) to this share of the short
// side, long against both that width and the frame, so letters don't count.
const STROKE_MIN_PX = 1.5;
const STROKE_MAX = 0.02;
const STROKE_LONG = 12;
const STROKE_REACH = 0.2;
const STROKE_SAMPLES = 15;
// Grain: every this-many frames, background blocks whose mean second difference in luma (0-255) is in
// range. Gradients read about 0 and compression noise under GRAIN_MIN.
const GRAIN_EVERY = 8;
const GRAIN_BLOCK = 8;
const GRAIN_MIN = 3;
const GRAIN_MAX = 40;
const GRAIN_BLOCKS = 20;
const GRAIN_FRAMES = 4;
const GRAIN_SHARE = 0.7;

export type Easing = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "back-out" | "bounce";
export type Box = [number, number, number, number];
export type ElementKey = { t: number; box: Box };
// One channel's change: position is the box centre [x, y] and size [w, h] in permille; rotation in degrees
// (clockwise positive, unwrapped); opacity 0 to 1 of the element's strongest frame.
export type Motion = {
  channel: keyof typeof THRESHOLD;
  fromS: number;
  toS: number;
  from: number | [number, number];
  to: number | [number, number];
  easing: Easing;
};
export type Element = {
  colour: string;
  role?: string;
  // Box [x0, y0, x1, y1], centroid and area in permille of the frame, at the track's largest frame (atS).
  box: Box;
  centroid: [number, number];
  area: number;
  atS: number;
  fromS: number;
  toS: number;
  keys: ElementKey[];
  easing?: Easing;
  // Dots in a grid element (most seen at once).
  count?: number;
  // Degrees at atS, from an off-centre mark (360) or the long axis (180); absent = not measured.
  rotation?: number;
  motions?: Motion[];
};
export type ShotElements = { shot: number; startS: number; endS: number; elements: Element[] };
export type ElementColour = { hex: string; lab: Lab; role?: string };
// Present only when measured: typical stroke width, and fine grain on the background.
export type SurfaceReading = { strokeWidthPermille?: number; grain?: true };

const round = (n: number, places: number) => {
  const f = 10 ** places;
  return Math.round(n * f) / f + 0;
};

// The compact shape the agent reads: the biggest `perShot` of each shot, without the tracking detail.
export function topElements(shots: ShotElements[], perShot = PER_SHOT): ShotElements[] {
  return shots.map((s) => ({
    ...s,
    elements: s.elements
      .slice(0, perShot)
      .map(({ rotation: _rotation, motions: _motions, ...e }) => e),
  }));
}

// Elements visible between startS and endS (times stay absolute); shots left with none are dropped.
export function elementsInRange(
  shots: ShotElements[],
  startS: number,
  endS: number,
): ShotElements[] {
  return shots.flatMap((s) => {
    const elements = s.elements.filter((e) => e.toS >= startS && e.fromS < endS);
    return elements.length ? [{ ...s, elements }] : [];
  });
}

// Frame size for the elements decode: long side ELEMENT_SIDE (or `side`), short side even, aspect kept.
export function elementsSize(
  width: number,
  height: number,
  side = ELEMENT_SIDE,
): { width: number; height: number } {
  const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));
  return width >= height
    ? { width: side, height: even((side * height) / width) }
    : { width: even((side * width) / height), height: side };
}

// 5-bit RGB cell to the nearest colour in Lab, so a pixel is labelled with one lookup.
function colourTable(colours: ElementColour[]): Uint8Array {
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

type Region = {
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
type Sample = {
  f: number;
  area: number;
  cx: number;
  cy: number;
  box: Box;
  opacity: number;
  // Angle and distance of the enclosed mark from the box centre.
  mark?: [number, number];
  axis?: number;
  count?: number;
};
type Track = { colour: number; shot: number; samples: Sample[] };

// Union-find root with path halving.
const root = (parent: Int32Array, i: number) => {
  while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
  return i;
};

export function createElementTracker(options: {
  width: number;
  height: number;
  rate: number;
  durationS: number;
  cutsS: number[];
  colours: ElementColour[];
}) {
  const { width: w, height: h, rate, durationS, cutsS, colours } = options;
  const px = w * h;
  const side = Math.max(w, h);
  const table = colourTable(colours);
  const runStart = new Int32Array(px);
  const runEnd = new Int32Array(px);
  const runRow = new Int32Array(px);
  const runParent = new Int32Array(px);
  const runColour = new Uint8Array(px);
  // Pixel edges each run shares with its own colour in the row above.
  const runShared = new Int32Array(px);
  const strokes: { shot: number; px: number }[] = [];
  const grains: { shot: number; grainy: boolean }[] = [];
  const coverage = new Float64Array(colours.length);
  const rgbOf = colours.map((c) =>
    [1, 3, 5].map((i) => Number.parseInt(c.hex.slice(i, i + 2), 16)),
  );
  // Per-frame scratch: which group each pixel belongs to (index + 1), and the hole flood fill.
  const label = new Int32Array(px);
  const seen = new Int32Array(px);
  const stack = new Int32Array(px);
  let stamp = 0;
  const gap = GROUP_GAP * side;
  const jump2 = (MAX_JUMP * side) ** 2;
  const fast2 = (FAST_JUMP * side) ** 2;
  const minArea = Math.max(1, SPECK_SHARE * px);
  const minRegion = Math.max(1, FRINGE_SHARE * px);
  const tracks: Track[] = [];
  let open: Track[] = [];
  let frame = 0;
  let shot = 0;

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

  // The frame's most common colour is its background, never an element (lowest index on a tie).
  function groundColour(): number {
    let ground = 0;
    for (let c = 1; c < colours.length; c++) if (coverage[c]! > coverage[ground]!) ground = c;
    return ground;
  }

  // Background, fringe and plate regions are not elements.
  function isElementRegion(g: Region, ground: number): boolean {
    const edges = +(g.x0 === 0) + +(g.y0 === 0) + +(g.x1 === w) + +(g.y1 === h);
    return (
      g.colour !== ground &&
      g.area >= minRegion &&
      g.area <= PLATE_SHARE * px &&
      edges < PLATE_EDGES
    );
  }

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

  // Takes evenly spaced small same-colour dots out of the list, one group per grid.
  function dotGrids(list: Region[]): { grids: Region[]; rest: Region[] } {
    const limit = DOT_SIDE * side;
    const pitch = DOT_PITCH * side;
    const dots = list
      .filter((r) => r.x1 - r.x0 <= limit && r.y1 - r.y0 <= limit)
      .slice(0, DOT_LIMIT);
    const grids: Region[] = [];
    const taken = new Set<Region>();
    if (dots.length >= DOT_MIN) {
      const alike = (a: number, b: number) => Math.abs(a - b) <= Math.max(2, 0.35 * Math.max(a, b));
      const same = (a: Region, b: Region) =>
        alike(a.x1 - a.x0, b.x1 - b.x0) && alike(a.y1 - a.y0, b.y1 - b.y0);
      // Only dots within reach in x and y are compared; a link is never longer than 1.75 pitches.
      const reach = 1.75 * pitch;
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
          if (dy > reach || dy < -reach || !same(a, b)) continue;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d > reach) continue;
          pairs.push([i, j, d]);
          if (d < near[i]!) near[i] = d;
          if (d < near[j]!) near[j] = d;
        }
      }
      const parent = Int32Array.from(dots, (_, i) => i);
      for (const [i, j, d] of pairs) {
        const lo = Math.min(near[i]!, near[j]!);
        const hi = Math.max(near[i]!, near[j]!);
        // 1.75 takes in the other axis of an uneven grid.
        if (hi <= pitch && hi <= 1.25 * lo && d <= 1.75 * lo)
          parent[root(parent, j)] = root(parent, i);
      }
      const clusters = new Map<number, Region[]>();
      dots.forEach((d, i) => {
        const k = root(parent, i);
        const c = clusters.get(k);
        if (c) c.push(d);
        else clusters.set(k, [d]);
      });
      for (const c of clusters.values()) {
        if (c.length < DOT_MIN) continue;
        const grid = { ...c[0]!, roots: [...c[0]!.roots], count: c.length };
        for (const d of c.slice(1)) absorb(grid, d);
        const uses = (colour: number) => c.filter((d) => d.colour === colour).length;
        grid.colour = c
          .map((d) => d.colour)
          .reduce((a, b) => (uses(b) > uses(a) || (uses(b) === uses(a) && b < a) ? b : a));
        for (const d of c) taken.add(d);
        grids.push(grid);
      }
    }
    return { grids, rest: list.filter((r) => !taken.has(r)) };
  }

  function sampleStrokes(list: Region[]) {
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
  function sampleGrain(rgb: Uint8Array, ground: number) {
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

  // Elements of one frame, largest first; raster order breaks ties.
  function regions(rgb: Uint8Array): { list: Region[]; ground: number; runs: number } {
    coverage.fill(0);
    const runs = labelRuns(rgb);
    const ground = groundColour();
    const found = collectRegions(runs).filter((g) => isElementRegion(g, ground));
    sampleStrokes(found);
    const { grids, rest } = dotGrids(found);
    // Stable sort, so raster order breaks area ties.
    const capped = rest.sort((a, b) => b.area - a.area).slice(0, MAX_REGIONS);
    const list = [...groups(capped), ...grids.filter((g) => g.area >= minArea)];
    return { list: list.sort((a, b) => b.area - a.area), ground, runs };
  }

  // How much of each group's colour (against the background) its pixels carry, 0 to 1.
  function opacities(rgb: Uint8Array, list: Region[], ground: number, runs: number): number[] {
    const owner = new Map<number, number>();
    list.forEach((g, i) => g.roots.forEach((r) => owner.set(r, i)));
    const sum = new Float64Array(list.length);
    const bg = rgbOf[ground]!;
    label.fill(0);
    for (let k = 0; k < runs; k++) {
      const i = owner.get(root(runParent, k));
      if (i === undefined) continue;
      const to = rgbOf[runColour[k]!]!;
      const d = [to[0]! - bg[0]!, to[1]! - bg[1]!, to[2]! - bg[2]!] as const;
      const len = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
      const row = runRow[k]! * w;
      for (let at = row + runStart[k]!; at < row + runEnd[k]!; at++) {
        label[at] = i + 1;
        const p = at * 3;
        const mix =
          ((rgb[p]! - bg[0]!) * d[0] +
            (rgb[p + 1]! - bg[1]!) * d[1] +
            (rgb[p + 2]! - bg[2]!) * d[2]) /
          len;
        sum[i]! += mix < 0 ? 0 : mix > 1 ? 1 : mix;
      }
    }
    return list.map((g, i) => sum[i]! / g.area);
  }

  // Centroid of the pixels a shape encloses (a hole or another colour), as angle and distance from its
  // box centre; undefined when there is none or it sits in the middle.
  function enclosedMark(g: Region, id: number): [number, number] | undefined {
    stamp++;
    let top = 0;
    const visit = (at: number) => {
      if (label[at] === id || seen[at] === stamp) return;
      seen[at] = stamp;
      stack[top++] = at;
    };
    for (let x = g.x0; x < g.x1; x++) {
      visit(g.y0 * w + x);
      visit((g.y1 - 1) * w + x);
    }
    for (let y = g.y0; y < g.y1; y++) {
      visit(y * w + g.x0);
      visit(y * w + g.x1 - 1);
    }
    while (top > 0) {
      const at = stack[--top]!;
      const x = at % w;
      const y = (at - x) / w;
      if (x > g.x0) visit(at - 1);
      if (x + 1 < g.x1) visit(at + 1);
      if (y > g.y0) visit(at - w);
      if (y + 1 < g.y1) visit(at + w);
    }
    let n = 0;
    let sx = 0;
    let sy = 0;
    for (let y = g.y0; y < g.y1; y++)
      for (let x = g.x0; x < g.x1; x++) {
        const at = y * w + x;
        if (label[at] === id || seen[at] === stamp) continue;
        n++;
        sx += x;
        sy += y;
      }
    if (n < Math.max(4, 0.02 * g.area)) return;
    const dx = sx / n + 0.5 - (g.x0 + g.x1) / 2;
    const dy = sy / n + 0.5 - (g.y0 + g.y1) / 2;
    const d = Math.hypot(dx, dy);
    if (d < Math.max(2, (MARK_OFFSET * Math.min(g.x1 - g.x0, g.y1 - g.y0)) / 2)) return;
    return [(Math.atan2(dy, dx) * 180) / Math.PI, d];
  }

  // Long-axis angle from the pixel moments, only for a clearly elongated shape.
  function longAxis(g: Region): number | undefined {
    const mx = g.sx / g.area;
    const my = g.sy / g.area;
    const xx = g.sxx / g.area - mx * mx;
    const yy = g.syy / g.area - my * my;
    const xy = g.sxy / g.area - mx * my;
    const spread = Math.hypot(xx - yy, 2 * xy);
    const short = (xx + yy - spread) / 2;
    if (short <= 0 || (xx + yy + spread) / 2 < AXIS_RATIO * short) return;
    return (Math.atan2(2 * xy, xx - yy) * 90) / Math.PI;
  }

  // Same-colour regions within the gap become one group; kept in the order of their largest region.
  function groups(list: Region[]): Region[] {
    const parent = Int32Array.from(list, (_, i) => i);
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (a.colour !== b.colour) continue;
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

  function push(rgb: Uint8Array) {
    const f = frame++;
    const t = f / rate;
    let now = 0;
    // Cuts are rounded to 3 dp, so a frame on a cut may sit a hair before it.
    while (now < cutsS.length && cutsS[now]! <= t + 0.0005) now++;
    // A cut closes every track.
    if (now !== shot) [open, shot] = [[], now];
    open = open.filter((tr) => tr.samples.at(-1)!.f >= f - 1 - MAX_MISSED);
    const { list, ground, runs } = regions(rgb);
    if (f % GRAIN_EVERY === 0) sampleGrain(rgb, ground);
    const alpha = opacities(rgb, list, ground, runs);
    const found = list.map((g, i) => {
      const sample: Sample = {
        f,
        area: g.area,
        cx: g.sx / g.area + 0.5,
        cy: g.sy / g.area + 0.5,
        box: [g.x0, g.y0, g.x1, g.y1],
        opacity: alpha[i]!,
        ...(g.count && { count: g.count }),
      };
      if (g.roots.length === 1 && Math.min(g.x1 - g.x0, g.y1 - g.y0) >= ROTATE_SIDE) {
        const mark = enclosedMark(g, i + 1);
        const axis = longAxis(g);
        if (mark) sample.mark = mark;
        if (axis !== undefined) sample.axis = axis;
      }
      return { colour: g.colour, sample };
    });
    link(found, f);
  }

  // Each group joins the nearest open track of its colour; what is left may make one fast jump.
  function link(found: { colour: number; sample: Sample }[], f: number) {
    const taken = new Set<Track>();
    const linked = new Set<Sample>();
    const join = (reach2: number, fits: (area: number, last: Sample, tr: Track) => boolean) => {
      for (const { colour, sample } of found) {
        if (linked.has(sample)) continue;
        let best: Track | undefined;
        let bestD = reach2;
        for (const tr of open) {
          if (taken.has(tr)) continue;
          const last = tr.samples.at(-1)!;
          if (tr.colour !== colour && !(sample.count && last.count)) continue;
          const d = (last.cx - sample.cx) ** 2 + (last.cy - sample.cy) ** 2;
          if (d <= bestD && fits(sample.area, last, tr)) [best, bestD] = [tr, d];
        }
        if (!best) continue;
        best.samples.push(sample);
        taken.add(best);
        linked.add(sample);
      }
    };
    join(jump2, () => true);
    // Only a track seen on the last frame, so a new element elsewhere isn't taken for a gone one.
    join(
      fast2,
      (area, last) =>
        last.f === f - 1 && Math.max(area, last.area) <= FAST_RATIO * Math.min(area, last.area),
    );
    for (const { colour, sample } of found) {
      if (linked.has(sample)) continue;
      const tr = { colour, shot, samples: [sample] };
      tracks.push(tr);
      open.push(tr);
      taken.add(tr);
    }
  }

  const permille = (v: number, of: number) => Math.round((v * 1000) / of);
  const boxPermille = (b: Box): Box => [
    permille(b[0], w),
    permille(b[1], h),
    permille(b[2], w),
    permille(b[3], h),
  ];
  const time = (f: number) => round(f / rate, 3);

  // Unwrapped angle per sample: an enclosed mark at a steady distance, else the long axis.
  function angles(s: Sample[]): { at: Sample; deg: number }[] | undefined {
    const unwrap = (read: { at: Sample; deg: number }[], turn: number) => {
      for (let i = 1; i < read.length; i++)
        read[i]!.deg -= turn * Math.round((read[i]!.deg - read[i - 1]!.deg) / turn);
      return read;
    };
    const marked = s.filter((x) => x.mark);
    if (marked.length >= ROTATE_SHARE * s.length) {
      const dist = marked.map((x) => x.mark![1]).sort((a, b) => a - b);
      const mid = dist[dist.length >> 1]!;
      const off = dist.filter((d) => Math.abs(d - mid) > Math.max(1.5, 0.2 * mid)).length;
      if (off <= (1 - ROTATE_SHARE) * dist.length)
        return unwrap(
          marked.map((at) => ({ at, deg: at.mark![0] })),
          360,
        );
    }
    const long = s.filter((x) => x.axis !== undefined);
    if (long.length >= ROTATE_SHARE * s.length)
      return unwrap(
        long.map((at) => ({ at, deg: at.axis! })),
        180,
      );
    return undefined;
  }

  // The span where a channel changes and the curve that fits its progress from start to end value.
  function motion(
    channel: Motion["channel"],
    series: { f: number; v: number[] }[],
    places: number,
    // Box sizes beside a position series.
    sizes?: number[][],
  ): Motion | undefined {
    const limit = THRESHOLD[channel];
    const differs = (a: number[], b: number[], by: number = limit) =>
      a.some((v, i) => Math.abs(v - b[i]!) > by);
    const startAt = series.findIndex((x) => differs(x.v, series[0]!.v));
    if (startAt < 0) return;
    let endAt = series.length - 1;
    while (endAt > 0 && !differs(series[endAt]!.v, series.at(-1)!.v)) endAt--;
    // The threshold finds the change; the span then widens to where it really starts and ends.
    let a = Math.max(0, startAt - 1);
    while (a > 0 && differs(series[a]!.v, series[0]!.v, limit / 3)) a--;
    let b = Math.max(a, Math.min(series.length - 1, endAt + 1));
    while (b < series.length - 1 && differs(series[b]!.v, series.at(-1)!.v, limit / 3)) b++;
    const span = series.slice(a, b + 1);
    const from = span[0]!;
    const to = span.at(-1)!;
    const step = to.v.map((v, i) => v - from.v[i]!);
    const length = step.reduce((n, v) => n + v * v, 0);
    const dur = to.f - from.f;
    const value = (v: number[]) =>
      v.length === 1 ? round(v[0]!, places) : ([v[0]!, v[1]!].map((n) => round(n, places)) as Box2);
    let easing: Easing =
      length <= limit * limit || dur === 0
        ? "linear"
        : fitEasing(
            span.map((x) => x.v.reduce((n, v, i) => n + (v - from.v[i]!) * step[i]!, 0) / length),
            span.map((x) => (x.f - from.f) / dur),
          );
    // A slow drift after the move hides its overshoot from the one-curve fit.
    if (
      sizes &&
      easing !== "bounce" &&
      springsBack(
        span.map((x) => x.v),
        sizes.slice(a, b + 1),
      )
    )
      easing = "back-out";
    return {
      channel,
      fromS: time(from.f),
      toS: time(to.f),
      from: value(from.v),
      to: value(to.v),
      // Out and back ends where it began: there is no progress to fit, so it reads linear.
      easing,
    };
  }

  // Whether the centre passes a point on its way, then comes back and stays short of it for a while.
  function springsBack(path: number[][], sizes: number[][]): boolean {
    const first = path[0]!;
    const way = path.at(-1)!.map((v, i) => v - first[i]!);
    const length = Math.hypot(...way);
    if (length <= THRESHOLD.position) return false;
    const along = path.map((v) => v.reduce((n, x, i) => n + (x - first[i]!) * way[i]!, 0) / length);
    const half = SPRING_WINDOW >> 1;
    const median = (values: number[]) =>
      values.map((_, i) => {
        const near = values.slice(Math.max(0, i - half), i + half + 1).sort((a, b) => a - b);
        return near[near.length >> 1]!;
      });
    const smooth = median(along);
    const [wide, high] = [0, 1].map((k) => median(sizes.map((v) => v[k]!)));
    const holds = (side: number[], i: number, j: number) =>
      Math.max(side[i]!, side[j]!) <= SPRING_SIZE * Math.min(side[i]!, side[j]!);
    let top = 0;
    for (let i = 1; i < smooth.length; i++) {
      const peak = smooth[top]!;
      const v = smooth[i]!;
      if (v > peak) top = i;
      // It must have gone somewhere first, and still be past its start after returning.
      else if (peak - v >= SPRING_BACK && v > THRESHOLD.position)
        if (holds(wide!, top, i) && holds(high!, top, i)) return true;
    }
    return false;
  }

  function element(tr: Track): Element {
    const s = tr.samples;
    let peak = s[0]!;
    for (const x of s) if (x.area > peak.area) peak = x;
    const boxes = s.map((x) => boxPermille(x.box));
    const differs = (a: Box, b: Box) => a.some((v, i) => Math.abs(v - b[i]!) > MOVE_PERMILLE);
    const first = boxes[0]!;
    const last = boxes.at(-1)!;
    const startAt = boxes.findIndex((b) => differs(b, first));
    const colour = colours[tr.colour]!;
    const out: Element = {
      colour: colour.hex,
      ...(colour.role && { role: colour.role }),
      box: boxPermille(peak.box),
      centroid: [permille(peak.cx, w), permille(peak.cy, h)],
      area: permille(peak.area, px),
      atS: time(peak.f),
      fromS: time(s[0]!.f),
      toS: time(s.at(-1)!.f),
      keys: [],
    };
    const count = Math.max(...s.map((x) => x.count ?? 0));
    if (count) out.count = count;
    const turns = angles(s);
    if (turns) {
      const near = turns.reduce((n, x) =>
        Math.abs(x.at.f - peak.f) < Math.abs(n.at.f - peak.f) ? x : n,
      );
      out.rotation = round(near.deg, 1);
    }
    const strongest = Math.max(...s.map((x) => x.opacity)) || 1;
    const motions = [
      motion(
        "position",
        s.map((x, i) => ({
          f: x.f,
          v: [(boxes[i]![0] + boxes[i]![2]) / 2, (boxes[i]![1] + boxes[i]![3]) / 2],
        })),
        0,
        boxes.map((b) => [b[2] - b[0], b[3] - b[1]]),
      ),
      motion(
        "size",
        s.map((x, i) => ({
          f: x.f,
          v: [boxes[i]![2] - boxes[i]![0], boxes[i]![3] - boxes[i]![1]],
        })),
        0,
      ),
      turns &&
        motion(
          "rotation",
          turns.map((x) => ({ f: x.at.f, v: [x.deg] })),
          1,
        ),
      motion(
        "opacity",
        s.map((x) => ({ f: x.f, v: [x.opacity / strongest] })),
        2,
      ),
    ].filter((m): m is Motion => !!m);
    if (motions.length) out.motions = motions;
    const easing = easingFrom(motions);
    if (easing) out.easing = easing;
    const picks = [0, s.length - 1];
    if (startAt >= 0) {
      let endAt = boxes.length - 1;
      while (endAt > 0 && !differs(boxes[endAt]!, last)) endAt--;
      const a = Math.max(0, startAt - 1);
      const b = Math.max(a, Math.min(s.length - 1, endAt + 1));
      const midF = (s[a]!.f + s[b]!.f) / 2;
      let mid = a;
      for (let i = a; i <= b; i++)
        if (Math.abs(s[i]!.f - midF) < Math.abs(s[mid]!.f - midF)) mid = i;
      picks.push(a, mid, b);
    }
    out.keys = [...new Set(picks)]
      .sort((x, y) => x - y)
      .slice(0, MAX_KEYS)
      .map((i) => ({ t: time(s[i]!.f), box: boxes[i]! }));
    return out;
  }

  // The easing of whichever changes more, centre travel or box size (in pixels).
  function easingFrom(motions: Motion[]): Easing | undefined {
    const change = (m: Motion) => {
      const [from, to] = [m.from as Box2, m.to as Box2];
      const x = ((to[0] - from[0]) * w) / 1000;
      const y = ((to[1] - from[1]) * h) / 1000;
      return m.channel === "position" ? Math.hypot(x, y) : Math.abs(x + y);
    };
    const moved = motions.find((m) => m.channel === "position");
    const grew = motions.find((m) => m.channel === "size");
    if (moved && grew) return (change(moved) >= change(grew) ? moved : grew).easing;
    return (moved ?? grew)?.easing;
  }

  // A track that stops and restarts a few frames later at the same place and size is one element.
  function rejoined(list: Track[]): Track[] {
    const out: Track[] = [];
    const near2 = (REJOIN_DISTANCE * side) ** 2;
    // Tracks were created in start order.
    for (const tr of list) {
      const first = tr.samples[0]!;
      let best: Track | undefined;
      let bestD = near2;
      for (const earlier of out) {
        const last = earlier.samples.at(-1)!;
        const missed = first.f - last.f - 1;
        if (earlier.colour !== tr.colour || earlier.shot !== tr.shot) continue;
        if (missed < 0 || missed > REJOIN_FRAMES) continue;
        if (Math.max(first.area, last.area) > REJOIN_RATIO * Math.min(first.area, last.area))
          continue;
        const d = (last.cx - first.cx) ** 2 + (last.cy - first.cy) ** 2;
        if (d <= bestD) [best, bestD] = [earlier, d];
      }
      if (best) best.samples.push(...tr.samples);
      else out.push({ ...tr, samples: [...tr.samples] });
    }
    return out;
  }

  function finish(): ShotElements[] {
    const edges = [0, ...cutsS, durationS];
    const out: ShotElements[] = [];
    const joined = rejoined(tracks);
    for (let k = 0; k + 1 < edges.length; k++) {
      const kept = joined
        .filter((tr) => tr.shot === k && tr.samples.length >= MIN_FRAMES)
        .map((tr) => ({ tr, peak: Math.max(...tr.samples.map((x) => x.area)) }))
        // Biggest first; earlier start, then lower colour index, break ties.
        .sort(
          (a, b) =>
            b.peak - a.peak || a.tr.samples[0]!.f - b.tr.samples[0]!.f || a.tr.colour - b.tr.colour,
        );
      if (kept.length === 0) continue;
      out.push({
        shot: k,
        startS: round(edges[k]!, 3),
        endS: round(edges[k + 1]!, 3),
        elements: kept.map(({ tr }) => element(tr)),
      });
    }
    return out;
  }

  return { size: { width: w, height: h }, frameBytes: px * 3, push, finish, surface };
}

type Box2 = [number, number];

// Squares of 0 to n summed; 0 for n = -1.
const squares = (n: number) => (n * (n + 1) * (2 * n + 1)) / 6;

// CSS/Penner back-out overshoot and bounce.
const BACK = 1.70158;
function bounce(u: number): number {
  const [n, d] = [7.5625, 2.75];
  if (u < 1 / d) return n * u * u;
  if (u < 2 / d) return n * (u - 1.5 / d) ** 2 + 0.75;
  if (u < 2.5 / d) return n * (u - 2.25 / d) ** 2 + 0.9375;
  return n * (u - 2.625 / d) ** 2 + 0.984375;
}

const CURVES: [Easing, (u: number) => number][] = [
  ["linear", (u) => u],
  ["ease-in", (u) => u * u],
  ["ease-out", (u) => 1 - (1 - u) ** 2],
  ["ease-in-out", (u) => u * u * (3 - 2 * u)],
  ["back-out", (u) => 1 + (BACK + 1) * (u - 1) ** 3 + BACK * (u - 1) ** 2],
  ["bounce", bounce],
];

// How far (0 to 1) a curve has got at time u (0 to 1).
export const progressAt = (easing: Easing, u: number): number =>
  CURVES.find(([name]) => name === easing)![1](Math.min(1, Math.max(0, u)));

// The curve that best fits progress (0 to 1) at times (0 to 1), by least squares.
export function fitEasing(progress: number[], times: number[]): Easing {
  let best: Easing = "linear";
  let bestErr = Infinity;
  for (const [name, curve] of CURVES) {
    let err = 0;
    progress.forEach((p, i) => (err += (p - curve(times[i]!)) ** 2));
    // Rounded so float noise can't flip a tie; ties keep the earlier name.
    err = round(err, 9);
    if (err < bestErr) [best, bestErr] = [name, err];
  }
  return best;
}
