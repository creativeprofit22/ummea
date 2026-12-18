// Named entrance/exit motions. Numbers ported from diffusion-studio-2 @9186df4
// lib/motion-presets.data.ts, which fitted them from third-party reference videos: numbers only,
// no assets. Units: x/y = box offset in box widths/heights, scale/opacity multiply rest, rotation
// degrees add to rest, times in seconds; keys without easing are linear; pivot is the box centre.
// Advice and defaults only: callers may pick any preset or "none".
import { z } from "zod";
import { CommandError, type Command } from "./commands";
import { captionBox, captionLookFor, layerBounds } from "./draw";
import { easeBetween } from "./motion";
import { IDENTITY_TRANSFORM, transformAt } from "./keyframes";
import type { ReadonlyStylePreset } from "./style-preset";
import type { FrameRate } from "./time";
import {
  TRANSFORM_PROPERTIES,
  type Keyframe,
  type MaskGeometry,
  type Sequence,
  type TimelineItem,
  type Transform,
  type TransformProperty,
} from "./timeline";

type PresetProp = "x" | "y" | "scale" | "rotation" | "opacity" | "draw" | "mask";
// [time s, value, easing into the next key]
type PresetKey = readonly [number, number, string?];
type MotionPresetData = {
  readonly source: string;
  readonly duration: number;
  readonly tracks: Readonly<Partial<Record<PresetProp, readonly PresetKey[]>>>;
  // The mask shape the item gets, sized to cover its box at full mask scale.
  readonly mask?: "circle" | "chevron";
};

export const MOTION_PRESETS = {
  slam: {
    source: "supah-coder-launch 12-e1",
    duration: 0.2708,
    tracks: {
      x: [
        [0, -0.169, "cubicBezier(0.2509,1.2201,0.5346,0.9369)"],
        [0.1815, 0],
      ],
      y: [
        [0, -0.0392, "cubicBezier(0.2468,0.7757,0.4822,0.7053)"],
        [0.087, 0],
      ],
      scale: [
        [0, 1.3309, "cubicBezier(0.1969,0.9238,0.1095,0.92)"],
        [0.2708, 1],
      ],
      rotation: [
        [0, 1.1132, "cubicBezier(0.0003,0.2871,0.6907,1.3395)"],
        [0.2667, 0],
      ],
      opacity: [[0, 1]],
    },
  },
  pop: {
    source: "headshot whats-card",
    duration: 0.2,
    tracks: {
      x: [
        [0, 0.5633, "cubicBezier(0.0268,0.6758,0.4616,0.9309)"],
        [0.2, 0],
      ],
      y: [
        [0, -0.5156],
        [0.0333, -0.2072, "cubicBezier(0.4064,0.0375,0.5612,1.0188)"],
        [0.1, -0.0844, "cubicBezier(0.1826,0.1329,0.2521,0.8739)"],
        [0.2, 0],
      ],
      scale: [
        [0, 0.5462, "strong"],
        [0.0333, 1],
      ],
      rotation: [
        [0, -1.2227],
        [0.0333, -2.6206, "cubicBezier(0.4104,0.5422,0.7337,0.8439)"],
        [0.2, 0],
      ],
      opacity: [[0, 1]],
    },
  },
  tiltIn: {
    source: "headshot a-tag",
    duration: 0.2333,
    tracks: {
      x: [
        [0, 0.544],
        [0.0333, 0.544, "cubicBezier(0.6315,0.9154,0.6494,0.9109)"],
        [0.2333, 0],
      ],
      y: [
        [0, -1.1006],
        [0.0333, -1.1006, "cubicBezier(0.1511,0.3976,0.5793,1.012)"],
        [0.2333, 0],
      ],
      scale: [
        [0, 0.9817],
        [0.1133, 0.9817, "cubicBezier(0.3815,0.6122,0.7123,0.9252)"],
        [0.2333, 1],
      ],
      rotation: [
        [0, -23.1718],
        [0.0333, -23.1718],
        [0.0667, -9.2673],
        [0.1, -8.7356, "cubicBezier(0.2408,0.6357,0.6413,0.8911)"],
        [0.2333, 0],
      ],
      opacity: [
        [0, 0.0572],
        [0.0333, 1],
        [0.0667, 1],
        [0.1007, 1],
      ],
    },
  },
  cursorDrag: {
    source: "headshot cursor",
    duration: 0.4667,
    tracks: {
      x: [
        [0, -2.4779],
        [0.2666, -2.4779, "cubicBezier(1,1.3679,0.4523,0.6958)"],
        [0.4464, 0],
      ],
      y: [
        [0, 2.1089],
        [0.2657, 2.1089, "cubicBezier(0.8552,1.1939,0.3926,0.6441)"],
        [0.4667, 0],
      ],
      scale: [
        [0, 1.2646],
        [0.2377, 1.2646, "cubicBezier(0.7402,0.2697,0.1668,-0.4097)"],
        [0.4333, 0.8158, "cubicBezier(0,0,0.4217,0.4964)"],
        [0.4667, 1],
      ],
      rotation: [
        [0, 2.0634],
        [0.3667, 2.0634],
        [0.4, 0],
      ],
      opacity: [
        [0, 0.0014, "cubicBezier(0.3352,0.4361,0.4795,0.6179)"],
        [0.2211, 1],
        [0.4, 1, "cubicBezier(0,0.4169,0.4061,0.7517)"],
        [0.4667, 1],
      ],
    },
  },
  rockSlide: {
    source: "headshot rock-card",
    duration: 0.2,
    tracks: {
      x: [
        [0, 0.1264],
        [0.0334, 0.0696, "cubicBezier(0.2309,0.4352,0.5572,0.991)"],
        [0.2, 0],
      ],
      y: [
        [0, 0.3148],
        [0.0334, 0.13, "cubicBezier(0.5636,0.9728,0.3205,0.4983)"],
        [0.1667, 0],
      ],
      scale: [
        [0, 1.3698, "easeIn"],
        [0.0667, 1.1952, "cubicBezier(0,0.2373,0.5506,0.8743)"],
        [0.1667, 1.0307],
        [0.2, 1],
      ],
      rotation: [
        [0, -3.2642],
        [0.0334, -0.2085],
        [0.0667, 2.3113, "snappy"],
        [0.1334, 0.8043, "snappy"],
        [0.2, 0],
      ],
      opacity: [
        [0, 0.7426],
        [0.0334, 1],
        [0.1005, 1],
      ],
    },
  },
  // Shape strokes draw on from their path start; other layers are untouched.
  drawOn: {
    source: "ummea",
    duration: 0.8,
    tracks: {
      draw: [
        [0, 0, "easeInOut"],
        [0.8, 1],
      ],
    },
  },
  // Wipes grow a crisp mask from the box centre; graphics items only.
  circleWipe: {
    source: "ummea",
    duration: 0.6,
    mask: "circle",
    tracks: {
      mask: [
        [0, 0, "easeInOut"],
        [0.6, 1],
      ],
    },
  },
  chevronWipe: {
    source: "ummea",
    duration: 0.6,
    mask: "chevron",
    tracks: {
      mask: [
        [0, 0, "easeInOut"],
        [0.6, 1],
      ],
    },
  },
} as const satisfies Record<string, MotionPresetData>;

export type MotionPresetName = keyof typeof MOTION_PRESETS;
export const MOTION_PRESET_NAMES = Object.keys(MOTION_PRESETS) as [
  MotionPresetName,
  ...MotionPresetName[],
];
export const motionChoiceSchema = z.enum(["none", ...MOTION_PRESET_NAMES]);
type MotionPresetChoice = MotionPresetName | "none";

const REST: Readonly<Record<PresetProp, number>> = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  opacity: 1,
  draw: 1,
  mask: 1,
};

// diffusion's keyframeTrack: hold outside the keys, left key's easing (linear when unset).
function sampleTrack(keys: readonly PresetKey[] | undefined, prop: PresetProp, t: number): number {
  if (!keys?.length) return REST[prop];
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

// The preset in diffusion units at `seconds` from its start.
export function motionPresetPose(name: MotionPresetName, seconds: number): MotionPresetPose {
  const tracks: MotionPresetData["tracks"] = MOTION_PRESETS[name].tracks;
  return {
    x: sampleTrack(tracks.x, "x", seconds),
    y: sampleTrack(tracks.y, "y", seconds),
    scale: sampleTrack(tracks.scale, "scale", seconds),
    rotation: sampleTrack(tracks.rotation, "rotation", seconds),
    opacity: sampleTrack(tracks.opacity, "opacity", seconds),
    draw: sampleTrack(tracks.draw, "draw", seconds),
    mask: sampleTrack(tracks.mask, "mask", seconds),
  };
}

// Frames from the first key to the rest pose (the last key lands on this frame).
export function motionPresetFrames(name: MotionPresetName, rate: FrameRate): number {
  return Math.ceil((MOTION_PRESETS[name].duration * rate.numerator) / rate.denominator - 1e-9);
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

// One preset pose as an ummea transform: the box keeps its own centre as pivot although ummea
// transforms pivot on the frame centre. Scale and rotation are rounded first and the position
// is solved from the rounded values, so rounding leaves at most half a permille of drift.
function toTransform(pose: MotionPresetPose, o: MotionPresetOptions): Transform {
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
  const opacity = Math.min(1000, Math.max(0, Math.round(rest.opacityPermille * pose.opacity)));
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
    drawPermille: Math.round((rest.drawPermille ?? IDENTITY_TRANSFORM.drawPermille) * pose.draw),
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
  const samples: { frame: number; t: Transform }[] = [];
  for (let i = 0; i <= span; i++) {
    const back = o.direction === "in" ? i : span - i;
    const seconds = (back * o.rate.denominator) / o.rate.numerator;
    samples.push({ frame: start + i, t: toTransform(motionPresetPose(name, seconds), o) });
  }
  const keys: Keyframe[] = [];
  for (const property of TRANSFORM_PROPERTIES) {
    const rest = o.rest[property] ?? IDENTITY_TRANSFORM[property];
    if (samples.every((s) => s.t[property] === rest)) continue;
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

// The box the preset moves: the graphics layers' bounds, the caption band, or the whole frame.
function pictureBox(
  item: TimelineItem,
  W: number,
  H: number,
  style: ReadonlyStylePreset,
): PixelBox {
  if (item.kind === "caption")
    return captionBox(W, H, captionLookFor(item, style.captionLook), style.type, style.layout);
  if (item.kind !== "graphics" || item.layers.length === 0)
    return { x: 0, y: 0, width: W, height: H };
  const boxes = item.layers.map((g) => layerBounds(g, W, H));
  const l = Math.min(...boxes.map((b) => b.x));
  const t = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.width));
  const b = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: l, y: t, width: r - l, height: b - t };
}

const presetMask = (name: MotionPresetChoice) =>
  name === "none" ? undefined : (MOTION_PRESETS[name] as MotionPresetData).mask;

// A mask covering the box with a margin of 1% of frame height (at least a pixel at a tenth-size
// draft, so the clip's soft edge never touches the layers') plus rounding, in mask units (points in
// permille of width/height, lengths in permille of height). Throws when the shape won't fit them.
export function wipeMask(
  name: MotionPresetName,
  kind: "circle" | "chevron",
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

// Per property: entrance keys, then existing keys outside the touched windows, then exit keys.
function mergeKeys(
  existing: readonly Keyframe[],
  enter: readonly Keyframe[],
  leave: readonly Keyframe[],
  inFrames: number,
  exitStart: number,
): Keyframe[] {
  const enterTouched = new Set(enter.map((k) => k.property));
  const leaveTouched = new Set(leave.map((k) => k.property));
  // The left key's easing drives a segment, so the preset's landing key carries on the existing
  // segment's easing (a punch-in hold stays a hold).
  const easingAt = (property: TransformProperty, offset: number) =>
    existing.filter((k) => k.property === property && k.frame <= offset).at(-1)?.easing;
  const keys: Keyframe[] = [];
  for (const property of TRANSFORM_PROPERTIES) {
    const own: Keyframe[] = [];
    for (const k of enter) {
      if (k.property !== property) continue;
      if (k.frame !== inFrames) {
        own.push(k);
        continue;
      }
      const easing = easingAt(property, inFrames);
      own.push(easing === undefined ? k : { ...k, easing });
    }
    for (const k of existing) {
      if (k.property !== property) continue;
      if (enterTouched.has(property) && k.frame <= inFrames) continue;
      if (leaveTouched.has(property) && k.frame >= exitStart) continue;
      own.push(k);
    }
    for (const k of leave) {
      if (k.property !== property) continue;
      // The entrance's last key and the exit's first can share a frame; both are the rest value.
      if (own.at(-1)?.frame === k.frame) continue;
      own.push(k);
    }
    keys.push(...own);
  }
  return keys;
}

type PictureItem = Extract<TimelineItem, { kind: "video" | "image" | "graphics" | "caption" }>;
const PICTURE_KINDS: ReadonlySet<TimelineItem["kind"]> = new Set([
  "video",
  "image",
  "graphics",
  "caption",
]);
type PresetChoices = {
  entrance?: MotionPresetChoice | undefined;
  exit?: MotionPresetChoice | undefined;
};

function findPictureItem(sequence: Sequence, itemId: string): PictureItem {
  const item = sequence.tracks.flatMap((t) => t.items).find((i) => i.id === itemId);
  if (!item) throw new CommandError("unknown_item", `Item ${itemId} does not exist`);
  if (!PICTURE_KINDS.has(item.kind)) {
    throw new CommandError("invalid_command", `A ${item.kind} item has no picture to animate`);
  }
  return item as PictureItem;
}

// Explicit choices the item can't take fail loudly; style defaults are filtered by pickChoice instead.
function assertChoicesFit(item: PictureItem, choice: PresetChoices, drawable: boolean): void {
  if (!drawable && (choice.entrance === "drawOn" || choice.exit === "drawOn")) {
    throw new CommandError(
      "invalid_command",
      "drawOn draws shape strokes; this item has none. Use another preset, or add a stroked shape layer.",
    );
  }
  // Wipes clip the item's layers, so the same rules hold for graphics items only.
  if (item.kind === "graphics") return;
  for (const c of [choice.entrance, choice.exit]) {
    if (c === undefined || !presetMask(c)) continue;
    throw new CommandError(
      "invalid_command",
      `${c} masks graphics layers; this is a ${item.kind} item. Use another preset, or put the content in a graphics item.`,
    );
  }
}

// An unset choice takes the style default, or "none" when the item can't show that default.
function pickChoice(
  c: MotionPresetChoice | undefined,
  d: MotionPresetChoice,
  item: PictureItem,
  drawable: boolean,
): MotionPresetChoice {
  if (c !== undefined) return c;
  if (d === "drawOn" && !drawable) return "none";
  if (presetMask(d) && item.kind !== "graphics") return "none";
  return d;
}

// The entrance's last frame and the exit's first frame (-1 frames when a side is "none").
function presetWindows(
  entrance: MotionPresetChoice,
  exit: MotionPresetChoice,
  rate: FrameRate,
  length: number,
): { inFrames: number; exitStart: number } {
  const inFrames = entrance === "none" ? -1 : motionPresetFrames(entrance, rate);
  const outFrames = exit === "none" ? -1 : motionPresetFrames(exit, rate);
  if (inFrames >= 0 && outFrames >= 0 && inFrames + outFrames > length - 1) {
    throw new CommandError(
      "invalid_command",
      `The ${entrance} entrance and ${exit} exit need ${inFrames + outFrames + 1} frames; the item has ${length}. Lengthen the item or set entrance or exit to "none".`,
    );
  }
  return { inFrames, exitStart: length - 1 - outFrames };
}

// The mask (and maskInvert reset) a wipe needs, before its keys are set.
function wipeCommands(
  item: PictureItem,
  entrance: MotionPresetChoice,
  exit: MotionPresetChoice,
  windows: { inFrames: number; exitStart: number },
  box: PixelBox,
  frame: { width: number; height: number },
): Command[] {
  const wipes = [entrance, exit].filter((c): c is MotionPresetName => !!presetMask(c));
  if (new Set(wipes.map(presetMask)).size > 1) {
    throw new CommandError(
      "invalid_command",
      `The ${entrance} entrance and ${exit} exit need different masks on one item. Use the same wipe for both, or another preset for one.`,
    );
  }
  const wipe = wipes[0];
  if (wipe === undefined || item.kind !== "graphics") return [];
  const commands: Command[] = [];
  const mask = wipeMask(wipe, presetMask(wipe)!, box, frame.width, frame.height);
  if (JSON.stringify(item.mask) !== JSON.stringify(mask)) {
    // Mask keys this call keeps (the other window's wipe) would animate the new shape.
    const kept = (item.keyframes ?? []).some(
      (k) =>
        k.property === "maskScalePermille" &&
        !(presetMask(entrance) && k.frame <= windows.inFrames) &&
        !(presetMask(exit) && k.frame >= windows.exitStart),
    );
    if (kept) {
      throw new CommandError(
        "invalid_command",
        `This item's other wipe uses a different mask than ${wipe}. Use the same wipe for both, or set that one to "none" first.`,
      );
    }
    commands.push({ type: "setProperty", target: "item", id: item.id, key: "mask", value: mask });
  }
  // A wipe always reveals the inside, so it clears an inverted mask in the same undo step.
  if (item.maskInvert) {
    commands.push({
      type: "setProperty",
      target: "item",
      id: item.id,
      key: "maskInvert",
      value: undefined,
    });
  }
  return commands;
}

// The item's transform at an offset, rounded to whole units so preset keys land on it.
function restAt(item: PictureItem, offset: number): Transform {
  const t = transformAt(item, item.range.in.value + offset);
  const out = { ...t };
  for (const p of TRANSFORM_PROPERTIES) {
    const v = t[p];
    if (v !== undefined) out[p] = Math.round(v);
  }
  return out;
}

// render-plan only renders static opacity on video/image items, so keyed fades would be lost
// there; only graphics items have strokes to draw on.
function keyRenders(item: PictureItem, k: Keyframe): boolean {
  if (item.kind === "graphics") return true;
  if (k.property === "drawPermille" || k.property === "maskScalePermille") return false;
  return item.kind === "caption" || k.property !== "opacityPermille";
}

// Commands giving the item an entrance and/or exit (a wipe first sets its mask), one undo step. Unset choices come from the
// style preset; "none" skips one. Existing keys outside the entrance/exit windows stay, and each
// preset settles onto the existing animation at its window edge.
export function motionPresetCommands(
  sequence: Sequence,
  itemId: string,
  choice: PresetChoices,
  // The whole preset, so the box always matches what render draws (no hand-picked groups).
  style: ReadonlyStylePreset,
): Command[] {
  const item = findPictureItem(sequence, itemId);
  const frame = { width: sequence.width, height: sequence.height };
  const box = pictureBox(item, frame.width, frame.height, style);
  // drawOn only trims shape strokes: asked for explicitly elsewhere it fails loudly; from the style
  // default it is skipped, since style defaults apply to every item.
  const drawable = item.kind === "graphics" && item.layers.some((l) => l.kind === "shape");
  assertChoicesFit(item, choice, drawable);
  const entrance = pickChoice(choice.entrance, style.motion.entrance, item, drawable);
  const exit = pickChoice(choice.exit, style.motion.exit, item, drawable);
  const length = item.range.out.value - item.range.in.value;
  const windows = presetWindows(entrance, exit, sequence.rate, length);
  const commands = wipeCommands(item, entrance, exit, windows, box, frame);
  const base = { box, frame, rate: sequence.rate, length };
  const presetKeys = (name: MotionPresetChoice, offset: number, direction: "in" | "out") =>
    name === "none"
      ? []
      : motionPresetKeyframes(name, { ...base, rest: restAt(item, offset), direction }).filter(
          (k) => keyRenders(item, k),
        );
  const enter = presetKeys(entrance, windows.inFrames, "in");
  const leave = presetKeys(exit, windows.exitStart, "out");
  const existing = item.keyframes ?? [];
  const keys = mergeKeys(existing, enter, leave, windows.inFrames, windows.exitStart);
  commands.push({
    type: "setProperty",
    target: "item",
    id: item.id,
    key: "keyframes",
    value: keys,
  });
  return commands;
}
