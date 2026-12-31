// A user's SVG: cleaned (core svg.ts), drawn once as a sharp picture, and kept beside it so a simple
// one can be placed as shapes. No outside SVG reaches the canvas library without cleaning.
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { createCanvas, loadImage, type Image } from "@napi-rs/canvas";
import {
  cleanSvg,
  DEFAULT_STYLE_PRESET,
  drawShape,
  SVG_LARGE_PICTURE,
  SVG_MAX_BYTES,
  SvgError,
  svgShapes,
  type CleanSvg,
  type SvgLook,
  type SvgShapes,
} from "@ummea/core";
import type { Log } from "./ffmpeg";

// Changes the files' names, so a project keeps the picture it was made with. Bump it when an SVG is
// cleaned or drawn differently.
const SVG_RECIPE = 2;
const PICTURE_SIDE = 2_048;
const CHECK_SIDE = 512;
const CHECK_BLOCK = 16;
// Measured on 5,358 real logos (docs/research/graphics.md): good shapes reach 0.074 in a block, broken
// ones start at 0.188. Hairline drawings are up to 0.17 off as a whole and still fine.
const MAX_OFF = { whole: 0.25, block: 0.12 };

export const isSvg = (path: string) => /^\.svgz?$/.test(extname(path).toLowerCase());

const megabytes = (bytes: number) => Math.ceil(bytes / 1024 / 1024);
const checkSize = (bytes: number) => {
  if (bytes > SVG_MAX_BYTES)
    throw new SvgError(
      `The SVG is too large (${megabytes(bytes)} MB, limit ${megabytes(SVG_MAX_BYTES)} MB). Export a simpler one, or a PNG about 2000 px wide.`,
    );
};

function textOf(bytes: Uint8Array): string {
  checkSize(bytes.length);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b)
    throw new SvgError("Compressed SVG. Save it as a plain .svg.");
  const [a, b] = bytes;
  if (a === 0xff && b === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const head = Buffer.from(bytes.subarray(0, 200)).toString("latin1");
  const isLatin = /encoding=["'](?:iso-8859-1|windows-1252|us-ascii)["']/i.test(head);
  return new TextDecoder(isLatin ? "windows-1252" : "utf-8").decode(bytes);
}

// As the canvas library tells them: a picture's first bytes decide, then "<svg" anywhere.
const holdsSvg = (bytes: Buffer) =>
  !/^(?:\x89PNG|\xff\xd8\xff|GIF8|RIFF|BM|[^]{4}ftyp)/.test(bytes.toString("latin1", 0, 12)) &&
  bytes.includes("<svg");

/** Opens a picture file for drawing. An SVG is cleaned first, whatever the file is called. */
export async function loadPicture(path: string): Promise<Image> {
  const bytes = await readFile(path);
  return loadImage(holdsSvg(bytes) ? Buffer.from(cleanSvg(textOf(bytes)).toText()) : bytes);
}

const colourReader = createCanvas(1, 1).getContext("2d");
function readColour(css: string): string | undefined {
  const read = (before: string) => {
    colourReader.fillStyle = before;
    colourReader.fillStyle = css;
    return String(colourReader.fillStyle);
  };
  const found = read("#010203");
  // A colour it can't read changes nothing.
  if (found !== read("#030201")) return undefined;
  if (/^#[\da-f]{6}$/i.test(found)) return `${found}ff`;
  let [r, g, b, alpha] = found.match(/[\d.]+/g)?.map(Number) ?? [];
  if (!found.startsWith("rgba(")) {
    // oklch() and the like come back as written, so paint one to see it.
    colourReader.clearRect(0, 0, 1, 1);
    colourReader.fillRect(0, 0, 1, 1);
    [r, g, b, alpha] = colourReader.getImageData(0, 0, 1, 1).data;
    alpha! /= 255;
  }
  if (alpha === undefined) return undefined;
  const hex = [r!, g!, b!, alpha * 255].map((v) => Math.round(v).toString(16).padStart(2, "0"));
  return `#${hex.join("")}`;
}

async function drawn(svg: CleanSvg, side: number) {
  const k = side / Math.max(svg.width, svg.height);
  const [width, height] = [svg.width, svg.height].map((v) => Math.max(1, Math.round(v * k)));
  const canvas = createCanvas(width!, height!);
  const image = await loadImage(Buffer.from(svg.toText(width, height)));
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas;
}

/** How far the shapes are from the drawing: over all its ink, and in the worst small block of it. */
export async function offBy(svg: CleanSvg, shapes: Extract<SvgShapes, { layers: unknown }>) {
  const side = CHECK_SIDE;
  const [ours, theirs] = [createCanvas(side, side), createCanvas(side, side)].map((c) =>
    c.getContext("2d"),
  );
  for (const layer of shapes.layers)
    drawShape(ours!, layer, side, side, 1_000, DEFAULT_STYLE_PRESET.colour.palette);
  const picture = await drawn(svg, side);
  const at = [picture.width, picture.height].map((v) => (side - v) / 2);
  theirs!.drawImage(picture, at[0]!, at[1]!);
  const [a, b] = [ours!, theirs!].map((c) => c.getImageData(0, 0, side, side).data);
  const across = Math.ceil(side / CHECK_BLOCK);
  const blocks = new Float64Array(across * across);
  let [off, ink] = [0, 0];
  for (let i = 0; i < side * side; i++) {
    const p = i * 4;
    const [coverA, coverB] = [a![p + 3]!, b![p + 3]!];
    if (coverA === 0 && coverB === 0) continue;
    let most = Math.abs(coverA - coverB) * 255;
    for (let k = 0; k < 3; k++)
      most = Math.max(most, Math.abs(a![p + k]! * coverA - b![p + k]! * coverB));
    off += most;
    ink += Math.max(coverA, coverB) * 255;
    const block = Math.floor(Math.floor(i / side) / CHECK_BLOCK) * across;
    blocks[block + Math.floor((i % side) / CHECK_BLOCK)]! += most;
  }
  const full = CHECK_BLOCK * CHECK_BLOCK * 255 * 255;
  return { whole: ink === 0 ? 1 : off / ink, block: Math.max(...blocks) / full };
}

const CHECK_LOOK: SvgLook = { sizePermille: 1_000 };
const CHECK_FRAME = { width: CHECK_SIDE, height: CHECK_SIDE };

/** The drawing as shapes for a frame, or what makes it a picture. */
export async function shapesOf(
  svg: CleanSvg,
  frame: { readonly width: number; readonly height: number },
  look: SvgLook,
): Promise<SvgShapes> {
  const plain = svgShapes(svg, CHECK_FRAME, CHECK_LOOK, readColour);
  if (!("layers" in plain)) return plain;
  const off = await offBy(svg, plain);
  if (off.whole > MAX_OFF.whole || off.block > MAX_OFF.block)
    return { uses: "outlines our shapes draw differently" };
  return svgShapes(svg, frame, look, readColour);
}

const listed = (words: readonly string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

export interface PreparedSvg {
  /** The picture, for the asset. */
  readonly path: string;
  readonly name: string;
  readonly note: string;
}

export async function prepareSvg(path: string, mediaDir: string, log: Log): Promise<PreparedSvg> {
  const started = performance.now();
  const name = basename(path);
  checkSize(statSync(path).size);
  const bytes = await readFile(path);
  const svg = cleanSvg(textOf(bytes));
  const shapes = await shapesOf(svg, CHECK_FRAME, CHECK_LOOK);

  const hash = new Bun.CryptoHasher("sha256").update(`${SVG_RECIPE}\n`).update(bytes).digest("hex");
  const stem = name
    .slice(0, -extname(name).length)
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .slice(0, 60);
  const base = join(mediaDir, `${stem || "drawing"}-${hash.slice(0, 8)}`);
  if (!existsSync(`${base}.png`)) {
    const picture = await drawn(svg, PICTURE_SIDE);
    const { data } = picture.getContext("2d").getImageData(0, 0, picture.width, picture.height);
    if (!data.some((v, i) => i % 4 === 3 && v > 0))
      throw new SvgError(
        svg.missing.includes(SVG_LARGE_PICTURE)
          ? `The SVG draws nothing: it has ${SVG_LARGE_PICTURE}. Make that picture smaller, or use a PNG.`
          : "The SVG draws nothing. Check its layers are visible, or use a PNG.",
      );
    await mkdir(mediaDir, { recursive: true });
    // The picture last: it is what says both are there.
    await put(`${base}.svg`, svg.toText());
    await put(`${base}.png`, await picture.encode("png"));
  }
  const kind = "layers" in shapes ? `${shapes.layers.length} shapes` : "picture";
  log(`svg ${name} read in ${Math.round(performance.now() - started)} ms (${kind})`);
  return { path: `${base}.png`, name, note: noteFor(name, svg, shapes) };
}

async function put(path: string, data: string | Uint8Array) {
  const part = `${path}.${crypto.randomUUID()}.part`;
  try {
    await writeFile(part, data);
    await rename(part, path);
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
}

function noteFor(name: string, svg: CleanSvg, shapes: SvgShapes): string {
  const count = "layers" in shapes ? shapes.layers.length : 0;
  const lines = [
    "layers" in shapes
      ? `${name}: simple drawing, ${count} shape${count === 1 ? "" : "s"}. place_icon with assetId places it as editable shapes.`
      : `${name}: kept as a picture, because it uses ${shapes.uses}.`,
    svg.missing.length > 0 && `Left out or drawn differently: ${listed(svg.missing)}.`,
    svg.toText().includes("<text") &&
      "Its text was drawn once with this computer's fonts; if they look wrong, export the text as outlines.",
  ];
  return lines.filter(Boolean).join(" ");
}

/** The clean SVG kept beside an imported picture, if it came from one. */
export function keptSvg(picturePath: string): CleanSvg | undefined {
  const path = picturePath.replace(/-[\da-f]{8}\.png$/, (end) => `${end.slice(0, -4)}.svg`);
  if (path === picturePath || !existsSync(path)) return undefined;
  return cleanSvg(textOf(readFileSync(path)));
}
