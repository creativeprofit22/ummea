// Keyframe sampling for graphics and caption items. Ideas (hold before the first and after the last
// key, the left key's easing drives each segment) from supa 7de30c35 motion/keyframes.ts; no import.
import { easingExpression, parseEasing, type Ease } from "./motion";
import type { Keyframe, Transform, TransformProperty } from "./timeline";

export const DEFAULT_KEYFRAME_EASING = "easeInOut";
export const IDENTITY_TRANSFORM: Transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1000,
  scaleYPermille: 1000,
  rotationMilliDegrees: 0,
  opacityPermille: 1000,
};

// Spring setup is costly, so each descriptor is parsed once.
const eases = new Map<string, Ease>();
function easeFor(descriptor: string): Ease {
  let ease = eases.get(descriptor);
  if (!ease) {
    ease = parseEasing(descriptor) ?? ((t) => t);
    eases.set(descriptor, ease);
  }
  return ease;
}

// Value of one property at an item-relative frame; undefined when the property has no keys.
export function sampleKeyframes(
  keys: readonly Keyframe[],
  property: TransformProperty,
  offset: number,
): number | undefined {
  let left: Keyframe | undefined;
  for (const key of keys) {
    if (key.property !== property) continue;
    if (key.frame > offset) {
      if (!left) return key.value;
      const k = (offset - left.frame) / (key.frame - left.frame);
      const eased = easeFor(left.easing ?? DEFAULT_KEYFRAME_EASING)(k);
      return left.value + (key.value - left.value) * eased;
    }
    left = key;
  }
  return left?.value;
}

type Keyed = {
  range: { in: { value: number } };
  transform?: Transform | undefined;
  keyframes?: readonly Keyframe[] | undefined;
};

// The item's transform at a sequence frame: base (identity for captions) with keyed values on top.
// Plain floats, unrounded, so motion stays subpixel smooth.
export function transformAt(item: Keyed, frame: number): Transform {
  const base = item.transform ?? IDENTITY_TRANSFORM;
  if (!item.keyframes?.length) return base;
  const offset = frame - item.range.in.value;
  const out = { ...base };
  for (const property of Object.keys(base) as TransformProperty[]) {
    const value = sampleKeyframes(item.keyframes, property, offset);
    if (value !== undefined) out[property] = value;
  }
  return out;
}

// The same sampling as an FFmpeg expression of `n` (the item-relative frame): hold, eased segments,
// hold. Unknown easings fall back to linear, as in sampleKeyframes. With several segments, the
// segment stores start (6), change (7), progress (8) and easing index (5), so each easing's maths
// appears once; registers 0-8 are used, 9 is left free.
export function keyframeExpression(
  keys: readonly Keyframe[],
  property: TransformProperty,
  base: number,
  n: string,
): string {
  const own = keys.filter((key) => key.property === property);
  const first = own[0];
  const last = own.at(-1);
  if (!first || !last) return String(base);
  if (own.length === 1) return String(first.value);
  const easing = (key: Keyframe) => key.easing ?? DEFAULT_KEYFRAME_EASING;
  const ease = (descriptor: string, k: string) => easingExpression(descriptor, k) ?? `(${k})`;
  const k = (i: number) => `(${n}-${own[i]!.frame})/${own[i + 1]!.frame - own[i]!.frame}`;
  const signed = (v: number) => (v < 0 ? `(${v})` : String(v));
  const hold = (inner: string) =>
    `if(lt(${n},${first.frame}),${first.value},if(lt(${n},${last.frame}),${inner},${last.value}))`;
  if (own.length === 2) {
    return hold(`${first.value}+${signed(last.value - first.value)}*${ease(easing(first), k(0))}`);
  }
  const easings = [...new Set(own.slice(0, -1).map(easing))];
  let select = "";
  for (let i = own.length - 2; i >= 0; i--) {
    const a = own[i]!;
    const which = easings.length > 1 ? `;st(5,${easings.indexOf(easing(a))})` : "";
    const segment = `st(6,${a.value});st(7,${signed(own[i + 1]!.value - a.value)});st(8,${k(i)})${which}`;
    select = select ? `if(lt(${n},${own[i + 1]!.frame}),${segment},${select})` : segment;
  }
  const dispatch = easings
    .map((d) => ease(d, "ld(8)"))
    .reduceRight((rest, e, i) => (rest ? `if(eq(ld(5),${i}),${e},${rest})` : e), "");
  return hold(`(${select};ld(6)+ld(7)*${dispatch})`);
}

export type KeyframeRun = { start: number; end: number; values: number[] };

// Consecutive item-relative frames 0..length-1 whose sampled values (one per property, in order) are
// identical, merged into runs. Same sampling as sampleKeyframes, one pointer per property.
export function keyframeRuns(
  keys: readonly Keyframe[],
  properties: readonly TransformProperty[],
  base: Transform,
  length: number,
): KeyframeRun[] {
  const tracks = properties.map((property) => ({
    own: keys.filter((key) => key.property === property),
    at: -1,
    base: base[property],
  }));
  const runs: KeyframeRun[] = [];
  for (let n = 0; n < length; n++) {
    const values = tracks.map((track) => {
      const { own } = track;
      if (own.length === 0) return track.base;
      while (track.at + 1 < own.length && own[track.at + 1]!.frame <= n) track.at++;
      if (track.at < 0) return own[0]!.value;
      const left = own[track.at]!;
      const right = own[track.at + 1];
      if (!right) return left.value;
      const k = (n - left.frame) / (right.frame - left.frame);
      const eased = easeFor(left.easing ?? DEFAULT_KEYFRAME_EASING)(k);
      return left.value + (right.value - left.value) * eased;
    });
    const prev = runs.at(-1);
    if (prev && prev.values.every((v, i) => v === values[i])) prev.end = n;
    else runs.push({ start: n, end: n, values });
  }
  return runs;
}
