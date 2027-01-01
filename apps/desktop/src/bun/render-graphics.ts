// Graphics frames drawn by CPU Skia at output size and piped to FFmpeg through stdin. With a graphics
// card, frames with tilted, softened or motion-blurred items are put together there (render-graphics-card.ts).
import { type Canvas, createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import {
  blurNeed,
  copiesOf,
  drawGraphicsItems,
  type DrawOptions,
  type FormDrawer,
  glowMoments,
  glowRoom,
  glowSteps,
  glowTimes,
  hasGlow,
  inDepthOrder,
  formStage,
  isForm,
  isStreaked,
  leaderKey,
  type MotionBlur,
  type OverlayItem,
  type PanelDrawer,
  type ReadonlyStylePreset,
  type TexturePaint,
  transformAt,
} from "@ummea/core";
import type { Card } from "./gpu";
import { DEFAULT_FONT } from "./render-fonts";
import {
  blurSummer,
  drawnBox,
  formBlur,
  type FrameMoments,
  frameMoments,
  heldTime,
  type Rect,
  sampleGroups,
  shutterAt,
} from "./render-graphics-blur";
import { cardDraw, cardPainter, cardReader, cardStacker, needsCard } from "./render-graphics-card";
import { cardLight } from "./render-graphics-card-light";
import { costlyToCover, itemKey, moving, opaque, withHeldAt } from "./render-graphics-items";
import {
  fadePainter,
  formDotFinder,
  formMixer,
  formPictures,
  lottiePlayer,
  shadowStamp,
  texturePainter,
} from "./render-graphics-paint";
import { focusPainter } from "./render-graphics-focus";
import { grainPainter } from "./render-graphics-grains";
import { blackFrame, type KeyOf, lightPainter, type SourceTimes } from "./render-graphics-light";
import { panelPainter, panelPictures } from "./render-graphics-panel";

export { blurSummer, type BlurSample } from "./render-graphics-blur";

const CACHE_BYTES = 256 * 1024 * 1024;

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
// A frame's item keys at the drawn time `at`; sampleKeys holds per-sample keys when the items
// move inside the shutter.
type FrameKeys = {
  itemKeys: string[];
  at: number;
  sampleKeys: string[][] | null;
  times: readonly number[];
};

type OwnDrawers = Pick<DrawOptions, "paint" | "panel" | "fade" | "focus" | "grains"> & {
  swarm?: FormDrawer["swarm"];
};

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
  everyMoment = false,
  blurByDefault = true,
  streak = { blur, blurByDefault },
  card = null,
  light = false,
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
  // Tests only: draw a glowing layer for its light at every blur sample, however little it moves.
  everyMoment?: boolean;
  // Whether captions, and graphics items without their own motionBlur, are blurred.
  blurByDefault?: boolean;
  // The blur whose shutter soft particles streak over; a draft's is its export's, though all else is sharp.
  streak?: { blur: MotionBlur; blurByDefault: boolean };
  // Null draws everything on the CPU.
  card?: Card | null;
  // Each frame is followed by one as large of the light its glowing layers give off, on black.
  light?: boolean;
}): FrameSource {
  const { type, layout, captionLook } = style;
  const palette = style.colour.palette;
  let draws = 0;
  const stats: GraphicsStats = { draws: 0, itemDraws: 0, drawMs: 0, readMs: 0, blendMs: 0 };
  const blurs = blur.samples > 1;
  // Sharp items draw and key at the output frame in every sample, so they never smear.
  const sharp = (i: OverlayItem) =>
    (i.kind === "graphics" ? (i.motionBlur ?? blurByDefault) : blurByDefault) === false;
  // Copies start at their own times but all show for as long as their item does.
  const drawn = items.map((i) => ({ range: i.range, copies: copiesOf(i) }));
  const showsAt = ({ range }: Pick<OverlayItem, "range">, frame: number) =>
    range.in.value <= frame && frame < range.out.value;
  // Whether a form's dots fly or thin out in these times, but not as they only swap with a real end.
  const flies = (i: OverlayItem, times: readonly number[], soft: boolean) => {
    if (i.kind !== "graphics") return false;
    const forms = i.layers.filter(isForm).filter((l) => isStreaked(l) === soft);
    if (!forms.length) return false;
    const flown = (at: number) => {
      const { formPermille = 1000 } = transformAt(i, at);
      const stages = forms.map((l) => formStage(l, formPermille));
      return stages.map(({ flown, thinned }) => flown + thinned).join();
    };
    return flown(times[0]!) !== flown(times.at(-1)!);
  };
  const shutterOf = (i: OverlayItem, frame: number) => {
    const streaks = (i.kind === "graphics" ? i.motionBlur : undefined) ?? streak.blurByDefault;
    return streaks ? shutterAt(streak.blur, frame) : ([frame, frame] as const);
  };
  // The one time an item is drawn at when nothing but its soft particles changes in the shutter, which show
  // all of it already. A mask or a real layer that moves still blurs.
  const heldAt = (i: OverlayItem, frame: number): number | undefined => {
    if (i.kind !== "graphics" || i.mask) return undefined;
    const layers = i.layers.slice(...((i as { part?: [number, number] }).part ?? []));
    if (!layers.length || !layers.every(isStreaked)) return undefined;
    const [open, close] = shutterOf(i, frame);
    if (layers.some(isForm)) {
      const poseAt = (at: number) => {
        const { formPermille: _flown, ...pose } = transformAt(i, at);
        return Object.values(pose).join() + leaderKey(i, at, frame);
      };
      if (!flies(i, [open, close], true) || poseAt(open) !== poseAt(close)) return undefined;
    }
    return (open + close) / 2;
  };
  const momentsOfFrame = (frame: number): FrameMoments => {
    const usual = frameMoments(blur, frame, new Map()).times;
    const counts = new Map<string, number>();
    for (const one of drawn) {
      if (!showsAt(one, frame) || sharp(one.copies[0]!)) continue;
      const needs = one.copies.map((i) =>
        Math.max(
          flies(i, usual, false) ? formBlur(blur).samples : blur.samples,
          blur.most && moving(i) && heldAt(i, frame) === undefined
            ? blurNeed(i, usual, blur.most, { width, height }, style)
            : 0,
        ),
      );
      // Copies that glow can share one light, so they share their moments.
      const shared = hasGlow(one.copies[0]!) ? Math.max(...needs) : 0;
      one.copies.forEach((i, n) => counts.set(i.id, Math.max(needs[n]!, shared)));
    }
    return frameMoments(blur, frame, counts);
  };
  const kept = new Map<number, FrameMoments>();
  const momentsAt = (frame: number): FrameMoments => {
    let moments = kept.get(frame);
    if (!moments) kept.set(frame, (moments = momentsOfFrame(frame)));
    return moments;
  };
  const timeOf = (i: OverlayItem, at: number, frame: number) => {
    const held = heldAt(i, frame);
    if (held !== undefined) return held;
    if (sharp(i)) return frame;
    if (at === frame || !blurs) return at;
    const { times, ownOf } = momentsAt(frame);
    return heldTime(times, ownOf(i.id), at);
  };
  async function* frames() {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    const grains = grainPainter();
    const { lottieAt, drawLottie } = lottiePlayer(lottie, fps);
    const shadowGroup = shadowStamp();
    const fade = fadePainter();
    const form = {
      dots: await formDotFinder(items, textures, width, height, style),
      mix: formMixer(),
      picture: formPictures(),
    };
    let drawing = startFrame;
    let onScreen: readonly OverlayItem[] = [];
    function* timesAhead(item: OverlayItem) {
      for (let frame = drawing; frame < Math.min(endFrame, item.range.out.value); frame++) {
        if (!blurs || sharp(item)) yield frame;
        else yield* momentsAt(frame).ownOf(item.id);
      }
    }
    function* lightTimesAhead(item: OverlayItem) {
      if (!blurs || sharp(item)) return yield* timesAhead(item);
      for (let frame = drawing; frame < Math.min(endFrame, item.range.out.value); frame++)
        yield* glowTimes(momentsAt(frame).ownOf(item.id)).flat();
    }
    const paintTexture = await texturePainter(textures, height, palette);
    const shownNow = () => onScreen;
    const pictures = panelPictures(width, height, lottieAt, paintTexture);
    const panels = panelPainter(width, height, pictures, shownNow, timesAhead);
    const focusBlur = focusPainter(width, height);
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
    flatPaint.edge = () => "#808080";
    type Painters = { paint: TexturePaint; panel: PanelDrawer; focus: typeof focusBlur };
    const drawAt = (
      c: SKRSContext2D,
      shown: readonly OverlayItem[],
      at: number,
      frame: number,
      { swarm, ...own }: OwnDrawers = {},
      size: { width: number; height: number } = { width, height },
      { paint, panel, focus }: Painters = {
        paint: paintTexture,
        panel: panels.draw,
        focus: focusBlur,
      },
    ) => {
      drawGraphicsItems(c, shown, size.width, size.height, {
        font: DEFAULT_FONT,
        frame: at,
        focusFrame: frame,
        type,
        layout,
        captionLook,
        palette,
        lottie: drawLottie,
        paint,
        group: shadowGroup,
        panel,
        focus: focus((i) => itemKey(i, at, frame, captionLook, lottieAt, shutterOf(i, frame))),
        fade,
        grains,
        shutter: (i) => shutterOf(i, frame),
        form: swarm ? { ...form, swarm } : form,
        ...own,
      });
      stats.itemDraws += shown.length;
    };
    // Runs of items sharing a draw time go in one call; each item saves and restores, so
    // splitting is pixel-identical.
    const drawItems = (
      c: SKRSContext2D,
      shown: readonly OverlayItem[],
      at: number,
      frame: number,
      own?: OwnDrawers,
      ...sized: [size?: { width: number; height: number }, painters?: Painters]
    ) => {
      if (at === frame && !shown.some((i) => heldAt(i, frame) !== undefined))
        return drawAt(c, shown, at, frame, own, ...sized);
      for (let a = 0; a < shown.length;) {
        const time = timeOf(shown[a]!, at, frame);
        let b = a + 1;
        while (b < shown.length && timeOf(shown[b]!, at, frame) === time) b++;
        drawAt(c, shown.slice(a, b), time, frame, own, ...sized);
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
    // Pixels any of the items draws at its times, as a box; null when none draws anything.
    const coverage = (
      moments: readonly { items: readonly OverlayItem[]; at: number }[],
      frame: number,
    ) => {
      cover ??= createCanvas(width, height);
      const cctx = cover.getContext("2d");
      timed("drawMs", () => {
        cctx.clearRect(0, 0, width, height);
        const outline = { paint: flatPaint, panel: panels.cover };
        for (const { items, at } of moments) drawItems(cctx, items.map(opaque), at, frame, outline);
        flush(cctx);
      });
      const data = timed("readMs", () => cover!.data());
      return timed("blendMs", () => drawnBox(data, width, height));
    };

    const remember = (key: string, pixels: Uint8Array) => {
      if ((cache.size + 1) * pixels.length > CACHE_BYTES) cache.delete(cache.keys().next().value!);
      cache.set(key, pixels);
    };
    const blurSum = blurSummer();
    const averagePlain = (
      shown: readonly OverlayItem[],
      frame: number,
      subKeys: string[],
      times: readonly number[],
    ) => {
      const out = new Uint8Array(width * height * 4);
      const sum = blurSum(full);
      for (const { s, weight } of sampleGroups(subKeys)) {
        const px = drawPlain(shown, times[s]!, frame);
        timed("blendMs", () => sum.add({ px, at: 0, stride: width * 4, weight }));
      }
      timed("blendMs", () => sum.finish(out, width));
      return out;
    };

    // Last key per item id, so an item counts as still only once it held for a frame.
    const lastKey = new Map<string, string>();
    const keyOf: KeyOf = (i, at, frame) =>
      itemKey(i, timeOf(i, at, frame), frame, captionLook, lottieAt, shutterOf(i, frame));
    const keysAt = (shown: readonly OverlayItem[], at: number, frame: number) =>
      shown.map((i) => keyOf(i, at, frame));

    // Keys at the output frame, or per blur sample when keyed values change inside the shutter.
    const frameKeys = (shown: readonly OverlayItem[], frame: number): FrameKeys => {
      const times = blurs ? momentsAt(frame).times : [];
      const plain = { itemKeys: keysAt(shown, frame, frame), at: frame, sampleKeys: null, times };
      if (!blurs || !shown.some((i) => moving(i) && !sharp(i))) return plain;
      const perSample = times.map((at) => keysAt(shown, at, frame));
      const joined = perSample.map((k) => k.join(","));
      if (joined.some((k) => k !== joined[0])) return { ...plain, sampleKeys: perSample };
      // Still across the shutter: one plain draw, sharing the cache with unblurred frames.
      return { ...plain, itemKeys: perSample[0]!, at: times[0]! };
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
      times: readonly number[],
      still: number,
    ) => {
      const subKeys = sampleKeys.map((k) => k.join(","));
      const runs = sampleGroups(subKeys);
      const movers = shown.filter((_, n) => sampleKeys.some((k) => k[n] !== itemKeys[n]));
      // Any box holding the movers gives the same pixels, so the full frame is as exact.
      const r = movers.some(costlyToCover)
        ? full
        : coverage(
            runs.map(({ s }) => ({ items: movers, at: times[s]! })),
            frame,
          );
      paint(shown, times[0]!, frame, sampleKeys[0]!, still);
      const pixels = read(full);
      if (!r) return pixels;
      const sum = blurSum(r);
      const at = (r.y * width + r.x) * 4;
      timed("blendMs", () =>
        sum.add({ px: pixels, at, stride: width * 4, weight: runs[0]!.weight }),
      );
      for (const { s, weight } of runs.slice(1)) {
        paint(shown, times[s]!, frame, sampleKeys[s]!, still);
        const px = read(r);
        timed("blendMs", () => sum.add({ px, at: 0, stride: r.w * 4, weight }));
      }
      timed("blendMs", () => sum.finish(pixels, width));
      return pixels;
    };

    const drawFast = (shown: readonly OverlayItem[], frame: number, keys: FrameKeys) => {
      const still = stillCount(shown, keys);
      if (keys.sampleKeys)
        return drawBlurred(shown, frame, keys.itemKeys, keys.sampleKeys, keys.times, still);
      paint(shown, keys.at, frame, keys.itemKeys, still);
      return read(full);
    };

    const drawReference = (shown: readonly OverlayItem[], frame: number, keys: FrameKeys) =>
      keys.sampleKeys
        ? averagePlain(
            shown,
            frame,
            keys.sampleKeys.map((k) => k.join(",")),
            keys.times,
          )
        : drawPlain(shown, keys.at, frame);

    const onCard = card && cardDraw(card);
    const readCard = onCard && cardReader(card, onCard, width, height);
    const stacker =
      onCard &&
      cardStacker(
        card,
        onCard,
        { width, height },
        { w: width, h: height, margin: 0 },
        pictures,
        drawItems,
        (items, samples, frame) =>
          items.some(costlyToCover)
            ? undefined
            : coverage(
                samples.map(({ at, keys }, n) => ({
                  at,
                  items: items.filter((_, i) => n === 0 || keys[i] !== samples[n - 1]!.keys[i]),
                })),
                frame,
              ),
      );
    const paintOnCard = stacker && cardPainter(card!, width, height, stacker, readCard!, stats);
    const drawOnCard = (shown: readonly OverlayItem[], frame: number, keys: FrameKeys) => {
      const { itemKeys, at, sampleKeys, times } = keys;
      const samples = sampleKeys
        ? sampleGroups(sampleKeys.map((k) => k.join(","))).map(({ s, weight }) => ({
            at: times[s]!,
            keys: sampleKeys[s]!,
            weight,
          }))
        : [{ at, keys: itemKeys, weight: 1 }];
      draws += samples.length;
      return paintOnCard!(shown, frame, samples);
    };

    // Glowing layers are drawn at a working size with room around the frame, so with painters of their own.
    let sources: readonly OverlayItem[] = [];
    const lightRoom = async () => {
      const room = glowRoom(items, width, height);
      const { width: w, height: h, margin } = room;
      const paint = await texturePainter(textures, h, palette);
      const theirs = panelPictures(w, h, lottieAt, paint, margin);
      const panel = panelPainter(w, h, theirs, () => sources, lightTimesAhead).draw;
      const painters = { paint, panel, focus: focusPainter(w, h, margin) };
      const drawInRoom = (
        c: SKRSContext2D,
        shown: readonly OverlayItem[],
        at: number,
        frame: number,
        own: OwnDrawers = {},
      ) => drawItems(c, shown, at, frame, own, room, painters);
      const sourceTimes: SourceTimes = (step, times) => {
        const own = times.length > 1 ? momentsAt(drawing).ownOf(step.source[0]!.id) : times;
        return everyMoment ? own : glowMoments(step, own, room);
      };
      if (!stacker)
        return {
          paint: lightPainter(width, height, room, drawInRoom, drawItems, keyOf, sourceTimes),
        };
      const all = () => undefined;
      const inRoom = cardStacker(card!, onCard!, room, room, theirs, drawInRoom, all);
      const size = { width, height };
      return {
        paint: cardLight(
          card!,
          onCard!,
          size,
          room,
          inRoom,
          stacker,
          readCard!,
          keyOf,
          sourceTimes,
        ),
        tidy: inRoom.tidy,
      };
    };
    const lit = light ? await lightRoom() : null;
    const black = light ? blackFrame(width, height) : null;
    const lightAt = async (
      shown: readonly OverlayItem[],
      frame: number,
      { at, sampleKeys, times }: FrameKeys,
    ): Promise<Uint8Array> => {
      const steps = glowSteps(shown);
      if (!steps.length) return black!;
      sources = steps.flatMap((s) => s.source);
      // coverage() times its own stages, so what they grow by is left out of this one.
      const counted = () => stats.drawMs + stats.readMs + stats.blendMs;
      const before = counted();
      const started = performance.now();
      const out = await lit!.paint(steps, frame, sampleKeys ? times : [at]);
      stats.drawMs += performance.now() - started - (counted() - before);
      return out;
    };

    const cacheKeyOf = ({ itemKeys, sampleKeys }: FrameKeys) =>
      sampleKeys ? sampleKeys.map((k) => k.join(",")).join("|") : itemKeys.join(",");

    const pixelsAt = async (shown: readonly OverlayItem[], frame: number) => {
      const keys = frameKeys(shown, frame);
      const cacheKey = cacheKeyOf(keys);
      let pixels = cache.get(cacheKey);
      if (!pixels) {
        pixels =
          paintOnCard && (keys.sampleKeys || shown.some(needsCard))
            ? await drawOnCard(shown, frame, keys)
            : (reference ? drawReference : drawFast)(shown, frame, keys);
        if (light) pixels = joined([pixels, await lightAt(shown, frame, keys)]);
        stacker?.tidy();
        lit?.tidy?.();
        remember(cacheKey, pixels);
      }
      shown.forEach((i, n) => lastKey.set(i.id, keys.itemKeys[n]!));
      return pixels;
    };

    const nothing = black ? joined([empty, black]) : empty;
    for (let frame = startFrame; frame < endFrame; frame++) {
      if (signal?.aborted) return;
      drawing = frame;
      const visible = drawn
        .filter((one) => showsAt(one, frame))
        .flatMap(({ copies }) => copies.map((i) => withHeldAt(i, frame)));
      const shown = inDepthOrder(visible, frame, width, height);
      onScreen = shown;
      yield shown.length === 0 ? nothing : await pixelsAt(shown, frame);
    }
  }
  return {
    frames: frames(),
    draws: () => draws,
    stats: () => ({ ...stats, draws }),
  };
}

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// One source per graphics band, drawn in lockstep and stacked into one frame per output frame
// (each band's rows, then those of its light if it has any), the layout render-plan.ts crops back apart.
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
      yield joined(next.map((r) => r.value as Uint8Array));
    }
  }
  return { frames: frames(), draws: () => sum("draws"), stats };
}
