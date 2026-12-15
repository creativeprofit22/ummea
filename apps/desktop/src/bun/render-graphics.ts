// Graphics frames drawn by CPU Skia at output size and piped to FFmpeg through stdin.
import { createCanvas } from "@napi-rs/canvas";
import {
  captionLookFor,
  captionStateKey,
  DEFAULT_STYLE_PRESET,
  drawGraphicsFrame,
  NO_MOTION_BLUR,
  transformAt,
  type CaptionLook,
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

const timedCaption = (i: OverlayItem) => i.kind === "caption" && !!i.words?.length;

// Equal keys draw equal pixels: keyed transforms and caption word state (highlight, eases).
const keyOf = (shown: readonly OverlayItem[], frame: number, look: Readonly<CaptionLook>) =>
  shown
    .map((i) => {
      let key = i.keyframes?.length
        ? `${i.id}@${Object.values(transformAt(i, frame)).join(":")}`
        : i.id;
      if (i.kind === "caption" && i.words?.length)
        key += `#${captionStateKey(i.words, frame - i.range.in.value, captionLookFor(i, look))}`;
      return key;
    })
    .join(",");

// Pull-based: a frame is drawn only when FFmpeg takes the previous one. Frames showing the same
// items at the same keyframed values and caption word state reuse one buffer, so a still title is
// drawn once, not once per frame, and a fade or highlight redraws only while it changes. With motion blur, only frames whose keyed
// values change inside the shutter are sub-sampled; which items show is still the output frame's.
export function graphicsFrames(
  items: readonly OverlayItem[],
  endFrame: number,
  width: number,
  height: number,
  signal?: AbortSignal,
  blur: MotionBlur = NO_MOTION_BLUR,
  type: ReadonlyStylePreset["type"] = DEFAULT_STYLE_PRESET.type,
  layout: ReadonlyStylePreset["layout"] = DEFAULT_STYLE_PRESET.layout,
  captionLook: Readonly<CaptionLook> = DEFAULT_STYLE_PRESET.captionLook,
  palette: ReadonlyStylePreset["colour"]["palette"] = DEFAULT_STYLE_PRESET.colour.palette,
): FrameSource {
  let draws = 0;
  const offsets = blur.samples > 1 ? blurOffsets(blur) : [];
  async function* frames() {
    const ctx = createCanvas(width, height).getContext("2d");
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
      let key = keyOf(shown, frame, captionLook);
      let at = frame;
      let subKeys: string[] | null = null;
      if (offsets.length > 0 && shown.some((i) => i.keyframes?.length || timedCaption(i))) {
        const keys = offsets.map((o) => keyOf(shown, frame + o, captionLook));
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
