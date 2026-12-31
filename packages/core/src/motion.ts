// Easing maths ported from diffusion-studio-2 @9186df4 lib/motion.ts (cubicBezier, spring, steps
// match animejs 4.5.0; checked against motion.fixtures.json). Pure: every export is a function of time.

export type Ease = (x: number) => number;

export type EasingName =
  | "linear"
  | "easeIn"
  | "easeOut"
  | "easeInOut"
  | "gentle"
  | "snappy"
  | "bouncy"
  | "strong";

// EasingName → descriptor; linear is "".
export const EASINGS: Readonly<Record<EasingName, string>> = {
  linear: "",
  easeIn: "cubicBezier(0.42,0,1,1)",
  easeOut: "cubicBezier(0,0,0.58,1)",
  easeInOut: "cubicBezier(0.42,0,0.58,1)",
  gentle: "spring(0.5,628)",
  snappy: "spring(0.15,300)",
  bouncy: "spring(0.4,500)",
  strong: "spring(0.65,400)",
};

export const EASING_HELP = `${Object.keys(EASINGS).join(", ")} (gentle and strong are springs that overshoot, by about 16% and 31%, not soft moves), or cubicBezier(x1,y1,x2,y2), spring(bounce,ms) or steps(n[,true])`;

const isEasingName = (s: string): s is EasingName => Object.hasOwn(EASINGS, s);

const clampTo = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// animejs 4 port of gre/bezier-easing (binary subdivision, 1e-7, 100 iterations).
const calcBezier = (t: number, a1: number, a2: number): number =>
  (((1 - 3 * a2 + 3 * a1) * t + (3 * a2 - 6 * a1)) * t + 3 * a1) * t;

const binarySubdivide = (x: number, x1: number, x2: number): number => {
  let a = 0;
  let b = 1;
  let currentX: number;
  let currentT: number;
  let i = 0;
  do {
    currentT = a + (b - a) / 2;
    currentX = calcBezier(currentT, x1, x2) - x;
    if (currentX > 0) b = currentT;
    else a = currentT;
  } while (Math.abs(currentX) > 0.0000001 && ++i < 100);
  return currentT;
};

export function cubicBezier(x1: number, y1: number, x2: number, y2: number): Ease {
  if (x1 === y1 && x2 === y2) return (t) => t;
  return (t) => (t === 0 || t === 1 ? t : calcBezier(binarySubdivide(t, x1, x2), y1, y2));
}

type SpringParams = { w0: number; zeta: number; wd: number; b: number; duration: number };

// Damped-spring displacement at `time` seconds (0 → 1, overshooting when underdamped).
function springSolve({
  w0,
  zeta,
  wd,
  b,
}: Omit<SpringParams, "duration">): (time: number) => number {
  return (time) => {
    let x: number;
    if (zeta < 1)
      x = Math.exp(-time * zeta * w0) * (1 * Math.cos(wd * time) + b * Math.sin(wd * time));
    else if (zeta === 1) x = (1 + b * time) * Math.exp(-time * w0);
    else
      x =
        ((1 + b) * Math.exp((-zeta * w0 + wd) * time) +
          (1 - b) * Math.exp((-zeta * w0 - wd) * time)) /
        2;
    return 1 - x;
  };
}

// animejs 4 spring({ bounce, duration }) constants: WebKit damped-spring solver, perceived duration
// in ms; duration is the settling time in seconds that k = 1 maps to.
export function springParams(bounce: number, durationMs: number): SpringParams {
  const K = 1e3;
  const minValue = 1e-11;
  const maxParam = K * 10;
  const timeStep = 0.02;
  const maxRestSteps = 200 / timeStep / K;
  const maxIterations = 60000 / timeStep / K;
  const restThreshold = 0.0005;
  const round3 = (v: number): number => Math.round(v * 1000) / 1000;

  const bn = clampTo(bounce, -1, 1);
  const pds = clampTo(durationMs, 10, maxParam) / K;
  const m = 1;
  const v = 0;
  const s = round3(clampTo(Math.pow((2 * Math.PI) / pds, 2), minValue, maxParam));
  const dRaw = bn >= 0 ? ((1 - bn) * 4 * Math.PI) / pds : (4 * Math.PI) / (pds * (1 + bn));
  const d = round3(clampTo(dRaw, minValue, 300));

  const w0 = clampTo(Math.sqrt(s / m), minValue, K);
  const zeta = d / (2 * Math.sqrt(s * m));
  const wd =
    zeta < 1 ? w0 * Math.sqrt(1 - zeta * zeta) : zeta === 1 ? 0 : w0 * Math.sqrt(zeta * zeta - 1);
  const b = zeta === 1 ? -v + w0 : (zeta * w0 + -v) / wd;
  const solve = springSolve({ w0, zeta, wd, b });

  // Settling time: first moment the spring stays within restThreshold for restDuration.
  let solverDuration = 0;
  let solverTime = 0;
  let restSteps = 0;
  let iterations = 0;
  while (restSteps <= maxRestSteps && iterations <= maxIterations) {
    restSteps = Math.abs(1 - solve(solverTime)) < restThreshold ? restSteps + 1 : 0;
    solverDuration = solverTime;
    solverTime += timeStep;
    iterations++;
  }
  return { w0, zeta, wd, b, duration: solverDuration };
}

export function spring(bounce: number, durationMs: number): Ease {
  const params = springParams(bounce, durationMs);
  const solve = springSolve(params);
  return (t) => (t === 0 || t === 1 ? t : solve(t * params.duration));
}

// n discrete values (CSS jump-end; jump-start when fromStart).
export function steps(n: number, fromStart = false): Ease {
  const round = fromStart ? Math.ceil : Math.floor;
  return (t) => round(clampTo(t, 0, 1) * n) * (1 / n);
}

type EasingSpec =
  | { kind: "linear" }
  | { kind: "steps"; n: number; fromStart: boolean }
  | { kind: "cubicBezier"; x1: number; y1: number; x2: number; y2: number }
  | { kind: "spring"; bounce: number; durationMs: number };

// One finite decimal: "1-2", "0.4.2" and "." never match, so no NaN reaches a curve.
const NUM = String.raw`-?(?:\d+(?:\.\d+)?|\.\d+)`;

// Whitespace stripped, presets expanded, then animejs descriptor regexes; unknown → undefined.
export function easingSpec(descriptor: string): EasingSpec | undefined {
  const raw = descriptor.replace(/\s+/g, "");
  const d = isEasingName(raw) ? EASINGS[raw] : raw;
  if (d === "") return { kind: "linear" };

  const st = d.match(/^steps\((\d+)(?:,(true|false))?\)$/);
  if (st?.[1] !== undefined) {
    const n = Number.parseInt(st[1], 10);
    return n >= 1 ? { kind: "steps", n, fromStart: st[2] === "true" } : undefined;
  }

  const bz = d.match(new RegExp(`^cubicBezier\\((${NUM}),(${NUM}),(${NUM}),(${NUM})\\)$`));
  if (bz) {
    const [x1, y1, x2, y2] = bz.slice(1, 5).map(Number);
    if (x1 !== undefined && y1 !== undefined && x2 !== undefined && y2 !== undefined) {
      return { kind: "cubicBezier", x1, y1, x2, y2 };
    }
  }

  const sp = d.match(new RegExp(`^spring\\((${NUM}),(${NUM})\\)$`));
  if (sp?.[1] !== undefined && sp[2] !== undefined)
    return { kind: "spring", bounce: Number(sp[1]), durationMs: Number(sp[2]) };

  return undefined;
}

export function parseEasing(descriptor: string): Ease | undefined {
  const spec = easingSpec(descriptor);
  switch (spec?.kind) {
    case undefined:
      return undefined;
    case "linear":
      return (t) => t;
    case "steps":
      return steps(spec.n, spec.fromStart);
    case "cubicBezier":
      return cubicBezier(spec.x1, spec.y1, spec.x2, spec.y2);
    case "spring":
      return spring(spec.bounce, spec.durationMs);
  }
}

// Spring setup is costly, so each descriptor is parsed once. The schema rejects unknown easings,
// so one here means validation was skipped: fail loudly rather than render the wrong curve.
const eases = new Map<string, Ease>();
function easeOf(descriptor: string): Ease {
  let ease = eases.get(descriptor);
  if (!ease) {
    ease = parseEasing(descriptor);
    if (!ease) throw new Error(`Unknown easing "${descriptor}"`);
    eases.set(descriptor, ease);
  }
  return ease;
}

// One eased segment: v0 at k = 0, v1 at k = 1.
export const easeBetween = (v0: number, v1: number, k: number, descriptor: string): number =>
  v0 + (v1 - v0) * easeOf(descriptor)(k);

// 12 significant digits (far below the 1e-7 solver tolerance); negatives wrapped to embed anywhere.
export const exprNumber = (v: number): string => {
  const r = Number(v.toPrecision(12));
  return r < 0 ? `(${r})` : String(r);
};
const num = exprNumber;
const bezierPoly = (t: string, a1: number, a2: number): string =>
  `((${num(1 - 3 * a2 + 3 * a1)}*${t}+${num(3 * a2 - 6 * a1)})*${t}+${num(3 * a1)})*${t}`;

// The same easing as an FFmpeg expression of `k` (an expression in 0..1). Uses registers 0-5 and
// reads `k` before writing any;
// separators are raw `,` and `;`, so the caller escapes them for the filter graph.
export function easingExpression(descriptor: string, k: string): string | undefined {
  const spec = easingSpec(descriptor);
  switch (spec?.kind) {
    case undefined:
      return undefined;
    case "linear":
      return `(${k})`;
    case "steps":
      return `(${spec.fromStart ? "ceil" : "floor"}(clip(${k},0,1)*${spec.n})*${num(1 / spec.n)})`;
    case "cubicBezier": {
      const { x1, y1, x2, y2 } = spec;
      if (x1 === y1 && x2 === y2) return `(${k})`;
      // Binary subdivision as in binarySubdivide: 0 = x, 1/2 = bounds, 3 = i, 4 = t, 5 = error.
      const loop =
        `st(1,0);st(2,1);st(3,0);st(5,1);` +
        `while(gt(abs(ld(5)),0.0000001)*lt(ld(3),100),` +
        `st(4,(ld(1)+ld(2))/2);st(5,${bezierPoly("ld(4)", x1, x2)}-ld(0));` +
        `if(gt(ld(5),0),st(2,ld(4)),st(1,ld(4)));st(3,ld(3)+1));` +
        bezierPoly("ld(4)", y1, y2);
      return `(st(0,${k});if(ld(0)*(1-ld(0)),${loop},ld(0)))`;
    }
    case "spring": {
      const { w0, zeta, wd, b, duration } = springParams(spec.bounce, spec.durationMs);
      const T = `ld(0)*${num(duration)}`;
      const x =
        zeta < 1
          ? `exp(-${T}*${num(zeta * w0)})*(cos(${num(wd)}*${T})+${num(b)}*sin(${num(wd)}*${T}))`
          : zeta === 1
            ? `(1+${num(b)}*${T})*exp(-${T}*${num(w0)})`
            : `((1+${num(b)})*exp(${num(-zeta * w0 + wd)}*${T})+(1-${num(b)})*exp(${num(-zeta * w0 - wd)}*${T}))/2`;
      return `(st(0,${k});if(ld(0)*(1-ld(0)),1-${x},ld(0)))`;
    }
  }
}
