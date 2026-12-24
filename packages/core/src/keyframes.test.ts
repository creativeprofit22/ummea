import { expect, test } from "bun:test";
import { sampleKeyframes, transformAt, type Keyframe } from "./index";
import { IDENTITY_TRANSFORM, keyframeExpression, keyframeRuns } from "./keyframes";

const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const fade = (easing?: string): Keyframe[] => [
  { property: "opacityPermille", frame: 10, value: 0, ...(easing ? { easing } : {}) },
  { property: "opacityPermille", frame: 20, value: 1_000 },
];

test("eases between two keys with the left key's easing", () => {
  expect(sampleKeyframes(fade("linear"), "opacityPermille", 15)).toBe(500);
  expect(sampleKeyframes(fade("linear"), "opacityPermille", 12)).toBeCloseTo(200, 9);
  // easeInOut is symmetric: midpoint is half, a quarter in is below linear.
  expect(sampleKeyframes(fade(), "opacityPermille", 15)).toBeCloseTo(500, 6);
  expect(sampleKeyframes(fade(), "opacityPermille", 12)!).toBeLessThan(200);
});

test("holds before the first key and after the last", () => {
  expect(sampleKeyframes(fade(), "opacityPermille", 0)).toBe(0);
  expect(sampleKeyframes(fade(), "opacityPermille", 10)).toBe(0);
  expect(sampleKeyframes(fade(), "opacityPermille", 20)).toBe(1_000);
  expect(sampleKeyframes(fade(), "opacityPermille", 500)).toBe(1_000);
});

test("a single key is constant and an unkeyed property is undefined", () => {
  const one: Keyframe[] = [{ property: "rotationMilliDegrees", frame: 5, value: 45_000 }];
  for (const f of [0, 5, 99]) expect(sampleKeyframes(one, "rotationMilliDegrees", f)).toBe(45_000);
  expect(sampleKeyframes(one, "opacityPermille", 5)).toBeUndefined();
});

test("transformAt overrides keyed properties on the base, offset from the item start", () => {
  const base = { ...IDENTITY_TRANSFORM, positionXPermille: 100, scaleXPermille: 2_000 };
  const item = { range: { in: t(30) }, transform: base, keyframes: fade("linear") };
  expect(transformAt(item, 45)).toEqual({ ...base, opacityPermille: 500 });
  expect(transformAt({ ...item, keyframes: undefined }, 45)).toBe(base);
});

test("a caption has no transform, so its keys compose on identity", () => {
  const caption = { range: { in: t(0) }, keyframes: fade("linear") };
  expect(transformAt(caption, 15)).toEqual({ ...IDENTITY_TRANSFORM, opacityPermille: 500 });
  expect(transformAt({ range: { in: t(0) } }, 15)).toEqual(IDENTITY_TRANSFORM);
});

test("keyframeExpression: no keys is the base, one key is a constant", () => {
  expect(keyframeExpression([], "scaleXPermille", 1_250, "N")).toBe("1250");
  const one: Keyframe[] = [{ property: "scaleXPermille", frame: 5, value: 1_500 }];
  expect(keyframeExpression(one, "scaleXPermille", 1_000, "N")).toBe("1500");
  expect(keyframeExpression(one, "scaleYPermille", 1_000, "N")).toBe("1000");
});

test("keyframeExpression: two keys hold, ease with the left key's easing, then hold", () => {
  const keys: Keyframe[] = [
    { property: "positionXPermille", frame: 10, value: -100, easing: "linear" },
    { property: "positionXPermille", frame: 20, value: 300 },
  ];
  expect(keyframeExpression(keys, "positionXPermille", 0, "N")).toBe(
    "if(lt(N,10),(-100),if(lt(N,20),(-100)+400*((N-10)/10),300))",
  );
  const down = keyframeExpression(
    [keys[0]!, { ...keys[1]!, value: -300 }],
    "positionXPermille",
    0,
    "N",
  );
  expect(down).toContain("(-100)+(-200)*");
  expect(keyframeExpression(fade(), "opacityPermille", 0, "N")).toContain("while(");
});

test("keyframeExpression: three segments store per-segment values and share each easing once", () => {
  const keys: Keyframe[] = [
    { property: "scaleXPermille", frame: 0, value: 1_000, easing: "linear" },
    { property: "scaleXPermille", frame: 10, value: 1_200, easing: "steps(1)" },
    { property: "scaleXPermille", frame: 20, value: 1_000, easing: "linear" },
    { property: "scaleXPermille", frame: 30, value: 1_100 },
  ];
  expect(keyframeExpression(keys, "scaleXPermille", 1_000, "N")).toBe(
    "if(lt(N,0),1000,if(lt(N,30),(" +
      "if(lt(N,10),st(6,1000);st(7,200);st(8,(N-0)/10);st(5,0)," +
      "if(lt(N,20),st(6,1200);st(7,(-200));st(8,(N-10)/10);st(5,1)," +
      "st(6,1000);st(7,100);st(8,(N-20)/10);st(5,0)))" +
      ";ld(6)+ld(7)*if(eq(ld(5),0),(ld(8)),(floor(clip(ld(8),0,1)*1)*1))),1100))",
  );
});

test("keyframeExpression formats numbers like easing expressions: rounded, negatives wrapped", () => {
  const keys: Keyframe[] = [
    { property: "scaleXPermille", frame: 0, value: 0.1, easing: "linear" },
    { property: "scaleXPermille", frame: 10, value: 0.3 },
  ];
  expect(keyframeExpression(keys, "scaleXPermille", 0, "N")).toBe(
    "if(lt(N,0),0.1,if(lt(N,10),0.1+0.2*((N-0)/10),0.3))",
  );
});

test("drawPermille keys interpolate; an unkeyed base without it stays without it", () => {
  const range = { in: t(0) };
  const keyframes: Keyframe[] = [
    { property: "drawPermille", frame: 0, value: 0, easing: "linear" },
    { property: "drawPermille", frame: 10, value: 1_000 },
  ];
  const base = { ...IDENTITY_TRANSFORM };
  delete (base as { drawPermille?: number }).drawPermille;
  expect(transformAt({ range, transform: base, keyframes }, 5).drawPermille).toBe(500);
  expect(transformAt({ range, transform: base, keyframes }, 20).drawPermille).toBe(1_000);
  const fadeOnly = transformAt({ range, transform: base, keyframes: fade() }, 15);
  expect("drawPermille" in fadeOnly).toBe(false);
});

test("countPermille keys interpolate and default to the final value", () => {
  const range = { in: t(0) };
  const keyframes: Keyframe[] = [
    { property: "countPermille", frame: 0, value: 0, easing: "linear" },
    { property: "countPermille", frame: 10, value: 1_000 },
  ];
  expect(IDENTITY_TRANSFORM.countPermille).toBe(1_000);
  const { countPermille: _, ...base } = IDENTITY_TRANSFORM;
  expect(transformAt({ range, transform: base, keyframes }, 5).countPermille).toBe(500);
  expect(transformAt({ range, transform: base, keyframes }, 20).countPermille).toBe(1_000);
  expect("countPermille" in transformAt({ range, transform: base, keyframes: fade() }, 15)).toBe(
    false,
  );
});

test("morphPermille keys interpolate and default to the start shape", () => {
  const range = { in: t(0) };
  const keyframes: Keyframe[] = [
    { property: "morphPermille", frame: 0, value: 0, easing: "linear" },
    { property: "morphPermille", frame: 10, value: 1_000 },
  ];
  expect(IDENTITY_TRANSFORM.morphPermille).toBe(0);
  const base = { ...IDENTITY_TRANSFORM };
  delete (base as { morphPermille?: number }).morphPermille;
  expect(transformAt({ range, transform: base, keyframes }, 5).morphPermille).toBe(500);
  expect(transformAt({ range, transform: base, keyframes }, 20).morphPermille).toBe(1_000);
  expect("morphPermille" in transformAt({ range, transform: base, keyframes: fade() }, 15)).toBe(
    false,
  );
});

test("maskScalePermille keys interpolate and default to full size", () => {
  const range = { in: t(0) };
  const keyframes: Keyframe[] = [
    { property: "maskScalePermille", frame: 0, value: 0, easing: "linear" },
    { property: "maskScalePermille", frame: 10, value: 1_000 },
  ];
  expect(IDENTITY_TRANSFORM.maskScalePermille).toBe(1_000);
  const base = { ...IDENTITY_TRANSFORM };
  delete (base as { maskScalePermille?: number }).maskScalePermille;
  expect(transformAt({ range, transform: base, keyframes }, 5).maskScalePermille).toBe(500);
  expect(
    "maskScalePermille" in transformAt({ range, transform: base, keyframes: fade() }, 15),
  ).toBe(false);
});

test("3D rotation keys interpolate and default to flat", () => {
  const range = { in: t(0) };
  const keyframes: Keyframe[] = [
    { property: "rotationYMilliDegrees", frame: 0, value: 0, easing: "linear" },
    { property: "rotationYMilliDegrees", frame: 10, value: 90_000 },
    { property: "rotationXMilliDegrees", frame: 0, value: -30_000 },
  ];
  expect(IDENTITY_TRANSFORM.rotationXMilliDegrees).toBe(0);
  expect(IDENTITY_TRANSFORM.rotationYMilliDegrees).toBe(0);
  expect(IDENTITY_TRANSFORM.rotationZMilliDegrees).toBe(0);
  const base = { ...IDENTITY_TRANSFORM };
  delete (base as { rotationYMilliDegrees?: number }).rotationYMilliDegrees;
  const mid = transformAt({ range, transform: base, keyframes }, 5);
  expect(mid.rotationYMilliDegrees).toBe(45_000);
  expect(mid.rotationXMilliDegrees).toBe(-30_000);
  expect(mid.rotationZMilliDegrees).toBe(0);
  expect(transformAt({ range, transform: base, keyframes }, 20).rotationYMilliDegrees).toBe(90_000);
});

test("drift: the export expression and held-pose runs match the preview sampler", () => {
  const drift = {
    startFrame: -3,
    endFrame: 17,
    easing: "linear",
    scalePermille: 1_200,
    xPermille: 20,
    yPermille: -10,
    pivotXPermille: 100,
    pivotYPermille: -200,
  };
  const keys: Keyframe[] = [
    { property: "scaleXPermille", frame: 4, value: 800, easing: "linear" },
    { property: "scaleXPermille", frame: 12, value: 1_000 },
    { property: "positionXPermille", frame: 4, value: 50, easing: "linear" },
    { property: "positionXPermille", frame: 12, value: 0 },
  ];
  const item = { range: { in: { value: 0 } }, keyframes: keys, drift };
  const properties = [
    "positionXPermille",
    "positionYPermille",
    "scaleXPermille",
    "scaleYPermille",
  ] as const;
  const runs = keyframeRuns(keys, properties, IDENTITY_TRANSFORM, 25, drift);
  for (const property of properties) {
    const source = keyframeExpression(
      keys,
      property,
      IDENTITY_TRANSFORM[property],
      "n",
      drift,
    ).replaceAll("if(", "iff(");
    const run = new Function("n", "iff", "lt", "lte", "gte", `return ${source}`);
    for (let n = 0; n < 25; n++) {
      const want = transformAt(item, n)[property];
      const got = run(
        n,
        (c: boolean, a: number, b: number) => (c ? a : b),
        (a: number, b: number) => a < b,
        (a: number, b: number) => a <= b,
        (a: number, b: number) => a >= b,
      ) as number;
      expect(got).toBeCloseTo(want, 3);
      const held = runs.find((r) => n >= r.start && n <= r.end)!;
      expect(held.values[properties.indexOf(property)]).toBeCloseTo(want, 6);
    }
  }
});
