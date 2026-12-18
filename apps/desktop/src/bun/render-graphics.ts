// Graphics frames drawn by CPU Skia at output size and piped to FFmpeg through stdin.
import { createCanvas, LottieAnimation, type SKRSContext2D } from "@napi-rs/canvas";
import {
  captionLookFor,
  captionStateKey,
  drawGraphicsFrame,
  lottieFrame,
  transformAt,
  type CaptionLook,
  type LottieDrawer,
  type LottieLayer,
  type MotionBlur,
  type OverlayItem,
  type ReadonlyStylePreset,
} from "@ummea/core";
import { DEFAULT_FONT } from "./render-fonts";

const CACHE_BYTES = 256 * 1024 * 1024;

type FrameSource = { frames: AsyncGenerator<Uint8Array>; draws: () => number };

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

// The Lottie frame a layer shows relFrame sequence frames into its item.
type LottieAt = (layer: LottieLayer, relFrame: number) => number;

// Equal keys draw equal pixels: keyed transforms, caption word state (highlight, eases) and
// Lottie frames.
const keyOf = (
  shown: readonly OverlayItem[],
  frame: number,
  look: Readonly<CaptionLook>,
  lottieAt: LottieAt,
) =>
  shown
    .map((i) => {
      let key = i.keyframes?.length
        ? `${i.id}@${Object.values(transformAt(i, frame)).join(":")}`
        : i.id;
      if (timedCaption(i))
        key += `#${captionStateKey(i.words, frame - i.range.in.value, captionLookFor(i, look))}`;
      for (const l of lottieLayers(i)) key += `~${lottieAt(l, frame - i.range.in.value)}`;
      return key;
    })
    .join(",");

// Pull-based: a frame is drawn only when FFmpeg takes the previous one. Frames showing the same
// items at the same keyframed values and caption word state reuse one buffer, so a still title is
// drawn once, not once per frame, and a fade or highlight redraws only while it changes. With motion blur, only frames whose keyed
// values change inside the shutter are sub-sampled; which items show is still the output frame's.
export function graphicsFrames({
  items,
  endFrame,
  width,
  height,
  signal,
  blur,
  style,
  lottie = {},
  fps,
}: {
  items: readonly OverlayItem[];
  endFrame: number;
  width: number;
  height: number;
  signal?: AbortSignal;
  blur: MotionBlur;
  style: ReadonlyStylePreset;
  // Lottie file path by asset id, and the sequence rate it plays against.
  lottie?: Readonly<Record<string, string>>;
  fps?: number;
}): FrameSource {
  const { type, layout, captionLook } = style;
  const palette = style.colour.palette;
  let draws = 0;
  const offsets = blur.samples > 1 ? blurOffsets(blur) : [];
  async function* frames() {
    const ctx = createCanvas(width, height).getContext("2d");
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
    const empty = new Uint8Array(width * height * 4);
    const cache = new Map<string, Uint8Array>();
    let accA: Uint32Array | null = null;
    let accC: Uint32Array | null = null;
    // getImageData gives straight alpha; canvas.data() is premultiplied, which FFmpeg's rgba
    // input would darken twice.
    const draw = (shown: readonly OverlayItem[], at: number) => {
      drawGraphicsFrame(
        ctx,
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
      );
      draws++;
      const data = ctx.getImageData(0, 0, width, height).data;
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    };
    const remember = (key: string, pixels: Uint8Array) => {
      if ((cache.size + 1) * pixels.length > CACHE_BYTES) cache.delete(cache.keys().next().value!);
      cache.set(key, pixels);
    };
    // Premultiplied integer average, so transparent samples add no dark fringe and identical
    // samples return the exact input pixels.
    const average = (shown: readonly OverlayItem[], frame: number, subKeys: string[]) => {
      accA ??= new Uint32Array(width * height);
      accC ??= new Uint32Array(width * height * 3);
      accA.fill(0);
      accC.fill(0);
      for (let s = 0; s < subKeys.length;) {
        let weight = 1;
        while (subKeys[s + weight] === subKeys[s]) weight++;
        const px = draw(shown, frame + offsets[s]!);
        for (let p = 0, c = 0; p < px.length; p += 4, c += 3) {
          const a = px[p + 3]! * weight;
          if (a === 0) continue;
          accA[p >> 2]! += a;
          accC[c]! += px[p]! * a;
          accC[c + 1]! += px[p + 1]! * a;
          accC[c + 2]! += px[p + 2]! * a;
        }
        s += weight;
      }
      const n = subKeys.length;
      const out = new Uint8Array(width * height * 4);
      for (let p = 0, c = 0; p < out.length; p += 4, c += 3) {
        const a = accA[p >> 2]!;
        if (a === 0) continue;
        out[p] = Math.round(accC[c]! / a);
        out[p + 1] = Math.round(accC[c + 1]! / a);
        out[p + 2] = Math.round(accC[c + 2]! / a);
        out[p + 3] = Math.round(a / n);
      }
      return out;
    };
    for (let frame = 0; frame < endFrame; frame++) {
      if (signal?.aborted) return;
      const shown = items.filter((i) => i.range.in.value <= frame && frame < i.range.out.value);
      if (shown.length === 0) {
        yield empty;
        continue;
      }
      let key = keyOf(shown, frame, captionLook, lottieAt);
      let at = frame;
      let subKeys: string[] | null = null;
      const moving = (i: OverlayItem) =>
        i.keyframes?.length || timedCaption(i) || lottieLayers(i).length > 0;
      if (offsets.length > 0 && shown.some(moving)) {
        const keys = offsets.map((o) => keyOf(shown, frame + o, captionLook, lottieAt));
        if (keys.every((k) => k === keys[0])) {
          // Still across the shutter: one plain draw, sharing the cache with unblurred frames.
          key = keys[0]!;
          at = frame + offsets[0]!;
        } else subKeys = keys;
      }
      const cacheKey = subKeys ? subKeys.join("|") : key;
      let pixels = cache.get(cacheKey);
      if (!pixels) {
        pixels = subKeys ? average(shown, frame, subKeys) : draw(shown, at);
        remember(cacheKey, pixels);
      }
      yield pixels;
    }
  }
  return { frames: frames(), draws: () => draws };
}
