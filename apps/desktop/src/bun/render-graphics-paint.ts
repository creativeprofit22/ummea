// Canvas painters for what core's drawing can't do alone: Lottie, grouped shadows, fades and texture fills.
import {
  type Canvas,
  type CanvasPattern,
  createCanvas,
  DOMMatrix,
  type Image,
  LottieAnimation,
  type SKRSContext2D,
} from "@napi-rs/canvas";
import {
  coverPlacement,
  coverTileSize,
  drawGraphicsItems,
  type EdgeField,
  edgeField,
  edgePixels,
  type FadeDrawer,
  type FormDots,
  formDots,
  type FormDrawer,
  type FormPoint,
  type FormTarget,
  IDENTITY_TRANSFORM,
  imageTileSize,
  type Gradient,
  gradientFill,
  hasGradient,
  isForm,
  isGradient,
  isTarget,
  lottieFrame,
  type FillTexture,
  type LottieDrawer,
  opaqueGradient,
  type OverlayItem,
  pickPoints,
  type ReadonlyStylePreset,
  recolour,
  type ShadowGroup,
  type TexturePaint,
  textureTile,
} from "@ummea/core";
import { DEFAULT_FONT } from "./render-fonts";
import type { LottieAt } from "./render-graphics-items";
import { loadPicture } from "./svg-import";

type ImageTexture = Extract<FillTexture, { kind: "image" }>;
type Bounds = Parameters<TexturePaint>[2];
type Tile = {
  canvas: Canvas;
  scaleX: number;
  scaleY: number;
  pattern?: CanvasPattern;
  opaque?: boolean;
};

// The canvas at that size, clear and unturned.
export function cleared(canvas: Canvas, w: number, h: number): SKRSContext2D {
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

// Scratch side cap, so a huge item scale can't allocate an unbounded canvas.
const LOTTIE_MAX_SIDE = 4096;

export function lottiePlayer(lottie: Readonly<Record<string, string>>, fps: number | undefined) {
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
  return { lottieAt, drawLottie };
}

// Draws shape on soft over its own halo, so both fade as one, and says where on ctx that goes.
function softHalo(
  ctx: SKRSContext2D,
  soft: Canvas,
  { shape, x0, y0 }: { shape: Canvas; x0: number; y0: number },
  reach: number,
  halo: NonNullable<Parameters<ShadowGroup>[4]>,
) {
  const spread = Math.ceil(reach);
  const [x, y] = [Math.max(0, x0 - spread), Math.max(0, y0 - spread)];
  const w = Math.min(ctx.canvas.width, x0 + shape.width + spread) - x;
  const h = Math.min(ctx.canvas.height, y0 + shape.height + spread) - y;
  if (w <= 0 || h <= 0) return undefined;
  const sctx = cleared(soft, w, h);
  // The shadow alone, by drawing the shape left of the canvas.
  const away = 2 * (w + shape.width + spread);
  sctx.save();
  sctx.shadowColor = "#000000";
  sctx.shadowBlur = ctx.shadowBlur;
  sctx.shadowOffsetX = ctx.shadowOffsetX + away;
  sctx.shadowOffsetY = ctx.shadowOffsetY;
  sctx.drawImage(shape, x0 - x - away, y0 - y);
  sctx.restore();
  sctx.save();
  sctx.globalCompositeOperation = "source-in";
  sctx.setTransform(1, 0, 0, 1, -x, -y);
  halo(sctx, { x, y, width: w, height: h });
  sctx.restore();
  sctx.drawImage(shape, x0 - x, y0 - y);
  return { x, y };
}

export function shadowStamp(): ShadowGroup {
  // A shadowed shape is drawn here unshadowed, then stamped once with the shadow on. What it draws may
  // need a group too, so each one inside another has canvases of its own.
  const own: { shape: Canvas; soft: Canvas }[] = [];
  let depth = 0;
  const shadowGroup: ShadowGroup = (c, bounds, reach, paint, halo) => {
    const ctx2 = c as SKRSContext2D;
    const m = ctx2.getTransform();
    const { width, height } = ctx2.canvas;
    const xs: number[] = [];
    const ys: number[] = [];
    for (const x of [bounds.x, bounds.x + bounds.width])
      for (const y of [bounds.y, bounds.y + bounds.height]) {
        xs.push(m.a * x + m.c * y + m.e);
        ys.push(m.b * x + m.d * y + m.f);
      }
    // Only what can show or cast into the canvas.
    const x0 = Math.floor(Math.max(-reach, Math.min(...xs) - 1));
    const y0 = Math.floor(Math.max(-reach, Math.min(...ys) - 1));
    const w = Math.ceil(Math.min(width + reach, Math.max(...xs) + 1)) - x0;
    const h = Math.ceil(Math.min(height + reach, Math.max(...ys) + 1)) - y0;
    if (w <= 0 || h <= 0) return;
    const { shape, soft } = (own[depth] ??= {
      shape: createCanvas(1, 1),
      soft: createCanvas(1, 1),
    });
    if (shape.width !== w || shape.height !== h) {
      shape.width = w;
      shape.height = h;
    }
    const sctx = shape.getContext("2d");
    sctx.save();
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.clearRect(0, 0, w, h);
    sctx.setTransform(m.a, m.b, m.c, m.d, m.e - x0, m.f - y0);
    depth++;
    try {
      paint(sctx);
    } finally {
      depth--;
    }
    sctx.restore();
    ctx2.save();
    ctx2.setTransform(1, 0, 0, 1, 0, 0);
    if (halo) {
      const area = softHalo(ctx2, soft, { shape, x0, y0 }, reach, halo);
      ctx2.shadowColor = "#00000000";
      if (area) ctx2.drawImage(soft, area.x, area.y);
    } else ctx2.drawImage(shape, x0, y0);
    ctx2.restore();
  };
  return shadowGroup;
}

// Forms' targets are drawn this many pixels across their shorter side to find their dots, whatever the
// output's size, so a draft's dots sit where its export's do.
const FORM_SIDE = 1080;
// Swarms kept in a flowing gradient's colours: enough for every blur sample of a frame's forms.
const FLOWED_MAX = 64;

// Pictures of the forms' real layers and the dots found in them. Dots are placed once per render, with no
// flow; as a gradient flows, only their colours are read again.
export async function formDotFinder(
  items: readonly OverlayItem[],
  textures: Readonly<Record<string, string>>,
  width: number,
  height: number,
  { type, layout, captionLook, colour: { palette } }: ReadonlyStylePreset,
): Promise<FormDrawer["dots"]> {
  const scale = FORM_SIDE / Math.min(width, height);
  const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
  const formed = items.some((i) => i.kind === "graphics" && i.layers.some(isForm));
  const paint = formed ? await texturePainter(textures, h, palette) : undefined;
  const group = shadowStamp();
  let canvas: Canvas | undefined;
  const pictureOf = (target: FormTarget, flowPermille?: number) => {
    canvas ??= createCanvas(w, h);
    const ctx = cleared(canvas, w, h);
    // The solid layer alone: its shadow isn't part of it.
    const { shadow: _shadow, ...layer } = target;
    const at = { value: 0, rateNumerator: 30, rateDenominator: 1 };
    const item: OverlayItem = {
      id: "form",
      kind: "graphics",
      range: { in: at, out: { ...at, value: 1 } },
      transform: { ...IDENTITY_TRANSFORM, ...(flowPermille !== undefined && { flowPermille }) },
      layers: [layer as FormTarget],
    };
    drawGraphicsItems(ctx, [item], w, h, {
      font: DEFAULT_FONT,
      type,
      layout,
      captionLook,
      palette,
      group,
      ...(paint && { paint }),
    });
    return { data: ctx.getImageData(0, 0, w, h).data, width: w, height: h };
  };
  const placed = new Map<string, FormPoint[]>();
  const placesOn = (target: FormTarget, count: number, seed: number) => {
    const key = `${count}|${seed}|${JSON.stringify(target)}`;
    const points = placed.get(key) ?? pickPoints(pictureOf(target), count, seed);
    if (!points)
      throw new Error(
        `Particles can't form a ${target.kind} that shows nothing in the frame; check its place, colour and picture`,
      );
    placed.set(key, points);
    return points;
  };
  const known = new Map<string, FormDots>();
  const flowed = new Map<string, FormDots>();
  // Its shadow's colours are no part of its dots.
  const flows = (target: FormTarget) => hasGradient({ ...target, shadow: undefined } as FormTarget);
  return (layer, flowPermille) => {
    // No flow is not flow 0: a gradient's colours then stop at its ends instead of looping.
    const flow =
      flowPermille === undefined ||
      ![layer.from, layer.to].some((end) => isTarget(end) && flows(end))
        ? undefined
        : ((flowPermille % 1000) + 1000) % 1000;
    const kept = flow === undefined ? known : flowed;
    // Both copies of a layer share its dots.
    const key = `${flow}|${JSON.stringify({ ...layer, show: undefined })}`;
    let dots = kept.get(key);
    if (dots) kept.delete(key);
    else
      dots = formDots(
        layer,
        (target, count) => {
          const points = placesOn(target, count, layer.seed);
          if (flow === undefined || !flows(target)) return points;
          return recolour(points, pictureOf(target, flow));
        },
        width / height,
      );
    // The latest used last, so the first is the one to drop.
    kept.set(key, dots);
    if (flowed.size > FLOWED_MAX) flowed.delete(flowed.keys().next().value!);
    return dots;
  };
}

// Pictures of forms' real ends, for the dots at rest on them.
const REST_PICTURES_MAX = 4;
export function formPictures(): FormDrawer["picture"] {
  const kept = new Map<string, CanvasPattern>();
  const picture = createCanvas(1, 1);
  return (c, name, paint) => {
    const ctx = c as SKRSContext2D;
    const m = ctx.getTransform();
    const { width, height } = ctx.canvas;
    const at = [m.a, m.b, m.c, m.d, m.e, m.f];
    const key = `${width}x${height}|${at.join()}|${name}`;
    let pattern = kept.get(key);
    if (pattern) kept.delete(key);
    else {
      const pctx = cleared(picture, width, height);
      pctx.save();
      pctx.setTransform(m);
      paint(pctx);
      pctx.restore();
      pattern = ctx.createPattern(picture, "no-repeat")!;
      if (!pattern) throw new Error("Form picture failed");
      pattern.setTransform(new DOMMatrix(at).inverse());
    }
    kept.set(key, pattern);
    if (kept.size > REST_PICTURES_MAX) kept.delete(kept.keys().next().value!);
    return pattern;
  };
}

export function formMixer(): FormDrawer["mix"] {
  const mixed = createCanvas(1, 1);
  const real = createCanvas(1, 1);
  return (c, share, paintDots, paintReal) => {
    const ctx = c as SKRSContext2D;
    const { width, height } = ctx.canvas;
    const painted = (canvas: Canvas, paint: (c: SKRSContext2D) => void) => {
      const own = cleared(canvas, width, height);
      own.save();
      own.setTransform(ctx.getTransform());
      paint(own);
      own.restore();
      // Skia draws lazily: finishing the picture before copying it is much faster.
      own.getImageData(0, 0, 1, 1);
      return own;
    };
    painted(real, paintReal);
    const mctx = painted(mixed, paintDots);
    mctx.save();
    // Dots times what is left of them, plus the real layer times its share.
    mctx.globalCompositeOperation = "destination-in";
    mctx.fillStyle = `rgba(0,0,0,${1 - share})`;
    mctx.fillRect(0, 0, width, height);
    mctx.globalCompositeOperation = "lighter";
    mctx.globalAlpha = share;
    mctx.drawImage(real, 0, 0);
    mctx.restore();
    mctx.getImageData(0, 0, 1, 1);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(mixed, 0, 0);
    ctx.restore();
  };
}

export function fadePainter(): FadeDrawer {
  const picture = createCanvas(1, 1);
  return (c, opacity, paint) => {
    const ctx = c as SKRSContext2D;
    const pctx = cleared(picture, ctx.canvas.width, ctx.canvas.height);
    pctx.save();
    pctx.setTransform(ctx.getTransform());
    paint(pctx);
    pctx.restore();
    // Skia draws lazily: finishing the picture before copying it is much faster.
    pctx.getImageData(0, 0, 1, 1);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = opacity;
    ctx.drawImage(picture, 0, 0);
    ctx.restore();
  };
}

const EDGE_CACHE_BYTES = 64 * 1024 * 1024;
type Edge = { field: EdgeField; style?: string; pattern?: CanvasPattern };
const edgeBytes = ({ field: f }: Edge) =>
  f.width * f.height * 4 + f.pixels.byteLength * (f.fade ? 3 : 2);

// Pictures of outline colours, a texel to a canvas pixel. Finding how far along each pixel is costs the
// most, so it is kept while an outline holds still, and the picture while its colours do too.
function edgePainter(palette: ReadonlyStylePreset["colour"]["palette"]) {
  const edges = new Map<string, Edge>();
  let held = 0;
  const picture = createCanvas(1, 1);
  const forget = () => {
    for (const [key, edge] of edges) {
      if (held <= EDGE_CACHE_BYTES || edges.size === 1) return;
      held -= edgeBytes(edge);
      edges.delete(key);
    }
  };
  const paintEdge: NonNullable<TexturePaint["edge"]> = (c, path, { colors, ...stroke }, flow) => {
    const ctx = c as SKRSContext2D;
    const m = ctx.getTransform();
    const { width, height } = ctx.canvas;
    const at = [m.a, m.b, m.c, m.d, m.e, m.f];
    const key = `${width}x${height}|${JSON.stringify(stroke)}|${at.join()}|${path.loop}|${path.points.join()}|${path.at.join()}`;
    let edge = edges.get(key);
    if (edge) edges.delete(key);
    else {
      const field = edgeField(path, stroke, m, width, height);
      // Off the canvas, so any colour does.
      if (!field) return "#808080";
      edge = { field };
      held += edgeBytes(edge);
    }
    edges.set(key, edge);
    forget();
    const { field } = edge;
    const style = `${flow ?? 0}|${colors.join()}`;
    if (!edge.pattern || edge.style !== style) {
      const pctx = cleared(picture, field.width, field.height);
      const data = pctx.createImageData(field.width, field.height);
      data.data.set(edgePixels(field, colors, palette, flow));
      pctx.putImageData(data, 0, 0);
      edge.pattern = ctx.createPattern(picture, "no-repeat")!;
      if (!edge.pattern) throw new Error("Outline pattern failed");
      edge.style = style;
    }
    edge.pattern.setTransform(new DOMMatrix(at).inverse().translate(field.x, field.y));
    return edge.pattern;
  };
  return paintEdge;
}

export async function texturePainter(
  textures: Readonly<Record<string, string>>,
  height: number,
  palette: ReadonlyStylePreset["colour"]["palette"],
): Promise<TexturePaint> {
  const images = new Map<string, Image>();
  for (const [assetId, path] of Object.entries(textures))
    images.set(assetId, await loadPicture(path));
  const imageFor = (assetId: string) => {
    const image = images.get(assetId);
    if (!image) throw new Error(`No texture image for asset ${assetId}`);
    return image;
  };
  // One tile and pattern per texture per render: createPattern copies the whole tile (3 ms for a
  // 1080px image), and each fill takes its own copy of the transform set for its anchor.
  // Image tiles are shared across angles, as a large one is costly to hold twice.
  const tiles = new Map<string, Tile>();
  const tileFor = (texture: Exclude<FillTexture, Gradient>) => {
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
  const paintTexture: TexturePaint = (c, texture, bounds, flow) => {
    if (isGradient(texture)) return gradientFill(c, texture, bounds, palette, flow);
    if (texture.kind === "image" && texture.fit)
      return paintCover(c as SKRSContext2D, texture, bounds);
    const tile = tileFor(texture);
    const { scaleX, scaleY } = tile;
    const pattern = patternOf(c as SKRSContext2D, tile);
    const matrix = new DOMMatrix().translate(bounds.x, bounds.y).rotate(texture.angleDeg ?? 0);
    pattern.setTransform(scaleX === 1 && scaleY === 1 ? matrix : matrix.scale(scaleX, scaleY));
    return pattern;
  };
  paintTexture.edge = edgePainter(palette);
  paintTexture.opaque = (texture) => {
    if (isGradient(texture)) return opaqueGradient(texture, palette);
    const tile =
      texture.kind === "image" && texture.fit ? coverTile(texture.assetId, 0) : tileFor(texture);
    return (tile.opaque ??= tile.canvas
      .getContext("2d")
      .getImageData(0, 0, tile.canvas.width, tile.canvas.height)
      .data.every((v, i) => i % 4 !== 3 || v === 255));
  };
  return paintTexture;
}
