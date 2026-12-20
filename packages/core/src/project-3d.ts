// True 3D turn and perspective for shape points: rotate Z, then X, then Y, then divide by depth.
// Screen axes: x right, y down, z away from the viewer; the eye sits `distance` in front of the pivot.
import type { Pt } from "./shape-morph";

export type Pt3 = [number, number, number];
// Row-major 3x3 rotation.
export type Mat3 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

const rad = (milliDegrees: number) => (milliDegrees / 1000 / 180) * Math.PI;

function multiply(a: Mat3, b: Mat3): Mat3 {
  const out: number[] = [];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      out.push(a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!);
  return out as unknown as Mat3;
}

// +X turns the top edge away, +Y the right edge away, +Z clockwise on screen (as canvas rotate).
// Y is applied last, so a Y turn is always about the screen's vertical axis.
export function rotation3d(xMilli: number, yMilli: number, zMilli: number): Mat3 {
  const [cx, sx] = [Math.cos(rad(xMilli)), Math.sin(rad(xMilli))];
  const [cy, sy] = [Math.cos(rad(yMilli)), Math.sin(rad(yMilli))];
  const [cz, sz] = [Math.cos(rad(zMilli)), Math.sin(rad(zMilli))];
  const rz: Mat3 = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
  const rx: Mat3 = [1, 0, 0, 0, cx, sx, 0, -sx, cx];
  const ry: Mat3 = [cy, 0, -sy, 0, 1, 0, sy, 0, cy];
  return multiply(ry, multiply(rx, rz));
}

export type View = { matrix: Mat3; pivot: Pt3; distance: number };

// Screen points, or undefined when any point reaches within 1 px of the eye (a camera can't show it).
export function project(points: readonly Pt3[], view: View): Pt[] | undefined {
  const { matrix: m, pivot, distance } = view;
  const out: Pt[] = [];
  for (const [px, py, pz] of points) {
    const x = px - pivot[0];
    const y = py - pivot[1];
    const z = pz - pivot[2];
    const rz = m[6] * x + m[7] * y + m[8] * z;
    const depth = distance + rz;
    if (depth < 1) return undefined;
    const s = distance / depth;
    out.push([
      pivot[0] + (m[0] * x + m[1] * y + m[2] * z) * s,
      pivot[1] + (m[3] * x + m[4] * y + m[5] * z) * s,
    ]);
  }
  return out;
}
