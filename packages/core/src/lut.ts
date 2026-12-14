import { createHash } from "node:crypto";
import type { Grade } from "./style-preset";

type Triple = [number, number, number];

// data holds size³ RGB rows with red changing fastest, the .cube order.
export type Cube = {
  title?: string;
  size: number;
  domainMin: Triple;
  domainMax: Triple;
  data: Float64Array;
};

export const GRADE_LUT_SIZE = 33;

function numbers(tokens: string[], count: number, fail: (m: string) => never, what: string) {
  const values = tokens.map(Number);
  if (tokens.length !== count || values.some((v) => !Number.isFinite(v))) {
    fail(`${what} needs ${count} numbers, got "${tokens.join(" ")}"`);
  }
  return values;
}

type Fail = (message: string) => never;

type CubeState = {
  title?: string;
  size: number;
  domainMin: Triple;
  domainMax: Triple;
  data?: Float64Array;
  count: number;
  domainLine: number;
  lineNo: number;
};

type KeywordHandler = (state: CubeState, rest: string[], line: string, fail: Fail) => void;

function setDomain(state: CubeState, min: Triple, max: Triple) {
  state.domainMin = min;
  state.domainMax = max;
  state.domainLine = state.lineNo;
}

// A Map, not an object, so names like "toString" stay unknown keywords.
const KEYWORDS = new Map<string, KeywordHandler>([
  [
    "TITLE",
    (state, _rest, line) => {
      state.title = line
        .slice(5)
        .trim()
        .replace(/^"(.*)"$/, "$1");
    },
  ],
  [
    "LUT_3D_SIZE",
    (state, rest, _line, fail) => {
      const [n = 0] = numbers(rest, 1, fail, "LUT_3D_SIZE");
      if (!Number.isInteger(n) || n < 2 || n > 256) fail(`LUT_3D_SIZE must be 2-256, got ${n}`);
      state.size = n;
      state.data = new Float64Array(n ** 3 * 3);
    },
  ],
  [
    "DOMAIN_MIN",
    (state, rest, _line, fail) =>
      setDomain(state, numbers(rest, 3, fail, "DOMAIN_MIN") as Triple, state.domainMax),
  ],
  [
    "DOMAIN_MAX",
    (state, rest, _line, fail) =>
      setDomain(state, state.domainMin, numbers(rest, 3, fail, "DOMAIN_MAX") as Triple),
  ],
  [
    "LUT_3D_INPUT_RANGE",
    (state, rest, _line, fail) => {
      const [lo = 0, hi = 1] = numbers(rest, 2, fail, "LUT_3D_INPUT_RANGE");
      setDomain(state, [lo, lo, lo], [hi, hi, hi]);
    },
  ],
  ["LUT_1D_SIZE", (_state, _rest, _line, fail) => fail("1D LUTs are not supported")],
]);

function addDataRow(state: CubeState, tokens: string[], fail: Fail) {
  const data = state.data ?? fail("data before LUT_3D_SIZE");
  const row = numbers(tokens, 3, fail, "a data row");
  const total = state.size ** 3;
  if (state.count >= total) fail(`more than ${total} values for LUT_3D_SIZE ${state.size}`);
  data.set(row, state.count * 3);
  state.count++;
}

function applyKeyword(state: CubeState, head: string, rest: string[], line: string, fail: Fail) {
  if (state.count > 0) fail(`keyword ${head} after data`);
  const handler = KEYWORDS.get(head) ?? fail(`unknown keyword ${head}`);
  handler(state, rest, line, fail);
}

function parseLine(state: CubeState, raw: string, fail: Fail) {
  const line = raw.trim();
  if (line === "" || line.startsWith("#")) return;
  const [head = "", ...rest] = line.split(/\s+/);
  if (/^[A-Za-z_]/.test(head)) return applyKeyword(state, head, rest, line, fail);
  addDataRow(state, [head, ...rest], fail);
}

function finishCube(state: CubeState, fail: Fail): Cube {
  const data = state.data ?? fail("missing LUT_3D_SIZE");
  const { size, domainMin, domainMax, title } = state;
  if (state.count !== size ** 3)
    fail(`expected ${size ** 3} values for LUT_3D_SIZE ${size}, got ${state.count}`);
  if (domainMin.some((lo, i) => lo >= domainMax[i]!)) {
    state.lineNo = state.domainLine;
    fail("DOMAIN_MIN must be below DOMAIN_MAX on every channel");
  }
  return { ...(title === undefined ? {} : { title }), size, domainMin, domainMax, data };
}

export function parseCube(text: string): Cube {
  const state: CubeState = {
    size: 0,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    count: 0,
    domainLine: 0,
    lineNo: 0,
  };
  const fail: Fail = (message) => {
    throw new Error(`.cube line ${state.lineNo}: ${message}`);
  };
  for (const raw of text.split(/\r?\n/)) {
    state.lineNo++;
    parseLine(state, raw, fail);
  }
  return finishCube(state, fail);
}

const f = (v: number) => v.toFixed(6);

export function writeCube(cube: Cube): string {
  const out: string[] = [];
  if (cube.title !== undefined) out.push(`TITLE "${cube.title}"`);
  out.push(
    `LUT_3D_SIZE ${cube.size}`,
    `DOMAIN_MIN ${cube.domainMin.map(f).join(" ")}`,
    `DOMAIN_MAX ${cube.domainMax.map(f).join(" ")}`,
  );
  const d = cube.data;
  for (let i = 0; i < d.length; i += 3) out.push(`${f(d[i]!)} ${f(d[i + 1]!)} ${f(d[i + 2]!)}`);
  return `${out.join("\n")}\n`;
}

const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const encode = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const MID_GREY = encode(0.18);

// Tetrahedral interpolation, FFmpeg lut3d's default, so previews match renders.
export function applyCube(cube: Cube, rgb: Triple): Triple {
  const n = cube.size;
  const pos = rgb.map((c, i) => {
    const lo = cube.domainMin[i]!;
    return clamp01((c - lo) / (cube.domainMax[i]! - lo)) * (n - 1);
  });
  const p = pos.map(Math.floor);
  const q = p.map((v) => Math.min(v + 1, n - 1));
  const [dr = 0, dg = 0, db = 0] = pos.map((v, i) => v - p[i]!);
  const at = (r: number, g: number, b: number, ch: number) =>
    cube.data[((b * n + g) * n + r) * 3 + ch]!;
  const [r0 = 0, g0 = 0, b0 = 0] = p;
  const [r1 = 0, g1 = 0, b1 = 0] = q;
  const out: Triple = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c000 = at(r0, g0, b0, ch);
    const c111 = at(r1, g1, b1, ch);
    let v: number;
    if (dr > dg) {
      if (dg > db) {
        v =
          (1 - dr) * c000 +
          (dr - dg) * at(r1, g0, b0, ch) +
          (dg - db) * at(r1, g1, b0, ch) +
          db * c111;
      } else if (dr > db) {
        v =
          (1 - dr) * c000 +
          (dr - db) * at(r1, g0, b0, ch) +
          (db - dg) * at(r1, g0, b1, ch) +
          dg * c111;
      } else {
        v =
          (1 - db) * c000 +
          (db - dr) * at(r0, g0, b1, ch) +
          (dr - dg) * at(r1, g0, b1, ch) +
          dg * c111;
      }
    } else if (db > dg) {
      v =
        (1 - db) * c000 +
        (db - dg) * at(r0, g0, b1, ch) +
        (dg - dr) * at(r0, g1, b1, ch) +
        dr * c111;
    } else if (db > dr) {
      v =
        (1 - dg) * c000 +
        (dg - db) * at(r0, g1, b0, ch) +
        (db - dr) * at(r0, g1, b1, ch) +
        dr * c111;
    } else {
      v =
        (1 - dg) * c000 +
        (dg - dr) * at(r0, g1, b0, ch) +
        (dr - db) * at(r1, g1, b0, ch) +
        db * c111;
    }
    out[ch] = v;
  }
  return out;
}

// True when the grade changes no pixel, so renders can skip the LUT; gradeGraphics is ignored.
export function isNeutralGrade(grade: Readonly<Grade>): boolean {
  const { exposure, contrast, saturation, temperature, tint, shadows, highlights } = grade;
  const zero = [exposure, contrast, saturation, temperature, tint, shadows, highlights].every(
    (v) => v === 0,
  );
  return zero && (grade.cubePath === undefined || grade.cubeIntensity === 0);
}

export function gradeToCube(
  grade: Readonly<Grade>,
  imported?: Cube,
): { text: string; hash: string } {
  if (grade.cubePath !== undefined && !imported) {
    throw new Error(`grade uses ${grade.cubePath}; load and parseCube it, then pass it in`);
  }
  const n = GRADE_LUT_SIZE;
  const exposure = 2 ** grade.exposure;
  let gains: Triple = [exposure, exposure, exposure];
  if (grade.temperature !== 0 || grade.tint !== 0) {
    const r = 2 ** (0.3 * grade.temperature);
    const g = 2 ** (-0.3 * grade.tint);
    const b = 2 ** (-0.3 * grade.temperature);
    const keep = exposure / (0.2126 * r + 0.7152 * g + 0.0722 * b);
    gains = [r * keep, g * keep, b * keep];
  }
  const contrast = 1 + grade.contrast;
  const saturation = 1 + grade.saturation;
  const blend = imported && grade.cubeIntensity > 0 ? imported : undefined;
  const data = new Float64Array(n ** 3 * 3);

  // Fixed order per grid point (inputs sRGB-encoded): 1 decode to linear, exposure and
  // white-balance gains (luminance kept); 2 re-encode, contrast around encoded 18% grey;
  // 3 shadows/highlights; 4 saturation around Rec.709 luma, clamp; 5 imported LUT mixed by intensity.
  let i = 0;
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const c = [r, g, b].map((v, ch) => {
          const lin = decode(v / (n - 1)) * gains[ch]!;
          let e = MID_GREY + (encode(lin) - MID_GREY) * contrast;
          e += 0.25 * (grade.shadows * (1 - e) ** 2 + grade.highlights * e ** 2);
          return e;
        }) as Triple;
        const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        let out = c.map((v) => clamp01(y + (v - y) * saturation)) as Triple;
        if (blend) {
          const s = applyCube(blend, out);
          out = out.map((v, ch) => clamp01(v + (s[ch]! - v) * grade.cubeIntensity)) as Triple;
        }
        data.set(out, i);
        i += 3;
      }
    }
  }
  const text = writeCube({
    title: "ummea grade",
    size: n,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    data,
  });
  return { text, hash: createHash("sha256").update(text).digest("hex") };
}
