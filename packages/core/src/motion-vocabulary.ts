// Named motion patterns learned from the replicas (docs/research/style-system.md): how things move,
// with no colour or type. Every number is a default the caller may override.
import { CommandError, type Command } from "./commands";
import { EASING_HELP, parseEasing } from "./motion";
import type { MotionPresetData } from "./motion-preset-data";
import { framesFor, presetDataKeyframes, type PixelBox } from "./motion-preset-pose";
import {
  findPictureItem,
  mergeKeys,
  pictureBox,
  restAt,
  wipeCommands,
  withoutHeldEntrance,
  type PictureItem,
} from "./motion-presets";
import type { ReadonlyStylePreset } from "./style-preset";
import { transformAt } from "./keyframes";
import type { Sequence, Transform } from "./timeline";
import type { Drift } from "./timeline-items";

type MotionPattern = {
  readonly source: string;
  // "item": fills the rest of the item.
  readonly seconds: number | "item";
  readonly easing: string;
  readonly gapSeconds: number;
  readonly overlap: number;
  // Start size (build, snap, settle) or end size (drift), permille of rest.
  readonly scalePermille?: number;
  readonly turnDegrees?: number;
};

// Median gap between starts and overlap left at the next start, over the three replicas.
const STAGGER = { gapSeconds: 0.13, overlap: 0.67 } as const;

export const MOTION_PATTERNS = {
  build: {
    source:
      "LOOK-23 re-run of the LOOK-20 inputs (move length, stagger measured); start size by eye",
    seconds: 0.67,
    easing: "easeOut",
    scalePermille: 800,
    ...STAGGER,
  },
  drawBuild: {
    source: "LOOK-20 build scripts: draw-on length and stroke stagger by eye",
    seconds: 1.5,
    easing: "easeInOut",
    ...STAGGER,
  },
  snap: {
    source: "LOOK-20 LoL mark (turn, size and landing time measured)",
    seconds: 0.27,
    easing: "easeOut",
    scalePermille: 1_500,
    turnDegrees: 180,
    ...STAGGER,
  },
  settle: {
    source: "LOOK-20 build scripts (zoom 1.27 to 1.0 in 0.67 s)",
    seconds: 0.67,
    easing: "easeOut",
    scalePermille: 1_270,
    ...STAGGER,
  },
  drift: {
    source: "amount untested; the hold on the last 1 frame in 5 is from the LOOK-20 LoL reference",
    seconds: "item",
    easing: "linear",
    scalePermille: 1_060,
    ...STAGGER,
  },
  wipe: {
    source: "LOOK-20 circle and chevron wipes (0.25-1.7 s measured); rect untested",
    seconds: 0.4,
    easing: "easeInOut",
    ...STAGGER,
  },
  morph: {
    source: "LOOK-20 LoL mark morph (measured)",
    seconds: 0.25,
    easing: "easeOut",
    ...STAGGER,
  },
} as const satisfies Record<string, MotionPattern>;

export type MotionPatternName = keyof typeof MOTION_PATTERNS;
export const MOTION_PATTERN_NAMES = Object.keys(MOTION_PATTERNS) as [
  MotionPatternName,
  ...MotionPatternName[],
];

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
};

const TAKES: Partial<Record<keyof MotionPatternOverrides, readonly MotionPatternName[]>> = {
  scalePermille: ["build", "snap", "settle", "drift"],
  turnDegrees: ["build", "snap", "settle"],
  shape: ["wipe"],
  stagger: ["drawBuild"],
};

function fail(message: string): never {
  throw new CommandError("invalid_command", message);
}

function assertFits(pattern: MotionPatternName, item: PictureItem): void {
  const shapes = item.kind === "graphics" ? item.layers.filter((l) => l.kind === "shape") : [];
  if (pattern === "drawBuild" && shapes.length === 0)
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

// The start pose of an entrance, as one-segment preset data.
function entranceData(
  pattern: MotionPatternName,
  seconds: number,
  easing: string,
  o: MotionPatternOverrides,
): MotionPresetData {
  const d: MotionPattern = MOTION_PATTERNS[pattern];
  const track = (from: number, to: number) =>
    [
      [0, from, easing],
      [seconds, to],
    ] as const;
  const base = { source: d.source, duration: seconds };
  if (pattern === "drawBuild") return { ...base, tracks: { draw: track(0, 1) } };
  if (pattern === "wipe") return { ...base, tracks: { mask: track(0, 1) } };
  if (pattern === "morph") return { ...base, tracks: { morph: track(0, 1) } };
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

// The first frame of the longest run with size and place at rest (the later one on a tie): where
// drift starts, so an entrance's moving frames stay as they are.
function restStart(item: PictureItem): number {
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

// Commands applying one pattern to the items, in the order given, as one undo step. Items start
// `gapSeconds` apart (less when the overlap or an item's length asks for it); keys outside each
// item's move stay.
export function motionPatternCommands(
  sequence: Sequence,
  itemIds: readonly string[],
  pattern: MotionPatternName,
  overrides: MotionPatternOverrides,
  style: ReadonlyStylePreset,
): Command[] {
  const d: MotionPattern = MOTION_PATTERNS[pattern];
  for (const [key, takers] of Object.entries(TAKES)) {
    if (overrides[key as keyof MotionPatternOverrides] !== undefined && !takers.includes(pattern))
      fail(`${key} applies to ${takers.join(", ")}, not ${pattern}. Drop it.`);
  }
  const easing = overrides.easing ?? d.easing;
  if (parseEasing(easing) === undefined) fail(`Unknown easing "${easing}". Use ${EASING_HELP}.`);
  if (itemIds.length === 0) fail("Give at least one item id.");
  if (new Set(itemIds).size !== itemIds.length) fail("Item ids repeat; list each item once.");
  const items = itemIds.map((id) => findPictureItem(sequence, id));
  for (const item of items) assertFits(pattern, item);

  const { rate } = sequence;
  const fps = rate.numerator / rate.denominator;
  const frames = (seconds: number) => Math.round(seconds * fps);
  const delay = frames(overrides.delaySeconds ?? 0);
  const chosen = overrides.seconds ?? d.seconds;
  const lengthOf = (item: PictureItem) => item.range.out.value - item.range.in.value;
  const first = items[0]!.range.in.value;
  // How long after its own start an item must wait for its turn.
  const waitOf = (item: PictureItem, i: number, step: number) =>
    delay + Math.max(0, first + i * step - item.range.in.value);
  // drift filling the item needs room for its two keys.
  const spanOf = chosen === "item" ? 2 : Math.max(1, framesFor(chosen, rate));
  const moveSeconds = chosen === "item" ? (lengthOf(items[0]!) - 1) / fps : chosen;
  const overlap = overrides.overlap ?? d.overlap;
  let step = Math.max(
    0,
    frames(Math.min(overrides.gapSeconds ?? d.gapSeconds, (1 - overlap) * moveSeconds)),
  );
  // Shrink the step until the last move still fits its item.
  items.forEach((item, i) => {
    if (i === 0) return;
    const room = lengthOf(item) - 1 - spanOf - delay + item.range.in.value - first;
    step = Math.max(0, Math.min(step, Math.floor(room / i)));
  });

  const frame = { width: sequence.width, height: sequence.height };
  return items.flatMap((original, i) => {
    // Entrances hide until their turn; drift and morph stay visible.
    const hidden = pattern !== "drift" && pattern !== "morph";
    const item = hidden ? withoutHeldEntrance(original) : original;
    const length = lengthOf(item);
    // drift starts once the entrance has landed.
    const landed = pattern === "drift" ? restStart(item) : 0;
    const start = Math.max(landed, waitOf(item, i, step));
    const span = chosen === "item" ? Math.max(spanOf, length - 1 - start) : spanOf;
    const end = start + span;
    if (end > length - 1)
      fail(
        `The ${pattern} move on item ${item.id} needs ${end + 1} frames; the item has ${length}. Lengthen the item, or lower seconds or delaySeconds.`,
      );
    const box = pictureBox(item, frame.width, frame.height, style);
    const set = (key: string, value: unknown): Command =>
      ({ type: "setProperty", target: "item", id: item.id, key, value }) as Command;
    const commands: Command[] = [];
    if (pattern === "drift") {
      const drift = driftOf(item, box, frame, restAt(item, start), {
        startFrame: start,
        endFrame: start + Math.max(1, Math.round(span * DRIFT_MOVE_SHARE)),
        easing,
        scalePermille: overrides.scalePermille ?? d.scalePermille!,
      });
      // Drifts saved as keys (marked by this easing) would otherwise stack under the new one.
      const keys = item.keyframes?.filter((k) => k.easing !== "linear ");
      if (keys && keys.length !== item.keyframes!.length) commands.push(set("keyframes", keys));
      commands.push(set("drift", drift));
      return commands;
    }
    if (pattern === "wipe") {
      const wipe = `${overrides.shape ?? "circle"}Wipe` as const;
      const windows = { inFrames: end, exitStart: length };
      commands.push(...wipeCommands(item, wipe, "none", windows, box, frame));
      if (item.kind === "graphics" && item.motionBlur !== false)
        commands.push(set("motionBlur", false));
    }
    if (pattern === "drawBuild" && item.kind === "graphics") {
      const stagger = overrides.stagger ?? STROKE_STAGGER;
      if (item.drawStaggerPermille !== stagger) commands.push(set("drawStaggerPermille", stagger));
    }
    const keys = presetDataKeyframes(entranceData(pattern, span / fps, easing, overrides), {
      direction: "in",
      box,
      frame,
      rate,
      length,
      rest: restAt(item, end),
      start,
      hidden,
    });
    const merged = mergeKeys(item.keyframes ?? [], keys, [], end, length, hidden ? 0 : start);
    commands.push(set("keyframes", merged));
    return commands;
  });
}
