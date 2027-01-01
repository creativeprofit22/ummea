// What can't lie on a drum (bend.ts), refused in new edits only: old saves and undo may hold it.
import { everTurns } from "./panel";
import type { GraphicsItem, Sequence } from "./timeline";
import { hasDepth } from "./timeline-items";

// The nearest leader above the item that bends, along those whose plane it lies on.
function drumAbove(
  item: GraphicsItem,
  byId: ReadonlyMap<string, GraphicsItem>,
): GraphicsItem | undefined {
  const seen = new Set<string>();
  let { follow } = item;
  while (follow && !follow.upright && !seen.has(follow.itemId)) {
    seen.add(follow.itemId);
    const leader = byId.get(follow.itemId);
    if (!leader || leader.bendPermille !== undefined) return leader;
    follow = leader.follow;
  }
  return undefined;
}

export function bendMismatches(sequences: readonly Sequence[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const { tracks } of sequences) {
    const items = tracks
      .flatMap((t) => t.items as { kind: string }[])
      .filter((i): i is GraphicsItem => i.kind === "graphics");
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const item of items) {
      const drum = drumAbove(item, byId);
      if (drum) {
        const on = `Item ${item.id} follows item ${drum.id}, which has bendPermille,`;
        if (everTurns(item))
          found.set(
            `${item.id} bend turn`,
            `${on} so it can't turn in 3D itself. Clear its rotationX, Y and ZMilliDegrees and their keys and turn item ${drum.id} instead, or set follow.upright`,
          );
        if (item.bendPermille !== undefined)
          found.set(
            `${item.id} bend twice`,
            `${on} and has its own bendPermille, but one surface bends once. Remove one of the two, or set follow.upright`,
          );
      } else if (item.bendPermille === undefined) continue;
      const solid = item.layers.some((l) => l.kind === "shape" && hasDepth(l.geometry));
      if (!solid && !item.layers.some((l) => l.kind === "particles")) continue;
      const what = solid ? "shapes with depth, as in phones and app windows," : "particles";
      found.set(
        `${item.id} bend ${solid ? "solid" : "particles"}`,
        drum
          ? `Item ${item.id} has ${what} and follows item ${drum.id}, which has bendPermille: those can't bend. Set follow.upright, or move them to an item that doesn't follow it`
          : `Item ${item.id} has ${what} and bendPermille: those can't bend. Move them to an item that doesn't follow it, or remove bendPermille`,
      );
    }
  }
  return found;
}
