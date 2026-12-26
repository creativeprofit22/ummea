// The curve through listed points, shared by drawn shapes and path travel.
type Point = [number, number] | [number, number, number];

export const SMOOTH_STEPS = 32;

const same = (p: Point, q: Point) => p.every((v, axis) => v === q[axis]);

// A Catmull-Rom curve through every point; listed point i is always sample i * steps. A closed one
// repeats its first point at the end. A point listed twice in a row is a sharp corner: each side
// ends there as an open line does. A closed shape's last point repeating its first only closes it.
export function smoothCurve<P extends Point>(
  points: readonly P[],
  closed: boolean,
  steps = SMOOTH_STEPS,
): P[] {
  const closing = closed && points.length > 1 && same(points.at(-1)!, points[0]!);
  const n = closing ? points.length - 1 : points.length;
  const at = (i: number) =>
    closed ? points[(i + n) % n]! : points[Math.max(0, Math.min(n - 1, i))]!;
  const out: P[] = [];
  const stay = (p: P) => {
    for (let k = 0; k < steps; k++) out.push(p);
  };
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    if (same(b, c)) {
      stay(b);
      continue;
    }
    for (let k = 0; k < steps; k++) {
      const u = k / steps;
      out.push(
        b.map((from, axis) => {
          const [before, to, after] = [a[axis]!, c[axis]!, d[axis]!];
          return (
            from +
            0.5 *
              u *
              (to -
                before +
                u * (2 * before - 5 * from + 4 * to - after) +
                u * u * (3 * from - before - 3 * to + after))
          );
        }) as P,
      );
    }
  }
  if (closing) stay(points[0]!);
  out.push(closed ? points[0]! : points[n - 1]!);
  return out;
}
