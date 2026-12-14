import { describe, expect, test } from "bun:test";
import {
  DEFAULT_STYLE_PRESET,
  GRADE_LUT_SIZE,
  applyCube,
  gradeToCube,
  isNeutralGrade,
  parseCube,
  writeCube,
} from "./index";
import type { Cube } from "./index";

const neutral = DEFAULT_STYLE_PRESET.colour.grade;
const n = GRADE_LUT_SIZE;
const node = (r: number, g: number, b: number) => ((b * n + g) * n + r) * 3;
const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function identity(size: number): Cube {
  const data = new Float64Array(size ** 3 * 3);
  let i = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++)
        data.set(
          [r, g, b].map((v) => v / (size - 1)),
          i++ * 3,
        );
  return { size, domainMin: [0, 0, 0], domainMax: [1, 1, 1], data };
}

const neutralLut = gradeToCube(neutral);

describe("gradeToCube", () => {
  test("a neutral grade is an identity 33³ LUT within 1/1023", () => {
    const cube = parseCube(neutralLut.text);
    expect(cube.size).toBe(33);
    expect(cube.title).toBe("ummea grade");
    const want = identity(n).data;
    let worst = 0;
    for (let i = 0; i < want.length; i++)
      worst = Math.max(worst, Math.abs(cube.data[i]! - want[i]!));
    expect(worst).toBeLessThanOrEqual(1 / 1023);
  });

  test("exposure +1 doubles linear mid-grey", () => {
    const cube = parseCube(gradeToCube({ ...neutral, exposure: 1 }).text);
    const i = node(16, 16, 16);
    for (let ch = 0; ch < 3; ch++) {
      expect(decode(cube.data[i + ch]!)).toBeCloseTo(2 * decode(16 / 32), 5);
    }
  });

  test("the same grade gives the same bytes and hash; another grade changes the hash", () => {
    const again = gradeToCube({ ...neutral });
    expect(again.text).toBe(neutralLut.text);
    expect(again.hash).toBe(neutralLut.hash);
    expect(neutralLut.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(gradeToCube({ ...neutral, saturation: 0.2 }).hash).not.toBe(neutralLut.hash);
  });

  test("an identity imported cube at full intensity leaves the grade unchanged", () => {
    const blended = parseCube(gradeToCube({ ...neutral, cubePath: "id.cube" }, identity(5)).text);
    const plain = parseCube(neutralLut.text);
    let worst = 0;
    for (let i = 0; i < plain.data.length; i++) {
      worst = Math.max(worst, Math.abs(blended.data[i]! - plain.data[i]!));
    }
    expect(worst).toBeLessThanOrEqual(1e-6);
  });

  test("intensity 0 ignores the imported cube", () => {
    const inverted = identity(2);
    inverted.data = inverted.data.map((v) => 1 - v);
    const off = gradeToCube({ ...neutral, cubePath: "inv.cube", cubeIntensity: 0 }, inverted);
    expect(off.text).toBe(neutralLut.text);
  });

  test("a cubePath without the parsed cube is a clear error", () => {
    expect(() => gradeToCube({ ...neutral, cubePath: "look.cube" })).toThrow(/look\.cube/);
  });
});

describe("parseCube", () => {
  test("parse, write, parse round-trips", () => {
    const src = identity(3);
    src.data[4] = 0.1234567;
    const text = writeCube({
      ...src,
      title: "test",
      domainMin: [0, -0.5, 0],
      domainMax: [1, 1, 2],
    });
    const once = parseCube(`# made by hand\r\n\r\n${text}`);
    expect(once).toMatchObject({
      title: "test",
      size: 3,
      domainMin: [0, -0.5, 0],
      domainMax: [1, 1, 2],
    });
    for (let i = 0; i < src.data.length; i++) {
      expect(Math.abs(once.data[i]! - src.data[i]!)).toBeLessThanOrEqual(1e-6);
    }
    expect(writeCube(parseCube(writeCube(once)))).toBe(writeCube(once));
    expect(writeCube(parseCube(neutralLut.text))).toBe(neutralLut.text);
  });

  test("titles are unquoted and optional, keywords come in any order", () => {
    const rows = "0 0 0\n".repeat(8);
    const plain = parseCube(`  TITLE  bare words \nLUT_3D_SIZE 2\n${rows}`);
    expect(plain.title).toBe("bare words");
    const untitled = parseCube(`DOMAIN_MAX 2 2 2\nLUT_3D_SIZE 2\n${rows}`);
    expect("title" in untitled).toBe(false);
    expect(untitled.domainMin).toEqual([0, 0, 0]);
    expect(untitled.domainMax).toEqual([2, 2, 2]);
    expect(untitled.data.length).toBe(24);
  });

  test("LUT_3D_INPUT_RANGE sets the domain", () => {
    const rows = "0 0 0\n".repeat(8);
    expect(parseCube(`LUT_3D_SIZE 2\nLUT_3D_INPUT_RANGE 0 4\n${rows}`).domainMax).toEqual([
      4, 4, 4,
    ]);
    // MIN may come first even when it is above the default max of 1.
    expect(
      parseCube(`LUT_3D_SIZE 2\nDOMAIN_MIN 2 2 2\nDOMAIN_MAX 3 3 3\n${rows}`).domainMin,
    ).toEqual([2, 2, 2]);
  });

  test.each([
    ["0 0 0\n", /line 1: data before LUT_3D_SIZE/],
    ["# nothing\n", /line 2: missing LUT_3D_SIZE/],
    ["LUT_3D_SIZE 2\n0 0 0\n0 0 0\n", /line 4: expected 8 values .* got 2/],
    [`LUT_3D_SIZE 2\n${"0 0 0\n".repeat(9)}`, /line 10: more than 8 values/],
    ["LUT_1D_SIZE 1024\n", /line 1: 1D LUTs are not supported/],
    ["LUT_3D_SIZE 2\n0 0 zero\n", /line 2: a data row needs 3 numbers/],
    ["LUT_3D_SIZE 2\n0 0\n", /line 2: a data row needs 3 numbers/],
    [
      `LUT_3D_SIZE 2\nDOMAIN_MIN 0 1 0\nDOMAIN_MAX 1 1 1\n${"0 0 0\n".repeat(8)}`,
      /line 3: DOMAIN_MIN must/,
    ],
    ["LUT_3D_SIZE 2\nGAMMA 2.2\n", /line 2: unknown keyword GAMMA/],
    ["LUT_3D_SIZE 1\n", /line 1: LUT_3D_SIZE must be 2-256/],
    [`LUT_3D_SIZE 2\n0 0 0\nTITLE "late"\n`, /line 3: keyword TITLE after data/],
    ["toString\n", /line 1: unknown keyword toString/],
    ["LUT_3D_SIZE 2.5\n", /line 1: LUT_3D_SIZE must be 2-256, got 2.5/],
    ["LUT_3D_SIZE 257\n", /line 1: LUT_3D_SIZE must be 2-256/],
    ["LUT_3D_SIZE 2 3\n", /line 1: LUT_3D_SIZE needs 1 numbers/],
    ["DOMAIN_MAX 1 1\n", /line 1: DOMAIN_MAX needs 3 numbers/],
    ["LUT_3D_INPUT_RANGE 0\n", /line 1: LUT_3D_INPUT_RANGE needs 2 numbers/],
    [`LUT_3D_SIZE 2\nLUT_3D_INPUT_RANGE 1 0\n${"0 0 0\n".repeat(8)}`, /line 2: DOMAIN_MIN must/],
  ])("rejects %p", (text, message) => {
    expect(() => parseCube(text)).toThrow(message);
  });
});

describe("isNeutralGrade", () => {
  test("the default grade is neutral", () => {
    expect(isNeutralGrade(neutral)).toBe(true);
    expect(isNeutralGrade({ ...neutral, gradeGraphics: true })).toBe(true);
  });

  test("any non-zero field or an active cube is not neutral", () => {
    for (const field of [
      "exposure",
      "contrast",
      "saturation",
      "temperature",
      "tint",
      "shadows",
      "highlights",
    ] as const)
      expect(isNeutralGrade({ ...neutral, [field]: 0.1 })).toBe(false);
    expect(isNeutralGrade({ ...neutral, cubePath: "/x.cube" })).toBe(false);
    expect(isNeutralGrade({ ...neutral, cubePath: "/x.cube", cubeIntensity: 0 })).toBe(true);
  });
});

describe("applyCube", () => {
  test("an identity cube returns its input", () => {
    const cube = identity(5);
    for (const rgb of [
      [0, 0, 0],
      [1, 1, 1],
      [0.2, 0.7, 0.45],
      [0.9, 0.1, 0.33],
    ] as [number, number, number][]) {
      const out = applyCube(cube, rgb);
      for (let ch = 0; ch < 3; ch++) expect(out[ch]).toBeCloseTo(rgb[ch]!, 9);
    }
  });
});
