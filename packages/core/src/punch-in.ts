// Punch-in on jump cuts: a subtle zoom on every other segment hides the jump. Numbers (1.10x default,
// clamp 1-2x, optional ramp, segments under 0.1 s skipped) from supa 7de30c35 analysis/punch-in.ts;
// mechanics only. Returns undoable commands; nothing is applied here.
import { CommandError, type Command } from "./commands";
import type { Keyframe, Sequence, TimelineItem } from "./timeline";

export type PunchInOptions = { zoomPermille?: number; rampFrames?: number; easing?: string };

export const PUNCH_IN = { defaultZoom: 1100, minZoom: 1000, maxZoom: 2000 } as const;
const MIN_SEGMENT_SECONDS = 0.1;
const HOLD = "steps(1)";
const SCALES = ["scaleXPermille", "scaleYPermille"] as const;

type ZoomableItem = Extract<TimelineItem, { kind: "video" | "image" }>;
type ScaleProperty = (typeof SCALES)[number];
// Item-relative [from, to) plus the sequence frame of the cut that opens the zoom.
type Span = [from: number, to: number, cut: number];
type Ramp = { rampFrames: number; easing: string };

function checkOptions(zoomPermille: number, rampFrames: number): void {
  if (!Number.isFinite(zoomPermille))
    throw new CommandError(
      "invalid_command",
      `zoomPermille must be a finite number, got ${zoomPermille}`,
    );
  if (!Number.isInteger(rampFrames) || rampFrames < 0)
    throw new CommandError(
      "invalid_command",
      `rampFrames must be a whole number 0 or more, got ${rampFrames}`,
    );
}

const clampZoom = (zoomPermille: number) =>
  Math.min(PUNCH_IN.maxZoom, Math.max(PUNCH_IN.minZoom, Math.round(zoomPermille)));

// Every other segment between cuts (the 2nd, 4th, ...), skipping ones under 0.1 s.
function zoomedSegments(sequence: Sequence, cutFrames: readonly number[], end: number) {
  const cuts = [...new Set(cutFrames.map(Math.round))]
    .filter((f) => f > 0 && f < end)
    .sort((a, b) => a - b);
  const bounds = [0, ...cuts, end];
  const minFrames = (MIN_SEGMENT_SECONDS * sequence.rate.numerator) / sequence.rate.denominator;
  const zoomed: [number, number][] = [];
  for (let i = 1; i < bounds.length - 1; i += 2) {
    const [a, b] = [bounds[i]!, bounds[i + 1]!];
    if (b - a >= minFrames) zoomed.push([a, b]);
  }
  return zoomed;
}

function itemSpans(item: ZoomableItem, zoomed: readonly [number, number][]): Span[] {
  const start = item.range.in.value;
  const out = item.range.out.value;
  return zoomed
    .map(([a, b]): Span => [Math.max(a, start) - start, Math.min(b, out) - start, a])
    .filter(([a, b]) => a < b);
}

function scaleKeys(
  item: ZoomableItem,
  property: ScaleProperty,
  spans: readonly Span[],
  zoom: number,
  { rampFrames, easing }: Ramp,
): Keyframe[] {
  const start = item.range.in.value;
  const length = item.range.out.value - start;
  const base = item.transform[property];
  const up = Math.round((base * zoom) / 1000);
  const own: Keyframe[] = [];
  const key = (frame: number, value: number, e = HOLD) =>
    own.push({ property, frame, value, easing: e });
  for (const [a, b, cut] of spans) {
    // Ramp only from a real cut inside the item, and leave at least one zoomed frame.
    const ramp = cut >= start ? Math.min(rampFrames, b - a - 1) : 0;
    if (ramp > 0) {
      key(a, base, easing);
      key(a + ramp, up);
    } else {
      if (a > 0 && own.length === 0) key(0, base);
      key(a, up);
    }
    if (b < length) key(b, base);
  }
  return own;
}

function itemCommand(
  item: ZoomableItem,
  zoomed: readonly [number, number][],
  zoom: number,
  ramp: Ramp,
): Command | undefined {
  const spans = itemSpans(item, zoomed);
  if (spans.length === 0) return undefined;
  const keys = SCALES.flatMap((property) => scaleKeys(item, property, spans, zoom, ramp));
  const kept = (item.keyframes ?? []).filter(
    (k) => !(SCALES as readonly string[]).includes(k.property),
  );
  return {
    type: "setProperty",
    target: "item",
    id: item.id,
    key: "keyframes",
    value: [...kept, ...keys],
  };
}

const isZoomable = (item: TimelineItem): item is ZoomableItem =>
  item.kind === "video" || item.kind === "image";

export function punchInCommands(
  sequence: Sequence,
  trackId: string,
  cutFrames: readonly number[],
  { zoomPermille = PUNCH_IN.defaultZoom, rampFrames = 0, easing = "easeOut" }: PunchInOptions = {},
): Command[] {
  const track = sequence.tracks.find((t) => t.id === trackId);
  if (!track) throw new CommandError("unknown_track", `Track ${trackId} does not exist`);
  checkOptions(zoomPermille, rampFrames);
  const zoom = clampZoom(zoomPermille);
  if (zoom === PUNCH_IN.minZoom) return [];
  const end = Math.max(0, ...track.items.map((item) => item.range.out.value));
  const zoomed = zoomedSegments(sequence, cutFrames, end);
  return track.items
    .filter(isZoomable)
    .map((item) => itemCommand(item, zoomed, zoom, { rampFrames, easing }))
    .filter((command): command is Command => command !== undefined);
}
