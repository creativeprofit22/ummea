// Which camera item covers which: far to near, in the places they already hold among the other items.
import type { OverlayItem } from "./draw-types";
import { sceneDistance } from "./follow";

// Parts of a pixel that count as the same distance, so rounding noise can't swap two items.
const STEPS_PER_PX = 16;

// A follower goes with its top leader, and equal distances keep the order given. Take it at the output
// frame, not at each motion-blur sample, or a swap would smear.
export function inDepthOrder<T extends OverlayItem>(
  items: readonly T[],
  frame: number,
  width: number,
  height: number,
): readonly T[] {
  const placed = items.flatMap((item, at) => {
    const px = item.kind === "graphics" ? sceneDistance(item, frame, width, height) : undefined;
    return px === undefined ? [] : [{ item, at, distance: Math.round(px * STEPS_PER_PX) }];
  });
  if (placed.length < 2) return items;
  const sorted = [...placed].sort((a, b) => b.distance - a.distance);
  const out = [...items];
  placed.forEach(({ at }, n) => (out[at] = sorted[n]!.item));
  return out;
}
