// Named motion patterns learned from the replicas (docs/research/style-system.md): how things move,
// with no colour or type. Every number is a default; the style's motionFeel replaces it and a call
// argument replaces both.
import { CommandError, type Command } from "./commands";
import { hasVisibleStroke } from "./draw-shape";
import { EASING_HELP, parseEasing } from "./motion";
import { exitCommands, type ExitDirection, type PictureSizes } from "./motion-exits";
import type { MotionPresetData } from "./motion-preset-data";
import { framesFor, presetDataKeyframes, type PixelBox } from "./motion-preset-pose";
import {
  driftAfter,
  findPictureItem,
  mergeKeys,
  pictureBox,
  replaceEntrance,
  restAt,
  restStart,
  type PictureItem,
  wipeCommands,
} from "./motion-presets";
import { repeatSpread, spreadHint } from "./repeat";
import type { JobEasing, ReadonlyStylePreset } from "./style-preset";
import type { Sequence, Transform } from "./timeline";
import { MAX_KEYFRAMES, morphForms, type Drift } from "./timeline-items";

type MotionPattern = {
  readonly source: string;
  // "item": fills the rest of the item.
  readonly seconds: number | "item";
  readonly easing: string;
  // Start size (build, snap, settle) or end size (drift), permille of rest.
  readonly scalePermille?: number;
  readonly turnDegrees?: number;
};

// Median gap between starts and overlap left at the next start, over the three replicas.
const STAGGER = { gapSeconds: 0.13, overlap: 0.67 } as const;

const MOTION_PATTERNS = {
  build: {
    source:
      "LOOK-23 re-run of the LOOK-20 inputs (move length, stagger measured); start size by eye",
    seconds: 0.67,
    easing: "easeOut",
    scalePermille: 800,
  },
  drawBuild: {
    source: "LOOK-20 build scripts: draw-on length and stroke stagger by eye",
    seconds: 1.5,
    easing: "easeInOut",
  },
  snap: {
    source: "LOOK-20 LoL mark (turn, size and landing time measured)",
    seconds: 0.27,
    easing: "easeOut",
    scalePermille: 1_500,
    turnDegrees: 180,
  },
  settle: {
    source: "LOOK-20 build scripts (zoom 1.27 to 1.0 in 0.67 s)",
    seconds: 0.67,
    easing: "easeOut",
    scalePermille: 1_270,
  },
  drift: {
    source: "amount untested; the hold on the last 1 frame in 5 is from the LOOK-20 LoL reference",
    seconds: "item",
    easing: "linear",
    scalePermille: 1_060,
  },
  wipe: {
    source: "LOOK-20 circle and chevron wipes (0.25-1.7 s measured); rect untested",
    seconds: 0.4,
    easing: "easeInOut",
  },
  morph: {
    source: "LOOK-20 LoL mark morph (measured)",
    seconds: 0.25,
    easing: "easeOut",
  },
  leave: {
    source: "docs/research/pacing.md: clip 21's window and ring (measured); length by eye",
    seconds: 0.5,
    easing: "cubicBezier(0.3,0,0.8,0.15)",
  },
  windUp: {
    source: "docs/research/pacing.md: clip 18's dot, by shape only",
    seconds: 0.5,
    easing: "cubicBezier(0.36,0,0.66,-0.3)",
  },
} as const satisfies Record<string, MotionPattern>;

export type MotionPatternName = keyof typeof MOTION_PATTERNS;
export const MOTION_PATTERN_NAMES = Object.keys(MOTION_PATTERNS) as [
  MotionPatternName,
  ...MotionPatternName[],
];

type ExitName = "leave" | "windUp";
const isExit = (pattern: MotionPatternName): pattern is ExitName =>
  pattern === "leave" || pattern === "windUp";
const NOT_EXITS = MOTION_PATTERN_NAMES.filter((name) => !isExit(name));

// The style easing each pattern takes. A drift is a hold: an overshooting one would bounce its zoom
// back. A wind-up is its curve: any other would lose the pull back.
const STYLE_EASING: Record<MotionPatternName, JobEasing | undefined> = {
  build: "arriveEasing",
  snap: "arriveEasing",
  settle: "arriveEasing",
  drawBuild: "travelEasing",
  wipe: "travelEasing",
  morph: "travelEasing",
  drift: undefined,
  leave: "leaveEasing",
  windUp: undefined,
};

// drawBuild: each stroke starts once the last drew this much.
const STROKE_STAGGER = 300;
// drift: how far it pans (box widths) and the share of its time it moves before holding.
const DRIFT_PAN = 0.02;
const DRIFT_MOVE_SHARE = 0.8;

export type MotionPatternOverrides = {
  seconds?: number | undefined;
  easing?: string | undefined;
  gapSeconds?: number | undefined;
  overlap?: number | undefined;
  delaySeconds?: number | undefined;
  scalePermille?: number | undefined;
  turnDegrees?: number | undefined;
  // wipe only.
  shape?: "circle" | "chevron" | "rect" | undefined;
  // drawBuild only.
  stagger?: number | undefined;
  // leave and windUp only.
  toward?: ExitDirection | undefined;
};

const TAKES: Partial<Record<keyof MotionPatternOverrides, readonly MotionPatternName[]>> = {
  scalePermille: ["build", "snap", "settle", "drift"],
  turnDegrees: ["build", "snap", "settle"],
  shape: ["wipe"],
  stagger: ["drawBuild"],
  toward: ["leave", "windUp"],
  // An exit ends on the cut, and its items leave together.
  gapSeconds: NOT_EXITS,
  overlap: NOT_EXITS,
  delaySeconds: NOT_EXITS,
};

function fail(message: string): never {
  throw new CommandError("invalid_command", message);
}

function assertFits(pattern: MotionPatternName, item: PictureItem): void {
  const shapes = item.kind === "graphics" ? item.layers.filter((l) => l.kind === "shape") : [];
  if (pattern === "drawBuild" && !shapes.some(hasVisibleStroke))
    fail(
      `drawBuild draws shape strokes; item ${item.id} has none. Add a stroked shape layer, or use build.`,
    );
  if (pattern === "wipe" && item.kind !== "graphics")
    fail(
      `wipe masks graphics layers; item ${item.id} is a ${item.kind} item. Put the content in a graphics item.`,
    );
  if (pattern === "morph" && !shapes.some((l) => l.morphTo))
    fail(`morph needs a shape layer with morphTo; item ${item.id} has none. Set morphTo first.`);
}

// Moves the pattern plays one after another on an item: morph plays every form of its longest list.
const legsOf = (pattern: MotionPatternName, item: PictureItem): number =>
  pattern === "morph" && item.kind === "graphics"
    ? Math.max(1, ...item.layers.map((l) => (l.kind === "shape" ? morphForms(l).length : 0)))
    : 1;

const REVEAL_TRACKS: Partial<Record<MotionPatternName, "draw" | "mask" | "morph">> = {
  drawBuild: "draw",
  wipe: "mask",
  morph: "morph",
};

// The start pose of an entrance, as preset data with one segment per landing (its time in seconds).
function entranceData(
  pattern: MotionPatternName,
  landings: readonly number[],
  easing: string,
  o: MotionPatternOverrides,
): MotionPresetData {
  const d: MotionPattern = MOTION_PATTERNS[pattern];
  const seconds = landings.at(-1)!;
  const track = (from: number, to: number) =>
    [
      [0, from, easing],
      [seconds, to],
    ] as const;
  const base = { source: d.source, duration: seconds };
  const reveal = REVEAL_TRACKS[pattern];
  if (reveal)
    return {
      ...base,
      tracks: {
        [reveal]: [[0, 0, easing], ...landings.map((t, i) => [t, i + 1, easing] as const)],
      },
    };
  const scale = (o.scalePermille ?? d.scalePermille ?? 1_000) / 1_000;
  const turn = o.turnDegrees ?? d.turnDegrees ?? 0;
  return {
    ...base,
    tracks: {
      scale: track(scale, 1),
      rotation: track(turn, 0),
      ...(pattern === "build" ? { opacity: track(0, 1) } : {}),
    },
  };
}

// A fixed pan direction per item, so neighbours don't drift in step.
function panOf(itemId: string): { x: number; y: number } {
  let hash = 0;
  for (const c of itemId) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  const angle = ((hash % 8) / 8) * 2 * Math.PI;
  return { x: Math.cos(angle) * DRIFT_PAN, y: Math.sin(angle) * DRIFT_PAN };
}

// The drift over `box`, zooming about its centre.
function driftOf(
  item: PictureItem,
  box: PixelBox,
  frame: { width: number; height: number },
  rest: Transform,
  d: Pick<Drift, "startFrame" | "endFrame" | "easing" | "scalePermille">,
): Drift {
  const { width: W, height: H } = frame;
  const pan = panOf(item.id);
  const angle = (rest.rotationMilliDegrees / 180_000) * Math.PI;
  const sx = rest.scaleXPermille / 1000;
  const sy = rest.scaleYPermille / 1000;
  // Scale then turn, as drawn; dividing by the scale again because sampling multiplies it back.
  const cx = (box.x + box.width / 2 - W / 2) * sx;
  const cy = (box.y + box.height / 2 - H / 2) * sy;
  const permille = (px: number, size: number) => Math.round((px / size) * 1000) || 0;
  return {
    ...d,
    xPermille: permille((pan.x * box.width * rest.scaleXPermille) / 1000, W),
    yPermille: permille((pan.y * box.height * rest.scaleYPermille) / 1000, H),
    pivotXPermille: permille((Math.cos(angle) * cx - Math.sin(angle) * cy) / sx, W),
    pivotYPermille: permille((Math.sin(angle) * cx + Math.cos(angle) * cy) / sy, H),
  };
}

function assertTakes(pattern: MotionPatternName, overrides: MotionPatternOverrides): void {
  for (const [key, takers] of Object.entries(TAKES)) {
    if (overrides[key as keyof MotionPatternOverrides] !== undefined && !takers.includes(pattern))
      fail(`${key} applies to ${takers.join(", ")}, not ${pattern}. Drop it.`);
  }
}

function easingFor(
  pattern: MotionPatternName,
  overrides: MotionPatternOverrides,
  feel: ReadonlyStylePreset["motionFeel"],
): string {
  const job = STYLE_EASING[pattern];
  const styled = job && (feel[job] ?? feel.easing);
  const easing = overrides.easing ?? styled ?? MOTION_PATTERNS[pattern].easing;
  if (parseEasing(easing) === undefined) fail(`Unknown easing "${easing}". Use ${EASING_HELP}.`);
  return easing;
}

function itemsFor(
  sequence: Sequence,
  itemIds: readonly string[],
  pattern: MotionPatternName,
): PictureItem[] {
  if (itemIds.length === 0) fail("Give at least one item id.");
  if (new Set(itemIds).size !== itemIds.length) fail("Item ids repeat; list each item once.");
  const items = itemIds.map((id) => findPictureItem(sequence, id));
  for (const item of items) assertFits(pattern, item);
  return items;
}

const lengthOf = (item: PictureItem) => item.range.out.value - item.range.in.value;

// Frames kept free so a repeated item's last copy lands too. A drift is a hold: cut short, it is fine.
const spreadOf = (pattern: MotionPatternName, item: PictureItem) =>
  pattern === "drift" ? 0 : repeatSpread(item);

// The move's length before it is turned into frames; "item" fills the rest of the item.
function moveLength(
  pattern: MotionPatternName,
  overrides: MotionPatternOverrides,
  feel: ReadonlyStylePreset["motionFeel"],
): number | "item" {
  if (overrides.seconds !== undefined) return overrides.seconds;
  const d: MotionPattern = MOTION_PATTERNS[pattern];
  if (d.seconds === "item" || feel.moveSeconds === undefined) return d.seconds;
  // moveSeconds is a build's length; other patterns scale with it, so a snap stays quick.
  return (d.seconds * feel.moveSeconds) / MOTION_PATTERNS.build.seconds;
}

type Timing = {
  readonly chosen: number | "item";
  // Frames: one leg of the move, the wait before the first item, and between item starts.
  readonly spanOf: number;
  readonly delay: number;
  readonly step: number;
};

function timingOf(
  rate: Sequence["rate"],
  items: readonly PictureItem[],
  pattern: MotionPatternName,
  overrides: MotionPatternOverrides,
  feel: ReadonlyStylePreset["motionFeel"],
): Timing {
  const fps = rate.numerator / rate.denominator;
  const frames = (seconds: number) => Math.round(seconds * fps);
  const delay = frames(overrides.delaySeconds ?? 0);
  const chosen = moveLength(pattern, overrides, feel);
  // drift filling the item needs room for its two keys.
  const spanOf = chosen === "item" ? 2 : Math.max(1, framesFor(chosen, rate));
  const legs = items.map((item) => legsOf(pattern, item));
  const moveSeconds =
    chosen === "item" ? (lengthOf(items[0]!) - 1) / fps : chosen * Math.min(...legs);
  const overlap = overrides.overlap ?? feel.overlap ?? STAGGER.overlap;
  const gap = overrides.gapSeconds ?? feel.gapSeconds ?? STAGGER.gapSeconds;
  const wanted = Math.max(0, frames(Math.min(gap, (1 - overlap) * moveSeconds)));
  const step = fitStep(
    items,
    wanted,
    (i) => spanOf * legs[i]! + delay + spreadOf(pattern, items[i]!),
  );
  return { chosen, spanOf, delay, step };
}

// Shrink the step until the last move still fits its item.
function fitStep(
  items: readonly PictureItem[],
  wanted: number,
  needed: (index: number) => number,
): number {
  const first = items[0]!.range.in.value;
  return items.reduce((step, item, i) => {
    if (i === 0) return step;
    const room = lengthOf(item) - 1 - needed(i) + item.range.in.value - first;
    return Math.max(0, Math.min(step, Math.floor(room / i)));
  }, wanted);
}

type Run = Timing & {
  readonly pattern: MotionPatternName;
  readonly overrides: MotionPatternOverrides;
  readonly style: ReadonlyStylePreset;
  readonly easing: string;
  readonly rate: Sequence["rate"];
  readonly frame: { readonly width: number; readonly height: number };
  // Timeline frame the first item starts on.
  readonly first: number;
};

// One item's move, in frames from the item's start.
type Move = {
  readonly item: PictureItem;
  readonly box: PixelBox;
  readonly start: number;
  readonly span: number;
  readonly end: number;
};

// Entrances hide until their turn; drift and morph stay visible.
const hides = (pattern: MotionPatternName) => pattern !== "drift" && pattern !== "morph";

function moveOf(run: Run, item: PictureItem, index: number): Move {
  const { pattern, chosen, spanOf, frame } = run;
  const length = lengthOf(item);
  // drift starts once the entrance has landed.
  const landed = pattern === "drift" ? restStart(item) : 0;
  // How long after its own start the item must wait for its turn.
  const wait = run.delay + Math.max(0, run.first + index * run.step - item.range.in.value);
  const start = Math.max(landed, wait);
  const span =
    chosen === "item" ? Math.max(spanOf, length - 1 - start) : spanOf * legsOf(pattern, item);
  const end = start + span;
  const spread = spreadOf(pattern, item);
  if (end + spread > length - 1)
    fail(
      `The ${pattern} move on item ${item.id} needs ${end + spread + 1} frames; the item has ${length}. Lengthen the item, or lower seconds or delaySeconds.${spreadHint(spread)}`,
    );
  const box = pictureBox(item, frame.width, frame.height, run.style);
  return { item, box, start, span, end };
}

function setItem(item: PictureItem, key: string, value: unknown): Command {
  return { type: "setProperty", target: "item", id: item.id, key, value } as Command;
}

// The item's keys without any drift saved as keys (marked by this easing), which would otherwise
// stack under the new one.
function withoutKeyedDrift(item: PictureItem): PictureItem["keyframes"] {
  const all = item.keyframes;
  const keys = all?.filter((k) => k.easing !== "linear ");
  // Keys added since (an exit) start on the drifted pose, which would then drift twice.
  const baked = keys?.find((k) =>
    all!.some(
      (old) =>
        old.easing === "linear " &&
        old.property === k.property &&
        old.value === k.value &&
        old.frame < k.frame,
    ),
  );
  if (baked)
    fail(
      `Item ${item.id} has keys from frame ${baked.frame} built on an earlier drift, which would apply twice. Remove its position and scale keys from that frame (or undo the exit), run drift, then apply the exit again.`,
    );
  return keys;
}

function driftCommands(run: Run, { item, box, start, span }: Move): Command[] {
  const feel = run.style.motionFeel;
  const moveShare = feel.holdShare === undefined ? DRIFT_MOVE_SHARE : 1 - feel.holdShare;
  const drift = driftOf(item, box, run.frame, restAt(item, start), {
    startFrame: start,
    endFrame: start + Math.max(1, Math.round(span * moveShare)),
    easing: run.easing,
    scalePermille: run.overrides.scalePermille ?? MOTION_PATTERNS.drift.scalePermille,
  });
  const keys = withoutKeyedDrift(item);
  const set = setItem(item, "drift", drift);
  return keys && keys.length !== item.keyframes!.length
    ? [setItem(item, "keyframes", keys), set]
    : [set];
}

function wipeSetup(run: Run, { item, box, end }: Move): Command[] {
  const wipe = `${run.overrides.shape ?? "circle"}Wipe` as const;
  const windows = { inFrames: end, exitStart: lengthOf(item) };
  const commands = wipeCommands(item, wipe, "none", windows, box, run.frame);
  if (item.kind === "graphics" && item.motionBlur !== false)
    commands.push(setItem(item, "motionBlur", false));
  return commands;
}

function strokeSetup(run: Run, { item }: Move): Command[] {
  const stagger = run.overrides.stagger ?? STROKE_STAGGER;
  if (item.kind !== "graphics" || item.drawStaggerPermille === stagger) return [];
  return [setItem(item, "drawStaggerPermille", stagger)];
}

// What a pattern sets on the item besides its keys.
const SETUP: Partial<Record<MotionPatternName, (run: Run, move: Move) => Command[]>> = {
  wipe: wipeSetup,
  drawBuild: strokeSetup,
};

function entranceCommands(run: Run, move: Move): Command[] {
  const { pattern, rate, frame } = run;
  const { box, start, span, end } = move;
  const length = lengthOf(move.item);
  const hidden = hides(pattern);
  // Computed as presetDataKeyframes computes its sample times, so stepped easings land on the frame.
  const legs = legsOf(pattern, move.item);
  const landings = Array.from(
    { length: legs },
    (_, i) => ((((i + 1) * span) / legs) * rate.denominator) / rate.numerator,
  );
  const data = entranceData(pattern, landings, run.easing, run.overrides);
  const { item, keys } = replaceEntrance(
    move.item,
    { end, hides: hidden, wipe: pattern === "wipe" },
    (rest) =>
      presetDataKeyframes(data, {
        direction: "in",
        box,
        frame,
        rate,
        length,
        rest,
        start,
        hidden,
      }),
  );
  const setup = SETUP[pattern]?.(run, { ...move, item }) ?? [];
  const merged = mergeKeys(item.keyframes ?? [], keys, [], end, length, hidden ? 0 : start);
  if (merged.length > MAX_KEYFRAMES)
    fail(
      `The ${pattern} move on item ${item.id} needs ${merged.length} keyframes; an item holds ${MAX_KEYFRAMES}. Lower seconds, or use drift for a long move.`,
    );
  return [...setup, setItem(item, "keyframes", merged), ...driftAfter(item, merged)];
}

function leaveCommands(
  sequence: Sequence,
  items: readonly PictureItem[],
  name: ExitName,
  overrides: MotionPatternOverrides,
  style: ReadonlyStylePreset,
  sizes: PictureSizes,
): Command[] {
  const feel = style.motionFeel;
  const curve = parseEasing(easingFor(name, overrides, feel))!;
  // The single style easing is written for arrivals (fast, then soft): backwards it suits an exit.
  const backwards =
    name === "leave" &&
    overrides.easing === undefined &&
    feel.leaveEasing === undefined &&
    feel.easing !== undefined;
  const exit = {
    name,
    seconds: moveLength(name, overrides, feel) as number,
    toward: overrides.toward ?? "left",
    ease: backwards ? (time: number) => 1 - curve(1 - time) : curve,
  };
  return exitCommands(sequence, items, exit, { style, sizes });
}

// Commands applying one pattern to the items, in the order given, as one undo step. Items start
// `gapSeconds` apart (less when the overlap or an item's length asks for it); keys outside each
// item's move stay. `sizes` lets exits see past the padding around footage.
export function motionPatternCommands(
  sequence: Sequence,
  itemIds: readonly string[],
  pattern: MotionPatternName,
  overrides: MotionPatternOverrides,
  style: ReadonlyStylePreset,
  sizes: PictureSizes = new Map(),
): Command[] {
  assertTakes(pattern, overrides);
  const easing = easingFor(pattern, overrides, style.motionFeel);
  const items = itemsFor(sequence, itemIds, pattern);
  if (isExit(pattern)) return leaveCommands(sequence, items, pattern, overrides, style, sizes);
  const { rate, width, height } = sequence;
  const run: Run = {
    ...timingOf(rate, items, pattern, overrides, style.motionFeel),
    pattern,
    overrides,
    style,
    easing,
    rate,
    frame: { width, height },
    first: items[0]!.range.in.value,
  };
  const commandsFor = pattern === "drift" ? driftCommands : entranceCommands;
  return items.flatMap((item, i) => commandsFor(run, moveOf(run, item, i)));
}
