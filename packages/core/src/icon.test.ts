import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, Path2D } from "@napi-rs/canvas";
import { drawShape, type ShapeLayer } from "./draw-shape";
import { graphicsLayerSchema } from "./graphics-layer";
import { findIcon, iconLayers, pathOutlines, solidAreas, type IconSet } from "./icon";
import { DEFAULT_STYLE_PRESET } from "./index";

const ICONS = join(import.meta.dir, "../../../apps/desktop/assets/icons");
const shipped = (file: string) => JSON.parse(readFileSync(join(ICONS, file), "utf8")) as IconSet;
const lines = shipped("lucide.json");
const solids = shipped("phosphor-fill.json");

const SIDE = 64;
const WHITE = { sizePermille: 1_000, color: "#ffffff" };

function inkOf(layers: readonly ShapeLayer[], side = SIDE) {
  const ctx = createCanvas(side, side).getContext("2d");
  for (const layer of layers)
    drawShape(ctx, layer, side, side, 1_000, DEFAULT_STYLE_PRESET.colour.palette);
  return ctx.getImageData(0, 0, side, side).data;
}

// The canvas library's own reading of a path, to compare ours with.
function svgInk(paths: readonly string[], grid: number, side = SIDE, stroke?: number) {
  const ctx = createCanvas(side, side).getContext("2d");
  ctx.scale(side / grid, side / grid);
  ctx.fillStyle = ctx.strokeStyle = "#ffffff";
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.lineWidth = stroke ?? 0;
  for (const path of paths.map((d) => new Path2D(d)))
    if (stroke === undefined) ctx.fill(path);
    else ctx.stroke(path);
  return ctx.getImageData(0, 0, side, side).data;
}

function overlap(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let [both, either] = [0, 0];
  for (let i = 3; i < a.length; i += 4) {
    both += Math.min(a[i]!, b[i]!);
    either += Math.max(a[i]!, b[i]!);
  }
  return both / either;
}

const strokePath = (d: string) =>
  `<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="${d}"/>`;

describe("reading icon paths", () => {
  test.each([
    ["M, L and closing", "M4 4L20 4L12 20Z"],
    ["repeated and relative points", "m4 4 16 0 0 16l-16 0z"],
    ["H and V", "M4 4H20V12h-8v8"],
    ["C and a mirrored S", "M2 12C4 2 8 2 12 12S20 22 22 12"],
    ["s with nothing to mirror", "M4 4s8 0 8 8"],
    ["Q and mirrored T", "M2 12Q6 2 10 12T18 12t4 0"],
    ["large and small arcs", "M4 12A8 8 0 1 0 12 4M4 4a6 3 30 0 1 8 8"],
    ["packed arc flags and numbers", "M9.7 4.1a2.3 2.3 0 014.6.1 2.3 2.3 0 10-1.5.5"],
    ["an arc too small to reach", "M4 12a1 1 0 0 1 16 0"],
    ["drawing on after closing", "M4 4h6v6zl-2 12"],
    ["dots of no length", "M8 12h8m-4 4zm0-8zM4 4h0"],
    ["exponents", "M4e0 4L2e1 1.2E1"],
  ])("%s match the canvas library", (_, d) => {
    const side = 240;
    const ours = inkOf(iconLayers(strokePath(d), 24, { width: side, height: side }, WHITE), side);
    expect(overlap(ours, svgInk([d], 24, side, 2))).toBeGreaterThan(0.98);
  });

  test("curves are split finely enough to look round at full height", () => {
    const [circle] = pathOutlines("M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0", 24 / 12_000);
    const points = circle!.points;
    const middles = points
      .slice(1)
      .map((p, i) => [(p[0] + points[i]![0]) / 2, (p[1] + points[i]![1]) / 2]);
    const flattest = Math.min(...middles.map(([x, y]) => Math.hypot(x! - 12, y! - 12)));
    // 24 units are 1080 px.
    expect((10 - flattest) * 45).toBeLessThan(0.1);
  });

  test.each([
    ["<text>a</text>", "<text>"],
    ['<path transform="scale(2)" d="M0 0h1"/>', "transform"],
    ['<path fill="url(#a)" d="M0 0h1"/>', "url(#a)"],
    ['<path d="M0 0B1 1"/>', "command B"],
    ['<path d="M0 0L1"/>', "1 numbers"],
  ])("%s is refused by name", (body, says) => {
    expect(() => iconLayers(body, 24, { width: 100, height: 100 }, WHITE)).toThrow(says);
  });
});

describe("solid icons", () => {
  const RING = "M2 2h20v20h-20zM7 7v10h10v-10z";
  const at = (ink: Uint8ClampedArray, x: number, y: number) =>
    ink[(Math.floor((y / 24) * SIDE) * SIDE + Math.floor((x / 24) * SIDE)) * 4 + 3];

  test("a hole stays see-through, and what stands inside it is drawn", () => {
    const dot = `${RING}M10 10h4v4h-4z`;
    const layers = iconLayers(
      `<path fill="currentColor" d="${dot}"/>`,
      24,
      { width: SIDE, height: SIDE },
      WHITE,
    );
    expect(layers).toHaveLength(2);
    const ink = inkOf(layers);
    expect([at(ink, 4, 12), at(ink, 8.5, 12), at(ink, 12, 12), at(ink, 20, 20)]).toEqual([
      255, 0, 255, 255,
    ]);
  });

  test("an outline running the same way inside another makes no hole", () => {
    expect(solidAreas(pathOutlines("M2 2h20v20h-20zM7 7h10v10h-10z", 1))).toHaveLength(1);
    expect(solidAreas(pathOutlines("M2 2h20v20h-20zM7 7h10v10h-10z", 1))[0]).toHaveLength(4);
  });
});

describe("icon layers", () => {
  const frame = { width: 1920, height: 1080 };

  test("sits on the middle of the frame, square in pixels, with fractions kept", () => {
    const [box] = iconLayers(strokePath("M0 0h24v24h-24z"), 24, frame, {
      sizePermille: 101,
      color: "accent",
    });
    expect(box).toMatchObject({ stroke: "accent", strokeWidthPermille: 8.417, cap: "round" });
    expect(box!.geometry).toEqual({
      type: "polygon",
      points: [
        [471.594, 449.5],
        [528.406, 449.5],
        [528.406, 550.5],
        [471.594, 550.5],
      ],
    });
  });

  test("lineWidth counts on a 24 grid whatever the icon's own grid", () => {
    const wide = { ...WHITE, lineWidth: 1.5 };
    const [a] = iconLayers(strokePath("M0 0h9"), 24, frame, wide);
    const [b] = iconLayers(strokePath("M0 0h9"), 256, frame, wide);
    expect(a!.strokeWidthPermille).toBe(62.5);
    expect(b!.strokeWidthPermille).toBe(62.5);
  });

  test("circles stay exact and rounded rects keep their corners", () => {
    const [mic, , capsule] = iconLayers(lines.icons.mic!, 24, frame, WHITE);
    expect(mic!.geometry.type).toBe("line");
    expect(capsule!.geometry.type).toBe("polygon");
    const cog = iconLayers(lines.icons.settings!, 24, frame, WHITE);
    expect(cog.map((l) => l.geometry.type)).toContain("ellipse");
  });
});

describe("shipped icons", () => {
  const square = { width: SIDE, height: SIDE };
  const invalid = (layers: readonly ShapeLayer[]) =>
    layers.length === 0 || !layers.every((l) => graphicsLayerSchema.safeParse(l).success);

  test("every line icon makes valid layers", () => {
    const broken = Object.entries(lines.icons).filter(([, body]) =>
      invalid(iconLayers(body, lines.size, square, WHITE)),
    );
    expect(broken).toEqual([]);
  });

  // In quarters, so none nears the time limit on a busy machine.
  test.each([0, 1, 2, 3])("solid icons look like their source, holes included (%d)", (part) => {
    const quarter = Object.entries(solids.icons).filter((_, i) => i % 4 === part);
    const off = quarter.flatMap(([name, body]) => {
      const layers = iconLayers(body, solids.size, square, WHITE);
      const paths = [...body.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]!);
      const score = overlap(inkOf(layers), svgInk(paths, solids.size));
      return invalid(layers) || score < 0.95 ? [`${name} ${score.toFixed(3)}`] : [];
    });
    expect(off).toEqual([]);
  });

  test("no real brand's mark is in either set", () => {
    const names = [lines, solids].flatMap((s) => [
      ...Object.keys(s.icons),
      ...Object.keys(s.aliases),
    ]);
    expect(names.filter((n) => /-logo|^lego|github|youtube|figma|slack|twitter/.test(n))).toEqual(
      [],
    );
  });
});

describe("finding an icon", () => {
  test.each([
    ["mic", "mic", lines],
    ["Microphone", "mic", lines],
    ["gear", "settings", lines],
    ["email", "mail", lines],
    ["paper plane", "send", lines],
    ["light bulb", "lightbulb", lines],
    ["shopping cart", "shopping-cart", lines],
    ["trash-2", "trash", lines],
    ["settings", "gear", solids],
    ["search", "magnifying-glass", solids],
    ["heart", "heart", solids],
    ["map", "map-trifold", solids],
    ["wifi", "wifi-high", solids],
    ["speaker", "speaker-high", solids],
    ["speaker simple", "speaker-simple-high", solids],
    ["cell signal", "cell-signal-full", solids],
  ])("%s finds %s", (words, name, set) => {
    expect(findIcon(set, words).name).toBe(name);
  });

  test("a fit lists others, an unknown name only the nearest", () => {
    expect(findIcon(lines, "microphone").others).toContain("mic-off");
    const typo = findIcon(lines, "calender");
    expect(typo.name).toBeUndefined();
    expect(typo.others[0]).toBe("calendar");
    expect(typo.others.length).toBeLessThanOrEqual(5);
    expect(findIcon(lines, "  ")).toEqual({ others: [] });
  });

  test.each(["discord", "skype", "visa", "mastercard", "chrome", "firefox", "uber"])(
    "the brand %s finds no plain icon",
    (brand) => {
      expect(findIcon(lines, brand).name).toBeUndefined();
      expect(findIcon(solids, brand).name).toBeUndefined();
    },
  );

  test.each(["zoom", "credit card"])("%s, an everyday word, still finds an icon", (words) => {
    expect(findIcon(lines, words).name).toBeDefined();
    expect(findIcon(solids, words).name).toBeDefined();
  });

  test("names of built-in object properties are not icons", () => {
    expect(findIcon(lines, "constructor").name).toBeUndefined();
  });
});
