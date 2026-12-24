// Graphics frames drawn by CPU Skia at output size and piped to FFmpeg through stdin.
import {
  type Canvas,
  type CanvasPattern,
  createCanvas,
  DOMMatrix,
  type Image,
  loadImage,
  LottieAnimation,
  type SKRSContext2D,
} from "@napi-rs/canvas";
import {
  captionLookFor,
  captionStateKey,
  coverPlacement,
  countText,
  coverTileSize,
  drawGraphicsItems,
  imageTileSize,
  linearGradient,
  lottieFrame,
  transformAt,
  type CaptionLook,
  type LottieDrawer,
  type LottieLayer,
  type FillTexture,
  type MotionBlur,
  opaqueGradient,
  type OverlayItem,
  type ReadonlyStylePreset,
  type ShadowGroup,
  type TexturePaint,
  textureTile,
} from "@ummea/core";
import { DEFAULT_FONT } from "./render-fonts";

const CACHE_BYTES = 256 * 1024 * 1024;
// Blur region margin past the moving items' drawn pixels, against faint edges rounding to 0.
const REGION_MARGIN = 2;

export type GraphicsStats = {
  draws: number;
  itemDraws: number;
  drawMs: number;
  readMs: number;
  blendMs: number;
};
export type FrameSource = {
  frames: AsyncGenerator<Uint8Array>;
  draws: () => number;
  stats: () => GraphicsStats;
};
type ImageTexture = Extract<FillTexture, { kind: "image" }>;
type Bounds = Parameters<TexturePaint>[2];
type Rect = { x: number; y: number; w: number; h: number };
// A frame's item keys at the drawn time `at`; sampleKeys holds per-sample keys when the items
// move inside the shutter.
type FrameKeys = { itemKeys: string[]; at: number; sampleKeys: string[][] | null };

// Sub-frame offsets in frames, fixed per sample (diffusion-studio-2 @9186df4 encoder.mjs:41-57,
// blobbies runtime.mjs:72-78): centred straddles the frame; "frame" opens at it, so hits land clean.
function blurOffsets(blur: MotionBlur): number[] {
  const n = blur.samples;
  return Array.from({ length: n }, (_, s) =>
    blur.start === "frame" ? (blur.shutter * (s + 0.5)) / n : blur.shutter * ((s + 0.5) / n - 0.5),
  );
}

type TimedCaption = Extract<OverlayItem, { kind: "caption" }> & {
  words: NonNullable<Extract<OverlayItem, { kind: "caption" }>["words"]>;
};
const timedCaption = (i: OverlayItem): i is TimedCaption =>
  i.kind === "caption" && !!i.words?.length;

// Scratch side cap, so a huge item scale can't allocate an unbounded canvas.
const LOTTIE_MAX_SIDE = 4096;

const lottieLayers = (i: OverlayItem): LottieLayer[] =>
  i.kind === "graphics" ? i.layers.filter((l) => l.kind === "lottie") : [];

const hasParticles = (i: OverlayItem) =>
  i.kind === "graphics" && i.layers.some((l) => l.kind === "particles");

// Drawing these a second time, for coverage, costs more than averaging the whole frame.
const costlyToCover = (i: OverlayItem) =>
  i.kind === "graphics" &&
  i.layers.some((l) => l.kind === "particles" || ("shadow" in l && !!l.shadow));

type TextLayer = Extract<
  Extract<OverlayItem, { kind: "graphics" }>["layers"][number],
  { kind: "text" }
>;
const countLayers = (i: OverlayItem) =>
  i.kind === "graphics"
    ? i.layers.filter((l): l is TextLayer => l.kind === "text" && l.count !== undefined)
    : [];

// Its count as it stands at frame, unkeyed: motion blur would average several numbers into a smear.
const withCountAt = (i: OverlayItem, frame: number): OverlayItem => {
  if (i.kind !== "graphics" || !i.keyframes?.some((k) => k.property === "countPermille")) return i;
  const { countPermille } = transformAt(i, frame);
  return {
    ...i,
    transform: { ...i.transform, countPermille },
    keyframes: i.keyframes.filter((k) => k.property !== "countPermille"),
  };
};

const moving = (i: OverlayItem) =>
  !!i.keyframes?.length ||
  !!i.drift ||
  (countLayers(i).length > 0 && i.kind === "graphics" && i.transform.countPermille !== undefined) ||
  timedCaption(i) ||
  lottieLayers(i).length > 0 ||
  hasParticles(i);

// The Lottie frame a layer shows relFrame sequence frames into its item.
type LottieAt = (layer: LottieLayer, relFrame: number) => number;

// Equal keys draw equal pixels: keyed transforms, counted numbers, caption word state (highlight, eases), Lottie
// frames and particle time (particles change every frame).
const itemKey = (
  i: OverlayItem,
  frame: number,
  look: Readonly<CaptionLook>,
  lottieAt: LottieAt,
) => {
  let key =
    i.keyframes?.length || i.drift
      ? `${i.id}@${Object.values(transformAt(i, frame)).join(":")}`
      : i.id;
  if (timedCaption(i))
    key += `#${captionStateKey(i.words, frame - i.range.in.value, captionLookFor(i, look))}`;
  if (i.kind === "graphics")
    for (const l of countLayers(i))
      key += `%${countText(l.count!, i.transform.countPermille ?? 1000)}`;
  for (const l of lottieLayers(i)) key += `~${lottieAt(l, frame - i.range.in.value)}`;
  if (hasParticles(i)) key += `*${frame - i.range.in.value}`;
  return key;
};

// Full opacity, so the coverage pass marks every pixel a faded item could touch.
const opaque = (i: OverlayItem): OverlayItem => {
  const keyframes = i.keyframes?.filter((k) => k.property !== "opacityPermille");
  return i.kind === "graphics"
    ? { ...i, transform: { ...i.transform, opacityPermille: 1000 }, keyframes }
    : { ...i, keyframes };
};

// Bounding box of the non-transparent pixels of premultiplied RGBA (any non-zero byte means
// non-zero alpha), grown by the margin; null when nothing is drawn.
function drawnBox(data: Uint8Array, width: number, height: number): Rect | null {
  const px =
    data.byteOffset % 4 === 0
      ? new Uint32Array(data.buffer, data.byteOffset, width * height)
      : new Uint32Array(data.slice().buffer);
  let x0 = width;
  let x1 = -1;
  let y0 = height;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let a = 0;
    while (a < width && px[row + a] === 0) a++;
    if (a === width) continue;
    let b = width - 1;
    while (px[row + b] === 0) b--;
    if (a < x0) x0 = a;
    if (b > x1) x1 = b;
    if (y < y0) y0 = y;
    y1 = y;
  }
  if (x1 < 0) return null;
  const x = Math.max(0, x0 - REGION_MARGIN);
  const y = Math.max(0, y0 - REGION_MARGIN);
  return {
    x,
    y,
    w: Math.min(width, x1 + 1 + REGION_MARGIN) - x,
    h: Math.min(height, y1 + 1 + REGION_MARGIN) - y,
  };
}

// One blur sample of a region: its pixel (x, y) starts at px[at + y * stride + x * 4].
export type BlurSample = { px: Uint8Array; at: number; stride: number; weight: number };

const words = (px: Uint8Array) =>
  px.byteOffset % 4 === 0
    ? new Uint32Array(px.buffer, px.byteOffset, px.byteLength >>> 2)
    : new Uint32Array(px.slice().buffer);

// Premultiplied integer average over r, written into out (a 4-byte aligned frame `width` pixels
// wide), so transparent samples add no dark fringe. n is the sum of the weights. Pixels equal in
// every sample, most of them, are copied without the arithmetic, which would return them exactly.
export function blurAverage(
  out: Uint8Array,
  width: number,
  r: Rect,
  samples: readonly BlurSample[],
  n: number,
): void {
  const to = new Uint32Array(out.buffer, out.byteOffset, out.byteLength >>> 2);
  const count = samples.length;
  const px = samples.map((s) => words(s.px));
  const rows = new Int32Array(count);
  const first = px[0]!;
  for (let y = 0; y < r.h; y++) {
    for (let k = 0; k < count; k++) rows[k] = (samples[k]!.at + y * samples[k]!.stride) >>> 2;
    const row = (r.y + y) * width + r.x;
    for (let x = 0; x < r.w; x++) {
      const word = first[rows[0]! + x]!;
      let k = 1;
      while (k < count && px[k]![rows[k]! + x] === word) k++;
      if (k === count) {
        to[row + x] = word >>> 24 === 0 ? 0 : word;
        continue;
      }
      let a = 0;
      let red = 0;
      let green = 0;
      let blue = 0;
      for (k = 0; k < count; k++) {
        const w = px[k]![rows[k]! + x]!;
        const wa = (w >>> 24) * samples[k]!.weight;
        a += wa;
        red += (w & 255) * wa;
        green += ((w >>> 8) & 255) * wa;
        blue += ((w >>> 16) & 255) * wa;
      }
      to[row + x] =
        a === 0
          ? 0
          : (Math.round(red / a) |
              (Math.round(green / a) << 8) |
              (Math.round(blue / a) << 16) |
              (Math.round(a / n) << 24)) >>>
            0;
    }
  }
}

// Pull-based: a frame is drawn only when FFmpeg takes the previous one. Frames showing the same
// items at the same keyframed values and caption word state reuse one buffer, so a still title is
// drawn once, not once per frame, and a fade or highlight redraws only while it changes. With
// motion blur, only frames whose keyed values change inside the shutter are sub-sampled; which
// items show is still the output frame's. Samples differ only where the moving items draw, so
// only that region (or the frame) is read back and averaged; elsewhere the first sample is exact. Items at the
// bottom of the stack that hold still are drawn once into a snapshot and copied in; still items
// above a moving one are redrawn, as compositing them from a raster would round differently.
export function graphicsFrames({
  items,
  startFrame = 0,
  endFrame,
  width,
  height,
  signal,
  blur,
  style,
  lottie = {},
  textures = {},
  fps,
  reference = false,
  alwaysSnapshot = false,
  blurByDefault = true,
}: {
  items: readonly OverlayItem[];
  startFrame?: number;
  endFrame: number;
  width: number;
  height: number;
  signal?: AbortSignal;
  blur: MotionBlur;
  style: ReadonlyStylePreset;
  // Lottie file path by asset id, and the sequence rate it plays against.
  lottie?: Readonly<Record<string, string>>;
  // Image path by asset id, for image textures.
  textures?: Readonly<Record<string, string>>;
  fps?: number;
  // Tests and bench only: the plain path (every shown item redrawn, full-frame reads).
  reference?: boolean;
  // Tests only: reuse the still-items snapshot even when redrawing measured cheaper.
  alwaysSnapshot?: boolean;
  // Whether captions, and graphics items without their own motionBlur, are blurred.
  blurByDefault?: boolean;
}): FrameSource {
  const { type, layout, captionLook } = style;
  const palette = style.colour.palette;
  let draws = 0;
  const stats: GraphicsStats = { draws: 0, itemDraws: 0, drawMs: 0, readMs: 0, blendMs: 0 };
  const offsets = blur.samples > 1 ? blurOffsets(blur) : [];
  // Sharp items draw and key at the output frame in every sample, so they never smear.
  const sharp = (i: OverlayItem) =>
    (i.kind === "graphics" ? (i.motionBlur ?? blurByDefault) : blurByDefault) === false;
  const timeOf = (i: OverlayItem, at: number, frame: number) => (sharp(i) ? frame : at);
  async function* frames() {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    // One player per file per render; seekFrame makes each draw independent of the last.
    const anims = new Map<string, LottieAnimation>();
    const animFor = (assetId: string) => {
      let anim = anims.get(assetId);
      if (anim) return anim;
      const path = lottie[assetId];
      if (path === undefined) throw new Error(`No Lottie file for asset ${assetId}`);
      anim = LottieAnimation.loadFromFile(path);
      anims.set(assetId, anim);
      return anim;
    };
    const lottieAt: LottieAt = (layer, relFrame) => {
      if (fps === undefined) throw new Error("Lottie layers need the sequence fps");
      const anim = animFor(layer.assetId);
      return lottieFrame(layer, relFrame, fps, anim.fps, anim.frames);
    };
    // Skottie ignores the context's alpha, transform and clip, so it draws into a scratch canvas
    // at on-screen resolution that drawImage then places like any other layer.
    const scratch = createCanvas(1, 1);
    const drawLottie: LottieDrawer = (c, layer, box, relFrame) => {
      const anim = animFor(layer.assetId);
      const ctx2 = c as SKRSContext2D;
      const m = ctx2.getTransform();
      const side = (n: number) => Math.min(LOTTIE_MAX_SIDE, Math.max(1, Math.ceil(n)));
      const w = side(box.width * Math.hypot(m.a, m.b));
      const h = side(box.height * Math.hypot(m.c, m.d));
      if (scratch.width !== w || scratch.height !== h) {
        scratch.width = w;
        scratch.height = h;
      }
      const sctx = scratch.getContext("2d");
      sctx.clearRect(0, 0, w, h);
      anim.seekFrame(lottieAt(layer, relFrame));
      anim.render(sctx, { x: 0, y: 0, width: w, height: h });
      ctx2.drawImage(scratch, box.x, box.y, box.width, box.height);
    };
    // A shadowed shape is drawn here unshadowed, then stamped once with the shadow on.
    const shape = createCanvas(1, 1);
    const shadowGroup: ShadowGroup = (c, bounds, reach, paint) => {
      const ctx2 = c as SKRSContext2D;
      const m = ctx2.getTransform();
      const xs: number[] = [];
      const ys: number[] = [];
      for (const x of [bounds.x, bounds.x + bounds.width])
        for (const y of [bounds.y, bounds.y + bounds.height]) {
          xs.push(m.a * x + m.c * y + m.e);
          ys.push(m.b * x + m.d * y + m.f);
        }
      // Only what can show or cast into the frame.
      const x0 = Math.floor(Math.max(-reach, Math.min(...xs) - 1));
      const y0 = Math.floor(Math.max(-reach, Math.min(...ys) - 1));
      const w = Math.ceil(Math.min(width + reach, Math.max(...xs) + 1)) - x0;
      const h = Math.ceil(Math.min(height + reach, Math.max(...ys) + 1)) - y0;
      if (w <= 0 || h <= 0) return;
      if (shape.width !== w || shape.height !== h) {
        shape.width = w;
        shape.height = h;
      }
      const sctx = shape.getContext("2d");
      sctx.save();
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.clearRect(0, 0, w, h);
      sctx.setTransform(m.a, m.b, m.c, m.d, m.e - x0, m.f - y0);
      paint(sctx);
      sctx.restore();
      ctx2.save();
      ctx2.setTransform(1, 0, 0, 1, 0, 0);
      ctx2.drawImage(shape, x0, y0);
      ctx2.restore();
    };
    const images = new Map<string, Image>();
    for (const [assetId, path] of Object.entries(textures))
      images.set(assetId, await loadImage(path));
    const imageFor = (assetId: string) => {
      const image = images.get(assetId);
      if (!image) throw new Error(`No texture image for asset ${assetId}`);
      return image;
    };
    // One tile and pattern per texture per render: createPattern copies the whole tile (3 ms for a
    // 1080px image), and each fill takes its own copy of the transform set for its anchor.
    // Image tiles are shared across angles, as a large one is costly to hold twice.
    type Tile = {
      canvas: Canvas;
      scaleX: number;
      scaleY: number;
      pattern?: CanvasPattern;
      opaque?: boolean;
    };
    const tiles = new Map<string, Tile>();
    const tileFor = (texture: Exclude<FillTexture, { kind: "linearGradient" }>) => {
      const key =
        texture.kind === "image"
          ? `image:${texture.scalePermille}:${texture.assetId}`
          : JSON.stringify(texture);
      let tile: Tile | undefined = tiles.get(key);
      if (tile) return tile;
      if (texture.kind === "image") {
        const image = imageFor(texture.assetId);
        // The schema makes a fill without a fit carry its scale.
        const size = imageTileSize(texture.scalePermille!, image.width, image.height, height);
        const canvas = createCanvas(size.width, size.height);
        canvas.getContext("2d").drawImage(image, 0, 0, size.width, size.height);
        tile = { canvas, scaleX: size.scaleX, scaleY: size.scaleY };
      } else {
        const t = textureTile(texture, height, palette);
        const canvas = createCanvas(t.width, t.height);
        const tctx = canvas.getContext("2d");
        const data = tctx.createImageData(t.width, t.height);
        data.data.set(t.data);
        tctx.putImageData(data, 0, 0);
        tile = { canvas, scaleX: t.scaleX, scaleY: t.scaleY };
      }
      tiles.set(key, tile);
      return tile;
    };
    // A cover image at one halving level, each drawn from the last. Shared by every size and angle.
    const coverTile = (assetId: string, level: number): Tile => {
      const key = `cover:${assetId}:${level}`;
      const known = tiles.get(key);
      if (known) return known;
      const image = imageFor(assetId);
      const { width: w, height: h } = coverTileSize(image.width, image.height, level);
      const canvas = createCanvas(w, h);
      const source = level === 0 ? image : coverTile(assetId, level - 1).canvas;
      canvas.getContext("2d").drawImage(source, 0, 0, w, h);
      const tile: Tile = { canvas, scaleX: 1, scaleY: 1 };
      tiles.set(key, tile);
      return tile;
    };
    const patternOf = (c: SKRSContext2D, tile: Tile) => {
      const pattern = (tile.pattern ??= c.createPattern(tile.canvas, "repeat")!);
      if (!pattern) throw new Error("Texture pattern failed");
      return pattern;
    };
    const paintCover = (c: SKRSContext2D, texture: ImageTexture, bounds: Bounds) => {
      const image = imageFor(texture.assetId);
      const m = c.getTransform();
      const onScreen = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      const angle = texture.angleDeg ?? 0;
      const p = coverPlacement(bounds, image.width, image.height, angle, onScreen);
      const tile = coverTile(texture.assetId, p.level);
      const pattern = patternOf(c, tile);
      pattern.setTransform(
        new DOMMatrix()
          .translate(p.centreX, p.centreY)
          .rotate(angle)
          .translate(-p.width / 2, -p.height / 2)
          .scale(p.width / tile.canvas.width, p.height / tile.canvas.height),
      );
      return pattern;
    };
    const paintTexture: TexturePaint = (c, texture, bounds) => {
      if (texture.kind === "linearGradient") return linearGradient(c, texture, bounds, palette);
      if (texture.kind === "image" && texture.fit)
        return paintCover(c as SKRSContext2D, texture, bounds);
      const tile = tileFor(texture);
      const { scaleX, scaleY } = tile;
      const pattern = patternOf(c as SKRSContext2D, tile);
      const matrix = new DOMMatrix().translate(bounds.x, bounds.y).rotate(texture.angleDeg ?? 0);
      pattern.setTransform(scaleX === 1 && scaleY === 1 ? matrix : matrix.scale(scaleX, scaleY));
      return pattern;
    };
    paintTexture.opaque = (texture) => {
      if (texture.kind === "linearGradient") return opaqueGradient(texture, palette);
      const tile =
        texture.kind === "image" && texture.fit ? coverTile(texture.assetId, 0) : tileFor(texture);
      return (tile.opaque ??= tile.canvas
        .getContext("2d")
        .getImageData(0, 0, tile.canvas.width, tile.canvas.height)
        .data.every((v, i) => i % 4 !== 3 || v === 255));
    };
    const empty = new Uint8Array(width * height * 4);
    const cache = new Map<string, Uint8Array>();
    const timed = <T>(field: "drawMs" | "readMs" | "blendMs", run: () => T): T => {
      const t0 = performance.now();
      const out = run();
      stats[field] += performance.now() - t0;
      return out;
    };
    // Coverage only needs a superset of the drawn pixels: an opaque flat fill covers every pixel a
    // texture could, and skips Skia's slow shadowed-pattern path.
    // Mid grey, as Skia tunes text edges to a solid colour's brightness and grey matches a pattern.
    const flatPaint: TexturePaint = () => "#808080";
    const drawAt = (
      c: SKRSContext2D,
      shown: readonly OverlayItem[],
      at: number,
      paint: TexturePaint = paintTexture,
    ) => {
      drawGraphicsItems(
        c,
        shown,
        width,
        height,
        DEFAULT_FONT,
        at,
        type,
        layout,
        captionLook,
        palette,
        drawLottie,
        paint,
        shadowGroup,
      );
      stats.itemDraws += shown.length;
    };
    // Runs of items sharing a draw time go in one call; each item saves and restores, so
    // splitting is pixel-identical.
    const drawItems = (
      c: SKRSContext2D,
      shown: readonly OverlayItem[],
      at: number,
      frame: number,
      paint?: TexturePaint,
    ) => {
      if (at === frame || !shown.some(sharp)) return drawAt(c, shown, at, paint);
      for (let a = 0; a < shown.length;) {
        const time = timeOf(shown[a]!, at, frame);
        let b = a + 1;
        while (b < shown.length && timeOf(shown[b]!, at, frame) === time) b++;
        drawAt(c, shown.slice(a, b), time, paint);
        a = b;
      }
    };
    // Skia draws lazily; a one-pixel read makes drawMs include the raster work, not readMs.
    const flush = (c: SKRSContext2D) => void c.getImageData(0, 0, 1, 1);
    // getImageData gives straight alpha; canvas.data() is premultiplied, which FFmpeg's rgba
    // input would darken twice.
    const read = (r: Rect) =>
      timed("readMs", () => {
        const data = ctx.getImageData(r.x, r.y, r.w, r.h).data;
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      });
    const full: Rect = { x: 0, y: 0, w: width, h: height };

    // Reference path: every shown item drawn onto the cleared canvas.
    const drawPlain = (shown: readonly OverlayItem[], at: number, frame: number) => {
      timed("drawMs", () => {
        ctx.clearRect(0, 0, width, height);
        drawItems(ctx, shown, at, frame);
        flush(ctx);
      });
      draws++;
      return read(full);
    };

    // The bottom `still` items drawn once, reused while their keys hold. Copying costs a blend of
    // the drawn box, which can be dearer than redrawing cheap items, so it is reused only when the
    // copy measured faster than drawing them (output is the same either way).
    let base: Canvas | null = null;
    let baseKey: string | null = null;
    // Only the snapshot's drawn box is copied: outside it the snapshot is transparent.
    let baseBox: Rect | null = null;
    let useBase = false;
    const copyBase = () => {
      const b = baseBox;
      if (b) ctx.drawImage(base!, b.x, b.y, b.w, b.h, b.x, b.y, b.w, b.h);
    };
    // Draws shown onto the cleared canvas, the bottom `still` items copied from the snapshot.
    // Blur samples draw in full: clipping them to the region changed pixels inside it in Skia.
    const paint = (
      shown: readonly OverlayItem[],
      at: number,
      frame: number,
      keys: readonly string[],
      still: number,
    ) =>
      timed("drawMs", () => {
        draws++;
        ctx.clearRect(0, 0, width, height);
        if (still > 0) {
          const key = keys.slice(0, still).join(",");
          if (key !== baseKey) {
            base ??= createCanvas(width, height);
            const bctx = base.getContext("2d");
            // Flushed, so each timing includes the raster work.
            const t0 = performance.now();
            bctx.clearRect(0, 0, width, height);
            drawItems(bctx, shown.slice(0, still), at, frame);
            bctx.getImageData(0, 0, 1, 1);
            const drawMs = performance.now() - t0;
            baseKey = key;
            baseBox = drawnBox(base.data(), width, height);
            const t1 = performance.now();
            copyBase();
            ctx.getImageData(0, 0, 1, 1);
            useBase = alwaysSnapshot || performance.now() - t1 < drawMs;
          } else if (useBase) copyBase();
          else drawItems(ctx, shown.slice(0, still), at, frame);
        }
        drawItems(ctx, shown.slice(still), at, frame);
        flush(ctx);
      });

    let cover: Canvas | null = null;
    // Pixels any moving item draws at any sample, as a box; null when none draws anything.
    const coverage = (movers: readonly OverlayItem[], ats: readonly number[], frame: number) => {
      cover ??= createCanvas(width, height);
      const cctx = cover.getContext("2d");
      timed("drawMs", () => {
        cctx.clearRect(0, 0, width, height);
        const solid = movers.map(opaque);
        for (const at of ats) drawItems(cctx, solid, at, frame, flatPaint);
        flush(cctx);
      });
      const data = timed("readMs", () => cover!.data());
      return timed("blendMs", () => drawnBox(data, width, height));
    };

    const remember = (key: string, pixels: Uint8Array) => {
      if ((cache.size + 1) * pixels.length > CACHE_BYTES) cache.delete(cache.keys().next().value!);
      cache.set(key, pixels);
    };
    // Sample groups: runs of equal keys draw once, weighted by the run length.
    const groups = (subKeys: readonly string[]) => {
      const out: { s: number; weight: number }[] = [];
      for (let s = 0; s < subKeys.length;) {
        let weight = 1;
        while (subKeys[s + weight] === subKeys[s]) weight++;
        out.push({ s, weight });
        s += weight;
      }
      return out;
    };
    const averagePlain = (shown: readonly OverlayItem[], frame: number, subKeys: string[]) => {
      const out = new Uint8Array(width * height * 4);
      const samples = groups(subKeys).map(({ s, weight }) => ({
        px: drawPlain(shown, frame + offsets[s]!, frame),
        at: 0,
        stride: width * 4,
        weight,
      }));
      timed("blendMs", () => blurAverage(out, width, full, samples, subKeys.length));
      return out;
    };

    // Last key per item id, so an item counts as still only once it held for a frame.
    const lastKey = new Map<string, string>();
    const keysAt = (shown: readonly OverlayItem[], at: number, frame: number) =>
      shown.map((i) => itemKey(i, timeOf(i, at, frame), captionLook, lottieAt));

    // Keys at the output frame, or per blur sample when keyed values change inside the shutter.
    const frameKeys = (shown: readonly OverlayItem[], frame: number): FrameKeys => {
      const plain = { itemKeys: keysAt(shown, frame, frame), at: frame, sampleKeys: null };
      if (offsets.length === 0 || !shown.some((i) => moving(i) && !sharp(i))) return plain;
      const perSample = offsets.map((o) => keysAt(shown, frame + o, frame));
      const joined = perSample.map((k) => k.join(","));
      if (joined.some((k) => k !== joined[0])) return { ...plain, sampleKeys: perSample };
      // Still across the shutter: one plain draw, sharing the cache with unblurred frames.
      return { itemKeys: perSample[0]!, at: frame + offsets[0]!, sampleKeys: null };
    };

    // How many bottom items hold still: same key at every sample and as last frame.
    const stillCount = (shown: readonly OverlayItem[], { itemKeys, sampleKeys }: FrameKeys) => {
      const steady = (i: OverlayItem, n: number) =>
        (sampleKeys?.every((k) => k[n] === itemKeys[n]) ?? true) &&
        (!moving(i) || lastKey.get(i.id) === itemKeys[n]);
      const still = shown.findIndex((i, n) => !steady(i, n));
      return still < 0 ? shown.length : still;
    };

    // First sample drawn in full; the others read back only over the movers' region.
    const drawBlurred = (
      shown: readonly OverlayItem[],
      frame: number,
      itemKeys: readonly string[],
      sampleKeys: string[][],
      still: number,
    ) => {
      const subKeys = sampleKeys.map((k) => k.join(","));
      const runs = groups(subKeys);
      const movers = shown.filter((_, n) => sampleKeys.some((k) => k[n] !== itemKeys[n]));
      // Any box holding the movers gives the same pixels, so the full frame is as exact.
      const r = movers.some(costlyToCover)
        ? full
        : coverage(
            movers,
            runs.map(({ s }) => frame + offsets[s]!),
            frame,
          );
      paint(shown, frame + offsets[0]!, frame, sampleKeys[0]!, still);
      const pixels = read(full);
      if (!r) return pixels;
      const samples = [
        { px: pixels, at: (r.y * width + r.x) * 4, stride: width * 4, weight: runs[0]!.weight },
      ];
      for (const { s, weight } of runs.slice(1)) {
        paint(shown, frame + offsets[s]!, frame, sampleKeys[s]!, still);
        samples.push({ px: read(r), at: 0, stride: r.w * 4, weight });
      }
      timed("blendMs", () => blurAverage(pixels, width, r, samples, subKeys.length));
      return pixels;
    };

    const drawFast = (shown: readonly OverlayItem[], frame: number, keys: FrameKeys) => {
      const still = stillCount(shown, keys);
      if (keys.sampleKeys) return drawBlurred(shown, frame, keys.itemKeys, keys.sampleKeys, still);
      paint(shown, keys.at, frame, keys.itemKeys, still);
      return read(full);
    };

    const drawReference = (shown: readonly OverlayItem[], frame: number, keys: FrameKeys) =>
      keys.sampleKeys
        ? averagePlain(
            shown,
            frame,
            keys.sampleKeys.map((k) => k.join(",")),
          )
        : drawPlain(shown, keys.at, frame);

    const cacheKeyOf = ({ itemKeys, sampleKeys }: FrameKeys) =>
      sampleKeys ? sampleKeys.map((k) => k.join(",")).join("|") : itemKeys.join(",");

    const pixelsAt = (shown: readonly OverlayItem[], frame: number) => {
      const keys = frameKeys(shown, frame);
      const cacheKey = cacheKeyOf(keys);
      let pixels = cache.get(cacheKey);
      if (!pixels) {
        pixels = (reference ? drawReference : drawFast)(shown, frame, keys);
        remember(cacheKey, pixels);
      }
      shown.forEach((i, n) => lastKey.set(i.id, keys.itemKeys[n]!));
      return pixels;
    };

    for (let frame = startFrame; frame < endFrame; frame++) {
      if (signal?.aborted) return;
      const shown = items
        .filter((i) => i.range.in.value <= frame && frame < i.range.out.value)
        .map((i) => withCountAt(i, frame));
      yield shown.length === 0 ? empty : pixelsAt(shown, frame);
    }
  }
  return {
    frames: frames(),
    draws: () => draws,
    stats: () => ({ ...stats, draws }),
  };
}

// One source per graphics band, drawn in lockstep and stacked into one frame per output frame
// (band k at rows k*height..), the layout render-plan.ts crops back apart.
export function stackedFrames(sources: readonly FrameSource[]): FrameSource {
  const sum = <K extends keyof GraphicsStats>(k: K) =>
    sources.reduce((n, s) => n + s.stats()[k], 0);
  const stats = (): GraphicsStats => ({
    draws: sum("draws"),
    itemDraws: sum("itemDraws"),
    drawMs: sum("drawMs"),
    readMs: sum("readMs"),
    blendMs: sum("blendMs"),
  });
  if (sources.length === 1) return sources[0]!;
  async function* frames() {
    for (;;) {
      const next = await Promise.all(sources.map((s) => s.frames.next()));
      if (next.some((r) => r.done)) return;
      const size = next.reduce((n, r) => n + (r.value as Uint8Array).length, 0);
      const out = new Uint8Array(size);
      let at = 0;
      for (const r of next) {
        out.set(r.value as Uint8Array, at);
        at += (r.value as Uint8Array).length;
      }
      yield out;
    }
  }
  return { frames: frames(), draws: () => sum("draws"), stats };
}
