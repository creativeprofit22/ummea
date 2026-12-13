// Keyframe sampling for graphics and caption items. Ideas (hold before the first and after the last
// key, the left key's easing drives each segment) from supa 7de30c35 motion/keyframes.ts; no import.
import { parseEasing, type Ease } from "./motion";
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
