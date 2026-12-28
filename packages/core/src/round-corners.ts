// Rounds a closed outline's corners, flat or with depth, as a rect's radius does.
const STEPS_PER_QUARTER = 48;
const HALF_TURN = Math.PI;

// Each corner becomes a circular arc of at most `most` steps. A radius too large for a corner shrinks
// until its arc ends halfway along the shorter side; a corner that is straight or folds back stays.
export function roundCorners<P extends readonly number[]>(
  points: readonly P[],
  radius: number,
  most: number,
): P[] {
  return points.flatMap((corner, i): P[] => {
    const before = points.at(i - 1)!;
    const after = points[(i + 1) % points.length]!;
    // A list may mix points with and without a depth.
    const axes = Math.max(corner.length, before.length, after.length);
    const at = (p: P, axis: number) => p[axis] ?? 0;
    const all = Array.from({ length: axes }, (_, axis) => axis);
    const back = all.map((axis) => at(before, axis) - at(corner, axis));
    const ahead = all.map((axis) => at(after, axis) - at(corner, axis));
    const [toBefore, toAfter] = [Math.hypot(...back), Math.hypot(...ahead)];
    if (toBefore === 0 || toAfter === 0) return [corner];
    const cos = back.reduce((sum, v, axis) => sum + v * ahead[axis]!, 0) / (toBefore * toAfter);
    const turn = HALF_TURN - Math.acos(Math.min(1, Math.max(-1, cos)));
    if (turn < 1e-3 || HALF_TURN - turn < 1e-3) return [corner];
    const cut = Math.min(radius * Math.tan(turn / 2), toBefore / 2, toAfter / 2);
    const steps = Math.max(
      1,
      Math.min(most, Math.ceil((turn / (HALF_TURN / 2)) * STEPS_PER_QUARTER)),
    );
    // The arc in the slanted axes of the two sides: how much of the cut is left along each.
    return Array.from({ length: steps + 1 }, (_, k) => {
      const a = (turn * k) / steps;
      const along = (rest: number) => (1 - Math.cos(rest)) / (1 - Math.cos(turn));
      const [b, c] = [along(turn - a) * cut, along(a) * cut];
      return all.map(
        (axis) => at(corner, axis) + (back[axis]! / toBefore) * b + (ahead[axis]! / toAfter) * c,
      ) as unknown as P;
    });
  });
}
