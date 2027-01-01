// The types every drawing module shares: the canvas, what is drawn on it and what the host injects.
import type { EdgePath, EdgeStroke } from "./edge-light";
import type { FocusLine, Leader } from "./follow";
import type { FormLayer } from "./form-ends";
import type { GrainField } from "./grain-streak";
import type { PanelMatrix } from "./panel";
import type { FormDots } from "./particle-form";
import type { Copy } from "./repeat";
import type { Camera } from "./scene-camera";
import type { ReadonlyStylePreset } from "./style-preset";
import type { CaptionItem, GraphicsItem, GraphicsLayer } from "./timeline";
import type { FillTexture } from "./timeline-items";

// The few Canvas 2D members used here; @napi-rs/canvas and the browser both satisfy it.
export interface Canvas2D {
  globalAlpha: number;
  globalCompositeOperation: string;
  fillStyle: unknown;
  font: string;
  textAlign: string;
  textBaseline: string;
  letterSpacing?: string;
  fontStretch?: string;
  strokeStyle: unknown;
  lineWidth: number;
  lineJoin: string;
  lineCap: string;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(radians: number): void;
  scale(x: number, y: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  fillText(text: string, x: number, y: number): void;
  strokeText(text: string, x: number, y: number): void;
  beginPath(): void;
  roundRect(x: number, y: number, width: number, height: number, radius: number): void;
  fill(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  arc(x: number, y: number, radius: number, start: number, end: number, ccw?: boolean): void;
  ellipse(
    x: number,
    y: number,
    rx: number,
    ry: number,
    rotation: number,
    start: number,
    end: number,
  ): void;
  stroke(): void;
  rect(x: number, y: number, width: number, height: number): void;
  clip(fillRule?: "nonzero" | "evenodd"): void;
  setLineDash(segments: number[]): void;
  measureText(text: string): { width: number; actualBoundingBoxAscent: number };
  getTransform?(): { a: number; b: number; c: number; d: number; e: number; f: number };
  setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { addColorStop(offset: number, colour: string): void };
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): { addColorStop(offset: number, colour: string): void };
  createConicGradient(
    startAngle: number,
    x: number,
    y: number,
  ): { addColorStop(offset: number, colour: string): void };
}

// leader and camera are attached when a render collects its items, copy when a repeat is drawn and part (from
// a layer up to another) when only some layers are; none is saved.
type DrawnGraphics = GraphicsItem & {
  leader?: Leader;
  camera?: Camera;
  copy?: Copy;
  part?: readonly [from: number, to: number];
};
export type OverlayItem = DrawnGraphics | CaptionItem;

export type Palette = ReadonlyStylePreset["colour"]["palette"];

export type LottieLayer = Extract<GraphicsLayer, { kind: "lottie" }>;

// Draws a lottie layer into box (pixels) at relFrame sequence frames after its item's start.
// Injected by the host so core stays free of any canvas package.
export type LottieDrawer = (
  ctx: Canvas2D,
  layer: LottieLayer,
  box: { x: number; y: number; width: number; height: number },
  relFrame: number,
) => void;

// A fill style for texture over bounds (pixels, in the layer's own space), so it moves with its
// layer: a tile is anchored at their top-left, a gradient or cover image spans them. Injected by the
// host, like LottieDrawer.
// flow is the item's flowPermille, which only gradients read, unless still.
// opaque says every texel is, so a card's shadow can be cast by a flat rect instead.
// edge is a stroke style whose colours follow path, which is in ctx's own pixels.
export type TexturePaint = ((
  ctx: Canvas2D,
  texture: FillTexture,
  bounds: { x: number; y: number; width: number; height: number },
  flow?: number | undefined,
) => unknown) & {
  opaque?: (texture: FillTexture) => boolean;
  edge?: (ctx: Canvas2D, path: EdgePath, stroke: EdgeStroke, flow: number | undefined) => unknown;
};

// Neighbouring flat layers of an item that turns in 3D, drawn as one picture and tilted as one.
// matrix takes item pixels to ctx's. paint draws the layers flat onto a canvas already scaled by
// scale from item pixels, filling textures with fill; what it draws depends only on layers, count,
// flow, letters, travel, relFrame and drawing, so it can be kept. from is the first layer's place in the
// item. Of an item on a drum, flat shapes and its mask are in the picture too, and drawing tells how they
// stand; it is empty for any other. Injected by the host, like LottieDrawer.
export type Panel = {
  item: DrawnGraphics;
  layers: readonly GraphicsLayer[];
  from: number;
  drawing: string;
  matrix: PanelMatrix;
  relFrame: number;
  count: number;
  flow: number | undefined;
  letters: number;
  // The item's textPathPermille.
  travel: number;
  paint: (c: Canvas2D, scale: number, fill?: TexturePaint) => void;
};
export type PanelDrawer = (ctx: Canvas2D, panel: Panel) => void;

// Draws what paint draws as one picture, blurred along line. paint may draw past the frame's edges, for
// what the blur carries in from there. Injected by the host, like LottieDrawer.
export type FocusBlur = (
  ctx: Canvas2D,
  item: DrawnGraphics,
  line: FocusLine,
  paint: (c: Canvas2D) => void,
) => void;

// Draws what paint draws as one picture at opacity (0..1), so overlapping layers don't show through each
// other. paint gets a canvas with ctx's size and transform. Injected by the host, like LottieDrawer.
export type FadeDrawer = (ctx: Canvas2D, opacity: number, paint: (c: Canvas2D) => void) => void;

// What a form's particles need of a real canvas. dots: their places, found once per render from pictures
// of its real layers, in the colours those have at flow, the item's flowPermille. mix: paints dots and real as a picture each and draws share (0..1) of the way from
// the first to the second, so that what both cover stays solid. Injected by the host, like LottieDrawer.
// picture: a fill style of what paint draws, in place on ctx; kept by key, ctx's size and its transform.
// swarm: draws the dots that rest, then those that fly, in ctx's own pixels before its transform; false when it can't.
export type SwarmDot = {
  x: number;
  y: number;
  r: number;
  colour: readonly [number, number, number, number];
};
// Dots at rest on a real end, which show the picture of it that paint draws.
export type RestingDots = {
  key: string;
  paint: (c: Canvas2D) => void;
  dots: readonly SwarmDot[];
};
// Draws soft particles as streaks, bottom first, with ctx's opacity. They are in ctx's own pixels, before its
// transform. Injected by the host, like LottieDrawer.
export type GrainDrawer = (ctx: Canvas2D, layer: ParticleLayer, field: GrainField) => void;
export type ParticleLayer = Extract<GraphicsLayer, { kind: "particles" }>;
export type FormDrawer = {
  picture: (ctx: Canvas2D, key: string, paint: (c: Canvas2D) => void) => unknown;
  swarm?: (
    ctx: Canvas2D,
    layer: FormLayer,
    resting: readonly RestingDots[],
    flying: readonly SwarmDot[],
  ) => boolean;
  dots: (layer: FormLayer, flow: number | undefined) => FormDots;
  mix: (
    ctx: Canvas2D,
    share: number,
    dots: (c: Canvas2D) => void,
    real: (c: Canvas2D) => void,
  ) => void;
};

// Draws what paint draws as one picture onto ctx, so ctx's shadow is cast once by the whole of it
// (canvas shadows are per draw call). bounds (user space) holds the picture and reach (pixels) its
// shadow. With halo, that shadow is filled by it instead of ctx's shadowColor: it paints over area, in
// ctx's own pixels. Injected by the host, like LottieDrawer.
export type ShadowGroup = (
  ctx: Canvas2D,
  bounds: { x: number; y: number; width: number; height: number },
  reach: number,
  paint: (c: Canvas2D) => void,
  halo?: (c: Canvas2D, area: { x: number; y: number; width: number; height: number }) => void,
) => void;
