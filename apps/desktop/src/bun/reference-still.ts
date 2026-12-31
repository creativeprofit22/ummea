// What changes in place in a stretch of video (READ-2, docs/research/analysis.md): drift after landing, colour
// changing inside a thing that stays, and a changing background. Notes, never a score. What can't be told is
// said, so silence is never taken for stillness.
import { fitSimilarity, type Step } from "./reference-camera";
import { round } from "./reference-colour";
import type { Box } from "./reference-elements";

// Longer shots are averaged into this many pictures, which also calms grain.
const MAX_LOOKS = 60;
const MIN_LOOKS = 6;
const MIN_SHOT_S = 0.25;
const CELL = 8;
// An edge: a grey step across two pixels, and this many times the flicker.
const EDGE_LEVEL = 16;
const EDGE_NOISE = 8;
// Things followed from each starting picture, and blocks followed on each.
const MAX_THINGS = 12;
const MAX_BLOCKS = 80;
const BLOCK_HALF = 8;
const BLOCK_STEP = 8;
const MATCH = 0.9;
// Largest typical miss of the blocks from one move (px): far under fitSimilarity's own limit.
const MAX_MISS = 0.35;
// Share of a thing's blocks that must move as one.
const MIN_AGREE = 0.7;
// Faster than this share of the long side a second is a move, not drift.
const SLOW_PER_S = 0.03;
// Smallest drift, in px at 480 wide, and times its own jitter.
const MIN_DRIFT = 0.6;
const DRIFT_NOISE = 6;
// Colour distances are straight RGB distances.
const MIN_COLOUR = 24;
const MIN_GROUND = 7;
const COLOUR_NOISE = 8;
const STEP_GROUND = 16;
const STEP_S = 0.25;
const TINT = 0.3;
// A pixel this far from the ground belongs to the thing.
const INK = 60;

export type InPlace =
  | {
      kind: "drift";
      box: Box;
      fromS: number;
      toS: number;
      // Per cent bigger or smaller, shift of the centre in permille of width and height, degrees clockwise.
      sizePercent: number;
      shift: [number, number];
      turn: number;
      // It was moving fast until fromS.
      afterLanding: boolean;
    }
  | {
      kind: "colour";
      box: Box;
      fromS: number;
      toS: number;
      from: string;
      to: string;
      how: string;
    }
  | {
      kind: "background";
      box: Box;
      fromS: number;
      toS: number;
      from: string;
      to: string;
      share: number;
    };

// Where and when one of the three was read, whether or not anything changed there.
export type Covered = { kind: InPlace["kind"]; box: Box; fromS: number; toS: number };

export type StillReading = {
  inPlace: InPlace[];
  read: Covered[];
  notRead: string[];
  // Smaller changes than these can't be seen here: movement in permille of the long side, colour inside
  // things and background as RGB distances.
  smallest: { drift: number; colour: number; background: number };
};

type Size = { width: number; height: number };
type Look = { luma: Float32Array; rgb: Uint8Array; edges: Float32Array; cells: Float32Array };
type Thing = { cells: number[]; x0: number; y0: number; x1: number; y1: number };
type Follow = { from: number; to: number; steps: (Step | null)[] };

const NONE: Step = { a: 0, b: 0, tx: 0, ty: 0 };
const median = (values: number[]) =>
  values.length ? values.sort((p, q) => p - q)[values.length >> 1]! : 0;
const hexOf = (c: readonly number[]) =>
  `#${c
    .map((v) =>
      Math.min(255, Math.max(0, Math.round(v)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
const apart = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) =>
  Math.hypot(a[i]! - b[j]!, a[i + 1]! - b[j + 1]!, a[i + 2]! - b[j + 2]!);

function takeLook(frames: Uint8Array[], { width, height }: Size): Look {
  const pixels = width * height;
  const cols = Math.floor(width / CELL);
  const rows = Math.floor(height / CELL);
  const rgb = new Uint8Array(pixels * 3);
  const luma = new Float32Array(pixels);
  const n = frames.length;
  for (let i = 0; i < pixels * 3; i++) {
    let sum = 0;
    for (const f of frames) sum += f[i]!;
    rgb[i] = Math.round(sum / n);
    luma[(i / 3) | 0]! += (sum / n) * (i % 3 === 0 ? 0.299 : i % 3 === 1 ? 0.587 : 0.114);
  }
  const edges = new Float32Array(cols * rows);
  const cells = new Float32Array(cols * rows * 3);
  for (let cy = 0; cy < rows; cy++)
    for (let cx = 0; cx < cols; cx++) {
      const c = cy * cols + cx;
      for (let y = cy * CELL; y < (cy + 1) * CELL; y++)
        for (let x = cx * CELL; x < (cx + 1) * CELL; x++) {
          const p = y * width + x;
          for (let k = 0; k < 3; k++) cells[c * 3 + k]! += rgb[p * 3 + k]! / (CELL * CELL);
          if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1) continue;
          const g = Math.max(
            Math.abs(luma[p + 1]! - luma[p - 1]!),
            Math.abs(luma[p + width]! - luma[p - width]!),
          );
          if (g > edges[c]!) edges[c] = g;
        }
    }
  return { luma, rgb, edges, cells };
}

// Typical flicker: how far a value sits from the middle of its neighbours in time, so steady change cancels.
function flicker(looks: Look[], pick: (l: Look) => ArrayLike<number>, stride: number): number {
  const out: number[] = [];
  const size = pick(looks[0]!).length;
  const every = Math.max(1, Math.floor(looks.length / 12));
  for (let t = 1; t + 1 < looks.length; t += every) {
    const [a, b, c] = [pick(looks[t - 1]!), pick(looks[t]!), pick(looks[t + 1]!)];
    for (let i = 0; i < size; i += stride) out.push(Math.abs(b[i]! - (a[i]! + c[i]!) / 2));
  }
  // 0.6745 turns a median into a standard deviation; 1.5 is the variance of the sum above.
  return median(out) / 0.6745 / Math.sqrt(1.5);
}

// Cells with edges, joined across gaps of one cell, so a word is one thing. Biggest first.
function thingsIn(look: Look, limit: number, cols: number, rows: number): Thing[] {
  const seen = new Uint8Array(cols * rows);
  const things: Thing[] = [];
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || look.edges[start]! < limit) continue;
    const cells = [start];
    seen[start] = 1;
    const t = { cells, x0: cols, y0: rows, x1: 0, y1: 0 };
    for (let i = 0; i < cells.length; i++) {
      const cx = cells[i]! % cols;
      const cy = (cells[i]! / cols) | 0;
      t.x0 = Math.min(t.x0, cx);
      t.x1 = Math.max(t.x1, cx + 1);
      t.y0 = Math.min(t.y0, cy);
      t.y1 = Math.max(t.y1, cy + 1);
      for (let y = Math.max(0, cy - 2); y <= Math.min(rows - 1, cy + 2); y++)
        for (let x = Math.max(0, cx - 2); x <= Math.min(cols - 1, cx + 2); x++) {
          const c = y * cols + x;
          if (seen[c] || look.edges[c]! < limit) continue;
          seen[c] = 1;
          cells.push(c);
        }
    }
    if (cells.length > 1) things.push(t);
  }
  return things.sort((a, b) => b.cells.length - a.cells.length);
}

const sample = (img: Float32Array, w: number, x: number, y: number) => {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const p = yi * w + xi;
  return (
    (img[p]! * (1 - fx) + img[p + 1]! * fx) * (1 - fy) +
    (img[p + w]! * (1 - fx) + img[p + w + 1]! * fx) * fy
  );
};

type Block = {
  x: number;
  y: number;
  // The picture, its slopes and the inverse of their products, all from the starting look.
  t: Float32Array;
  gx: Float32Array;
  gy: Float32Array;
  inv: [number, number, number];
  spread: number;
};
const SIDE = BLOCK_HALF * 2 + 1;

function blocksOf(look: Look, thing: Thing, { width, height }: Size, noise: number): Block[] {
  const out: (Block & { strength: number })[] = [];
  const margin = BLOCK_HALF + 2;
  for (
    let y = Math.max(margin, thing.y0 * CELL);
    y < Math.min(height - margin, thing.y1 * CELL + 1);
    y += BLOCK_STEP
  )
    for (
      let x = Math.max(margin, thing.x0 * CELL);
      x < Math.min(width - margin, thing.x1 * CELL + 1);
      x += BLOCK_STEP
    ) {
      const t = new Float32Array(SIDE * SIDE);
      const gx = new Float32Array(SIDE * SIDE);
      const gy = new Float32Array(SIDE * SIDE);
      let mean = 0;
      let [xx, xy, yy] = [0, 0, 0];
      for (let j = 0, i = 0; j < SIDE; j++)
        for (let k = 0; k < SIDE; k++, i++) {
          const p = (y + j - BLOCK_HALF) * width + x + k - BLOCK_HALF;
          t[i] = look.luma[p]!;
          mean += t[i]! / t.length;
          gx[i] = (look.luma[p + 1]! - look.luma[p - 1]!) / 2;
          gy[i] = (look.luma[p + width]! - look.luma[p - width]!) / 2;
          xx += gx[i]! ** 2;
          xy += gx[i]! * gy[i]!;
          yy += gy[i]! ** 2;
        }
      // The weaker direction must be clear too, or the block slides along a straight edge unseen.
      const strength = (xx + yy - Math.hypot(xx - yy, 2 * xy)) / 2 / t.length;
      if (strength < Math.max(2, 2 * noise) ** 2) continue;
      const det = xx * yy - xy * xy;
      let spread = 0;
      for (let i = 0; i < t.length; i++) spread += (t[i]! -= mean) ** 2;
      out.push({
        x,
        y,
        t,
        gx,
        gy,
        inv: [yy / det, -xy / det, xx / det],
        spread: Math.sqrt(spread),
        strength,
      });
    }
  return out.sort((a, b) => b.strength - a.strength).slice(0, MAX_BLOCKS);
}

// Where a block went, from a first guess, blind to its brightness and contrast. Null when it isn't there.
function findBlock(b: Block, luma: Float32Array, { width, height }: Size, dx: number, dy: number) {
  const s = new Float32Array(SIDE * SIDE);
  let match = 0;
  for (let round_ = 0; round_ < 12; round_++) {
    const x0 = b.x + dx - BLOCK_HALF;
    const y0 = b.y + dy - BLOCK_HALF;
    if (!(x0 >= 0 && y0 >= 0 && x0 + SIDE < width - 1 && y0 + SIDE < height - 1)) return null;
    let mean = 0;
    for (let j = 0, i = 0; j < SIDE; j++)
      for (let k = 0; k < SIDE; k++, i++)
        mean += (s[i] = sample(luma, width, x0 + k, y0 + j)) / s.length;
    let spread = 0;
    let dot = 0;
    for (let i = 0; i < s.length; i++) {
      s[i]! -= mean;
      spread += s[i]! ** 2;
      dot += s[i]! * b.t[i]!;
    }
    spread = Math.sqrt(spread);
    if (spread < 1) return null;
    match = dot / (spread * b.spread);
    const gain = b.spread / spread;
    let ex = 0;
    let ey = 0;
    for (let i = 0; i < s.length; i++) {
      const e = b.t[i]! - s[i]! * gain;
      ex += e * b.gx[i]!;
      ey += e * b.gy[i]!;
    }
    const ux = b.inv[0] * ex + b.inv[1] * ey;
    const uy = b.inv[1] * ex + b.inv[2] * ey;
    dx += ux;
    dy += uy;
    if (Math.hypot(ux, uy) < 0.005) break;
  }
  return match >= MATCH ? { x: b.x, y: b.y, dx, dy } : null;
}

const moved = (s: Step, x: number, y: number): [number, number] => [
  s.a * x - s.b * y + s.tx,
  s.b * x + s.a * y + s.ty,
];

// The thing's place in every look either way from `anchor`, always against the anchor so misses don't add up.
function follow(
  looks: Look[],
  anchor: number,
  blocks: Block[],
  size: Size,
  cx: number,
  cy: number,
): Follow {
  const steps = looks.map((): Step | null => null);
  steps[anchor] = NONE;
  const place = (t: number, guess: Step): Step | null => {
    const found = blocks.flatMap((b) => {
      const [dx, dy] = moved(guess, b.x - cx, b.y - cy);
      return findBlock(b, looks[t]!.luma, size, dx, dy) ?? [];
    });
    const enough = Math.max(6, blocks.length * MIN_AGREE);
    if (found.length < enough) return null;
    const step = fitSimilarity(found, cx, cy);
    if (!step) return null;
    const misses = found.map((f) => {
      const [dx, dy] = moved(step, f.x - cx, f.y - cy);
      return Math.hypot(f.dx - dx, f.dy - dy);
    });
    // Two things side by side, one of them moving, must not pass as one.
    if (misses.filter((m) => m <= 2 * MAX_MISS).length < enough) return null;
    return median(misses) <= MAX_MISS ? step : null;
  };
  const go = (dir: 1 | -1) => {
    let t = anchor;
    let before = NONE;
    let last = NONE;
    while (t + dir >= 0 && t + dir < looks.length) {
      const guess = {
        a: 2 * last.a - before.a,
        b: 2 * last.b - before.b,
        tx: 2 * last.tx - before.tx,
        ty: 2 * last.ty - before.ty,
      };
      const next = place(t + dir, guess) ?? place(t + dir, last);
      if (!next) break;
      t += dir;
      [before, last] = [last, next];
      steps[t] = next;
    }
    return t;
  };
  return { from: go(-1), to: go(1), steps };
}

type Shot = {
  looks: Look[];
  size: Size;
  cols: number;
  rows: number;
  at: (t: number) => number;
  stepS: number;
  edge: number;
  noise: number;
  cellNoise: number;
};

const boxOf = ({ size }: Shot, x0: number, y0: number, x1: number, y1: number): Box => [
  Math.round((Math.max(0, x0) * 1000) / size.width),
  Math.round((Math.max(0, y0) * 1000) / size.height),
  Math.round((Math.min(size.width, x1) * 1000) / size.width),
  Math.round((Math.min(size.height, y1) * 1000) / size.height),
];
const cellsBox = (shot: Shot, cells: number[]) => {
  const xs = cells.map((c) => c % shot.cols);
  const ys = cells.map((c) => (c / shot.cols) | 0);
  return boxOf(
    shot,
    Math.min(...xs) * CELL,
    Math.min(...ys) * CELL,
    (Math.max(...xs) + 1) * CELL,
    (Math.max(...ys) + 1) * CELL,
  );
};

// The four corners' shift at look t, as one list.
const corners = (thing: Thing, s: Step) => {
  const hw = ((thing.x1 - thing.x0) * CELL) / 2;
  const hh = ((thing.y1 - thing.y0) * CELL) / 2;
  return [
    [-hw, -hh],
    [hw, -hh],
    [-hw, hh],
    [hw, hh],
  ].flatMap(([x, y]) => moved(s, x!, y!));
};
const furthest = (a: number[], b: number[]) => {
  let far = 0;
  for (let i = 0; i < a.length; i += 2)
    far = Math.max(far, Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!));
  return far;
};

// The looks around `anchor` in which the thing moves slower than a move.
function slowRun(shot: Shot, thing: Thing, anchor: number, path: Follow) {
  const lag = Math.max(1, Math.round(0.1 / shot.stepS));
  const limit = SLOW_PER_S * Math.max(shot.size.width, shot.size.height) * lag * shot.stepS + 0.3;
  const spot = path.steps.map((s) => s && corners(thing, s));
  const slow = (t: number, dir: 1 | -1) => {
    const other = Math.min(path.to, Math.max(path.from, t + dir * lag));
    return furthest(spot[t]!, spot[other]!) <= (limit * Math.max(1, Math.abs(other - t))) / lag;
  };
  let [from, to] = [anchor, anchor];
  while (from > path.from && slow(from, -1)) from--;
  while (to < path.to && slow(to, 1)) to++;
  return { from, to, spot };
}

function driftOf(
  shot: Shot,
  thing: Thing,
  run: ReturnType<typeof slowRun>,
  path: Follow,
): InPlace | "back" | "shaky" | "settling" | "leaving" | null {
  const { from, to, spot } = run;
  const net = spot[to]!.map((v, i) => v - spot[from]![i]!);
  const size = Math.hypot(...net);
  const far = furthest(spot[to]!, spot[from]!);
  const along = Array.from(
    { length: to - from + 1 },
    (_, k) =>
      spot[from + k]!.reduce(
        (sum, v, i) => sum + ((v - spot[from]![i]!) * net[i]!) / (size || 1),
        0,
      ) *
      (far / (size || 1)),
  );
  const jitter =
    median(along.slice(1, -1).map((v, k) => Math.abs(v - (along[k]! + along[k + 2]!) / 2))) /
    0.6745 /
    Math.sqrt(1.5);
  const floor = Math.max(MIN_DRIFT, DRIFT_NOISE * jitter);
  let widest = 0;
  for (let t = from; t <= to; t++) widest = Math.max(widest, furthest(spot[t]!, spot[from]!));
  if (far < floor || far < 0.6 * widest) {
    if (widest >= 2 * floor) return "back";
    // Enough movement to be drift, but the shake hides whether it is.
    return far >= MIN_DRIFT && far < floor ? "shaky" : null;
  }
  // The tail of a landing is over at once, and a leaving thing only starts at the end: drift does neither.
  const half = along[along.length >> 1]!;
  if (far - half < Math.max(0.15 * far, 0.5 * MIN_DRIFT)) return "settling";
  if (half < 0.15 * far) return "leaving";
  const [a, b] = [path.steps[from]!, path.steps[to]!];
  const grow = Math.hypot(1 + b.a, b.b) / Math.hypot(1 + a.a, a.b);
  const turn = Math.atan2(b.b, 1 + b.a) - Math.atan2(a.b, 1 + a.a);
  const mid = [(thing.x0 + thing.x1) * (CELL / 2), (thing.y0 + thing.y1) * (CELL / 2)];
  const hw = ((thing.x1 - thing.x0) * CELL * (1 + b.a)) / 2;
  const hh = ((thing.y1 - thing.y0) * CELL * (1 + b.a)) / 2;
  return {
    kind: "drift",
    box: boxOf(
      shot,
      mid[0]! + b.tx - hw,
      mid[1]! + b.ty - hh,
      mid[0]! + b.tx + hw,
      mid[1]! + b.ty + hh,
    ),
    fromS: shot.at(from),
    toS: shot.at(to),
    sizePercent: round((grow - 1) * 100, 1),
    shift: [
      round(((b.tx - a.tx) * 1000) / shot.size.width, 1),
      round(((b.ty - a.ty) * 1000) / shot.size.height, 1),
    ],
    turn: round((turn * 180) / Math.PI, 1),
    afterLanding: from > path.from,
  };
}

// Mean of a cell's colour over looks t-1 to t+1.
function smoothed(cells: Float32Array[], t: number, i: number): [number, number, number] {
  const a = cells[Math.max(0, t - 1)]!;
  const b = cells[t]!;
  const c = cells[Math.min(cells.length - 1, t + 1)]!;
  return [0, 1, 2].map((k) => (a[i + k]! + b[i + k]! + c[i + k]!) / 3) as [number, number, number];
}

type Change = { cell: number; size: number; first: number; last: number };
// The two looks between which each cell's colour differs most, when that clears `floor`.
function changes(series: Float32Array[], cells: number[], floor: number): Change[] {
  const n = series.length;
  const step = Math.max(1, Math.floor(n / 20));
  return cells.flatMap((_, k) => {
    const colours = Array.from({ length: n }, (_u, t) => smoothed(series, t, k * 3));
    let best = { size: 0, first: 0, last: 0 };
    for (let i = 0; i < n; i += step)
      for (let j = i + 1; j < n; j += step) {
        const size = apart(colours[i]!, 0, colours[j]!, 0);
        if (size > best.size) best = { size, first: i, last: j };
      }
    return best.size >= floor ? [{ cell: k, ...best }] : [];
  });
}

// At an edge, more or less of the ground in the cell looks like a new colour: true when that explains the change.
function mixes(
  series: Float32Array[],
  c: Change,
  cells: Float32Array,
  ground: number,
  floor: number,
) {
  const g = [cells[ground]!, cells[ground + 1]!, cells[ground + 2]!];
  const [p, q] = [c.first, c.last].map((t) =>
    smoothed(series, t, c.cell * 3).map((v, k) => v - g[k]!),
  );
  const [a, b] = Math.hypot(...p!) > Math.hypot(...q!) ? [p!, q!] : [q!, p!];
  const len = Math.hypot(...a);
  if (len < 1) return true;
  const share = Math.max(0, b.reduce((sum, v, k) => sum + v * a[k]!, 0) / len ** 2);
  return Math.hypot(...b.map((v, k) => v - share * a[k]!)) < floor;
}

// When the change is on its way: from a tenth to nine tenths of all the colour movement.
function during(series: Float32Array[], which: number[]): [number, number] {
  const n = series.length;
  const per: number[] = [0];
  for (let t = 1; t < n; t++) {
    let sum = 0;
    for (const k of which)
      sum += apart(smoothed(series, t, k * 3), 0, smoothed(series, t - 1, k * 3), 0);
    per.push(per[t - 1]! + sum);
  }
  const total = per[n - 1]!;
  const from = per.findIndex((v) => v > total * 0.1);
  const to = per.findIndex((v) => v >= total * 0.9);
  return [Math.max(0, from - 1), to];
}

const WAYS = [
  "right",
  "down and right",
  "down",
  "down and left",
  "left",
  "up and left",
  "up",
  "up and right",
];

// Whether the colours slide across the thing: the one speed that best explains each cell's change from its
// neighbours' colours, and how much of the change it explains.
function slide(series: Float32Array[], xs: number[], ys: number[]) {
  const near = xs.map((x, i) =>
    xs.flatMap((_, j) =>
      j !== i && Math.hypot(xs[j]! - x, ys[j]! - ys[i]!) <= CELL * 3.2 ? [j] : [],
    ),
  );
  let [xx, xy, yy, xt, yt, tt, same] = [0, 0, 0, 0, 0, 0, 0];
  for (let t = 1; t < series.length; t++) {
    const mean = [0, 0, 0];
    for (let i = 0; i < xs.length; i++) {
      const now = smoothed(series, t, i * 3);
      const was = smoothed(series, t - 1, i * 3);
      let [sxx, sxy, syy] = [1, 0, 1];
      for (const j of near[i]!) {
        const [dx, dy] = [xs[j]! - xs[i]!, ys[j]! - ys[i]!];
        sxx += dx * dx;
        sxy += dx * dy;
        syy += dy * dy;
      }
      const det = sxx * syy - sxy * sxy;
      for (let k = 0; k < 3; k++) {
        let [px, py] = [0, 0];
        for (const j of near[i]!) {
          const d =
            (series[t]![j * 3 + k]! +
              series[t - 1]![j * 3 + k]! -
              series[t]![i * 3 + k]! -
              series[t - 1]![i * 3 + k]!) /
            2;
          px += d * (xs[j]! - xs[i]!);
          py += d * (ys[j]! - ys[i]!);
        }
        const gx = (syy * px - sxy * py) / det;
        const gy = (sxx * py - sxy * px) / det;
        const gt = now[k]! - was[k]!;
        mean[k]! += gt / xs.length;
        xx += gx * gx;
        xy += gx * gy;
        yy += gy * gy;
        xt += gx * gt;
        yt += gy * gt;
        tt += gt * gt;
      }
    }
    same += xs.length * mean.reduce((sum, v) => sum + v * v, 0);
  }
  // A thin row of letters says nothing about up and down: a little damping keeps that part near zero.
  const damp = 0.05 * (xx + yy) + 1e-9;
  const det = (xx + damp) * (yy + damp) - xy * xy;
  const vx = -((yy + damp) * xt - xy * yt) / det;
  const vy = -((xx + damp) * yt - xy * xt) / det;
  const left = tt + 2 * (vx * xt + vy * yt) + vx * vx * xx + 2 * vx * vy * xy + vy * vy * yy;
  return { vx, vy, explained: tt > 0 ? 1 - left / tt : 0, together: tt > 0 ? same / tt : 0 };
}

function colourOf(
  shot: Shot,
  thing: Thing,
  anchor: number,
  path: Follow,
  from: number,
  to: number,
): InPlace | "faint" | "unsteady" | null {
  const { looks, size, cols } = shot;
  const { width, height } = size;
  const cx = (thing.x0 + thing.x1) * (CELL / 2);
  const cy = (thing.y0 + thing.y1) * (CELL / 2);
  const home = looks[anchor]!;
  const cell = (x: number, y: number) =>
    (Math.min(shot.rows - 1, Math.max(0, y)) * cols + Math.min(cols - 1, Math.max(0, x))) * 3;
  // The nearest ground each way, as it may be a gradient.
  const grounds = (x: number, y: number) => [
    cell(thing.x0 - 2, y),
    cell(thing.x1 + 1, y),
    cell(x, thing.y0 - 2),
    cell(x, thing.y1 + 1),
  ];
  const parts: { x: number; y: number; ink: number[]; ground: number }[] = [];
  for (let y = thing.y0; y < thing.y1; y++)
    for (let x = thing.x0; x < thing.x1; x++) {
      const ink: number[] = [];
      const near = grounds(x, y);
      for (let py = y * CELL; py < (y + 1) * CELL; py++)
        for (let px = x * CELL; px < (x + 1) * CELL; px++) {
          const p = py * width + px;
          if (
            px > 1 &&
            py > 1 &&
            px < width - 2 &&
            py < height - 2 &&
            near.every((g) => apart(home.rgb, p * 3, home.cells, g) > INK)
          )
            ink.push(p);
        }
      if (ink.length >= 6)
        parts.push({ x: (x + 0.5) * CELL, y: (y + 0.5) * CELL, ink, ground: near[0]! });
    }
  if (parts.length < 4) return "faint";
  const steady = new Uint8Array(parts.length).fill(1);
  const series: Float32Array[] = [];
  for (let t = from; t <= to; t++) {
    const s = path.steps[t]!;
    const { rgb, luma } = looks[t]!;
    const row = new Float32Array(parts.length * 3);
    parts.forEach((part, i) => {
      // The same marks must still be there: their light and dark pattern, not their colour.
      let [ma, mb, saa, sbb, sab] = [0, 0, 0, 0, 0];
      const n = 24 * 24;
      const left = Math.min(width - 26, Math.max(1, part.x - 12));
      const top = Math.min(height - 26, Math.max(1, part.y - 12));
      for (let y = top; y < top + 24; y++)
        for (let x = left; x < left + 24; x++) {
          const [dx, dy] = moved(s, x - cx, y - cy);
          const qx = Math.min(width - 2, Math.max(0, x + dx));
          const qy = Math.min(height - 2, Math.max(0, y + dy));
          const a = home.luma[y * width + x]!;
          const b = sample(luma, width, qx, qy);
          ma += a / n;
          mb += b / n;
          saa += a * a;
          sbb += b * b;
          sab += a * b;
        }
      const [va, vb] = [saa / n - ma * ma, sbb / n - mb * mb];
      if ((va > 16 || vb > 16) && (sab / n - ma * mb) / Math.sqrt(va * vb + 1e-9) < 0.8)
        steady[i] = 0;
      for (const p of part.ink) {
        const x = p % width;
        const y = (p / width) | 0;
        const [dx, dy] = moved(s, x - cx, y - cy);
        const qx = Math.min(width - 2, Math.max(0, x + dx));
        const qy = Math.min(height - 2, Math.max(0, y + dy));
        const [xi, yi] = [Math.floor(qx), Math.floor(qy)];
        const [fx, fy] = [qx - xi, qy - yi];
        const q = (yi * width + xi) * 3;
        for (let k = 0; k < 3; k++)
          row[i * 3 + k]! +=
            ((rgb[q + k]! * (1 - fx) + rgb[q + 3 + k]! * fx) * (1 - fy) +
              (rgb[q + width * 3 + k]! * (1 - fx) + rgb[q + width * 3 + 3 + k]! * fx) * fy) /
            part.ink.length;
      }
    });
    series.push(row);
  }
  const all = parts.map((_, i) => i);
  const floor = Math.max(MIN_COLOUR, COLOUR_NOISE * shot.cellNoise);
  const full = new Set(
    parts.filter((p) => p.ink.length === CELL * CELL).map((p) => `${p.x},${p.y}`),
  );
  const inside = (p: { x: number; y: number }) =>
    [-CELL, 0, CELL].every((dx) =>
      [-CELL, 0, CELL].every((dy) => full.has(`${p.x + dx},${p.y + dy}`)),
    );
  const recoloured = changes(series, all, floor).filter(
    (c) =>
      inside(parts[c.cell]!) ||
      !mixes(series, c, looks[anchor]!.cells, parts[c.cell]!.ground, floor),
  );
  const changed = recoloured.filter((c) => steady[c.cell]);
  const enough = Math.max(4, 0.15 * parts.length);
  // Enough cells changed, but their marks did too: new colour or new marks can't be told apart.
  if (changed.length < enough) return recoloured.length >= enough ? "unsteady" : null;
  const which = changed.map((c) => c.cell);
  const best = changed.reduce((a, b) => (b.size > a.size ? b : a));
  const kept = series.map((row) =>
    Float32Array.from(which.flatMap((i) => [...row.subarray(i * 3, i * 3 + 3)])),
  );
  const flow = slide(
    kept,
    which.map((i) => parts[i]!.x),
    which.map((i) => parts[i]!.y),
  );
  const way = WAYS[(Math.round(Math.atan2(flow.vy, flow.vx) / (Math.PI / 4)) + 8) % 8]!;
  const how =
    flow.together >= 0.7
      ? "all of it at once"
      : flow.explained >= 0.3
        ? `travels ${way}`
        : "parts at different times";
  const [a, b] = during(
    kept,
    which.map((_, i) => i),
  );
  const xs = which.map((i) => parts[i]!.x);
  const ys = which.map((i) => parts[i]!.y);
  const h = CELL / 2;
  return {
    kind: "colour",
    box: boxOf(
      shot,
      Math.min(...xs) - h,
      Math.min(...ys) - h,
      Math.max(...xs) + h,
      Math.max(...ys) + h,
    ),
    fromS: shot.at(from + a),
    toS: shot.at(from + b),
    from: hexOf(smoothed(series, best.first, best.cell * 3)),
    to: hexOf(smoothed(series, best.last, best.cell * 3)),
    how,
  };
}

// Whether the hue moves, not just the lightness.
function tinted(from: readonly number[], to: readonly number[]) {
  const by = to.map((v, k) => v - from[k]!);
  const mean = (by[0]! + by[1]! + by[2]!) / 3;
  return Math.hypot(...by.map((v) => v - mean)) >= TINT * Math.hypot(...by);
}

// Reasons a background change was seen but can't be told from something else.
const GROUND_UNREAD = {
  none: "no clear background",
  lightness: "part of it changes only in lightness, maybe a shadow",
  step: "a small quick step, maybe compression",
};

function backgroundOf(shot: Shot): InPlace | null | keyof typeof GROUND_UNREAD {
  const { looks, cols, rows, edge } = shot;
  const marked = new Uint8Array(cols * rows);
  for (const look of looks)
    look.edges.forEach((e, c) => {
      if (e < edge) return;
      const [cx, cy] = [c % cols, (c / cols) | 0];
      for (let y = Math.max(0, cy - 1); y <= Math.min(rows - 1, cy + 1); y++)
        for (let x = Math.max(0, cx - 1); x <= Math.min(cols - 1, cx + 1); x++)
          marked[y * cols + x] = 1;
    });
  const ground = [...marked.keys()].filter((c) => !marked[c]);
  if (ground.length < 0.2 * marked.length) return "none";
  const series = looks.map((l) =>
    Float32Array.from(ground.flatMap((c) => [...l.cells.subarray(c * 3, c * 3 + 3)])),
  );
  const floor = Math.max(MIN_GROUND, COLOUR_NOISE * shot.cellNoise);
  const changed = changes(series, ground, floor);
  const share = changed.length / ground.length;
  const ends = (c: Change) =>
    [smoothed(series, c.first, c.cell * 3), smoothed(series, c.last, c.cell * 3)] as const;
  // Over part of the ground, a change of lightness alone is a soft shadow of something moving.
  const shown = share >= 0.5 ? changed : changed.filter((c) => tinted(...ends(c)));
  const enough = 0.15 * ground.length;
  if (shown.length < enough) return changed.length >= enough ? "lightness" : null;
  const sorted = [...shown].sort((a, b) => b.size - a.size);
  const best = sorted[Math.floor(sorted.length * 0.1)]!;
  const [from, to] = ends(best);
  const [a, b] = during(
    series,
    shown.map((c) => c.cell),
  );
  // A small step within a few frames is the encoder redrawing a flat area.
  if (best.size < STEP_GROUND && (b - a) * shot.stepS < STEP_S) return "step";
  return {
    kind: "background",
    box: cellsBox(
      shot,
      shown.map((c) => ground[c.cell]!),
    ),
    fromS: shot.at(a),
    toS: shot.at(b),
    from: hexOf(from),
    to: hexOf(to),
    share: round(shown.length / ground.length, 2),
  };
}

type Extent = Omit<Thing, "cells">;
const overlap = (a: Extent, b: Extent) => {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
};

// A thing found at one look, and where it was followed to from there.
type Seen = { thing: Thing; path: Follow; read: boolean; atEnd: boolean };

const placeAt = ({ thing, path }: Pick<Seen, "thing" | "path">, t: number): Extent => {
  const s = path.steps[t] ?? NONE;
  const grow = Math.hypot(1 + s.a, s.b) / 2;
  const x = (thing.x0 + thing.x1) / 2 + s.tx / CELL;
  const y = (thing.y0 + thing.y1) / 2 + s.ty / CELL;
  const [w, h] = [(thing.x1 - thing.x0) * grow, (thing.y1 - thing.y0) * grow];
  return { x0: x - w, y0: y - h, x1: x + w, y1: y + h };
};
const followed = ({ from, to }: Follow) => to - from >= 4;

// Whether two sightings are one thing: in the same place at a shared look, or where one path stops and the other starts.
function sameThing(a: Pick<Seen, "thing" | "path">, b: Pick<Seen, "thing" | "path">, gap: number) {
  const t = Math.min(a.path.to, Math.max(a.path.from, b.path.from));
  const u = Math.min(b.path.to, Math.max(b.path.from, t));
  // One that can't be followed says nothing of when it came or went, so only its place counts.
  if (Math.abs(t - u) > gap && followed(a.path) && followed(b.path)) return false;
  return overlap(placeAt(a, t), placeAt(b, u)) > 0.3;
}

// Reasons that leave the thing's colour read.
const DRIFT_ONLY = [
  "moves a little and comes back",
  "still settling, too little left to call drift",
  "starts to move only at the end",
  "shakes too much to tell drift",
];
// Reasons that leave its drift read.
const COLOUR_ONLY = [
  "too thin or too close to the background",
  "its light and dark parts change too much to tell colour",
];

function readShot(shot: Shot): { found: InPlace[]; covered: Covered[]; missed: string[] } {
  const { looks, size, cols, rows } = shot;
  const found: InPlace[] = [];
  const covered: Covered[] = [];
  const reasons: { thing: Thing; why: string; gone: boolean }[] = [];
  const seen: Seen[] = [];
  // Unread at one look, then read at an earlier one.
  const readAfter = new Set<Thing>();
  const end = looks.length - 1;
  const gap = Math.max(2, Math.round(0.1 / shot.stepS));
  const read: { thing: Thing; most: boolean }[] = [];
  let tried = 0;
  let small = 0;
  // From the last look, where things have landed; then earlier, for things gone by then.
  for (const anchor of [looks.length - 1, looks.length >> 1, Math.min(2, looks.length - 1)]) {
    const things = thingsIn(looks[anchor]!, shot.edge, cols, rows);
    if (anchor === looks.length - 1) small = Math.max(0, things.length - MAX_THINGS);
    for (const thing of things.slice(0, MAX_THINGS)) {
      if (read.some((r) => overlap(r.thing, thing) > 0.3)) continue;
      const last = anchor === end;
      if (last) tried++;
      const blocks = blocksOf(looks[anchor]!, thing, size, shot.noise);
      const few = blocks.length < 6;
      const cx = (thing.x0 + thing.x1) * (CELL / 2);
      const cy = (thing.y0 + thing.y1) * (CELL / 2);
      const path = follow(looks, anchor, few ? [] : blocks, size, cx, cy);
      const twins = last ? [] : seen.filter((s) => sameThing({ thing, path }, s, gap));
      const atEnd = path.to === end || twins.some((s) => s.atEnd);
      const note = (why: string) => {
        if (!reasons.some((r) => r.why === why && twins.some((s) => s.thing === r.thing)))
          reasons.push({ thing, why, gone: !atEnd });
      };
      const unread = (why: string) => {
        seen.push({ thing, path, read: false, atEnd });
        // Still there at the end, or seen at a later look: that look speaks for it.
        if (last || (!atEnd && !twins.length)) note(why);
      };
      if (few) {
        unread("too few edges to follow");
        continue;
      }
      const run = slowRun(shot, thing, anchor, path);
      const long = run.to - run.from;
      if (long < 4 || long * shot.stepS < 0.2) {
        unread(followed(path) ? "moving or only just landed" : "changing too much to follow");
        continue;
      }
      seen.push({ thing, path, read: true, atEnd });
      for (const s of twins) if (!s.read) readAfter.add(s.thing);
      read.push({ thing, most: long >= looks.length / 2 });
      const place = {
        box: boxOf(shot, thing.x0 * CELL, thing.y0 * CELL, thing.x1 * CELL, thing.y1 * CELL),
        fromS: shot.at(run.from),
        toS: shot.at(run.to),
      };
      const drift = driftOf(shot, thing, run, path);
      if (typeof drift !== "string") covered.push({ kind: "drift", ...place });
      if (drift === "back") note(DRIFT_ONLY[0]!);
      else if (drift === "settling") note(DRIFT_ONLY[1]!);
      else if (drift === "leaving") note(DRIFT_ONLY[2]!);
      else if (drift === "shaky") note(DRIFT_ONLY[3]!);
      else if (drift) found.push(drift);
      const colour = colourOf(shot, thing, anchor, path, run.from, run.to);
      if (colour === "faint") note(COLOUR_ONLY[0]!);
      else if (colour === "unsteady") note(COLOUR_ONLY[1]!);
      else {
        covered.push({ kind: "colour", ...place });
        if (colour) found.push(colour);
      }
    }
  }
  // Followed for most of the shot from an earlier look: read after all.
  const later = (thing: Thing) =>
    read.some((r) => r.thing !== thing && r.most && overlap(r.thing, thing) > 0.3);
  const counts = new Map<string, number>();
  const goneCounts = new Map<string, number>();
  for (const { thing, why, gone } of reasons) {
    if (later(thing) || (gone && readAfter.has(thing))) continue;
    const into = gone ? goneCounts : counts;
    into.set(why, (into.get(why) ?? 0) + 1);
  }
  const what = (why: string) =>
    COLOUR_ONLY.includes(why) ? "colour" : DRIFT_ONLY.includes(why) ? "drift" : "drift and colour";
  const missed = [...counts].map(
    ([why, n]) => `${what(why)} in ${n} of ${tried} ${tried === 1 ? "thing" : "things"}: ${why}`,
  );
  for (const [why, n] of goneCounts)
    missed.push(`${what(why)} in ${n} ${n === 1 ? "thing" : "things"} gone before the end: ${why}`);
  if (!tried && !read.length && !missed.length)
    missed.push("drift and colour inside things: nothing with clear edges");
  if (small)
    missed.push(
      `drift and colour in ${small} smaller ${small === 1 ? "thing" : "things"}: too many to follow`,
    );
  const background = backgroundOf(shot);
  if (typeof background === "string") missed.push(`background: ${GROUND_UNREAD[background]}`);
  else {
    const [fromS, toS] = [shot.at(0), shot.at(looks.length - 1)];
    covered.push({ kind: "background", box: [0, 0, 1000, 1000], fromS, toS });
    if (background) found.push(background);
  }
  return { found, covered, missed };
}

// A change of nearly every cell and of where the edges are, in one step: a cut nobody listed.
function looksCut(a: Look, b: Look, edge: number): boolean {
  let [far, both, either] = [0, 0, 0];
  const n = a.edges.length;
  for (let c = 0; c < n; c++) {
    if (apart(a.cells, c * 3, b.cells, c * 3) > 25) far++;
    const [p, q] = [a.edges[c]! >= edge, b.edges[c]! >= edge];
    if (p && q) both++;
    if (p || q) either++;
  }
  return far > 0.6 * n && both < 0.5 * either;
}

// Reads `count` frames of RGB at `rate`; `at` turns a frame's seconds from the first frame into the caller's clock.
export function readStill(options: {
  width: number;
  height: number;
  rate: number;
  count: number;
  frame: (i: number) => Uint8Array;
  // Seconds from the first frame.
  cutsS: number[];
  at: (t: number) => number;
}): StillReading {
  const { width, height, rate, count, frame, cutsS, at } = options;
  const size = { width, height };
  const cols = Math.floor(width / CELL);
  const rows = Math.floor(height / CELL);
  const edgesOf = [0, ...cutsS.map((c) => Math.ceil((c - 0.0005) * rate)), count];
  const inPlace: InPlace[] = [];
  const read: Covered[] = [];
  const notRead: string[] = [];
  let noise = 0;
  let cellNoise = 0;
  let shots = 0;
  const span = (a: number, b: number) => `${at(a / rate)}-${at((b - 1) / rate)} s`;
  const many = edgesOf.length > 2;
  for (let k = 0; k + 1 < edgesOf.length; k++) {
    const [first, end] = [edgesOf[k]!, edgesOf[k + 1]!];
    const n = end - first;
    if (n <= 0) continue;
    if (n < MIN_LOOKS || n / rate < MIN_SHOT_S) {
      notRead.push(`${span(first, end)}: too short to tell`);
      continue;
    }
    const per = Math.ceil(n / MAX_LOOKS);
    const looks: Look[] = [];
    for (let i = first; i + per <= end; i += per)
      looks.push(
        takeLook(
          Array.from({ length: per }, (_, j) => frame(i + j)),
          size,
        ),
      );
    const shotNoise = flicker(looks, (l) => l.luma, 37);
    const edge = Math.max(EDGE_LEVEL, EDGE_NOISE * shotNoise);
    let start = 0;
    for (let t = 1; t <= looks.length; t++) {
      if (t < looks.length && !looksCut(looks[t - 1]!, looks[t]!, edge)) continue;
      const part = looks.slice(start, t);
      const base = first + start * per;
      const when = span(base, first + t * per);
      const split = part.length < looks.length;
      if (split && start > 0)
        notRead.push(`possible cut at ${at(base / rate)} s: read apart on each side`);
      start = t;
      if (part.length < MIN_LOOKS) {
        notRead.push(`${when}: too short to tell`);
        continue;
      }
      const shot: Shot = {
        looks: part,
        size,
        cols,
        rows,
        at: (u) => at((base + u * per + (per - 1) / 2) / rate),
        stepS: per / rate,
        edge,
        noise: shotNoise,
        cellNoise: flicker(part, (l) => l.cells, 5),
      };
      const { found, covered, missed } = readShot(shot);
      inPlace.push(...found);
      read.push(...covered);
      notRead.push(...missed.map((m) => (many || split ? `${when}: ${m}` : m)));
      noise = Math.max(noise, shotNoise);
      cellNoise = Math.max(cellNoise, shot.cellNoise);
      shots++;
    }
  }
  if (!shots && !notRead.length) notRead.push("no frames to read");
  return {
    inPlace,
    read,
    notRead,
    smallest: {
      drift: round((MIN_DRIFT * 1000) / Math.max(width, height), 1),
      colour: Math.round(Math.max(MIN_COLOUR, COLOUR_NOISE * cellNoise)),
      background: Math.round(Math.max(MIN_GROUND, COLOUR_NOISE * cellNoise)),
    },
  };
}
