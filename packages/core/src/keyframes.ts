// Keyframe sampling for graphics, caption, video and image items. Ideas (hold before the first and after the last
// key, the left key's easing drives each segment) from supa 7de30c35 motion/keyframes.ts; no import.
import { easeBetween, easingExpression, exprNumber } from "./motion";
import { TRANSFORM_PROPERTIES } from "./item-transform";
import type { Keyframe, Transform, TransformProperty } from "./timeline";
import type { Drift } from "./timeline-items";

export const DEFAULT_KEYFRAME_EASING = "easeInOut";
export const IDENTITY_TRANSFORM: Required<Transform> = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1000,
  scaleYPermille: 1000,
  rotationMilliDegrees: 0,
  opacityPermille: 1000,
  drawPermille: 1000,
  drawStartPermille: 0,
  maskScalePermille: 1000,
  morphPermille: 0,
  countPermille: 1000,
  rotationXMilliDegrees: 0,
  rotationYMilliDegrees: 0,
  rotationZMilliDegrees: 0,
  pathPermille: 0,
  flowPermille: 0,
  glowPermille: 1000,
  lettersPermille: 1000,
  textPathPermille: 0,
  formPermille: 1000,
};

// An item's key or the camera's.
export type Key<P extends string = string> = {
  property: P;
  frame: number;
  value: number;
  easing?: string | undefined;
};

// Shared by the sampler, keyframeRuns and keyframeExpression so preview and export move the same.
const ownKeys = <P extends string>(keys: readonly Key<P>[], property: NoInfer<P>): Key<P>[] =>
  keys.filter((key) => key.property === property);
const easingOf = (key: Key): string => key.easing ?? DEFAULT_KEYFRAME_EASING;
const segmentValue = (left: Key, right: Key, n: number): number =>
  easeBetween(
    left.value,
    right.value,
    (n - left.frame) / (right.frame - left.frame),
    easingOf(left),
  );

// Value of one property at a frame counted as its keys are; undefined when the property has no keys.
export function sampleKeyframes<P extends string>(
  keys: readonly Key<P>[],
  property: NoInfer<P>,
  offset: number,
): number | undefined {
  let left: Key | undefined;
  for (const key of ownKeys(keys, property)) {
    if (key.frame > offset) return left ? segmentValue(left, key, offset) : key.value;
    left = key;
  }
  return left?.value;
}

// Drops keys on a straight line between their neighbours (exact integer test), so linear
// interpolation still hits every sampled value on its frame.
export function pruneKeys<K extends Key>(keys: readonly K[]): K[] {
  const out: K[] = [];
  for (const key of keys) {
    while (out.length >= 2) {
      const a = out.at(-2)!;
      const b = out.at(-1)!;
      if (
        (b.value - a.value) * (key.frame - a.frame) !==
        (key.value - a.value) * (b.frame - a.frame)
      )
        break;
      out.pop();
    }
    out.push(key);
  }
  return out;
}

const DRIFTED: ReadonlySet<TransformProperty> = new Set([
  "positionXPermille",
  "positionYPermille",
  "scaleXPermille",
  "scaleYPermille",
]);
export const driftMoves = (drift: Drift | undefined, property: TransformProperty): boolean =>
  drift !== undefined && DRIFTED.has(property);

// The drift composed onto a transform at an item offset.
function withDrift(t: Transform, d: Drift, offset: number): Transform {
  if (offset <= d.startFrame) return t;
  const done = (offset - d.startFrame) / (d.endFrame - d.startFrame);
  const r = done >= 1 ? 1 : easeBetween(0, 1, done, d.easing);
  const grow = (d.scalePermille / 1000 - 1) * r;
  return {
    ...t,
    positionXPermille:
      t.positionXPermille + d.xPermille * r - (grow * t.scaleXPermille * d.pivotXPermille) / 1000,
    positionYPermille:
      t.positionYPermille + d.yPermille * r - (grow * t.scaleYPermille * d.pivotYPermille) / 1000,
    scaleXPermille: t.scaleXPermille * (1 + grow),
    scaleYPermille: t.scaleYPermille * (1 + grow),
  };
}

export type Keyed = {
  drift?: Drift | undefined;
  range: { in: { value: number } };
  transform?: Transform | undefined;
  keyframes?: readonly Keyframe[] | undefined;
};

// The item's transform at a sequence frame: base (identity for captions) with keyed values on top.
// Plain floats, unrounded, so motion stays subpixel smooth.
export function transformAt(item: Keyed, frame: number): Transform {
  const base = item.transform ?? IDENTITY_TRANSFORM;
  if (!item.keyframes?.length && !item.drift) return base;
  const offset = frame - item.range.in.value;
  const out = { ...base };
  for (const property of TRANSFORM_PROPERTIES) {
    const value = sampleKeyframes(item.keyframes ?? [], property, offset);
    if (value !== undefined) out[property] = value;
  }
  return item.drift ? withDrift(out, item.drift, offset) : out;
}

// The same sampling as an FFmpeg expression of `n` (the item-relative frame): hold, eased segments,
// hold. Unknown easings throw, as in sampleKeyframes. With several segments, the
// segment stores start (6), change (7), progress (8) and easing index (5), so each easing's maths
// appears once; registers 0-8 are used, 9 is left free.
export function keyframeExpression(
  keys: readonly Keyframe[],
  property: TransformProperty,
  base: number,
  n: string,
  drift?: Drift,
): string {
  const keyed = keyedExpression(keys, property, base, n);
  if (!drift || !driftMoves(drift, property)) return keyed;
  const { startFrame: from, endFrame: to } = drift;
  const eased = easingExpression(drift.easing, `(${n}-${exprNumber(from)})/${to - from}`);
  if (eased === undefined) throw new Error(`Unknown easing "${drift.easing}"`);
  const r = `if(lte(${n},${from}),0,if(gte(${n},${to}),1,${eased}))`;
  const grow = drift.scalePermille / 1000 - 1;
  if (property.startsWith("scale")) return `(${keyed})*(1+${exprNumber(grow)}*${r})`;
  const x = property === "positionXPermille";
  const pan = x ? drift.xPermille : drift.yPermille;
  const pivot = x ? drift.pivotXPermille : drift.pivotYPermille;
  const scale = x ? "scaleXPermille" : "scaleYPermille";
  // The pivot term needs the scale under the drift; full-frame layers have none.
  const about = pivot
    ? `-${exprNumber((grow * pivot) / 1000)}*(${keyedExpression(keys, scale, 1000, n)})`
    : "";
  return `(${keyed})+(${exprNumber(pan)}${about})*${r}`;
}

// The keys alone. A property without keys is `base`.
export function keyedExpression<P extends string>(
  keys: readonly Key<P>[],
  property: NoInfer<P>,
  base: number,
  n: string,
): string {
  const own = ownKeys(keys, property);
  const first = own[0];
  const last = own.at(-1);
  if (!first || !last) return String(base);
  if (own.length === 1) return exprNumber(first.value);
  const ease = (descriptor: string, k: string) => {
    const expr = easingExpression(descriptor, k);
    if (expr === undefined) throw new Error(`Unknown easing "${descriptor}"`);
    return expr;
  };
  const k = (i: number) => `(${n}-${own[i]!.frame})/${own[i + 1]!.frame - own[i]!.frame}`;
  const hold = (inner: string) =>
    `if(lt(${n},${first.frame}),${exprNumber(first.value)},if(lt(${n},${last.frame}),${inner},${exprNumber(last.value)}))`;
  if (own.length === 2) {
    return hold(
      `${exprNumber(first.value)}+${exprNumber(last.value - first.value)}*${ease(easingOf(first), k(0))}`,
    );
  }
  const easings = [...new Set(own.slice(0, -1).map(easingOf))];
  // Halved, not chained: FFmpeg rejects expressions nested about 100 deep.
  const pick = (from: number, to: number): string => {
    if (from < to) {
      const mid = (from + to - 1) >> 1;
      return `if(lt(${n},${own[mid + 1]!.frame}),${pick(from, mid)},${pick(mid + 1, to)})`;
    }
    const a = own[from]!;
    const which = easings.length > 1 ? `;st(5,${easings.indexOf(easingOf(a))})` : "";
    return `st(6,${exprNumber(a.value)});st(7,${exprNumber(own[from + 1]!.value - a.value)});st(8,${k(from)})${which}`;
  };
  const select = pick(0, own.length - 2);
  const dispatch = easings
    .map((d) => ease(d, "ld(8)"))
    .reduceRight((rest, e, i) => (rest ? `if(eq(ld(5),${i}),${e},${rest})` : e), "");
  return hold(`(${select};ld(6)+ld(7)*${dispatch})`);
}

type KeyframeRun = { start: number; end: number; values: number[] };

// Consecutive item-relative frames 0..length-1 whose sampled values (one per property, in order) are
// identical, merged into runs. Same sampling as sampleKeyframes, one pointer per property.
export function keyframeRuns(
  keys: readonly Keyframe[],
  properties: readonly TransformProperty[],
  base: Transform,
  length: number,
  drift?: Drift,
): KeyframeRun[] {
  const tracks = properties.map((property) => ({
    own: ownKeys(keys, property),
    at: -1,
    base: base[property] ?? IDENTITY_TRANSFORM[property],
  }));
  const runs: KeyframeRun[] = [];
  for (let n = 0; n < length; n++) {
    let values = tracks.map((track) => {
      const { own } = track;
      if (own.length === 0) return track.base;
      while (track.at + 1 < own.length && own[track.at + 1]!.frame <= n) track.at++;
      if (track.at < 0) return own[0]!.value;
      const left = own[track.at]!;
      const right = own[track.at + 1];
      return right ? segmentValue(left, right, n) : left.value;
    });
    if (drift) {
      const pose = { ...base };
      properties.forEach((property, i) => (pose[property] = values[i]!));
      const moved = withDrift(pose, drift, n);
      values = properties.map((property, i) => moved[property] ?? values[i]!);
    }
    const prev = runs.at(-1);
    if (prev && prev.values.every((v, i) => v === values[i])) prev.end = n;
    else runs.push({ start: n, end: n, values });
  }
  return runs;
}
