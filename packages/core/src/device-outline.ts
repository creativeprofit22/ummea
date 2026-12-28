// Rounded rect outlines as points, clockwise on screen.
export type Rect = { x: number; y: number; w: number; h: number };
type Pair = [number, number];

// Top left, top right, bottom right, bottom left, each corner starting a quarter turn further round.
const CORNERS = [
  [0, 0, 180],
  [1, 0, 270],
  [1, 1, 0],
  [0, 1, 90],
] as const;

// Points round corner i, `steps` + 1 of them, from `from` to `to` of the way round it.
export function cornerPoints(
  { x, y, w, h }: Rect,
  radius: number,
  i: number,
  steps: number,
  from = 0,
  to = 1,
): Pair[] {
  const r = Math.min(radius, w / 2, h / 2);
  const [right, bottom, start] = CORNERS[i % 4]!;
  const cx = right ? x + w - r : x + r;
  const cy = bottom ? y + h - r : y + r;
  return Array.from({ length: steps + 1 }, (_, k): Pair => {
    const a = ((start + 90 * (from + ((to - from) * k) / Math.max(1, steps))) / 180) * Math.PI;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
}

export const roundedOutline = (box: Rect, radius: number, steps: number): Pair[] =>
  CORNERS.flatMap((_, i) => cornerPoints(box, radius, i, steps));

export const inset = ({ x, y, w, h }: Rect, by: number): Rect => ({
  x: x + by,
  y: y + by,
  w: w - 2 * by,
  h: h - 2 * by,
});
