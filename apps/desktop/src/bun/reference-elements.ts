// Flat-colour elements per reference shot (LOOK-17, decision (a) in docs/research/reference-motion.md):
// each small frame is labelled with the measure's colours, cut into 4-connected regions, nearby
// same-colour regions grouped, and groups linked frame to frame by nearest centroid inside a shot.
import { rgbToLab, type Lab } from "./reference-colour";

// Long side of the frames the elements pass reads.
export const ELEMENT_SIDE = 480;
// A region over this share of the frame, or touching 3+ edges, is a background plate.
const PLATE_SHARE = 0.4;
const PLATE_EDGES = 3;
// Regions under this share of the frame are anti-aliasing fringes; groups under the speck share are noise.
// A ring dot on the template is about 15 px of 480x270, so the fringe floor sits well below it.
const FRINGE_SHARE = 0.00004;
const SPECK_SHARE = 0.0005;
const MAX_REGIONS = 64;
// Same-colour regions whose boxes are this close (share of the long side) are one element, so a ring of dots
// stays whole. Tuned on the template: its dot ring has 9-23 px gaps at 480 wide; 0.04 merges its tile icon
// with nearby lines.
const GROUP_GAP = 0.035;
// Furthest a centroid may jump between linked frames (share of the long side).
const MAX_JUMP = 0.12;
// A track may miss this many frames and still continue.
const MAX_MISSED = 1;
const MIN_FRAMES = 3;
const PER_SHOT = 8;
const MAX_KEYS = 5;
// Box change (permille) that counts as moving.
const MOVE_PERMILLE = 2;

export type Easing = "linear" | "ease-in" | "ease-out" | "ease-in-out";
export type Box = [number, number, number, number];
export type ElementKey = { t: number; box: Box };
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
};
export type ShotElements = { shot: number; startS: number; endS: number; elements: Element[] };
export type ElementColour = { hex: string; lab: Lab; role?: string };

const round = (n: number, places: number) => {
  const f = 10 ** places;
  return Math.round(n * f) / f + 0;
};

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
};
type Sample = { f: number; area: number; cx: number; cy: number; box: Box };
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
  const coverage = new Float64Array(colours.length);
  const gap = GROUP_GAP * side;
  const jump2 = (MAX_JUMP * side) ** 2;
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
        coverage[c]! += x - s;
        // Runs above that overlap this one (4-connected) and share its colour join its set.
        while (above < row && runEnd[above]! <= s) above++;
        for (let a = above; a < row && runStart[a]! < x; a++) {
          if (runColour[a] !== c) continue;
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
      if (!g) {
        byRoot.set(r, {
          colour: runColour[k]!,
          area: len,
          sx: ((s + e - 1) * len) / 2,
          sy: y * len,
          x0: s,
          y0: y,
          x1: e,
          y1: y + 1,
        });
        continue;
      }
      g.area += len;
      g.sx += ((s + e - 1) * len) / 2;
      g.sy += y * len;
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

  // Element regions of one frame, largest first; raster order breaks ties.
  function regions(rgb: Uint8Array): Region[] {
    coverage.fill(0);
    const n = labelRuns(rgb);
    const ground = groundColour();
    return collectRegions(n)
      .filter((g) => isElementRegion(g, ground))
      .map((r, i) => ({ r, i }))
      .sort((a, b) => b.r.area - a.r.area || a.i - b.i)
      .slice(0, MAX_REGIONS)
      .map(({ r }) => r);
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
      if (!g) merged.set(k, { ...r });
      else {
        g.area += r.area;
        g.sx += r.sx;
        g.sy += r.sy;
        g.x0 = Math.min(g.x0, r.x0);
        g.y0 = Math.min(g.y0, r.y0);
        g.x1 = Math.max(g.x1, r.x1);
        g.y1 = Math.max(g.y1, r.y1);
      }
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
    const taken = new Set<Track>();
    for (const g of groups(regions(rgb))) {
      const cx = g.sx / g.area + 0.5;
      const cy = g.sy / g.area + 0.5;
      let best: Track | undefined;
      let bestD = jump2;
      for (const tr of open) {
        if (tr.colour !== g.colour || taken.has(tr)) continue;
        const last = tr.samples.at(-1)!;
        const d = (last.cx - cx) ** 2 + (last.cy - cy) ** 2;
        if (d <= bestD) [best, bestD] = [tr, d];
      }
      const sample = { f, area: g.area, cx, cy, box: [g.x0, g.y0, g.x1, g.y1] as Box };
      if (best) best.samples.push(sample);
      else {
        best = { colour: g.colour, shot, samples: [sample] };
        tracks.push(best);
        open.push(best);
      }
      taken.add(best);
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
      out.easing = easingOf(s.slice(a, b + 1));
    }
    out.keys = [...new Set(picks)]
      .sort((x, y) => x - y)
      .slice(0, MAX_KEYS)
      .map((i) => ({ t: time(s[i]!.f), box: boxes[i]! }));
    return out;
  }

  function finish(): ShotElements[] {
    const edges = [0, ...cutsS, durationS];
    const out: ShotElements[] = [];
    for (let k = 0; k + 1 < edges.length; k++) {
      const kept = tracks
        .filter((tr) => tr.shot === k && tr.samples.length >= MIN_FRAMES)
        .map((tr) => ({ tr, peak: Math.max(...tr.samples.map((x) => x.area)) }))
        // Biggest first; earlier start, then lower colour index, break ties.
        .sort(
          (a, b) =>
            b.peak - a.peak || a.tr.samples[0]!.f - b.tr.samples[0]!.f || a.tr.colour - b.tr.colour,
        )
        .slice(0, PER_SHOT);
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

  return { size: { width: w, height: h }, frameBytes: px * 3, push, finish };
}

const CURVES: [Easing, (u: number) => number][] = [
  ["linear", (u) => u],
  ["ease-in", (u) => u * u],
  ["ease-out", (u) => 1 - (1 - u) ** 2],
  ["ease-in-out", (u) => u * u * (3 - 2 * u)],
];

// Progress of whichever changes more over the span (centroid travel or box size), fitted to each curve by least squares.
function easingOf(span: Sample[]): Easing {
  const a = span[0]!;
  const z = span.at(-1)!;
  const size = (x: Sample) => x.box[2] - x.box[0] + x.box[3] - x.box[1];
  const travel = (x: Sample) => Math.hypot(x.cx - a.cx, x.cy - a.cy);
  const moved = travel(z);
  const grew = size(z) - size(a);
  const [q, total] =
    moved >= Math.abs(grew) ? [travel, moved] : [(x: Sample) => size(x) - size(a), grew];
  const dur = z.f - a.f;
  if (total === 0 || dur === 0) return "linear";
  return fitEasing(
    span.map((x) => q(x) / total),
    span.map((x) => (x.f - a.f) / dur),
  );
}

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
