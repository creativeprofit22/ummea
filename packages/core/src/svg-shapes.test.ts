import { describe, expect, test } from "bun:test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { drawShape } from "./draw-shape";
import { graphicsLayerSchema } from "./graphics-layer";
import { DEFAULT_STYLE_PRESET } from "./index";
import { cleanSvg } from "./svg";
import { svgShapes, type SvgLook } from "./svg-shapes";

const SIDE = 240;
const frame = { width: SIDE, height: SIDE };
const WHOLE: SvgLook = { sizePermille: 1_000 };
const read = createCanvas(1, 1).getContext("2d");
const colour = (css: string) => {
  read.clearRect(0, 0, 1, 1);
  read.fillStyle = css;
  read.fillRect(0, 0, 1, 1);
  return `#${[...read.getImageData(0, 0, 1, 1).data].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
};
const svg = (body: string, at = 'viewBox="0 0 24 24"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${at}>${body}</svg>`;
const shapes = (text: string, look = WHOLE) => svgShapes(cleanSvg(text), frame, look, colour);

function layersOf(text: string, look = WHOLE) {
  const made = shapes(text, look);
  if (!("layers" in made)) throw new Error(`a picture: ${made.uses}`);
  for (const layer of made.layers) graphicsLayerSchema.parse(layer);
  return made.layers;
}

// The largest share of the frame's colour and cover that is off, against the library's own drawing.
async function difference(text: string): Promise<number> {
  const ours = createCanvas(SIDE, SIDE).getContext("2d");
  for (const layer of layersOf(text))
    drawShape(ours, layer, SIDE, SIDE, 1_000, DEFAULT_STYLE_PRESET.colour.palette);
  const theirs = createCanvas(SIDE, SIDE).getContext("2d");
  const { width, height, toText } = cleanSvg(text);
  const k = SIDE / Math.max(width, height);
  const image = await loadImage(Buffer.from(toText(width * k, height * k)));
  theirs.drawImage(image, (SIDE - width * k) / 2, (SIDE - height * k) / 2);
  const [a, b] = [ours, theirs].map((c) => c.getImageData(0, 0, SIDE, SIDE).data);
  let [off, ink] = [0, 0];
  for (let i = 0; i < a!.length; i += 4) {
    const [p, q] = [a!, b!].map((d) =>
      [0, 1, 2].map((k) => d[i + k]! * d[i + 3]!).concat(d[i + 3]! * 255),
    );
    off += Math.max(...p!.map((v, k) => Math.abs(v - q![k]!)));
    ink += Math.max(p![3]!, q![3]!);
  }
  return off / ink;
}

describe("simple parts look as the canvas library draws them", () => {
  test.each([
    ["no paint is black", '<path d="M2 2h20v20h-20z"/>'],
    ["a hole", '<path fill="#c22" d="M2 2h20v20h-20zM7 7v10h10v-10z"/>'],
    [
      "even-odd hole",
      '<path fill="#c22" fill-rule="evenodd" d="M2 2h20v20h-20zM7 7h10v10h-10zM10 10h4v4h-4z"/>',
    ],
    ["same way round, no hole", '<path fill="#c22" d="M2 2h20v20h-20zM7 7h10v10h-10z"/>'],
    [
      "fill and line",
      '<rect x="4" y="4" width="16" height="12" rx="3" fill="gold" stroke="navy" stroke-width="2"/>',
    ],
    [
      "line under fill",
      '<circle cx="12" cy="12" r="6" fill="gold" stroke="navy" stroke-width="4" paint-order="stroke"/>',
    ],
    ["a hole and a line", '<path fill="#c22" stroke="#000" d="M2 2h20v20h-20zM7 7v10h10v-10z"/>'],
    [
      "ends and joins",
      '<g fill="none" stroke="#222" stroke-width="3"><path d="M4 6h16"/><path stroke-linecap="square" d="M4 12h16"/><path stroke-linejoin="bevel" d="M4 20l8-4l8 4"/></g>',
    ],
    ["an open path fills shut", '<path fill="teal" d="M2 2L22 2L12 20"/>'],
    [
      "see-through fill",
      '<path fill="#c22" fill-opacity=".5" d="M2 2h12v12h-12z"/><path fill="rgba(0,0,255,.5)" d="M8 8h12v12h-12z"/>',
    ],
    ["opacity", '<circle cx="12" cy="12" r="8" opacity="40%"/>'],
    ["style attribute", '<path style="fill:#c22;stroke:none" fill="blue" d="M2 2h20v20h-20z"/>'],
    [
      "classes, later and exacter first",
      "<style>path{fill:lime}.a{fill:red}.a{fill:#c22}#i{fill:blue!important}</style><path class='b a' d='M2 2h9v9h-9z'/><path id='i' class='a' style='fill:gold' d='M12 12h9v9h-9z'/>",
    ],
    ["currentColor", '<g color="#c22"><path fill="currentColor" d="M2 2h20v20h-20z"/></g>'],
    [
      "inherited and reset",
      '<g fill="red" stroke="blue"><path stroke="none" d="M2 2h9v9h-9z"/><path fill="inherit" d="M12 12h9v9h-9z"/></g>',
    ],
    [
      "transforms, nested",
      '<g transform="translate(12 12) rotate(30)"><rect transform="scale(.5,.8) skewX(20)" x="-8" y="-8" width="16" height="16" fill="#c22"/></g>',
    ],
    [
      "turned about a point",
      '<rect transform="rotate(20,12,12)" x="6" y="8" width="12" height="8" stroke="#000" fill="#fc0"/>',
    ],
    ["matrix", '<path transform="matrix(0 -1 1 0 0 24)" d="M2 2h12v5h-12z"/>'],
    [
      "mirrored line",
      '<path transform="translate(24)scale(-1 1)" fill="none" stroke="#000" stroke-width="2" d="M3 3h12v9"/>',
    ],
    ["stretched circle", '<circle transform="scale(1 .5)" cx="12" cy="24" r="10"/>'],
    [
      "turned ellipse",
      '<ellipse transform="rotate(30 12 12)" cx="12" cy="12" rx="10" ry="4" fill="none" stroke="#000"/>',
    ],
    [
      "polygon and polyline",
      '<polygon points="2,2 22,2 12,12"/><polyline fill="none" stroke="red" points="2 22 12 14 22 22"/>',
    ],
    ["percentages", '<rect width="50%" height="100%" fill="#c22"/>'],
    [
      "not shown",
      '<path display="none" d="M0 0h24v24h-24z"/><path visibility="hidden" d="M0 0h24v24h-24z"/><path fill="red" d="M9 9h5v5h-5z"/>',
    ],
    ["outside the picture", '<path d="M50 50h9v9z"/><path fill="red" d="M9 9h5v5h-5z"/>'],
    [
      "a dot",
      '<path stroke="#000" stroke-width="4" stroke-linecap="round" d="M12 12h0"/><path stroke="red" d="M4 4h0"/>',
    ],
  ])("%s", async (_, body) => {
    expect(await difference(svg(body))).toBeLessThan(0.02);
  });

  test.each([
    ["wide", 'viewBox="0 0 48 12"', '<path d="M2 2h44v8h-44z"/>'],
    ["tall, moved start", 'viewBox="-10 -20 20 40"', '<circle r="8" fill="red"/>'],
    [
      "drawn smaller than its box",
      'width="100" height="50" viewBox="0 0 24 24"',
      '<path d="M0 0h24v24h-24z"/>',
    ],
    [
      "stretched",
      'width="100" height="50" viewBox="0 0 24 24" preserveAspectRatio="none"',
      '<path d="M4 4h12v12h-12z"/>',
    ],
  ])("%s", async (_, at, body) => {
    expect(await difference(svg(body, at))).toBeLessThan(0.02);
  });
});

describe("what has no shape", () => {
  const G = '<linearGradient id="g"><stop/></linearGradient><pattern id="p"/>';
  test.each([
    ["gradients", `${G}<path fill="url(#g)" d="M0 0h9v9z"/>`],
    ["gradients", `${G}<style>.a{fill:url(#g)}</style><path class="a" d="M0 0h9v9z"/>`],
    ["patterns", `${G}<path stroke="url(#p)" d="M0 0h9v9z"/>`],
    ["masks", '<g mask="url(#m)"><path d="M0 0h9v9z"/></g>'],
    ["clipping", '<path style="clip-path:url(#m)" d="M0 0h9v9z"/>'],
    ["filters", '<path filter="url(#m)" d="M0 0h9v9z"/>'],
    ["text", "<text>a</text>"],
    ["a picture inside it", '<image width="9" height="9"/>'],
    ["repeated parts", '<path id="a" d="M0 0h9v9z"/><use href="#a"/>'],
    ["dashed lines", '<path stroke="red" stroke-dasharray="1 2" d="M0 0h9v9z"/>'],
    ["see-through groups", '<g opacity=".5"><path d="M0 0h9v9z"/></g>'],
    ["see-through parts that overlap", '<path stroke="red" opacity=".5" d="M1 1h9v9z"/>'],
    ["lines stretched one way", '<path transform="scale(1 .5)" stroke="red" d="M1 1h9v9z"/>'],
    ["very sharp corners", '<path stroke="red" fill="none" d="M4 4L20 8L4 12"/>'],
    ["parts cut off at its edge", '<path d="M0 0h40v9z"/>'],
    ["complex styles", '<style>g .a{fill:red}</style><g><path class="a" d="M0 0h9v9z"/></g>'],
    ["a path we can't read", '<path d="M0 0B1 1"/>'],
    ["too many parts", '<path d="M0 0h1v1z"/>'.repeat(201)],
  ])("%s", (uses, body) => {
    expect(shapes(svg(body))).toEqual({ uses });
  });

  test("a gradient nothing uses is no reason", () => {
    expect(layersOf(svg(`<defs>${G}<text>a</text></defs><path d="M0 0h9v9z"/>`))).toHaveLength(1);
  });
});

test("one colour paints every part, line width counts on a 24 grid, and the longer side is fitted", () => {
  const text = svg(
    '<path fill="red" d="M0 0h48v24h-48z"/><path stroke="#00f" fill="none" d="M0 12h48"/>',
    'viewBox="0 0 48 24"',
  );
  const made = shapes(text, { sizePermille: 480, color: "accent", lineWidth: 2 });
  if (!("layers" in made)) throw new Error(made.uses);
  expect(made).toMatchObject({ colours: 2, lines: 1 });
  expect(made.layers.map((l) => l.fill ?? l.stroke)).toEqual(["accent", "accent"]);
  expect(made.layers[1]!.strokeWidthPermille).toBe(40);
  expect(made.layers[0]!.geometry).toMatchObject({
    points: [
      [260, 380],
      [740, 380],
      [740, 620],
      [260, 620],
    ],
  });
});

test("an outline of over 1,000 points is simplified until it fits, and looks the same", async () => {
  const wave = Array.from({ length: 3_000 }, (_, i) => {
    const a = (i * Math.PI) / 1_500;
    const r = 9 + Math.sin(a * 12);
    return `${(12 + r * Math.cos(a)).toFixed(4)} ${(12 + r * Math.sin(a)).toFixed(4)}`;
  }).join("L");
  expect(await difference(svg(`<path d="M${wave}z"/>`))).toBeLessThan(0.02);
});
