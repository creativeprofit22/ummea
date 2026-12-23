// Named entrance/exit motions. Numbers ported from diffusion-studio-2 @9186df4
// lib/motion-presets.data.ts, which fitted them from third-party reference videos: numbers only,
// no assets. Units: x/y = box offset in box widths/heights, scale/opacity multiply rest, rotation
// degrees add to rest, times in seconds; keys without easing are linear; pivot is the box centre.
// Advice and defaults only: callers may pick any preset or "none".
import { CommandError, type Command } from "./commands";
import { captionBox, captionLookFor, layerBounds } from "./draw";
import { transformAt, IDENTITY_TRANSFORM } from "./keyframes";
import {
  MOTION_PRESETS,
  type MotionPresetChoice,
  type MotionPresetData,
  type MotionPresetName,
} from "./motion-preset-data";
import {
  motionPresetFrames,
  motionPresetKeyframes,
  wipeMask,
  type PixelBox,
} from "./motion-preset-pose";
import type { ReadonlyStylePreset } from "./style-preset";
import type { FrameRate } from "./time";
import {
  isGraphicsOnly,
  TRANSFORM_PROPERTIES,
  type Keyframe,
  type Sequence,
  type TimelineItem,
  type Transform,
  type TransformProperty,
} from "./timeline";

export {
  MOTION_PRESETS,
  MOTION_PRESET_NAMES,
  motionChoiceSchema,
  type MotionPresetName,
} from "./motion-preset-data";
export {
  motionPresetFrames,
  motionPresetKeyframes,
  motionPresetPose,
  wipeMask,
  type PixelBox,
} from "./motion-preset-pose";

// The box the preset moves: the graphics layers' bounds, the caption band, or the whole frame.
export function pictureBox(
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

// Per property: entrance keys, then existing keys outside the touched windows, then exit keys.
export function mergeKeys(
  existing: readonly Keyframe[],
  enter: readonly Keyframe[],
  leave: readonly Keyframe[],
  inFrames: number,
  exitStart: number,
  // Where the entrance window starts; keys before it stay.
  enterFrom = 0,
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
      if (enterTouched.has(property) && k.frame >= enterFrom && k.frame <= inFrames) continue;
      if (leaveTouched.has(property) && k.frame >= exitStart) continue;
      own.push(k);
    }
    for (const k of leave) {
      if (k.property !== property) continue;
      // The entrance's last key and the exit's first can share a frame; both are the rest value.
      if (own.at(-1)?.frame === k.frame) continue;
      own.push(k);
    }
    keys.push(...own.sort((a, b) => a.frame - b.frame));
  }
  return keys;
}

export type PictureItem = Extract<
  TimelineItem,
  { kind: "video" | "image" | "graphics" | "caption" }
>;
const PICTURE_KINDS: ReadonlySet<TimelineItem["kind"]> = new Set([
  "video",
  "image",
  "graphics",
  "caption",
]);
type PresetChoices = {
  entrance?: MotionPresetChoice | undefined;
  exit?: MotionPresetChoice | undefined;
  // drawOn only: sets the item's drawStaggerPermille.
  stagger?: number | undefined;
};

export function findPictureItem(sequence: Sequence, itemId: string): PictureItem {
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
export function wipeCommands(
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
export function restAt(item: PictureItem, offset: number): Transform {
  const t = transformAt(item, item.range.in.value + offset);
  const out = { ...t };
  for (const p of TRANSFORM_PROPERTIES) {
    const v = t[p];
    if (v !== undefined) out[p] = Math.round(v);
  }
  return out;
}

// Per property keyed away from rest at frame 0: the first frame it is back on rest.
function entranceLandings(item: PictureItem): Map<Keyframe["property"], number> {
  const landings = new Map<Keyframe["property"], number>();
  const still = transformAt({ ...item, keyframes: [] }, 0);
  for (const property of TRANSFORM_PROPERTIES) {
    const base = still[property] ?? IDENTITY_TRANSFORM[property];
    const own = (item.keyframes ?? []).filter((k) => k.property === property);
    if (own[0]?.frame !== 0 || own[0].value === base) continue;
    // An overshoot can cross rest mid-move: prefer a key the property stays on.
    const landed =
      own.find((k, i) => k.value === base && (own[i + 1]?.value ?? base) === base) ??
      own.find((k) => k.value === base);
    if (landed) landings.set(property, landed.frame);
  }
  return landings;
}

// Plain linear (spaces are ignored) that marks drift's hold key, so a re-run can tell its own keys
// from a preset's: rounded values alone can't.
export const DRIFT_HOLD_EASING = "linear ";

export function withoutDrift(item: PictureItem): PictureItem {
  const keyframes = item.keyframes?.filter((k) => k.easing !== DRIFT_HOLD_EASING);
  return keyframes ? { ...item, keyframes } : item;
}

// The longest run of frames with size and place at rest (the later one on a tie): where drift fits
// between an entrance and an exit. A bouncy preset only crosses rest for a frame or so.
export function restStretch(item: PictureItem): { from: number; to: number } | undefined {
  const start = item.range.in.value;
  const length = item.range.out.value - start;
  const still = transformAt({ ...item, keyframes: [] }, 0);
  const moving = TRANSFORM_PROPERTIES.filter((p) => /^(position|scale)/.test(p));
  let best: { from: number; to: number } | undefined;
  let from: number | undefined;
  for (let frame = 0; frame < length; frame++) {
    const now = transformAt(item, start + frame);
    const rests = moving.every((p) => Math.round(now[p] ?? 0) === Math.round(still[p] ?? 0));
    if (!rests) {
      from = undefined;
      continue;
    }
    from ??= frame;
    if (!best || frame - from >= best.to - best.from) best = { from, to: frame };
  }
  if (!best) return undefined;
  // Stop short of the key the next move leaves rest from, or drift would replace it.
  const { from: first, to } = best;
  const anchors = moving.flatMap((property) => {
    const own = (item.keyframes ?? []).filter((k) => k.property === property);
    if (!own.some((k) => k.frame > to)) return [];
    const anchor = own.filter((k) => k.frame <= to).at(-1);
    return anchor && anchor.frame > first ? [anchor.frame - 1] : [];
  });
  return { from: first, to: Math.min(to, ...anchors) };
}

// A delayed pattern hides its item from frame 0. A new entrance replaces that whole move, or the
// old hold would keep the item hidden past its new start.
export function withoutHeldEntrance(item: PictureItem): PictureItem {
  const [first, held] = item.keyframes?.filter((k) => k.property === "opacityPermille") ?? [];
  // Two zero keys: a wait, not a fade-in from 0.
  if (first?.frame !== 0 || first.value !== 0 || held?.value !== 0) return item;
  const landings = entranceLandings(item);
  const shown = landings.get("opacityPermille") ?? -1;
  // Opacity can reveal in one frame, then sit flat until the old move ends: that tail goes too.
  const opacity = item.keyframes!.filter(
    (k) => k.property === "opacityPermille" && k.frame > shown,
  );
  const still = item.keyframes!.find(
    (k) => k.property === "opacityPermille" && k.frame === shown,
  )?.value;
  const changes = opacity.find((k) => k.value !== still)?.frame ?? Infinity;
  const keyframes = item.keyframes!.filter((k) =>
    k.property === "opacityPermille" && k.value === still && k.frame < changes
      ? false
      : k.frame > (landings.get(k.property) ?? -1),
  );
  return { ...item, keyframes };
}

// Only graphics items have strokes to draw on and the other graphics-only properties.
function keyRenders(item: PictureItem, k: Keyframe): boolean {
  return item.kind === "graphics" || !isGraphicsOnly(k.property);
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
  let item = findPictureItem(sequence, itemId);
  const frame = { width: sequence.width, height: sequence.height };
  const box = pictureBox(item, frame.width, frame.height, style);
  // drawOn only trims shape strokes: asked for explicitly elsewhere it fails loudly; from the style
  // default it is skipped, since style defaults apply to every item.
  const drawable = item.kind === "graphics" && item.layers.some((l) => l.kind === "shape");
  assertChoicesFit(item, choice, drawable);
  const entrance = pickChoice(choice.entrance, style.motion.entrance, item, drawable);
  const exit = pickChoice(choice.exit, style.motion.exit, item, drawable);
  if (entrance !== "none") item = withoutHeldEntrance(item);
  const length = item.range.out.value - item.range.in.value;
  const windows = presetWindows(entrance, exit, sequence.rate, length);
  const commands = wipeCommands(item, entrance, exit, windows, box, frame);
  if (choice.stagger !== undefined) {
    if (entrance !== "drawOn" && exit !== "drawOn") {
      throw new CommandError(
        "invalid_command",
        "stagger applies to drawOn; set entrance or exit to drawOn.",
      );
    }
    if (item.kind === "graphics" && item.drawStaggerPermille !== choice.stagger) {
      commands.push({
        type: "setProperty",
        target: "item",
        id: item.id,
        key: "drawStaggerPermille",
        value: choice.stagger,
      });
    }
  }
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
