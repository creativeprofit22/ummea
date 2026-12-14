// Punch-in on jump cuts: a subtle zoom on every other segment hides the jump. Numbers (1.10x default,
// clamp 1-2x, optional ramp, segments under 0.1 s skipped) from supa 7de30c35 analysis/punch-in.ts;
// mechanics only. Returns undoable commands; nothing is applied here.
import { CommandError, type Command } from "./commands";
import type { Keyframe, Sequence } from "./timeline";

export type PunchInOptions = { zoomPermille?: number; rampFrames?: number; easing?: string };

export const PUNCH_IN = { defaultZoom: 1100, minZoom: 1000, maxZoom: 2000 } as const;
const MIN_SEGMENT_SECONDS = 0.1;
const HOLD = "steps(1)";
const SCALES = ["scaleXPermille", "scaleYPermille"] as const;

export function punchInCommands(
  sequence: Sequence,
  trackId: string,
  cutFrames: readonly number[],
  { zoomPermille = PUNCH_IN.defaultZoom, rampFrames = 0, easing = "easeOut" }: PunchInOptions = {},
): Command[] {
  const track = sequence.tracks.find((t) => t.id === trackId);
  if (!track) throw new CommandError("unknown_track", `Track ${trackId} does not exist`);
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
  const zoom = Math.min(PUNCH_IN.maxZoom, Math.max(PUNCH_IN.minZoom, Math.round(zoomPermille)));
  if (zoom === PUNCH_IN.minZoom) return [];
  const end = Math.max(0, ...track.items.map((item) => item.range.out.value));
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

  const commands: Command[] = [];
  for (const item of track.items) {
    if (item.kind !== "video" && item.kind !== "image") continue;
    const start = item.range.in.value;
    const length = item.range.out.value - start;
    const spans = zoomed
      .map(([a, b]) => [Math.max(a, start) - start, Math.min(b, item.range.out.value) - start, a])
      .filter(([a, b]) => a! < b!) as [number, number, number][];
    if (spans.length === 0) continue;
    const keys: Keyframe[] = [];
    for (const property of SCALES) {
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
      keys.push(...own);
    }
    const kept = (item.keyframes ?? []).filter(
      (k) => !(SCALES as readonly string[]).includes(k.property),
    );
    commands.push({
      type: "setProperty",
      target: "item",
      id: item.id,
      key: "keyframes",
      value: [...kept, ...keys],
    });
  }
  return commands;
}
