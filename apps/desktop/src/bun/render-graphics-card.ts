// Puts a frame together on the graphics card: flat pictures and everything else are painted by the canvas as
// usual, and the card tilts, fades and stacks them and averages motion blur (docs/research/gpu.md).
import { type Canvas, createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import {
  copiesOf,
  everBlurs,
  type FadeDrawer,
  type FocusBlur,
  type FormDrawer,
  hasGlow,
  type GrainDrawer,
  isForm,
  inPicture,
  isBent,
  isBentMatrix,
  isPanel,
  isStreaked,
  leaderAttacher,
  type OverlayItem,
  type Panel,
  type PanelDrawer,
  type RestingDots,
  type Sequence,
  widestPixel,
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
import { drawnBox, inside, type Rect } from "./render-graphics-blur";
import { BEND_FIELDS, BEND_SHADER, bendNumbers } from "./render-graphics-bend";
import { cardFocus } from "./render-graphics-card-focus";
import { GRAIN_LAYOUT, GRAIN_SHADER, packGrains } from "./render-graphics-card-grains";
import { moving } from "./render-graphics-items";
import { cleared } from "./render-graphics-paint";
import { type Flat, type Mat3, PICTURE_BYTES, type PanelPictures } from "./render-graphics-panel";

// Whether the card tilts the item. The one list of what it can't do; those items are drawn by the canvas,
// and the card only stacks them. Decided over an item's whole life, or it would change looks part-way.
export const cardTilts = (item: OverlayItem): boolean =>
  // Nothing to tilt: captions, flat items, and those of shapes and particles alone.
  isPanel(item) &&
  item.layers.some((layer) => inPicture(item, layer)) &&
  // The card has no clip shape, but on a drum a mask that moves along is part of the picture.
  (!item.mask || (isBent(item) && !item.maskStill));

// Whether the card softens the item for the camera's focus. Not one a still mask cuts, as the mask is over
// the soft picture.
const cardBlurs = (item: OverlayItem): boolean =>
  item.kind === "graphics" && everBlurs(item) && !(item.mask && item.maskStill);

// Whether the card paints the item's swarm of dots, while it changes in the shutter.
const cardSwarms = (item: OverlayItem): boolean =>
  item.kind === "graphics" && item.layers.some(isForm) && !item.mask && !isPanel(item);

// Whether the card paints the item's soft particles.
const cardGrains = (item: OverlayItem): boolean =>
  item.kind === "graphics" && item.layers.some(isStreaked) && !item.mask;

// Whether every frame the item shows in goes to the card, so it never changes looks part-way.
export const needsCard = (item: OverlayItem): boolean =>
  cardTilts(item) || everBlurs(item) || cardGrains(item);

// Whether any of a sequence, or the light it gives off, is drawn on the card, motion blur apart. The whole sequence, so a range draft
// agrees with it.
export function usesCard(sequence: Sequence): boolean {
  const withLeader = leaderAttacher(
    sequence.tracks.flatMap((t) => t.items),
    sequence.camera,
  );
  return sequence.tracks
    .filter((t) => t.kind !== "audio" && !t.hidden)
    .flatMap((t) => t.items)
    .some((i) => i.kind === "graphics" && (hasGlow(i) || copiesOf(withLeader(i)).some(needsCard)));
}

const SHADER = `
${FULL_FRAME}
struct Piece {
  box: vec4f,
  frame: vec2f,
  origin: vec2f,
  to_picture: mat3x3f,
  opacity: f32,
  // Of a picture on a drum.${BEND_FIELDS}
}
@group(0) @binding(0) var<uniform> piece: Piece;
@group(0) @binding(1) var soft: sampler;
@group(1) @binding(0) var picture: texture_2d<f32>;
@group(2) @binding(0) var summed: texture_2d<f32>;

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

struct Dot {
  @builtin(position) at: vec4f,
  @location(0) off: vec2f,
  @location(1) @interpolate(flat) radius: f32,
  @location(2) @interpolate(flat) colour: vec4f,
}
@vertex fn dot_corner(
  @builtin(vertex_index) i: u32,
  @location(0) dot: vec3f,
  @location(1) colour: vec4f,
) -> Dot {
  let off = (vec2f(f32(i & 1), f32(i >> 1)) * 2 - 1) * (dot.z + 1);
  let at = (dot.xy + piece.origin + off) / piece.frame;
  return Dot(vec4f(2 * at.x - 1, 1 - 2 * at.y, 0, 1), off, dot.z, colour);
}
// How much of the pixel it covers, from 16 spots in it.
fn cover_of(one: Dot) -> f32 {
  var inside = 0.0;
  for (var n = 0; n < 16; n++) {
    let spot = one.off + (vec2f(f32(n & 3), f32(n >> 2)) - 1.5) / 4;
    inside += step(dot(spot, spot), one.radius * one.radius);
  }
  return inside / 16;
}
@fragment fn dot_fill(one: Dot) -> @location(0) vec4f {
  return vec4f(one.colour.rgb * one.colour.a, one.colour.a) * cover_of(one) * piece.opacity;
}

// A dot at rest shows the real layer's picture, which is as large as what it is drawn onto.
@fragment fn dot_show(one: Dot) -> @location(0) vec4f {
  return textureLoad(picture, vec2i(one.at.xy), 0) * cover_of(one) * piece.opacity;
}

// Premultiplied whole numbers times the sample's weight, which 32 bits hold exactly.
@fragment fn add(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let at = vec2i(p.xy);
  return textureLoad(summed, at, 0) + round(textureLoad(picture, at, 0) * 255) * piece.opacity;
}
// opacity is the weight of all samples together.
@fragment fn finish(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let sum = textureLoad(picture, vec2i(p.xy), 0);
  if (sum.a <= 0) { return vec4f(0); }
  return vec4f(sum.rgb / sum.a, sum.a / (255 * piece.opacity));
}
${BEND_SHADER}
${GRAIN_SHADER}`;
// Settings are read at steps of this many bytes, from buffers holding this many.
const SETTINGS_BYTES = 256;
const SETTINGS_KEPT = 64;
// A dot: x, y and radius, then its colour.
const DOT_BYTES = 16;
export const SUM_FORMAT = "rgba32float";

type Passes = ReturnType<typeof passesFor>;
const passes = new WeakMap<Card, Passes>();

function passesFor({ device }: Card) {
  const module = device.createShaderModule({ code: SHADER });
  const settings = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: STAGE.VERTEX | STAGE.FRAGMENT,
        buffer: { hasDynamicOffset: true, minBindingSize: SETTINGS_BYTES },
      },
      { binding: 1, visibility: STAGE.FRAGMENT, sampler: {} },
    ],
  });
  const picture = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: STAGE.FRAGMENT, texture: {} }],
  });
  // 32-bit pictures can only be read as they are, not smoothed.
  const sum = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: STAGE.FRAGMENT,
        texture: { sampleType: "unfilterable-float" },
      },
    ],
  });
  const over = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const;
  const pipeline = (
    entryPoint: string,
    pictures: GPUBindGroupLayout[],
    target: GPUColorTargetState,
    blended = false,
  ) =>
    device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [settings, ...pictures] }),
      vertex: { module, entryPoint: blended ? "corner" : "full_frame" },
      fragment: { module, entryPoint, targets: [target] },
      primitive: { topology: blended ? "triangle-strip" : "triangle-list" },
    });
  const dotLayout: GPUVertexBufferLayout = {
    arrayStride: DOT_BYTES,
    stepMode: "instance",
    attributes: [
      { shaderLocation: 0, offset: 0, format: "float32x3" },
      { shaderLocation: 1, offset: 12, format: "unorm8x4" },
    ],
  };
  const dots = (
    entryPoint: string,
    bindGroupLayouts: GPUBindGroupLayout[],
    target: GPUColorTargetState,
    corner = "dot_corner",
    each = dotLayout,
  ) =>
    device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts }),
      vertex: { module, entryPoint: corner, buffers: [each] },
      fragment: { module, entryPoint, targets: [target] },
      primitive: { topology: "triangle-strip" },
    });
  const strongest = { operation: "max", srcFactor: "one", dstFactor: "one" } as const;
  const stacked = { format: FORMAT, blend: { color: over, alpha: over } } as const;
  return {
    settings,
    picture,
    sum,
    sampler: device.createSampler({ magFilter: "linear", minFilter: "linear" }),
    place: pipeline("place", [picture], stacked, true),
    tilt: pipeline("tilt", [picture], stacked, true),
    bent: pipeline("bent", [picture], stacked, true),
    dots: dots("dot_fill", [settings], stacked),
    grains: dots("grain_fill", [settings], stacked, "grain_corner", GRAIN_LAYOUT),
    // The strongest wins, so dots that overlap don't thicken a soft edge.
    resting: dots("dot_show", [settings, picture], {
      format: FORMAT,
      blend: { color: strongest, alpha: strongest },
    }),
    add: pipeline("add", [picture, sum], { format: SUM_FORMAT }),
    finish: pipeline("finish", [sum], { format: FORMAT }),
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

// A matrix by columns, each padded to four; none is straight.
const columnsOf = (m: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1]) =>
  [0, 1, 2].flatMap((c) => [m[c]!, m[3 + c]!, m[6 + c]!, 0]);

export const moved = (box: Rect, by: number): Rect => ({ ...box, x: box.x + by, y: box.y + by });
export const around = (boxes: readonly Rect[]): Rect | null => {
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

export type Held = { texture: GPUTexture; bind: GPUBindGroup };
type Kept = Held & { bytes: number };
type Picture = Kept & { flat: Flat };
// back is set for a tilted picture, bend for one on a drum; any other sits with its corner at the box's.
type Piece = { on: Held; box: Rect; opacity: number; back?: number[]; bend?: number[] };
// on: the picture its dots show, at rest; without it each has its colour.
type Swarm = {
  dots: GPUBuffer;
  first: number;
  count: number;
  box: Rect;
  opacity: number;
  on?: Held;
};
// Soft particles; back takes a step in pixels to their own space.
type Streaks = { grains: GPUBuffer; count: number; box: Rect; opacity: number; back: number[] };
type Part = Piece | Swarm | Streaks;
type Group = { group: Part[]; box: Rect; opacity: number };
type Step = Part | Group;
// What a run of items, or one tilted item, puts on the frame while its key holds.
type Block = {
  key: string;
  steps: Step[];
  sheets: Held[];
  swarms: GPUBuffer[];
  pictures: Set<Kept>;
};
// own: a tilted or softened item by itself.
type Run = { slot: string; from: number; to: number; own: boolean; changing: boolean };
// What a picture is drawn onto: its size, and how far the frame's corner is from its own.
export type Room = { w: number; h: number; margin: number };

// One moment of a frame: when its items are drawn, their keys, and its weight in the blur.
export type CardSample = { at: number; keys: readonly string[]; weight: number };
export type CardDrawItems = (
  c: SKRSContext2D,
  shown: readonly OverlayItem[],
  at: number,
  frame: number,
  own?: {
    panel?: PanelDrawer;
    fade?: FadeDrawer;
    focus?: FocusBlur;
    swarm?: NonNullable<FormDrawer["swarm"]>;
    grains?: GrainDrawer;
  },
) => void;

// Where items draw at any of these samples, or undefined when finding out costs more than it saves.
type Cover = (
  items: readonly OverlayItem[],
  samples: readonly CardSample[],
  frame: number,
) => Rect | null | undefined;

// Neighbouring items the canvas draws share a sheet. Those that hold through the shutter are apart from
// those that change in it, unless they lie between two of them, so they are drawn once.
function runsOf(shown: readonly OverlayItem[], samples: readonly CardSample[]): Run[] {
  const runs: (Run & { kind: string })[] = [];
  const kinds = shown.map((item, n) => {
    if (cardTilts(item) || cardBlurs(item) || cardGrains(item)) return "own";
    if (samples.some(({ keys }) => keys[n] !== samples[0]!.keys[n]))
      return cardSwarms(item) ? "own" : "changing";
    return moving(item) ? "held" : "still";
  });
  for (let n = 0, last = -1; n < kinds.length; n++) {
    if (kinds[n] === "own") last = -1;
    if (kinds[n] !== "changing") continue;
    if (last >= 0) kinds.fill("changing", last, n);
    last = n;
  }
  for (const [n, item] of shown.entries()) {
    const kind = kinds[n]!;
    const own = kind === "own";
    const last = runs.at(-1);
    if (last && !own && last.kind === kind) {
      last.to = n + 1;
      last.slot += `,${item.id}`;
    } else
      runs.push({ slot: item.id, from: n, to: n + 1, own, changing: kind === "changing", kind });
  }
  return runs;
}

export type CardDraw = ReturnType<typeof cardDraw>;

// What both kinds of passes draw with: pictures on the card, and the settings each draw reads.
export function cardDraw(card: Card) {
  const { device } = card;
  const buffers: { buffer: GPUBuffer; bind: GPUBindGroup; data: Float32Array<ArrayBuffer> }[] = [];
  let settingsUsed = 0;

  const passesHere = () => {
    let made = passes.get(card);
    if (!made) passes.set(card, (made = passesFor(card)));
    return made;
  };
  const hold = (w: number, h: number, usage: number, format: GPUTextureFormat = FORMAT): Held => {
    const texture = card.texture({
      size: { width: w, height: h },
      format,
      usage: usage | TEXTURE.BINDING,
    });
    const bind = device.createBindGroup({
      layout: format === SUM_FORMAT ? passesHere().sum : passesHere().picture,
      entries: [{ binding: 0, resource: texture.createView() }],
    });
    return { texture, bind };
  };
  const settingsBuffer = () => {
    const size = SETTINGS_KEPT * SETTINGS_BYTES;
    const buffer = card.buffer({ size, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    const { settings: layout, sampler } = passesHere();
    const bind = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer, size: SETTINGS_BYTES } },
        { binding: 1, resource: sampler },
      ],
    });
    return { buffer, bind, data: new Float32Array(size / 4) };
  };
  // What the pass's next draw reads.
  const set = (pass: GPURenderPassEncoder, values: readonly number[]) => {
    const { bind, data } = (buffers[Math.floor(settingsUsed / SETTINGS_KEPT)] ??= settingsBuffer());
    const at = (settingsUsed++ % SETTINGS_KEPT) * SETTINGS_BYTES;
    data.set(values, at / 4);
    pass.setBindGroup(0, bind, [at]);
  };
  const send = (encoder: GPUCommandEncoder) => {
    for (let n = 0; n * SETTINGS_KEPT < settingsUsed; n++)
      device.queue.writeBuffer(buffers[n]!.buffer, 0, buffers[n]!.data);
    settingsUsed = 0;
    device.queue.submit([encoder.finish()]);
  };
  const begin = (encoder: GPUCommandEncoder, texture: GPUTexture, loadOp: GPULoadOp = "clear") =>
    encoder.beginRenderPass({
      colorAttachments: [{ view: texture.createView(), loadOp, storeOp: "store" }],
    });
  return { passesHere, layouts: passesHere(), hold, set, send, begin };
}

// The items stacked and averaged over the shutter, left on the card: premultiplied, and times 255 times the
// weight. Good until the next one is made. area: where they drew, in the room's pixels.
export type Summed = { on: Held; area: Rect; weight: number };
export type CardStacker = ReturnType<typeof cardStacker>;

// Everything here must run inside card.work. room: the frame with any margin around it.
export function cardStacker(
  card: Card,
  draw: CardDraw,
  { width, height }: { width: number; height: number },
  whole: Room,
  pictures: PanelPictures,
  drawItems: CardDrawItems,
  cover: Cover,
) {
  const { device } = card;
  const { passesHere, hold, set, send, begin } = draw;
  const focus = cardFocus(card, draw, width, height, whole.margin);
  const blocks = new Map<string, Block>();
  const kept = new Map<string, Kept | null>();
  let sheet: Canvas | null = null;
  let roomSheet: Canvas | null = null;
  let smallSheet: Canvas | null = null;
  let restSheet: Canvas | null = null;
  let target: Held | null = null;
  let grouped: Held | null = null;
  // Dots at rest, by the size of what they are laid on.
  const rested = new Map<string, Held>();
  // Two that take turns, as a 32-bit picture can't be added to in place.
  const sums: [Held | null, Held | null] = [null, null];
  // What was drawn since the last tidy().
  const used = new Set<string>();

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

  const keep = <T extends Kept | null>(key: string, make: () => T): T => {
    let picture = kept.get(key) as T | undefined;
    if (picture === undefined) picture = make();
    // Moved to the end: the longest unused go first.
    kept.delete(key);
    kept.set(key, picture);
    return picture;
  };
  const pictureFor = (panel: Parameters<PanelDrawer>[1]): Picture | null =>
    keep(pictures.keyOf(panel), () => {
      const painted = pictures.paint(panel);
      if (!painted) return null;
      const { canvas, ...flat } = painted;
      const { width: w, height: h } = flat;
      return { ...upload(canvas, { x: 0, y: 0, w, h }), flat, bytes: w * h * 4 };
    });
  // What dots at rest show: their real layer, where ctx would draw it.
  const endPicture = (ctx: SKRSContext2D, { key, paint }: RestingDots): Kept => {
    const m = ctx.getTransform();
    const { width: w, height: h } = ctx.canvas;
    const at = [w, h, m.a, m.b, m.c, m.d, m.e, m.f].join();
    return keep(`end|${at}|${key}`, () => {
      const canvas = (restSheet ??= createCanvas(w, h));
      const ectx = cleared(canvas, w, h);
      ectx.save();
      ectx.setTransform(m);
      paint(ectx);
      ectx.restore();
      return { ...upload(canvas, { x: 0, y: 0, w, h }), bytes: w * h * 4 };
    });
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
    for (const buffer of blocks.get(slot)?.swarms ?? []) card.free(buffer);
    blocks.delete(slot);
  };

  // area: where items that aren't drawn by themselves draw, when it is known.
  const record = (
    key: string,
    items: readonly OverlayItem[],
    own: boolean,
    at: number,
    frame: number,
    area: Rect | null | undefined,
  ): Block => {
    const block: Block = { key, steps: [], sheets: [], swarms: [], pictures: new Set() };
    if (area === null) return block;
    if (area) {
      const { x, y, w, h } = area;
      const small = (smallSheet ??= createCanvas(1, 1));
      const sctx = cleared(small, w, h);
      sctx.save();
      sctx.translate(-x, -y);
      drawItems(sctx, items, at, frame);
      sctx.restore();
      const on = upload(small, { x: 0, y: 0, w, h });
      block.sheets.push(on);
      block.steps.push({ on, box: area, opacity: 1 });
      return block;
    }
    // Both are left clear.
    let canvas = (sheet ??= createCanvas(whole.w, whole.h));
    let room = whole;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, whole.margin, whole.margin);
    let into: Step[] = block.steps;
    const endSheet = () => {
      const pixels = canvas.data();
      const box = drawnBox(pixels, room.w, room.h);
      if (!box) return;
      const on = upload(canvas, box, pixels);
      block.sheets.push(on);
      into.push({ on, box: moved(box, -room.margin), opacity: 1 });
      const c = canvas.getContext("2d");
      c.save();
      cleared(canvas, room.w, room.h);
      c.restore();
    };
    if (!own) {
      drawItems(ctx, items, at, frame);
      endSheet();
      return block;
    }
    const item = items[0] as Panel["item"];
    const [start, end] = item.part ?? [0, item.layers.length];
    // Layers dealt with so far. Copying and searching a sheet is slow, so only when a layer drew on it.
    let done = start;
    const endSheetBefore = (layer: number) => {
      if (layer > done) endSheet();
      done = layer;
    };
    // Restored before the sheet is cleared, or a mask would keep some of it.
    const paintAll = (c: Parameters<FadeDrawer>[0], paint: Parameters<FadeDrawer>[2]) => {
      c.save();
      paint(c);
      c.restore();
      endSheetBefore(end);
    };
    const panel: PanelDrawer = (c, flat) => {
      if (c.globalAlpha === 0) return;
      const picture = pictureFor(flat);
      const box = picture && pictures.boxOf(picture.flat, flat.matrix);
      if (!box) return;
      const shown = { on: picture, box, opacity: c.globalAlpha };
      let piece: Piece;
      if (isBentMatrix(flat.matrix)) {
        const sight = pictures.sightFrom(picture.flat, flat.matrix);
        if (!sight) return;
        piece = { ...shown, bend: bendNumbers(sight, box) };
      } else {
        // The picture's plane starts at its margin's corner, the box at the frame's.
        const plane = pictures.planeFrom(picture.flat, flat.matrix);
        const back = backFrom(plane, moved(box, picture.flat.margin));
        if (!back) return;
        piece = { ...shown, back };
      }
      endSheetBefore(flat.from);
      done = flat.from + flat.layers.length;
      block.pictures.add(picture);
      into.push(piece);
    };
    // As drawFaded does: a see-through item of several layers is stacked by itself, then faded as one.
    const fade: FadeDrawer = (c, opacity, paint) => {
      const outer = into;
      const group: Part[] = [];
      into = group;
      paintAll(c, paint);
      into = outer;
      const box = around(group.map((p) => p.box));
      if (box) into.push({ group, box, opacity });
    };
    const soften: FocusBlur = (c, _item, line, paint) => {
      if (focus.unseen(line)) return paint(c);
      const { roomW: w, roomH: h, margin } = focus;
      const sharp: Step[] = [];
      [canvas, room, into] = [(roomSheet ??= createCanvas(w, h)), { w, h, margin }, sharp];
      const rctx = canvas.getContext("2d");
      rctx.save();
      rctx.translate(margin, margin);
      paintAll(rctx, paint);
      rctx.restore();
      into = block.steps;
      // A fade is all there is, and comes after the blur.
      const [only] = sharp;
      const faded = only && "group" in only ? only : null;
      const pieces = faded ? faded.group : (sharp as Part[]);
      const box = around(pieces.map((p) => p.box));
      const drawn = box && inside(moved(box, margin), w, h);
      if (!drawn) return;
      const encoder = device.createCommandEncoder();
      layParts(encoder, focus.room().texture, pieces, room).end();
      const made = focus.soften(encoder, drawn, line);
      send(encoder);
      if (!made) return;
      block.sheets.push(made.on);
      into.push({ ...made, opacity: faded?.opacity ?? 1 });
    };
    // The last form whose dots the card drew, not the canvas.
    let swarmed = -1;
    const swarm: NonNullable<FormDrawer["swarm"]> = (c, layer, resting, flying) => {
      // The card has no clip shape.
      if (item.mask) return false;
      const m = c.getTransform!();
      // Only round dots.
      if (Math.abs(m.a - m.d) > 1e-6 || Math.abs(m.b + m.c) > 1e-6) return false;
      const dots = [...resting.flatMap((r) => r.dots), ...flying];
      const index = item.layers.indexOf(layer);
      swarmed = index;
      if (c.globalAlpha === 0 || dots.length === 0) return true;
      endSheetBefore(index);
      done = index + 1;
      const size = Math.hypot(m.a, m.b);
      const data = new ArrayBuffer(dots.length * DOT_BYTES);
      const [places, colours] = [new Float32Array(data), new Uint8Array(data)];
      dots.forEach((dot, n) => {
        const x = m.a * dot.x + m.c * dot.y + m.e - room.margin;
        const y = m.b * dot.x + m.d * dot.y + m.f - room.margin;
        places.set([x, y, dot.r * size], n * 4);
        colours.set(dot.colour, n * DOT_BYTES + 12);
      });
      const buffer = card.buffer({ size: data.byteLength, usage: BUFFER.VERTEX | BUFFER.COPY_DST });
      device.queue.writeBuffer(buffer, 0, data);
      block.swarms.push(buffer);
      const swarmOf = (first: number, count: number, opacity: number): Swarm => {
        let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
        for (let n = first; n < first + count; n++) {
          const [x, y, r] = [places[n * 4]!, places[n * 4 + 1]!, places[n * 4 + 2]!];
          [x0, y0] = [Math.min(x0, x - r), Math.min(y0, y - r)];
          [x1, y1] = [Math.max(x1, x + r), Math.max(y1, y + r)];
        }
        const [x, y] = [Math.floor(x0) - 1, Math.floor(y0) - 1];
        const box = { x, y, w: Math.ceil(x1) + 1 - x, h: Math.ceil(y1) + 1 - y };
        return { dots: buffer, first, count, box, opacity };
      };
      let first = 0;
      for (const rest of resting) {
        const on = endPicture(c as SKRSContext2D, rest);
        block.pictures.add(on);
        into.push({ ...swarmOf(first, rest.dots.length, c.globalAlpha), on });
        first += rest.dots.length;
      }
      if (flying.length) into.push(swarmOf(first, flying.length, c.globalAlpha));
      return true;
    };
    const grains: GrainDrawer = (c, layer, field) => {
      if (c.globalAlpha === 0) return;
      const index = item.layers.indexOf(layer);
      endSheetBefore(index);
      // What the canvas drew of this form lies below its dots in flight; a near copy draws nothing there.
      if (isForm(layer) && layer.show !== "near" && swarmed !== index) endSheet();
      done = index + 1;
      const { data, box } = packGrains(field, room.margin);
      const buffer = card.buffer({ size: data.byteLength, usage: BUFFER.VERTEX | BUFFER.COPY_DST });
      device.queue.writeBuffer(buffer, 0, data);
      block.swarms.push(buffer);
      const { a, b, c: across, d } = field.back;
      into.push({
        grains: buffer,
        count: field.grains.length,
        box,
        opacity: c.globalAlpha,
        back: [a, across, 0, b, d, 0, widestPixel(field.back), 0, 1],
      });
    };
    drawItems(ctx, items, at, frame, {
      fade,
      swarm,
      ...(cardGrains(item) ? { grains } : {}),
      ...(cardTilts(item) ? { panel } : {}),
      ...(cardBlurs(item) ? { focus: soften } : {}),
    });
    endSheetBefore(end);
    return block;
  };

  const put = (
    pass: GPURenderPassEncoder,
    part: Part,
    { w, h, margin }: Room = whole,
    from?: readonly [number, number],
  ) => {
    const { place, tilt, bent, dots, resting, grains } = passesHere();
    if ("grains" in part) {
      pass.setPipeline(grains);
      set(pass, [0, 0, 0, 0, w, h, margin, margin, ...columnsOf(part.back), part.opacity]);
      pass.setVertexBuffer(0, part.grains);
      pass.draw(4, part.count);
      return;
    }
    if ("dots" in part) {
      pass.setPipeline(part.on ? resting : dots);
      set(pass, [0, 0, 0, 0, w, h, margin, margin, ...columnsOf(), part.opacity]);
      pass.setVertexBuffer(0, part.dots);
      if (part.on) pass.setBindGroup(1, part.on.bind);
      pass.draw(4, part.count, 0, part.first);
      return;
    }
    const { on, box, opacity, back, bend } = part;
    const { x, y } = moved(box, margin);
    pass.setPipeline(bend ? bent : back ? tilt : place);
    const settings = [x, y, box.w, box.h, w, h, ...(from ?? [x, y]), ...columnsOf(back), opacity];
    // The drum's numbers start at the next four.
    set(pass, bend ? [...settings, 0, 0, 0, ...bend] : settings);
    pass.setBindGroup(1, on.bind);
    pass.draw(4);
  };
  const fill = (pass: GPURenderPassEncoder, { x, y, w, h }: Rect, opacity: number) => {
    pass.setScissorRect(x, y, w, h);
    set(pass, [x, y, w, h, whole.w, whole.h, 0, 0, ...columnsOf(), opacity]);
    pass.draw(3);
  };

  // Lays parts on a picture as large as the room, bottom first, and leaves the pass open. Dots at rest are
  // stacked by themselves first, then laid on as one.
  const layParts = (
    encoder: GPUCommandEncoder,
    texture: GPUTexture,
    parts: readonly Part[],
    room: Room = whole,
    loadOp: GPULoadOp = "clear",
  ) => {
    let pass = begin(encoder, texture, loadOp);
    for (const part of parts) {
      if (!("dots" in part && part.on)) {
        put(pass, part, room);
        continue;
      }
      pass.end();
      const size = `${room.w}x${room.h}`;
      const alone = rested.get(size) ?? hold(room.w, room.h, TEXTURE.TARGET);
      rested.set(size, alone);
      const inner = begin(encoder, alone.texture);
      put(inner, { ...part, opacity: 1 }, room);
      inner.end();
      pass = begin(encoder, texture, "load");
      put(pass, { on: alone, box: part.box, opacity: part.opacity }, room, [0, 0]);
    }
    return pass;
  };

  // Stacks the steps, bottom first, into the target.
  const stack = (encoder: GPUCommandEncoder, steps: readonly Step[]) => {
    target ??= hold(whole.w, whole.h, TEXTURE.TARGET);
    let pass = begin(encoder, target.texture);
    for (const step of steps) {
      if (!("group" in step)) {
        if ("dots" in step && step.on) {
          pass.end();
          pass = layParts(encoder, target.texture, [step], whole, "load");
        } else put(pass, step);
        continue;
      }
      pass.end();
      grouped ??= hold(whole.w, whole.h, TEXTURE.TARGET);
      layParts(encoder, grouped.texture, step.group).end();
      pass = begin(encoder, target.texture, "load");
      put(pass, { on: grouped, box: step.box, opacity: step.opacity }, whole, [0, 0]);
    }
    pass.end();
    return target;
  };

  // Adds the stacked sample to the sum of those before it, over all that any of them drew on.
  const addToSum = (encoder: GPUCommandEncoder, sample: Held, area: Rect, weight: number) => {
    const make = () => hold(whole.w, whole.h, TEXTURE.TARGET, SUM_FORMAT);
    const before = (sums[0] ??= make());
    const after = (sums[1] ??= make());
    const pass = begin(encoder, after.texture);
    pass.setPipeline(passesHere().add);
    pass.setBindGroup(1, sample.bind);
    pass.setBindGroup(2, before.bind);
    fill(pass, area, weight);
    pass.end();
    sums.reverse();
  };
  const clearSum = () => {
    if (!sums[0]) return;
    const encoder = device.createCommandEncoder();
    begin(encoder, sums[0].texture).end();
    send(encoder);
  };

  const sumOf = (
    shown: readonly OverlayItem[],
    frame: number,
    samples: readonly CardSample[],
  ): Summed | null => {
    const runs = runsOf(shown, samples);
    const areas = new Map<string, Rect | null | undefined>();
    let area: Rect | null = null;
    clearSum();
    for (const { at, keys, weight } of samples) {
      const steps = runs.flatMap(({ slot, from, to, own, changing }) => {
        const key = keys.slice(from, to).join(",");
        used.add(slot);
        let block = blocks.get(slot);
        if (block?.key !== key) {
          forgetBlock(slot);
          const items = shown.slice(from, to);
          if (changing && !areas.has(slot)) {
            const theirs = samples.map((s) => ({ ...s, keys: s.keys.slice(from, to) }));
            areas.set(slot, cover(items, theirs, frame));
          }
          block = record(key, items, own, at, frame, areas.get(slot));
          blocks.set(slot, block);
        }
        return block.steps;
      });
      const drawn = around(steps.map((s) => s.box));
      const seen = drawn && inside(moved(drawn, whole.margin), whole.w, whole.h);
      if (seen) {
        area = area ? around([area, seen])! : seen;
        const encoder = device.createCommandEncoder();
        addToSum(encoder, stack(encoder, steps), area, weight);
        send(encoder);
      }
      forgetPictures();
    }
    const weight = samples.reduce((sum, s) => sum + s.weight, 0);
    return area && { on: sums[0]!, area, weight };
  };

  // Lets go of what no frame since the last call drew.
  const tidy = () => {
    for (const slot of blocks.keys()) if (!used.has(slot)) forgetBlock(slot);
    used.clear();
  };

  // The sum over its weight, as straight alpha.
  const finish = (pass: GPURenderPassEncoder, { on, area, weight }: Summed) => {
    pass.setPipeline(passesHere().finish);
    pass.setBindGroup(1, on.bind);
    fill(pass, area, weight);
  };
  return { sumOf, tidy, finish };
}

export type CardReader = ReturnType<typeof cardReader>;

// Takes finished pixels off the card. Must run inside card.work.
export function cardReader(card: Card, draw: CardDraw, width: number, height: number) {
  let finished: GPUTexture | null = null;
  let back: GPUBuffer | null = null;
  // Draws with `paint` and copies the area it drew into a frame's pixels.
  return async (area: Rect, paint: (pass: GPURenderPassEncoder) => void, into: Uint8Array) => {
    const { x, y, w, h } = area;
    finished ??= card.texture({
      size: { width, height },
      format: FORMAT,
      usage: TEXTURE.TARGET | TEXTURE.COPY_SRC,
    });
    back ??= card.buffer({
      size: rowBytesFor(width) * height,
      usage: BUFFER.MAP_READ | BUFFER.COPY_DST,
    });
    const encoder = card.device.createCommandEncoder();
    const pass = draw.begin(encoder, finished);
    paint(pass);
    pass.end();
    encoder.copyTextureToBuffer(
      { texture: finished, origin: { x, y } },
      { buffer: back, bytesPerRow: rowBytesFor(w) },
      { width: w, height: h },
    );
    draw.send(encoder);
    const size = rowBytesFor(w) * h;
    await back.mapAsync(MAP_READ, 0, size);
    const read = new Uint8Array(back.getMappedRange(0, size));
    for (let row = 0; row < h; row++) {
      const from = row * rowBytesFor(w);
      into.set(read.subarray(from, from + w * 4), ((y + row) * width + x) * 4);
    }
    back.unmap();
    return into;
  };
}

export function cardPainter(
  card: Card,
  width: number,
  height: number,
  stacker: CardStacker,
  read: CardReader,
  stats: GraphicsStats,
) {
  // Straight-alpha pixels of a frame: its samples averaged, or its only one.
  return (
    shown: readonly OverlayItem[],
    frame: number,
    samples: readonly CardSample[],
  ): Promise<Uint8Array> =>
    card.work(async () => {
      // cover() times its own stages, so what they grow by is left out of this one.
      const counted = () => stats.drawMs + stats.readMs + stats.blendMs;
      const before = counted();
      const started = performance.now();
      const summed = stacker.sumOf(shown, frame, samples);
      stats.drawMs += performance.now() - started - (counted() - before);

      const pixels = new Uint8Array(width * height * 4);
      if (!summed) return pixels;
      const reading = performance.now();
      await read(summed.area, (pass) => stacker.finish(pass, summed), pixels);
      stats.readMs += performance.now() - reading;
      return pixels;
    });
}
