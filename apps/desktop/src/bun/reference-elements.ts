// Flat-colour elements per reference shot (LOOK-17, decision (a) in docs/research/reference-motion.md):
// each small frame is labelled with the measure's colours, cut into connected regions, nearby
// same-colour regions grouped, and groups linked frame to frame by nearest centroid inside a shot.
// Regions, shape readings, surface, tracks and element motion each live in their own reference-*.ts file.
import type { Lab } from "./reference-colour";
import { createElementBuilder, round, type THRESHOLD } from "./reference-element-motion";
import { colourTable, createRegionFinder } from "./reference-regions";
import { createShapeReader } from "./reference-shape";
import { createSurfaceSampler, GRAIN_EVERY } from "./reference-surface";
import { createTrackLinker, type Sample } from "./reference-tracks";

export { fitEasing, progressAt } from "./reference-element-motion";

// Long side of the frames the elements pass reads.
const ELEMENT_SIDE = 480;

// Rotation: smallest box side measured (px), the axis elongation needed, and the share of frames that must read.
const ROTATE_SIDE = 10;

const MIN_FRAMES = 3;
// What the agent is shown: shapes per stretch of a shot, seconds per stretch, and shapes in total.
const PER_STRETCH = 8;
const STRETCH_S = 5;
const MAX_LISTED = 480;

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

// What the agent reads: `shots` without the tracking detail, and how many of `total` were left out.
export type ShapeList = { shots: ShotElements[]; total: number; leftOut: number };

const visibleIn = (startS: number, endS: number) => (e: Element) =>
  e.toS >= startS && e.fromS < endS;

const countElements = (shots: ShotElements[]) => shots.reduce((n, s) => n + s.elements.length, 0);

// The biggest `n` in each stretch of the shot, each once, biggest first. Under 10 s is one stretch.
function perStretch(shot: ShotElements, n: number): ShotElements {
  const { startS, endS, elements } = shot;
  const count = Math.max(1, Math.floor((endS - startS) / STRETCH_S));
  if (count === 1) return { ...shot, elements: elements.slice(0, n) };
  const step = (endS - startS) / count;
  const kept = new Set<Element>();
  for (let i = 0; i < count; i++) {
    const from = startS + i * step;
    for (const e of elements.filter(visibleIn(from, from + step)).slice(0, n)) kept.add(e);
  }
  return { ...shot, elements: elements.filter((e) => kept.has(e)) };
}

function shapeList(picked: ShotElements[], total: number): ShapeList {
  let shots = picked;
  if (countElements(picked) > MAX_LISTED) {
    const all = picked.flatMap((s) => s.elements).sort((a, b) => b.area - a.area);
    const kept = new Set(all.slice(0, MAX_LISTED));
    shots = picked.flatMap((s) => {
      const elements = s.elements.filter((e) => kept.has(e));
      return elements.length ? [{ ...s, elements }] : [];
    });
  }
  return {
    shots: shots.map((s) => ({
      ...s,
      elements: s.elements.map(({ rotation: _rotation, motions: _motions, ...e }) => e),
    })),
    total,
    leftOut: total - countElements(shots),
  };
}

// The biggest shapes from every part of the film; fewer per stretch when the film has too many.
export function topElements(shots: ShotElements[]): ShapeList {
  let n = PER_STRETCH;
  let picked = shots.map((s) => perStretch(s, n));
  while (n > 1 && countElements(picked) > MAX_LISTED) {
    n--;
    picked = shots.map((s) => perStretch(s, n));
  }
  return shapeList(picked, countElements(shots));
}

// Every shape visible between startS and endS, up to the limit.
export function rangeElements(shots: ShotElements[], startS: number, endS: number): ShapeList {
  const visible = elementsInRange(shots, startS, endS);
  return shapeList(visible, countElements(visible));
}

// Elements visible between startS and endS (times stay absolute); shots left with none are dropped.
export function elementsInRange(
  shots: ShotElements[],
  startS: number,
  endS: number,
): ShotElements[] {
  return shots.flatMap((s) => {
    const elements = s.elements.filter(visibleIn(startS, endS));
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
  const table = colourTable(colours);
  const finder = createRegionFinder({ width: w, height: h, table, colourCount: colours.length });
  const shapes = createShapeReader({ width: w, height: h, colours, runs: finder.runs });
  const sampler = createSurfaceSampler({ width: w, height: h, table });
  const linker = createTrackLinker(Math.max(w, h));
  const element = createElementBuilder({ width: w, height: h, rate, colours });
  let frame = 0;
  let shot = 0;

  function push(rgb: Uint8Array) {
    const f = frame++;
    const t = f / rate;
    let now = 0;
    // Cuts are rounded to 3 dp, so a frame on a cut may sit a hair before it.
    while (now < cutsS.length && cutsS[now]! <= t + 0.0005) now++;
    const cut = now !== shot;
    shot = now;
    linker.prune(f, cut);
    const { list, found: regions, ground, count } = finder.find(rgb);
    sampler.sampleStrokes(shot, regions);
    if (f % GRAIN_EVERY === 0) sampler.sampleGrain(shot, rgb, ground);
    const alpha = shapes.opacities(rgb, list, ground, count);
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
        const mark = shapes.enclosedMark(g, i + 1);
        const axis = shapes.longAxis(g);
        if (mark) sample.mark = mark;
        if (axis !== undefined) sample.axis = axis;
      }
      return { colour: g.colour, sample };
    });
    linker.link(found, f, shot);
  }

  function finish(): ShotElements[] {
    const edges = [0, ...cutsS, durationS];
    const out: ShotElements[] = [];
    const joined = linker.joined();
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

  return {
    size: { width: w, height: h },
    frameBytes: px * 3,
    push,
    finish,
    surface: sampler.surface,
  };
}
