// Draws a frame with tilted items on the graphics card: flat pictures and everything else are painted by
// the canvas as usual, and the card tilts, fades and stacks them (docs/research/gpu.md).
import { type Canvas, createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import {
  copiesOf,
  everBlurs,
  type FadeDrawer,
  isFlat,
  isPanel,
  leaderAttacher,
  type OverlayItem,
  type Panel,
  type PanelDrawer,
  type Sequence,
} from "@ummea/core";
import {
  BUFFER,
  type Card,
  FORMAT,
  FULL_FRAME,
  MAP_READ,
  rowBytesFor,
  STAGE,
  TEXTURE,
} from "./gpu";
import type { GraphicsStats } from "./render-graphics";
import { blurAverage, drawnBox, type Rect } from "./render-graphics-blur";
import { moving } from "./render-graphics-items";
import { cleared } from "./render-graphics-paint";
import { type Flat, type Mat3, PICTURE_BYTES, type PanelPictures } from "./render-graphics-panel";

// Whether the card tilts the item. The one list of what it can't do; those items are drawn by the canvas,
// and the card only stacks them. Decided over an item's whole life, or it would change looks part-way.
export const cardTilts = (item: OverlayItem): boolean =>
  // Nothing to tilt: captions, flat items, and those of shapes and particles alone.
  isPanel(item) &&
  item.layers.some(isFlat) &&
  // The card has no clip shape.
  !item.mask &&
  // Focus blur works on canvas pictures.
  !everBlurs(item);

// Whether any of a sequence is drawn on the card. The whole sequence, so a range draft agrees with it.
export function usesCard(sequence: Sequence): boolean {
  const withLeader = leaderAttacher(
    sequence.tracks.flatMap((t) => t.items),
    sequence.camera,
  );
  return sequence.tracks
    .filter((t) => t.kind !== "audio" && !t.hidden)
    .flatMap((t) => t.items)
    .some((i) => i.kind === "graphics" && copiesOf(withLeader(i)).some(cardTilts));
}

const SHADER = `
${FULL_FRAME}
struct Piece {
  box: vec4f,
  frame: vec2f,
  origin: vec2f,
  to_picture: mat3x3f,
  opacity: f32,
}
@group(0) @binding(0) var<uniform> piece: Piece;
@group(0) @binding(1) var soft: sampler;
@group(1) @binding(0) var picture: texture_2d<f32>;

@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let unit = vec2f(f32(i & 1), f32(i >> 1));
  let at = (piece.box.xy + unit * piece.box.zw) / piece.frame;
  return vec4f(2 * at.x - 1, 1 - 2 * at.y, 0, 1);
}

@fragment fn place(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return textureLoad(picture, vec2i(p.xy - piece.origin), 0) * piece.opacity;
}

// Worked out for each sample, as dpdx and dpdy are only near enough in perspective.
fn seen(at: vec2f) -> vec4f {
  let q = piece.to_picture * vec3f(at, 1);
  // Behind the eye.
  if (q.z <= 0) { return vec4f(0); }
  let uv = q.xy / q.z / vec2f(textureDimensions(picture));
  return textureSampleLevel(picture, soft, uv, 0);
}
@fragment fn tilt(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let at = p.xy - piece.box.xy;
  let sum = seen(at + vec2f(-0.25, -0.25)) + seen(at + vec2f(0.25, -0.25))
    + seen(at + vec2f(-0.25, 0.25)) + seen(at + vec2f(0.25, 0.25));
  return sum * 0.25 * piece.opacity;
}

@fragment fn finish(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return straightened(textureLoad(picture, vec2i(p.xy), 0));
}
`;
// Uniforms are read at steps of this many bytes.
const PIECE_BYTES = 256;

type Passes = ReturnType<typeof passesFor>;
const passes = new WeakMap<Card, Passes>();

function passesFor({ device }: Card) {
  const module = device.createShaderModule({ code: SHADER });
  const settings = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: STAGE.VERTEX | STAGE.FRAGMENT,
        buffer: { hasDynamicOffset: true, minBindingSize: 96 },
      },
      { binding: 1, visibility: STAGE.FRAGMENT, sampler: {} },
    ],
  });
  const picture = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: STAGE.FRAGMENT, texture: {} }],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [settings, picture] });
  const over = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const;
  const pipeline = (vertex: string, fragment: string, blended: boolean) =>
    device.createRenderPipeline({
      layout,
      vertex: { module, entryPoint: vertex },
      fragment: {
        module,
        entryPoint: fragment,
        targets: [{ format: FORMAT, ...(blended ? { blend: { color: over, alpha: over } } : {}) }],
      },
      primitive: { topology: blended ? "triangle-strip" : "triangle-list" },
    });
  return {
    settings,
    picture,
    sampler: device.createSampler({ magFilter: "linear", minFilter: "linear" }),
    place: pipeline("corner", "place", true),
    tilt: pipeline("corner", "tilt", true),
    finish: pipeline("full_frame", "finish", false),
  };
}

// The inverse of a plane's matrix, from pixels counted from the box's corner; null when seen side-on.
function backFrom(m: Mat3, { x, y }: Rect): number[] | null {
  const [g, h, i] = [m[6]!, m[7]!, m[8]!];
  const [a, b, c] = [m[0]! - x * g, m[1]! - x * h, m[2]! - x * i];
  const [d, e, f] = [m[3]! - y * g, m[4]! - y * h, m[5]! - y * i];
  const back = [
    [e * i - f * h, c * h - b * i, b * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, b * g - a * h, a * e - b * d],
  ].flat();
  const det = a * back[0]! + b * back[3]! + c * back[6]!;
  // Only the ratios and the sign count, so scaled to keep the most of 32 bits.
  const scale = Math.sign(det) / Math.max(...back.map(Math.abs));
  return det !== 0 && Number.isFinite(scale) ? back.map((n) => n * scale) : null;
}

const around = (boxes: readonly Rect[]): Rect | null => {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
};

type Held = { texture: GPUTexture; bind: GPUBindGroup };
type Picture = Held & { flat: Flat; bytes: number };
// back is set for a tilted picture; any other sits with its corner at the box's.
type Piece = { on: Held; box: Rect; opacity: number; back?: number[] };
type Group = { group: Piece[]; box: Rect; opacity: number };
type Step = Piece | Group;
// What a run of items, or one tilted item, puts on the frame while its key holds.
type Block = { key: string; steps: Step[]; sheets: Held[]; pictures: Set<Picture> };
type Run = { slot: string; from: number; to: number; tilted: boolean };

// One moment of a frame: when its items are drawn, their keys, and its weight in the blur.
export type CardSample = { at: number; keys: readonly string[]; weight: number };
type DrawItems = (
  c: SKRSContext2D,
  shown: readonly OverlayItem[],
  at: number,
  frame: number,
  own?: { panel?: PanelDrawer; fade?: FadeDrawer },
) => void;

// Neighbouring items the canvas draws share a sheet, still ones apart from moving ones so they are kept.
function runsOf(shown: readonly OverlayItem[]): Run[] {
  const runs: (Run & { kind: string })[] = [];
  for (const [n, item] of shown.entries()) {
    const tilted = cardTilts(item);
    const kind = tilted ? "tilted" : moving(item) ? "moving" : "still";
    const last = runs.at(-1);
    if (last && !tilted && last.kind === kind) {
      last.to = n + 1;
      last.slot += `,${item.id}`;
    } else runs.push({ slot: item.id, from: n, to: n + 1, tilted, kind });
  }
  return runs;
}

export function cardPainter(
  card: Card,
  width: number,
  height: number,
  pictures: PanelPictures,
  drawItems: DrawItems,
  stats: GraphicsStats,
) {
  const { device } = card;
  const blocks = new Map<string, Block>();
  const kept = new Map<string, Picture | null>();
  let sheet: Canvas | null = null;
  let target: Held | null = null;
  let grouped: Held | null = null;
  const finished: GPUTexture[] = [];
  const backs: GPUBuffer[] = [];
  let settings: { buffer: GPUBuffer; bind: GPUBindGroup; data: Float32Array<ArrayBuffer> } | null =
    null;

  const passesHere = () => {
    let made = passes.get(card);
    if (!made) passes.set(card, (made = passesFor(card)));
    return made;
  };
  const hold = (w: number, h: number, usage: number): Held => {
    const texture = card.texture({
      size: { width: w, height: h },
      format: FORMAT,
      usage: usage | TEXTURE.BINDING,
    });
    const bind = device.createBindGroup({
      layout: passesHere().picture,
      entries: [{ binding: 0, resource: texture.createView() }],
    });
    return { texture, bind };
  };
  // Part of a canvas, premultiplied as it is.
  const upload = (canvas: Canvas, { x, y, w, h }: Rect, pixels = canvas.data()): Held => {
    const held = hold(w, h, TEXTURE.COPY_DST);
    device.queue.writeTexture(
      { texture: held.texture },
      pixels as Uint8Array<ArrayBuffer>,
      { offset: (y * canvas.width + x) * 4, bytesPerRow: canvas.width * 4 },
      { width: w, height: h },
    );
    return held;
  };

  const pictureFor = (panel: Parameters<PanelDrawer>[1]): Picture | null => {
    const key = pictures.keyOf(panel);
    let picture = kept.get(key);
    if (picture === undefined) {
      const painted = pictures.paint(panel);
      if (painted) {
        const { canvas, ...flat } = painted;
        const { width: w, height: h } = flat;
        picture = { ...upload(canvas, { x: 0, y: 0, w, h }), flat, bytes: w * h * 4 };
      } else picture = null;
    }
    // Moved to the end: the longest unused go first.
    kept.delete(key);
    kept.set(key, picture);
    return picture;
  };
  const forgetPictures = () => {
    let bytes = 0;
    for (const picture of kept.values()) bytes += picture?.bytes ?? 0;
    if (bytes <= PICTURE_BYTES) return;
    const used = new Set([...blocks.values()].flatMap((b) => [...b.pictures]));
    for (const [key, picture] of kept) {
      if (bytes <= PICTURE_BYTES) return;
      if (picture && used.has(picture)) continue;
      kept.delete(key);
      if (!picture) continue;
      bytes -= picture.bytes;
      card.free(picture.texture);
    }
  };

  const forgetBlock = (slot: string) => {
    for (const { texture } of blocks.get(slot)?.sheets ?? []) card.free(texture);
    blocks.delete(slot);
  };

  const record = (
    key: string,
    items: readonly OverlayItem[],
    tilted: boolean,
    at: number,
    frame: number,
  ): Block => {
    const block: Block = { key, steps: [], sheets: [], pictures: new Set() };
    if (!sheet) cleared((sheet = createCanvas(width, height)), width, height);
    const canvas = sheet;
    const ctx = canvas.getContext("2d");
    let into: Step[] = block.steps;
    const endSheet = () => {
      const pixels = canvas.data();
      const box = drawnBox(pixels, width, height);
      if (!box) return;
      const on = upload(canvas, box, pixels);
      block.sheets.push(on);
      into.push({ on, box, opacity: 1 });
      ctx.save();
      cleared(canvas, width, height);
      ctx.restore();
    };
    if (!tilted) {
      drawItems(ctx, items, at, frame);
      endSheet();
      return block;
    }
    // Layers dealt with so far. Copying and searching a sheet is slow, so only when a layer drew on it.
    let done = 0;
    const endSheetBefore = (layer: number) => {
      if (layer > done) endSheet();
      done = layer;
    };
    const layerCount = (items[0] as Panel["item"]).layers.length;
    const panel: PanelDrawer = (c, flat) => {
      if (c.globalAlpha === 0) return;
      const picture = pictureFor(flat);
      const box = picture && pictures.boxOf(picture.flat, flat.matrix);
      const back = box && backFrom(pictures.planeFrom(picture.flat, flat.matrix), box);
      if (!back) return;
      const from = flat.item.layers.indexOf(flat.layers[0]!);
      endSheetBefore(from);
      done = from + flat.layers.length;
      block.pictures.add(picture);
      into.push({ on: picture, box, back, opacity: c.globalAlpha });
    };
    // As drawFaded does: a see-through item of several layers is stacked by itself, then faded as one.
    const fade: FadeDrawer = (c, opacity, paint) => {
      const group: Piece[] = [];
      into = group;
      paint(c);
      endSheetBefore(layerCount);
      into = block.steps;
      const box = around(group.map((p) => p.box));
      if (box) into.push({ group, box, opacity });
    };
    drawItems(ctx, items, at, frame, { panel, fade });
    endSheetBefore(layerCount);
    return block;
  };

  const settingsFor = (pieces: number) => {
    if (settings && settings.data.byteLength >= pieces * PIECE_BYTES) return settings;
    if (settings) card.free(settings.buffer);
    const size = Math.max(16, 2 * pieces) * PIECE_BYTES;
    const buffer = card.buffer({ size, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    const { settings: layout, sampler } = passesHere();
    const bind = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer, size: 96 } },
        { binding: 1, resource: sampler },
      ],
    });
    settings = { buffer, bind, data: new Float32Array(size / 4) };
    return settings;
  };

  // Stacks the steps, bottom first, into the nth finished picture.
  const stack = (steps: readonly Step[], n: number) => {
    const { place, tilt, finish } = passesHere();
    const count = steps.reduce((sum, s) => sum + 1 + ("group" in s ? s.group.length : 0), 0);
    const { buffer, bind, data } = settingsFor(count);
    const encoder = device.createCommandEncoder();
    const begin = (texture: GPUTexture, loadOp: GPULoadOp) => {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: texture.createView(), loadOp, storeOp: "store" }],
      });
      return pass;
    };
    let used = 0;
    const put = (
      pass: GPURenderPassEncoder,
      { on, box, opacity, back }: Piece,
      from: readonly [number, number] = [box.x, box.y],
    ) => {
      const m = back ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
      // The matrix by columns, each padded to four.
      const columns = [0, 1, 2].flatMap((c) => [m[c]!, m[3 + c]!, m[6 + c]!, 0]);
      const values = [box.x, box.y, box.w, box.h, width, height, ...from, ...columns, opacity];
      data.set(values, (used * PIECE_BYTES) / 4);
      pass.setPipeline(back ? tilt : place);
      pass.setBindGroup(0, bind, [used * PIECE_BYTES]);
      pass.setBindGroup(1, on.bind);
      pass.draw(4);
      used++;
    };
    target ??= hold(width, height, TEXTURE.TARGET);
    let pass = begin(target.texture, "clear");
    for (const step of steps) {
      if (!("group" in step)) {
        put(pass, step);
        continue;
      }
      pass.end();
      grouped ??= hold(width, height, TEXTURE.TARGET);
      const inner = begin(grouped.texture, "clear");
      for (const piece of step.group) put(inner, piece);
      inner.end();
      pass = begin(target.texture, "load");
      put(pass, { on: grouped, box: step.box, opacity: step.opacity }, [0, 0]);
    }
    pass.end();
    finished[n] ??= card.texture({
      size: { width, height },
      format: FORMAT,
      usage: TEXTURE.TARGET | TEXTURE.COPY_SRC,
    });
    const last = begin(finished[n], "clear");
    last.setPipeline(finish);
    last.setBindGroup(0, bind, [0]);
    last.setBindGroup(1, target.bind);
    last.draw(3);
    last.end();
    device.queue.writeBuffer(buffer, 0, data, 0, (used * PIECE_BYTES) / 4);
    device.queue.submit([encoder.finish()]);
  };

  // The finished pictures' pixels, each over its own area, in rows of rowBytesFor its width.
  const readBack = async (areas: readonly Rect[]) => {
    const encoder = device.createCommandEncoder();
    const sizes = areas.map(({ x, y, w, h }, n) => {
      backs[n] ??= card.buffer({
        size: rowBytesFor(width) * height,
        usage: BUFFER.MAP_READ | BUFFER.COPY_DST,
      });
      encoder.copyTextureToBuffer(
        { texture: finished[n]!, origin: { x, y } },
        { buffer: backs[n], bytesPerRow: rowBytesFor(w) },
        { width: w, height: h },
      );
      return rowBytesFor(w) * h;
    });
    device.queue.submit([encoder.finish()]);
    await Promise.all(sizes.map((size, n) => backs[n]!.mapAsync(MAP_READ, 0, size)));
    return sizes.map((size, n) => new Uint8Array(backs[n]!.getMappedRange(0, size)));
  };

  // Straight-alpha pixels of a frame: its samples averaged, or its only one.
  return (
    shown: readonly OverlayItem[],
    frame: number,
    samples: readonly CardSample[],
  ): Promise<Uint8Array> =>
    card.work(async () => {
      const started = performance.now();
      const runs = runsOf(shown);
      const first: string[] = [];
      const moved: Rect[] = [];
      const changed = new Set<string>();
      const boxes = new Map<string, Rect[]>();
      let whole: Rect | null = null;
      for (const [n, { at, keys }] of samples.entries()) {
        const steps = runs.flatMap(({ slot, from, to, tilted }, r) => {
          const key = keys.slice(from, to).join(",");
          let block = blocks.get(slot);
          if (block?.key !== key) {
            forgetBlock(slot);
            block = record(key, shown.slice(from, to), tilted, at, frame);
            blocks.set(slot, block);
          }
          if (n === 0) first[r] = key;
          else if (key !== first[r]) changed.add(slot);
          boxes.set(slot, [...(boxes.get(slot) ?? []), ...block.steps.map((s) => s.box)]);
          return block.steps;
        });
        if (n === 0) whole = around(steps.map((s) => s.box));
        stack(steps, n);
        forgetPictures();
      }
      const slots = new Set(runs.map((r) => r.slot));
      for (const slot of blocks.keys()) if (!slots.has(slot)) forgetBlock(slot);
      for (const slot of changed) moved.push(...boxes.get(slot)!);
      stats.drawMs += performance.now() - started;

      const pixels = new Uint8Array(width * height * 4);
      // Outside what moves, every sample is the same as the first.
      const region = around(moved);
      if (!whole && !region) return pixels;
      const reading = performance.now();
      const base = whole ?? region!;
      const read = await readBack([base, ...(region ? samples.slice(1).map(() => region) : [])]);
      const row = base.w * 4;
      for (let y = 0; y < base.h; y++) {
        const from = y * rowBytesFor(base.w);
        pixels.set(read[0]!.subarray(from, from + row), ((base.y + y) * width + base.x) * 4);
      }
      const blending = performance.now();
      stats.readMs += blending - reading;
      if (region) {
        const stride = rowBytesFor(region.w);
        const own = { px: pixels, at: (region.y * width + region.x) * 4, stride: width * 4 };
        const rest = read.slice(1).map((px) => ({ px, at: 0, stride }));
        blurAverage(
          pixels,
          width,
          region,
          [own, ...rest].map((s, n) => ({ ...s, weight: samples[n]!.weight })),
          samples.reduce((sum, s) => sum + s.weight, 0),
        );
        stats.blendMs += performance.now() - blending;
      }
      for (const n of read.keys()) backs[n]!.unmap();
      return pixels;
    });
}
