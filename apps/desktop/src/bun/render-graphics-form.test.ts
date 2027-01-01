// Particles that form a real layer, as drawn: where they land, how they swap with it, and with other effects.
import { createCanvas } from "@napi-rs/canvas";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STYLE_PRESET,
  type FormLayer,
  type MotionBlur,
  NO_MOTION_BLUR,
  type OverlayItem,
} from "@ummea/core";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { formDotFinder } from "./render-graphics-paint";
import { BLURS, id, IDENTITY, t } from "./render-graphics-fuzz";

type Item = Extract<OverlayItem, { kind: "graphics" }>;
type Layer = Item["layers"][number];
type End = FormLayer["to"];
const LOGO = id(70);
const [W, H] = [960, 540];
const dir = mkdtempSync(join(tmpdir(), "ummea-form-"));
const textures = { [LOGO]: join(dir, "logo.png") };

beforeAll(() => {
  registerFonts(() => {});
  // A ring and a dot on clear, in two colours.
  const canvas = createCanvas(400, 400);
  const c = canvas.getContext("2d");
  c.strokeStyle = "#e0438f";
  c.lineWidth = 70;
  c.beginPath();
  c.arc(200, 200, 150, 0, 5);
  c.stroke();
  c.fillStyle = "#ffb03a";
  c.beginPath();
  c.arc(200, 200, 60, 0, 7);
  c.fill();
  writeFileSync(textures[LOGO]!, canvas.toBuffer("image/png"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const box = { xPermille: 200, yPermille: 300, widthPermille: 600, heightPermille: 400 };
const word = {
  kind: "text",
  box,
  text: "Brindle",
  color: "#ffffff",
  fontSizePermille: 200,
  weight: 700,
  align: "centre",
} as const satisfies End;
const drop = {
  kind: "shape",
  geometry: { type: "ellipse", centre: [500, 500], rx: 220, ry: 160 },
  stroke: "#36c5ff",
  strokeWidthPermille: 10,
  fill: "#36c5ff",
} as const satisfies End;
const logo = {
  kind: "rect",
  box: { xPermille: 360, yPermille: 250, widthPermille: 281, heightPermille: 500 },
  color: "#ffffff",
  texture: { kind: "image", assetId: LOGO, fit: "cover" },
} as const satisfies End;
const loose = {
  kind: "area",
  box: { xPermille: 0, yPermille: 0, widthPermille: 1_000, heightPermille: 1_000 },
} as const satisfies End;

const form = (over: Partial<FormLayer> = {}): FormLayer => ({
  kind: "particles",
  shape: "form",
  seed: 4,
  from: word,
  to: logo,
  ...over,
});
// Down from the top right, past all of the word's box.
const swoop = {
  points: [
    [1_050, -50, 200],
    [300, 200, 900],
    [750, 420, 500],
    [150, 600, 200],
    [900, 620, 300],
  ],
} satisfies FormLayer["path"];
const item = (layers: Layer[], formPermille?: number, extra: Partial<Item> = {}): Item => ({
  id: id(1),
  kind: "graphics",
  range: { in: t(0), out: t(20) },
  transform: { ...IDENTITY, ...(formPermille !== undefined && { formPermille }) },
  layers,
  ...extra,
});
const flying = [
  { property: "formPermille", frame: 4, value: 0, easing: "linear" },
  { property: "formPermille", frame: 14, value: 1_000 },
] as const;

type Options = {
  size?: readonly [number, number];
  blur?: MotionBlur;
  start?: number;
  end?: number;
  reference?: boolean;
  light?: boolean;
};
async function render(
  items: OverlayItem[],
  { size: [width, height] = [W, H], blur = NO_MOTION_BLUR, start = 0, end, ...rest }: Options = {},
) {
  const source = graphicsFrames({
    items,
    startFrame: start,
    endFrame: end ?? start + 1,
    width,
    height,
    blur,
    style: DEFAULT_STYLE_PRESET,
    textures,
    fps: 30,
    ...rest,
  });
  const frames: Uint8Array[] = [];
  for await (const px of source.frames) frames.push(px.slice());
  return { frames, draws: source.draws() };
}
const still = async (layer: Layer, permille?: number, options?: Options) =>
  (await render([item([layer], permille)], options)).frames[0]!;
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;
// The furthest any colour is apart once laid over black, or how solid it is.
function furthest(a: Uint8Array, b: Uint8Array): number {
  let most = 0;
  for (let i = 0; i < a.length; i += 4) {
    const [p, q] = [a[i + 3]!, b[i + 3]!];
    most = Math.max(most, Math.abs(p - q));
    for (const k of [0, 1, 2]) most = Math.max(most, Math.abs(a[i + k]! * p - b[i + k]! * q) / 255);
  }
  return most;
}
const ends: [string, End][] = [
  ["a word", word],
  ["a shape", drop],
  ["a see-through logo", logo],
];

describe("landing", () => {
  // Every dot has landed at 920 and the real layer is not over them yet.
  // Along a path there are fewer.
  const landings = (["", " off a path"] as const).flatMap((way) =>
    ends.map(([name, to]) => [name, way, to, way ? { path: swoop } : {}] as const),
  );
  test.each(landings)("the dots alone cover %s and stay on it%s", async (_n, _w, to, over) => {
    const size = [1_920, 1_080] as const;
    const real = await still(to as Layer, undefined, { size });
    const dots = await still(form({ from: loose, to, ...over }), 920, { size });
    let [solid, covered, past, off] = [0, 0, 0, 0];
    for (let i = 3; i < real.length; i += 4) {
      if (Math.abs(real[i]! - dots[i]!) > 16) off++;
      if (real[i]! >= 128) {
        solid++;
        if (dots[i]! >= 128) covered++;
      } else if (dots[i]! >= 128) {
        // At most the soft edge itself.
        const row = size[0] * 4;
        if (![i - 4, i + 4, i - row, i + row].some((n) => real[n]! >= 128)) past++;
      }
    }
    expect(solid).toBeGreaterThan(20_000);
    expect(covered / solid).toBeGreaterThanOrEqual(0.95);
    expect(past).toBe(0);
    // With its own soft edge, and no specks.
    expect(off / solid).toBeLessThan(0.0005);
  });

  test.each([
    ["enlarged", 2_000, 2_000],
    ["shrunk", 400, 400],
    ["squashed", 1_400, 400],
  ])("the dots alone cover a line of fixed width, %s", async (_name, scaleX, scaleY) => {
    const size = [1_920, 1_080] as const;
    const transform = { ...IDENTITY, scaleXPermille: scaleX, scaleYPermille: scaleY };
    const outlines: Extract<Layer, { kind: "shape" }>["geometry"][] = [
      { type: "ellipse", centre: [500, 500], rx: 220, ry: 200 },
      { type: "regularPolygon", centre: [500, 500], radius: 220, sides: 3 },
    ];
    for (const geometry of outlines) {
      const line = {
        kind: "shape",
        geometry,
        stroke: "#36c5ff",
        strokeWidthPermille: 20,
        strokeFixed: true,
      } as const satisfies End;
      const shown = async (layer: Layer, formPermille?: number) => {
        const one = item([layer], undefined, {
          transform: { ...transform, ...(formPermille !== undefined && { formPermille }) },
        });
        return (await render([one], { size })).frames[0]!;
      };
      const real = await shown(line);
      expect(same(await shown(form({ from: loose, to: line }), 1_000), real)).toBe(true);
      const dots = await shown(form({ from: loose, to: line }), 920);
      let [solid, off] = [0, 0];
      for (let i = 3; i < real.length; i += 4) {
        if (real[i]! >= 128) solid++;
        if (Math.abs(real[i]! - dots[i]!) > 16) off++;
      }
      expect(solid).toBeGreaterThan(5_000);
      expect(off / solid).toBeLessThan(0.0005);
    }
  });

  test.each(ends)("at rest %s is the plain layer, byte for byte", async (_name, end) => {
    const real = await still(end as Layer);
    expect(same(await still(form({ from: loose, to: end }), 1_000), real)).toBe(true);
    expect(same(await still(form({ from: loose, to: end })), real)).toBe(true);
    expect(same(await still(form({ from: end, to: loose }), 0), real)).toBe(true);
  });

  test.each(ends)("along a path too: %s rests as the plain layer", async (_name, end) => {
    const real = await still(end as Layer);
    const path = { path: swoop, lingerPermille: 300, softnessPermille: 600 };
    expect(same(await still(form({ from: loose, to: end, ...path }), 1_000), real)).toBe(true);
    expect(same(await still(form({ from: end, ...path }), 0), real)).toBe(true);
    for (const at of [0, 1_000]) {
      const near = await still(form({ from: end, to: end, ...path, show: "near" }), at);
      expect(near.some((v) => v > 0)).toBe(false);
    }
  });

  test("spare dots thin out over the whole word, which is there from the swap's end", async () => {
    const layer = form({ from: loose, to: word, path: swoop, lingerPermille: 300 });
    const real = await still(word);
    // The word is white, and so are they: only what lies outside it can change.
    const beside = async (permille: number) => {
      const px = await still(layer, permille);
      let n = 0;
      for (let i = 3; i < px.length; i += 4) {
        expect(px[i]!).toBeGreaterThanOrEqual(real[i]! - 1);
        if (px[i]! > real[i]! + 8) n++;
      }
      return n;
    };
    const left = [];
    for (const at of [780, 830, 880, 930, 980]) left.push(await beside(at));
    expect(left[0]).toBeGreaterThan(300);
    for (let n = 1; n < left.length; n++) expect(left[n]).toBeLessThan(left[n - 1]!);
    expect(await beside(1_000)).toBe(0);
  });

  test("the last and first steps change no pixel abruptly", async () => {
    const options = { size: [480, 270] } as const;
    const [first, last] = [
      await still(word, undefined, options),
      await still(logo, undefined, options),
    ];
    expect(furthest(await still(form(), 1, options), first)).toBeLessThanOrEqual(2);
    expect(furthest(await still(form(), 999, options), last)).toBeLessThanOrEqual(2);
    // From the dots alone to the real layer, 10 at a time.
    const landing = item([form()], undefined, {
      keyframes: [
        { property: "formPermille", frame: 0, value: 920, easing: "linear" },
        { property: "formPermille", frame: 8, value: 1_000 },
      ],
    });
    const { frames } = await render([landing], { ...options, end: 9 });
    frames.slice(1).forEach((now, f) => expect(furthest(now, frames[f]!)).toBeLessThan(70));
    expect(same(frames[8]!, last)).toBe(true);
  });

  test("a solid word isn't taken for a see-through one by a soft pixel where its strokes meet", async () => {
    const wide = { xPermille: 100, yPermille: 350, widthPermille: 800, heightPermille: 300 };
    const seeThrough = async (color: string) => {
      const layer = form({
        seed: 7,
        from: { ...word, box: wide, fontSizePermille: 220, color },
        to: { ...word, text: "Velora", box: wide, fontSizePermille: 220 },
      });
      const items = [item([layer])];
      const dots = await formDotFinder(items, textures, 1_920, 1_080, DEFAULT_STYLE_PRESET);
      return dots(layer, undefined).seeThrough;
    };
    expect(await seeThrough("#ffffff")).toBe(false);
    expect(await seeThrough("#ffffff80")).toBe(true);
  });

  test("a draft's dots are its export's", async () => {
    const dotsAt = async (width: number, height: number) =>
      (await formDotFinder([item([form()])], textures, width, height, DEFAULT_STYLE_PRESET))(
        form(),
        undefined,
      );
    expect(await dotsAt(480, 270)).toEqual(await dotsAt(1_920, 1_080));
  });
});

describe("a gradient that flows", () => {
  const texture = {
    kind: "linearGradient" as const,
    colors: ["#ff0000", "#0000ff"],
    angleDeg: 0,
  };
  // Small, as finding dots takes as long as their target is large.
  const patch = { xPermille: 350, yPermille: 400, widthPermille: 300, heightPermille: 200 };
  const wash = { kind: "rect", box: patch, color: "#ffffff", texture } as const satisfies End;
  const rim = {
    ...drop,
    fill: undefined,
    strokeWidthPermille: 60,
    strokeColors: ["#ff0000", "#0000ff"],
  } as const satisfies End;
  const size = [480, 270] as const;
  const at = async (layer: Layer, formPermille?: number, flowPermille?: number) => {
    const transform = {
      ...IDENTITY,
      ...(formPermille !== undefined && { formPermille }),
      ...(flowPermille !== undefined && { flowPermille }),
    };
    return (await render([item([layer], undefined, { transform })], { size })).frames[0]!;
  };
  // How far red and blue are apart on average, where both are solid.
  const apart = (a: Uint8Array, b: Uint8Array) => {
    let [sum, solid] = [0, 0];
    for (let i = 0; i < a.length; i += 4) {
      if (a[i + 3]! < 250 || b[i + 3]! < 250) continue;
      sum += Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 2]! - b[i + 2]!);
      solid++;
    }
    expect(solid).toBeGreaterThan(2_000);
    return sum / solid / 2;
  };

  test.each([
    ["a fill", wash],
    ["an outline", rim],
  ] as [string, End][])("%s: the dots alone have its colours", async (_name, end) => {
    for (const flow of [undefined, 500]) {
      const real = await at(end as Layer, undefined, flow);
      expect(apart(await at(form({ from: loose, to: end }), 919, flow), real)).toBeLessThan(8);
      expect(apart(await at(form({ from: end, to: loose }), 81, flow), real)).toBeLessThan(8);
    }
    const [still, moved] = [await at(end as Layer), await at(end as Layer, undefined, 500)];
    expect(apart(still, moved)).toBeGreaterThan(60);
  });

  test("only colours change with it, once per loop, and a still one ignores it", async () => {
    const swarm = form({ from: wash, to: logo });
    const held = form({ to: { ...wash, texture: { ...texture, still: true } } });
    const dots = await formDotFinder([item([swarm])], textures, ...size, DEFAULT_STYLE_PRESET);
    const bare = (flow?: number) =>
      dots(swarm, flow).dots.map(({ from, to, ...way }) => ({
        ...way,
        from: [from.x, from.y, from.r],
        to,
      }));
    expect(bare(500)).toEqual(bare());
    expect(bare(0)).toEqual(bare());
    expect(dots(swarm, 500)).not.toEqual(dots(swarm, undefined));
    expect(dots(swarm, 1_500)).toBe(dots(swarm, 500));
    expect(dots(swarm, -500)).toBe(dots(swarm, 500));
    expect(dots(held, 500)).toBe(dots(held, undefined));
  });
});

describe("in a render", () => {
  const size = [320, 180] as const;
  const few = { count: 300 };
  const moving = (extra: Partial<Item> = {}, layer = form()) => [
    item([layer], undefined, { keyframes: [...flying], ...extra }),
  ];

  test("a middle frame drawn first is the one drawn in order", async () => {
    const blur = BLURS[1]![1];
    const inOrder = await render(moving({}, form(few)), { size, blur, start: 8, end: 11 });
    const alone = await render(moving({}, form(few)), { size, blur, start: 9 });
    expect(same(alone.frames[0]!, inOrder.frames[1]!)).toBe(true);
    const other = await render(moving({}, form({ ...few, seed: 5 })), { size, blur, start: 9 });
    expect(same(alone.frames[0]!, other.frames[0]!)).toBe(false);
  });

  test("a flying swarm is blurred over enough moments to streak, the swap over the usual", async () => {
    const blur = BLURS[1]![1];
    const drawsOf = async (value: number) => {
      const keyframes = [
        { property: "formPermille", frame: 4, value, easing: "linear" },
        { property: "formPermille", frame: 14, value: value + 60 },
      ] as const;
      const items = [item([form(few)], undefined, { keyframes: [...keyframes] })];
      return (await render(items, { size, blur, start: 9 })).draws;
    };
    expect(await drawsOf(500)).toBe(24);
    expect(await drawsOf(930)).toBe(blur.samples);
  });

  test("a flying swarm's tight glow streaks as evenly as the swarm", async () => {
    const layer = form({ ...few, glow: { strengthPermille: 1_000, reachPermille: 40 } });
    const lightWith = async (blur: MotionBlur) => {
      const { frames } = await render(moving({}, layer), { size, blur, start: 9, light: true });
      return frames[0]!.subarray(size[0] * size[1] * 4);
    };
    const blur = BLURS[1]![1];
    const light = await lightWith(blur);
    expect(light.some((v, i) => i % 4 !== 3 && v > 100)).toBe(true);
    expect(same(light, await lightWith({ ...blur, samples: 24 }))).toBe(true);
  });

  const bar = {
    kind: "rect",
    box: { xPermille: 0, yPermille: 450, widthPermille: 1_000, heightPermille: 100 },
    color: "#20406080",
  } as const;
  const lit = form({
    ...few,
    glow: { strengthPermille: 1_000, reachPermille: 60 },
    colors: ["#ff5a36", "accent"],
  });
  // Rest, fading out of the word, flight, fading into the logo, rest.
  const quick = [
    { property: "formPermille", frame: 1, value: 0, easing: "linear" },
    { property: "formPermille", frame: 2, value: 40, easing: "linear" },
    { property: "formPermille", frame: 5, value: 960, easing: "linear" },
    { property: "formPermille", frame: 6, value: 1_000 },
  ] as const;
  const [sharp, blurred] = [NO_MOTION_BLUR, BLURS[1]![1]];
  const faded = { transform: { ...IDENTITY, opacityPermille: 500 } };
  const cases: [string, OverlayItem[], MotionBlur, boolean][] = [
    ["sharp", moving({}, form(few)), sharp, false],
    ["blurred", moving({}, form(few)), blurred, false],
    ["faded", moving(faded, form(few)), sharp, false],
    ["faded and blurred", moving(faded, form(few)), blurred, false],
    ["glowing over another layer", moving({ layers: [bar, lit] }), sharp, true],
  ];
  test.each(cases)("fast frames equal reference frames: %s", async (_name, items, blur, light) => {
    const keyed = items.map((i) => ({ ...i, keyframes: [...quick] }) as OverlayItem);
    const options = { size, blur, end: 8, light };
    const fast = await render(keyed, options);
    const slow = await render(keyed, { ...options, reference: true });
    expect(fast.frames).toHaveLength(8);
    fast.frames.forEach((px, f) => expect(same(px, slow.frames[f]!)).toBe(true));
  });

  test("a formed logo is drawn once while it holds", async () => {
    const { draws } = await render(moving(), { size, start: 14, end: 20 });
    expect(draws).toBe(1);
  });

  test("overlapping dots of a faded swarm don't show through each other", async () => {
    const plain = form({ from: drop, to: loose, swirlPermille: 0 });
    const half = item([plain], 400, {
      transform: { ...IDENTITY, formPermille: 400, opacityPermille: 500 },
    });
    const [px] = (await render([half], { size })).frames;
    let most = 0;
    for (let i = 3; i < px!.length; i += 4) most = Math.max(most, px![i]!);
    expect(most).toBeLessThanOrEqual(128);
  });

  test("each copy of a repeat forms in its own colour", async () => {
    const copies = item(
      [form({ from: loose, to: { ...drop, fill: "each", stroke: "each" } })],
      920,
      {
        repeat: { count: 2, step: [0, 0], colors: ["#ff0000", "#00ff00"] },
      },
    );
    const [px] = (await render([copies], { size })).frames;
    const middle = (90 * size[0] + 160) * 4;
    // The last copy is on top; a dot's soft edge may let a little of the first through.
    expect(px![middle]).toBeLessThan(40);
    expect(px![middle + 1]).toBeGreaterThan(200);
  });

  test("a target that shows nothing fails with what to check", async () => {
    const hidden = { ...word, box: { ...box, yPermille: 1_800 } };
    await expect(still(form({ to: hidden }), 500, { size })).rejects.toThrow(
      "Particles can't form a text that shows nothing in the frame",
    );
  });
});
