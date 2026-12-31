// Named entrance/exit motions. Numbers ported from diffusion-studio-2 @9186df4
// lib/motion-presets.data.ts, which fitted them from third-party reference videos: numbers only,
// no assets. Units: x/y = box offset in box widths/heights, scale/opacity multiply rest, rotation
// degrees add to rest, times in seconds; keys without easing are linear; pivot is the box centre.
// Advice and defaults only: callers may pick any preset or "none".
import { CommandError } from "./command-error";
import type { Command } from "./command-schema";
import { captionBox, captionLookFor, layerBounds } from "./draw";
import { hasVisibleStroke } from "./draw-shape";
import { transformAt, IDENTITY_TRANSFORM } from "./keyframes";
import {
  MOTION_PRESETS,
  MOTION_PRESET_NAMES,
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
import { isEntering, isLeaving, unmarked } from "./item-transform";
import { repeatSpread, spreadHint } from "./repeat";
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

// The entrance's landing key, fitted to the property's existing keys.
function landingKey(k: Keyframe, existing: readonly Keyframe[], exitKept: boolean): Keyframe {
  const before = existing.filter((e) => e.frame <= k.frame);
  // The left key's easing drives a segment, so the preset's landing key carries on the existing
  // segment's easing (a punch-in hold stays a hold).
  const easing = before.at(-1)?.easing;
  const landing = easing === undefined ? k : { ...k, easing };
  // It takes the place of a kept exit's first key.
  return exitKept && before.some(isLeaving) ? { ...landing, move: "both" } : landing;
}

// The entrance's last key and the exit's first can share a frame; both are the rest value.
function appendExit(own: Keyframe[], leave: readonly Keyframe[]): void {
  for (const k of leave) {
    const last = own.at(-1);
    if (last?.frame === k.frame) own[own.length - 1] = { ...last, move: "both" };
    else own.push(k);
  }
}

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
  return TRANSFORM_PROPERTIES.flatMap((property) => {
    const ofProperty = (keys: readonly Keyframe[]) => keys.filter((k) => k.property === property);
    const [old, entering, leaving] = [ofProperty(existing), ofProperty(enter), ofProperty(leave)];
    const replaced = (k: Keyframe) =>
      (entering.length > 0 && k.frame >= enterFrom && k.frame <= inFrames) ||
      (leaving.length > 0 && k.frame >= exitStart);
    const own = entering.map((k) =>
      k.frame === inFrames ? landingKey(k, old, leaving.length === 0) : k,
    );
    own.push(...old.filter((k) => !replaced(k)));
    // A kept entrance whose landing the exit covers lands on the exit's first key instead.
    const landing = old.filter(isEntering).at(-1);
    const covered = entering.length === 0 && !!landing && replaced(landing) && own.some(isEntering);
    appendExit(
      own,
      covered ? leaving.map((k, i) => (i === 0 ? { ...k, move: "both" } : k)) : leaving,
    );
    return own.sort((a, b) => a.frame - b.frame);
  });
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
  if (item.kind === "graphics" && item.repeat?.startFrame)
    throw new CommandError(
      "invalid_command",
      `Item ${itemId} is the later piece of a split repeat, so a new move would play before the cut, out of sight. Undo the split and add the move first, or in one edit set its repeat without startFrame and its keyframes to ones that fit this piece, to start the copies again here.`,
    );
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

// The entrance's last frame and the exit's first frame (-1 frames when a side is "none"), on the
// first copy's clock: `spread` frames stay free at the end for the last copy to finish.
function presetWindows(
  entrance: MotionPresetChoice,
  exit: MotionPresetChoice,
  rate: FrameRate,
  length: number,
  spread: number,
): { inFrames: number; exitStart: number } {
  const inFrames = entrance === "none" ? -1 : motionPresetFrames(entrance, rate);
  const outFrames = exit === "none" ? -1 : motionPresetFrames(exit, rate);
  if (inFrames >= 0 && outFrames >= 0 && inFrames + outFrames + spread > length - 1) {
    throw new CommandError(
      "invalid_command",
      `The ${entrance} entrance and ${exit} exit need ${inFrames + outFrames + spread + 1} frames; the item has ${length}. Lengthen the item or set entrance or exit to "none".${spreadHint(spread)}`,
    );
  }
  const frames = Math.max(inFrames, outFrames);
  if (spread > 0 && frames >= 0 && frames + spread > length - 1) {
    throw new CommandError(
      "invalid_command",
      `The ${inFrames >= 0 ? `${entrance} entrance` : `${exit} exit`} needs ${frames + spread + 1} frames; the item has ${length}. Lengthen the item or pick a shorter preset.${spreadHint(spread)}`,
    );
  }
  return { inFrames, exitStart: length - spread - 1 - outFrames };
}

// The mask (and mask size, maskInvert and maskStill resets) a wipe needs, before its keys are set.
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
        item.maskStill
          ? `${wipe} replaces this item's still mask, but the mask has its own size keys. Remove its maskScalePermille keys first.`
          : `This item's other wipe uses a different mask than ${wipe}. Use the same wipe for both, or set that one to "none" first.`,
      );
    }
    commands.push({ type: "setProperty", target: "item", id: item.id, key: "mask", value: mask });
  }
  // A wipe reveals the inside of a mask that rides the item, so both switches go in the same undo step.
  for (const key of ["maskInvert", "maskStill"] as const)
    if (item[key])
      commands.push({ type: "setProperty", target: "item", id: item.id, key, value: undefined });
  // Later moves find this wipe by its landing on the item's own size, so the old mask's size goes too.
  const full = IDENTITY_TRANSFORM.maskScalePermille;
  if ((item.transform.maskScalePermille ?? full) !== full) {
    const value = { ...item.transform, maskScalePermille: full };
    commands.push({ type: "setProperty", target: "item", id: item.id, key: "transform", value });
  }
  return commands;
}

// The item's transform at an offset, rounded to whole units so preset keys land on it.
export function restAt(item: PictureItem, offset: number): Transform {
  // drift is its own layer: sampled here, it would be keyed and then applied a second time.
  const t = transformAt({ ...item, drift: undefined }, item.range.in.value + offset);
  const out = { ...t };
  for (const p of TRANSFORM_PROPERTIES) {
    const v = t[p];
    if (v !== undefined) out[p] = Math.round(v);
  }
  return out;
}

// A wipe swaps in a mask that only covers the item at full size, so the old mask's size is no rest.
function wipeRestAt(item: PictureItem, offset: number): Transform {
  return {
    ...restAt(item, offset),
    maskScalePermille: IDENTITY_TRANSFORM.maskScalePermille,
  };
}

// Mask keys that never reach full size, scaled so the size they hold longest becomes full: a wipe
// kept at the item's other end then meets the new one without the mask creeping between them.
function withFullMaskKeys(item: PictureItem): PictureItem {
  const full = IDENTITY_TRANSFORM.maskScalePermille;
  const own = (item.keyframes ?? []).filter((k) => k.property === "maskScalePermille");
  const top = Math.max(0, ...own.map((k) => k.value));
  if (top === 0 || top >= full) return item;
  const length = item.range.out.value - item.range.in.value;
  let held = { value: top, frames: 0 };
  for (let i = 0; i <= own.length; i++) {
    const [left, right] = [own[i - 1], own[i]];
    const value = (left ?? right)!.value;
    const frames = (right?.frame ?? length - 1) - (left?.frame ?? 0);
    if (value > 0 && value === (right ?? left)!.value && frames > held.frames)
      held = { value, frames };
  }
  const keyframes = item.keyframes!.map((k) =>
    k.property === "maskScalePermille"
      ? { ...k, value: Math.round((k.value * full) / held.value) }
      : k,
  );
  return { ...item, keyframes };
}

// Marked keys say which move they belong to. The guesses below (entranceLandings, settledKey,
// morphLanding, exitShapes) are only for unmarked keys: older saves and keys set by hand.
function markedLandings(item: PictureItem): Map<TransformProperty, Keyframe> {
  return new Map((item.keyframes ?? []).filter(isEntering).map((k) => [k.property, k]));
}

// The item without its marked entrance; each landing key stays while it still sets a value.
function withoutMarkedEntrance(item: PictureItem): PictureItem {
  const all = item.keyframes ?? [];
  const landings = markedLandings(item);
  // A morph never hides its item, so it is not part of the wait.
  landings.delete("morphPermille");
  const base = transformAt({ ...item, keyframes: [], drift: undefined }, 0);
  const keyframes = all.flatMap((k): Keyframe[] => {
    const landing = landings.get(k.property);
    if (!landing || k.frame > landing.frame) return [k];
    if (k !== landing) return [];
    if (k.move === "both") return [{ ...k, move: "out" }];
    const rests = k.value === (base[k.property] ?? IDENTITY_TRANSFORM[k.property]);
    const alone = !all.some((o) => o.property === k.property && o.frame > k.frame);
    return rests && alone ? [] : [unmarked(k)];
  });
  return { ...item, keyframes };
}

const NEVER_ENTRANCE: ReadonlySet<Keyframe["property"]> = new Set([
  "countPermille",
  "pathPermille",
  "flowPermille",
  "glowPermille",
  "drawStartPermille",
  "lettersPermille",
  "textPathPermille",
  "formPermille",
] as const);

// Per property keyed away from rest at frame 0: the first frame it is back on rest.
function entranceLandings(item: PictureItem): Map<Keyframe["property"], number> {
  const landings = new Map<Keyframe["property"], number>();
  const still = transformAt({ ...item, keyframes: [], drift: undefined }, 0);
  for (const property of TRANSFORM_PROPERTIES) {
    // No preset writes these, so their keys are never an old entrance.
    if (NEVER_ENTRANCE.has(property)) continue;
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

// A delayed pattern hides its item from frame 0. A new entrance replaces that whole move, or the
// old hold would keep the item hidden past its new start.
export function withoutHeldEntrance(item: PictureItem): PictureItem {
  const [first, held] = item.keyframes?.filter((k) => k.property === "opacityPermille") ?? [];
  const marked = markedLandings(item).get("opacityPermille");
  // Two zero keys (or one, for a one-frame wait): a wait, not a fade-in from 0.
  // At frame 1 only a jump straight to rest is a wait; a part-way value is a fade.
  const rest =
    marked?.value ?? transformAt({ ...item, keyframes: [], drift: undefined }, 0).opacityPermille;
  const shows = held?.frame === 1 && held.value === rest;
  if (first?.frame !== 0 || first.value !== 0 || (held?.value !== 0 && !shows)) return item;
  if (marked) return withoutMarkedEntrance(item);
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

// Past a landing on `top`, a springy easing can dip and come back: the key where that settles.
// Dips are smaller than the move and follow the landing closely; an exit never comes back.
function settledKey(own: readonly Keyframe[], landed: number, move: number): Keyframe {
  const top = own[landed]!.value;
  const longestHold = 2 * (own[landed]!.frame - own[0]!.frame);
  let settled = landed;
  for (let i = landed + 1; i < own.length; i++) {
    const [left, key] = [own[i - 1]!, own[i]!];
    if (left.easing !== "linear" || Math.abs(key.value - top) >= move) break;
    if (left.value === top && key.value === top && key.frame - left.frame > longestHold) break;
    if (key.value === top && left.value !== top) settled = i;
  }
  return own[settled]!;
}

// The climb from 0 through every form a morph run played, up to its highest value. A springy easing
// may dip under a form it has reached, but not back to the one before.
function morphLanding(own: readonly Keyframe[]): Keyframe | undefined {
  if (own[0]?.value !== 0) return undefined;
  let top = 0;
  for (let i = 1; i < own.length; i++) {
    const [left, key] = [own[i - 1]!, own[i]!];
    const form = Math.floor(own[top]!.value / 1000) * 1000;
    const climbs = key.value >= left.value || (form > 0 && key.value > form - 1000);
    if (left.easing !== "linear" || !climbs) break;
    if (key.value > own[top]!.value) top = i;
  }
  return top === 0 ? undefined : settledKey(own, top, 1000);
}

// Per property, the key an earlier run landed on: its mark says so. Without marks, runs are known by
// their linear keys, so a move keyed by hand with another easing is not taken for one.
function runLandings(item: PictureItem): Map<TransformProperty, Keyframe> {
  const ownKeys = (property: TransformProperty) =>
    (item.keyframes ?? []).filter((k) => k.property === property);
  const landings = markedLandings(item);
  const lastFrame = item.range.out.value - item.range.in.value - 1;
  for (const [property, frame] of entranceLandings(item)) {
    if (property === "morphPermille" || landings.has(property)) continue;
    const own = ownKeys(property);
    // A straight ramp over the whole item is a slow zoom or pan, not an entrance.
    if (own.length === 2 && frame >= lastFrame) continue;
    const landed = own.findIndex((k) => k.frame === frame);
    if (own.slice(0, landed).some((k) => k.easing !== "linear")) continue;
    const move = Math.abs(own[0]!.value - own[landed]!.value);
    landings.set(property, settledKey(own, landed, move));
  }
  const morph = landings.has("morphPermille") ? undefined : morphLanding(ownKeys("morphPermille"));
  if (morph) landings.set("morphPermille", morph);
  return landings;
}

// The item without those earlier runs. Each landing key moves to `end`, where the new run lands, so
// the rest value and the easing out of it carry over; a later key already before `end` replaces it.
function withoutRuns(
  item: PictureItem,
  landings: ReadonlyMap<TransformProperty, Keyframe>,
  end: number,
): PictureItem {
  const all = item.keyframes ?? [];
  const kept = all.filter((k) => !landings.has(k.property));
  for (const [property, landed] of landings) {
    const later = all.filter((k) => k.property === property && k.frame > landed.frame);
    let landing = landed;
    if (landed.move === "both" && landed.frame > end) {
      // The exit keeps its first key; only the entrance lands sooner.
      later.unshift({ ...landed, move: "out" });
      landing = { ...landed, move: "in" };
    }
    // Keys that only hold the landing go too, up to `end` or when nothing follows them.
    const moves = later.findIndex((k) => k.value !== landing.value);
    const from = moves < 0 ? later.length : later.findIndex((k, i) => i === moves || k.frame > end);
    const rest = later.slice(from);
    const last = later[from - 1] ?? landing;
    if (!rest.some((k) => k.frame <= end)) kept.push({ ...last, frame: end });
    kept.push(...rest);
  }
  return { ...item, keyframes: kept.sort((a, b) => a.frame - b.frame) };
}

type EntranceWindow = { end: number; hides: boolean; wipe: boolean };

// Every entrance, pattern or preset, goes through here, so none can meet leftovers of an earlier
// one: the item without the moves the new keys replace, and those keys, landing on `end`.
export function replaceEntrance(
  original: PictureItem,
  { end, hides, wipe }: EntranceWindow,
  keysFor: (rest: Transform) => Keyframe[],
): { item: PictureItem; keys: Keyframe[] } {
  const past = runLandings(original);
  const shown = hides ? withoutHeldEntrance(original) : original;
  const rest = (wipe ? wipeRestAt : restAt)(withoutRuns(shown, past, end), end);
  const keys = keysFor(rest).map((k): Keyframe => ({ ...k, move: "in" }));
  // Only what this move keys is replaced; another entrance's properties stay.
  const keyed = new Set(keys.map((k) => k.property));
  const replaced = new Map([...past].filter(([property]) => keyed.has(property)));
  const cleared = withoutRuns(shown, replaced, end);
  return { item: wipe ? withFullMaskKeys(cleared) : cleared, keys };
}

export type ExitOptions = Omit<Parameters<typeof motionPresetKeyframes>[1], "rest" | "direction">;

const exitKeys = (name: MotionPresetName, item: PictureItem, offset: number, o: ExitOptions) =>
  motionPresetKeyframes(name, {
    ...o,
    rest: (presetMask(name) ? wipeRestAt : restAt)(item, offset),
    direction: "out",
  }).filter((k) => keyRenders(item, k));

// Per property without marks, the frame an earlier preset's exit starts on. Only presets make exits,
// so one is known by its exact keys and a slow push to the item's end is never taken for one.
function exitShapes(item: PictureItem, o: ExitOptions): Map<TransformProperty, number> {
  const starts = new Map<TransformProperty, number>();
  const shape = (keys: readonly Keyframe[]) => keys.map((k) => `${k.frame}=${k.value}`).join(" ");
  for (const name of MOTION_PRESET_NAMES) {
    const start = o.length - 1 - motionPresetFrames(name, o.rate);
    if (start < 0) continue;
    const keys = exitKeys(name, item, start, o);
    for (const property of new Set(keys.map((k) => k.property))) {
      const of = (list: readonly Keyframe[]) =>
        list.filter((k) => k.property === property && k.frame >= start);
      if (shape(of(keys)) === shape(of(item.keyframes ?? []))) starts.set(property, start);
    }
  }
  return starts;
}

function exitStarts(item: PictureItem, o: ExitOptions): Map<TransformProperty, number> {
  const marked = (item.keyframes ?? []).filter(isLeaving).reverse();
  return new Map([...exitShapes(item, o), ...marked.map((k) => [k.property, k.frame] as const)]);
}

// A key once the exit starting on `start` is gone: its first key stays, as the pose it left from.
function withoutExit(k: Keyframe, start: number, marked: boolean): Keyframe[] {
  if (k.frame > start) return marked && k.move !== "out" ? [k] : [];
  if (k.move === "both") return [{ ...k, move: "in" }];
  return [k.move === "out" ? unmarked(k) : k];
}

// The item without its earlier exits, or without them on `only` some properties.
export function withoutExits(
  item: PictureItem,
  o: ExitOptions,
  only?: ReadonlySet<TransformProperty>,
): PictureItem {
  if (!item.keyframes) return item;
  const past = exitStarts(item, o);
  const marked = new Set(item.keyframes.filter(isLeaving).map((k) => k.property));
  const keyframes = item.keyframes.flatMap((k) => {
    const start = past.get(k.property);
    if (start === undefined || (only && !only.has(k.property))) return [k];
    return withoutExit(k, start, marked.has(k.property));
  });
  return { ...item, keyframes };
}

type ExitMove = {
  readonly exitStart: number;
  readonly wipe: boolean;
  readonly keysFor: (cleared: PictureItem, rest: Transform) => Keyframe[];
};

// As replaceEntrance, for the exit starting on `exitStart`. A slide out has place keys only, so any
// new exit clears those; "all" clears every earlier exit, one that would hide the item too.
export function replaceExit(
  item: PictureItem,
  o: ExitOptions,
  clear: "keyed" | "all",
  { exitStart, wipe, keysFor }: ExitMove,
): { item: PictureItem; keys: Keyframe[] } {
  const plain = withoutExits(item, o);
  const keys = keysFor(plain, restAt(plain, exitStart)).map((k): Keyframe => ({
    ...k,
    move: "out",
  }));
  const keyed = new Set(keys.map((k) => k.property));
  keyed.add("positionXPermille").add("positionYPermille");
  const cleared = clear === "all" ? plain : withoutExits(item, o, keyed);
  return { item: wipe ? withFullMaskKeys(cleared) : cleared, keys };
}

// Only graphics items have strokes to draw on and the other graphics-only properties.
function keyRenders(item: PictureItem, k: Keyframe): boolean {
  return item.kind === "graphics" || !isGraphicsOnly(k.property);
}

// The first frame of the longest run with size and place at rest (the later one on a tie): where
// drift starts, so an entrance's moving frames stay as they are.
export function restStart(item: PictureItem): number {
  const start = item.range.in.value;
  const plain = { ...item, drift: undefined };
  const still = transformAt({ ...plain, keyframes: [] }, 0);
  const keys = [
    "positionXPermille",
    "positionYPermille",
    "scaleXPermille",
    "scaleYPermille",
  ] as const;
  let best = { from: 0, to: -1 };
  let from: number | undefined;
  for (let frame = 0; frame < item.range.out.value - start; frame++) {
    const now = transformAt(plain, start + frame);
    if (!keys.every((p) => Math.round(now[p]) === Math.round(still[p]))) {
      from = undefined;
      continue;
    }
    from ??= frame;
    if (frame - from >= best.to - best.from) best = { from, to: frame };
  }
  return best.from;
}

// An existing drift moves to start after new entrance keys land, never earlier than it did.
export function driftAfter(item: PictureItem, keyframes: Keyframe[]): Command[] {
  const { drift } = item;
  if (!drift) return [];
  const startFrame = Math.max(drift.startFrame, restStart({ ...item, keyframes }));
  if (startFrame === drift.startFrame) return [];
  const value = { ...drift, startFrame, endFrame: Math.max(drift.endFrame, startFrame + 1) };
  return [{ type: "setProperty", target: "item", id: item.id, key: "drift", value }];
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
  const drawable = item.kind === "graphics" && item.layers.some(hasVisibleStroke);
  assertChoicesFit(item, choice, drawable);
  const entrance = pickChoice(choice.entrance, style.motion.entrance, item, drawable);
  const exit = pickChoice(choice.exit, style.motion.exit, item, drawable);
  const length = item.range.out.value - item.range.in.value;
  const spread = repeatSpread(item);
  const windows = presetWindows(entrance, exit, sequence.rate, length, spread);
  const base = { box, frame, rate: sequence.rate, length: length - spread };
  let enter: Keyframe[] = [];
  let leave: Keyframe[] = [];
  // First, or the exit would rest on a pose the old entrance is still moving through.
  if (entrance !== "none") item = withoutHeldEntrance(item);
  if (exit !== "none") {
    const { exitStart } = windows;
    ({ item, keys: leave } = replaceExit(item, base, "keyed", {
      exitStart,
      wipe: !!presetMask(exit),
      keysFor: (cleared) => exitKeys(exit, cleared, exitStart, base),
    }));
  }
  if (entrance !== "none") {
    const window = { end: windows.inFrames, hides: true, wipe: !!presetMask(entrance) };
    ({ item, keys: enter } = replaceEntrance(item, window, (rest) =>
      motionPresetKeyframes(entrance, { ...base, rest, direction: "in" }).filter((k) =>
        keyRenders(item, k),
      ),
    ));
  }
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
  const existing = item.keyframes ?? [];
  const keys = mergeKeys(existing, enter, leave, windows.inFrames, windows.exitStart);
  commands.push({
    type: "setProperty",
    target: "item",
    id: item.id,
    key: "keyframes",
    value: keys,
  });
  if (entrance !== "none") commands.push(...driftAfter(item, keys));
  return commands;
}
