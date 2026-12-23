// Samples a motion preset and turns it into ummea keyframes and wipe masks (see motion-preset-data.ts).
import { CommandError } from "./commands";
import { easeBetween } from "./motion";
import { IDENTITY_TRANSFORM } from "./keyframes";
import {
  MOTION_PRESETS,
  type MotionPresetData,
  type MotionPresetName,
  type PresetKey,
  type PresetProp,
} from "./motion-preset-data";
import type { FrameRate } from "./time";
import { TRANSFORM_PROPERTIES, type Keyframe, type MaskGeometry, type Transform } from "./timeline";

export const REST_POSE: Readonly<Record<PresetProp, number>> = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  opacity: 1,
  draw: 1,
  mask: 1,
  // 0 = start shape; multiplies nothing, so it stays 0 unless a track drives it.
  morph: 0,
};

// diffusion's keyframeTrack: hold outside the keys, left key's easing (linear when unset).
function sampleTrack(keys: readonly PresetKey[] | undefined, prop: PresetProp, t: number): number {
  if (!keys?.length) return REST_POSE[prop];
  const first = keys[0]!;
  const last = keys.at(-1)!;
  if (keys.length === 1 || t <= first[0]) return first[1];
  if (t >= last[0]) return last[1];
  for (let i = 0; i < keys.length - 1; i++) {
    const [t0, v0, e] = keys[i]!;
    const [t1, v1] = keys[i + 1]!;
    if (t < t0 || t > t1 || t1 <= t0) continue;
    return easeBetween(v0, v1, (t - t0) / (t1 - t0), e ?? "linear");
  }
  return last[1];
}

type MotionPresetPose = Record<PresetProp, number>;

// Preset data in diffusion units at `seconds` from its start.
function poseOf(tracks: MotionPresetData["tracks"], seconds: number): MotionPresetPose {
  return {
    x: sampleTrack(tracks.x, "x", seconds),
    y: sampleTrack(tracks.y, "y", seconds),
    scale: sampleTrack(tracks.scale, "scale", seconds),
    rotation: sampleTrack(tracks.rotation, "rotation", seconds),
    opacity: sampleTrack(tracks.opacity, "opacity", seconds),
    draw: sampleTrack(tracks.draw, "draw", seconds),
    mask: sampleTrack(tracks.mask, "mask", seconds),
    morph: sampleTrack(tracks.morph, "morph", seconds),
  };
}

export const motionPresetPose = (name: MotionPresetName, seconds: number): MotionPresetPose =>
  poseOf(MOTION_PRESETS[name].tracks, seconds);

export const framesFor = (duration: number, rate: FrameRate): number =>
  Math.ceil((duration * rate.numerator) / rate.denominator - 1e-9);

// Frames from the first key to the rest pose (the last key lands on this frame).
export function motionPresetFrames(name: MotionPresetName, rate: FrameRate): number {
  return framesFor(MOTION_PRESETS[name].duration, rate);
}

export type PixelBox = { x: number; y: number; width: number; height: number };
type MotionPresetOptions = {
  direction: "in" | "out";
  box: PixelBox;
  frame: { width: number; height: number };
  rate: FrameRate;
  length: number;
  rest: Transform;
};

// Overshooting easings must not leave the schema's 0..1000.
const clampPermille = (value: number) => Math.min(1000, Math.max(0, Math.round(value)));

// One preset pose as an ummea transform: the box keeps its own centre as pivot although ummea
// transforms pivot on the frame centre. Scale and rotation are rounded first and the position
// is solved from the rounded values, so rounding leaves at most half a permille of drift.
export function toTransform(
  pose: MotionPresetPose,
  o: Pick<MotionPresetOptions, "box" | "frame" | "rest">,
): Transform {
  const { rest, box } = o;
  const { width: W, height: H } = o.frame;
  const rad = (milli: number) => (milli / 180_000) * Math.PI;
  const turn = (milli: number, x: number, y: number): [number, number] => {
    const [c, s] = [Math.cos(rad(milli)), Math.sin(rad(milli))];
    return [c * x - s * y, s * x + c * y];
  };
  const scaleX = Math.max(1, Math.round(rest.scaleXPermille * pose.scale));
  const scaleY = Math.max(1, Math.round(rest.scaleYPermille * pose.scale));
  const rotation = Math.round(rest.rotationMilliDegrees + pose.rotation * 1000);
  const opacity = clampPermille(rest.opacityPermille * pose.opacity);
  const cx = box.x + box.width / 2 - W / 2;
  const cy = box.y + box.height / 2 - H / 2;
  const s0x = rest.scaleXPermille / 1000;
  const s0y = rest.scaleYPermille / 1000;
  const [rx, ry] = turn(rest.rotationMilliDegrees, s0x * cx, s0y * cy);
  const [nx, ny] = turn(rotation, (scaleX / 1000) * cx, (scaleY / 1000) * cy);
  const px = (W * rest.positionXPermille) / 1000 + rx + pose.x * box.width * s0x - nx;
  const py = (H * rest.positionYPermille) / 1000 + ry + pose.y * box.height * s0y - ny;
  return {
    positionXPermille: Math.round((px / W) * 1000),
    positionYPermille: Math.round((py / H) * 1000),
    scaleXPermille: scaleX,
    scaleYPermille: scaleY,
    rotationMilliDegrees: rotation,
    opacityPermille: opacity,
    drawPermille: clampPermille((rest.drawPermille ?? IDENTITY_TRANSFORM.drawPermille) * pose.draw),
    maskScalePermille: Math.round(
      (rest.maskScalePermille ?? IDENTITY_TRANSFORM.maskScalePermille) * pose.mask,
    ),
  };
}

// Drops keys on a straight line between their neighbours (exact integer test), so linear
// interpolation still hits every sampled value on its frame.
function prune(keys: Keyframe[]): Keyframe[] {
  const out: Keyframe[] = [];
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

// Preset data sampled once per frame over `span` frames, starting at item frame `start`
// (backwards for an exit). `hold` also keys frame 0, so a delayed start waits in its first pose.
export function presetDataKeyframes(
  data: MotionPresetData,
  o: MotionPresetOptions & { start: number; hidden?: boolean },
): Keyframe[] {
  const span = framesFor(data.duration, o.rate);
  const samples: { frame: number; t: Transform }[] = [];
  for (let i = 0; i <= span; i++) {
    const back = o.direction === "in" ? i : span - i;
    const seconds = (back * o.rate.denominator) / o.rate.numerator;
    const pose = poseOf(data.tracks, seconds);
    const t = toTransform(pose, o);
    // morph is absolute, not a multiple of rest, and only keyed when a track drives it.
    if (data.tracks.morph) t.morphPermille = clampPermille(pose.morph * 1000);
    samples.push({ frame: o.start + i, t });
  }
  if (o.hidden && o.start > 0) {
    const first = samples[0]!;
    const unseen = { ...first.t, opacityPermille: 0 };
    samples.unshift({ frame: 0, t: unseen });
    if (o.start > 1) samples.splice(1, 0, { frame: o.start - 1, t: unseen });
  }
  const keys: Keyframe[] = [];
  for (const property of TRANSFORM_PROPERTIES) {
    const rest = o.rest[property] ?? IDENTITY_TRANSFORM[property];
    // Poses leave some properties unset: those stay at rest, unkeyed.
    if (samples.every((s) => (s.t[property] ?? rest) === rest)) continue;
    const own = samples.map((s): Keyframe => ({
      property,
      frame: s.frame,
      value: s.t[property] ?? rest,
      easing: "linear",
    }));
    keys.push(...prune(own));
  }
  return keys;
}

// Keyframes (item-relative frames, linear between frames) for one entrance or exit. The entrance
// runs from frame 0 and lands exactly on rest; the exit is the entrance backwards, leaving rest
// and ending on the item's last frame. Properties that never leave rest get no keys.
export function motionPresetKeyframes(name: MotionPresetName, o: MotionPresetOptions): Keyframe[] {
  const span = motionPresetFrames(name, o.rate);
  if (span > o.length - 1) {
    throw new CommandError(
      "invalid_command",
      `The ${name} ${o.direction === "in" ? "entrance" : "exit"} needs ${span + 1} frames; the item has ${o.length}. Lengthen the item or pick a shorter preset.`,
    );
  }
  const start = o.direction === "in" ? 0 : o.length - 1 - span;
  return presetDataKeyframes(MOTION_PRESETS[name], { ...o, start });
}

// A mask covering the box with a margin of 1% of frame height (at least a pixel at a tenth-size
// draft, so the clip's soft edge never touches the layers') plus rounding, in mask units (points in
// permille of width/height, lengths in permille of height). Throws when the shape won't fit them.
export function wipeMask(
  name: string,
  kind: NonNullable<MotionPresetData["mask"]>,
  box: PixelBox,
  W: number,
  H: number,
): MaskGeometry {
  const pt = (x: number, y: number): [number, number] => [
    Math.round((x / W) * 1000),
    Math.round((y / H) * 1000),
  ];
  let mask: MaskGeometry;
  if (kind === "circle") {
    const centre = pt(box.x + box.width / 2, box.y + box.height / 2);
    const [cx, cy] = [(centre[0] * W) / 1000, (centre[1] * H) / 1000];
    const far = Math.max(
      ...[box.x, box.x + box.width].flatMap((x) =>
        [box.y, box.y + box.height].map((y) => Math.hypot(x - cx, y - cy)),
      ),
    );
    const r = Math.ceil(((far + H / 100) / H) * 1000);
    mask = { type: "ellipse", centre, rx: r, ry: r };
  } else if (kind === "rect") {
    const [mx, my] = [H / 100 + W / 1000, H / 100 + H / 1000];
    const [l, r] = [box.x - mx, box.x + box.width + mx];
    const [t, b] = [box.y - my, box.y + box.height + my];
    mask = { type: "polygon", points: [pt(l, t), pt(r, t), pt(r, b), pt(l, b)] };
  } else {
    // A right-pointing chevron notched at the back; the notch tip touches the box's left edge.
    const [mx, my] = [H / 100 + W / 1000, H / 100 + H / 1000];
    const l = box.x - mx;
    const r = box.x + box.width + mx;
    const t = box.y - my;
    const b = box.y + box.height + my;
    const cy = (t + b) / 2;
    const d = 0.4 * Math.min(r - l, b - t);
    mask = {
      type: "polygon",
      points: [pt(l - d, t), pt(r, t), pt(r + d, cy), pt(r, b), pt(l - d, b), pt(l, cy)],
    };
  }
  const points = mask.type === "polygon" ? mask.points : [mask.centre];
  const inRange = (v: number) => v >= -500 && v <= 1500;
  const fits =
    points.every(([x, y]) => inRange(x) && inRange(y)) &&
    (mask.type !== "ellipse" || mask.rx <= 2000);
  if (!fits) {
    throw new CommandError(
      "invalid_command",
      `The ${name} mask for this item reaches past the mask limits (points -500..1500 permille, radius up to 2000). Shrink or move the item's layers into the frame, or pick another preset.`,
    );
  }
  return mask;
}
