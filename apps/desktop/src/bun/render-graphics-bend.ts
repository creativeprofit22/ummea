// Bends a flat picture round a drum: for each pixel, where its line of sight meets the drum and what the
// picture holds there (core's bend.ts). The processor's loop and the graphics card's shader stand side by
// side, as they must do the same.
import {
  ARC,
  type BentMatrix,
  bendSight,
  type BendSight,
  extentOnDrum,
  seenThrough,
} from "@ummea/core";
import type { Rect } from "./render-graphics-blur";

// Readings of the picture each way in a pixel: two as in a flat tilt, more where it is squeezed.
const FEWEST = 2;
const MOST = 8;
// A picture is painted at up to 2.4 times its size on screen, which two readings still hold.
const SPARE = 0.4;

// How a picture's pixels lie on its item: scale times item pixels, and then moved by left and top.
type Lie = { scale: number; left: number; top: number; middle: [number, number] };

export const bentSight = (matrix: BentMatrix, { scale, left, top, middle }: Lie) =>
  bendSight(matrix, middle, [scale, 0, 0, scale, left, top]);

// The whole pixels a bent outline can touch, cut to `page`; all of it when some of the outline reaches the eye.
export function bentBox(
  outline: readonly [number, number][],
  matrix: BentMatrix,
  page: Rect,
): Rect | null {
  const seen = extentOnDrum(outline, matrix);
  if (!seen) return page;
  const x = Math.max(page.x, Math.floor(seen.x - 1));
  const y = Math.max(page.y, Math.floor(seen.y - 1));
  const w = Math.min(page.x + page.w, Math.ceil(seen.x + seen.width + 1)) - x;
  const h = Math.min(page.y + page.h, Math.ceil(seen.y + seen.height + 1)) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

export type Pixels = { data: Uint8Array; width: number; height: number };

const readings = (squeeze: number) => Math.min(MOST, Math.max(FEWEST, Math.ceil(squeeze - SPARE)));

// The box's pixels, straight alpha. from is premultiplied, as canvases hold their pixels.
export function bendPixels(
  { data, width, height }: Pixels,
  sight: BendSight,
  box: Rect,
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(box.w * box.h * 4);
  const middle = new Float64Array(6);
  const spot = new Float64Array(6);
  let [r, g, b, a] = [0, 0, 0, 0];
  // Adds what the picture holds at a place, smoothed between its four nearest pixels; its edge goes on for ever.
  const read = (u: number, v: number) => {
    const [x, y] = [u - 0.5, v - 0.5];
    const [left, top] = [Math.floor(x), Math.floor(y)];
    const [across, down] = [x - left, y - top];
    for (let n = 0; n < 4; n++) {
      const [right, low] = [n & 1, n >> 1];
      const share = (right ? across : 1 - across) * (low ? down : 1 - down);
      const px = Math.min(width - 1, Math.max(0, left + right));
      const py = Math.min(height - 1, Math.max(0, top + low));
      const at = (py * width + px) * 4;
      const solid = data[at + 3]!;
      if (solid === 0) continue;
      r += data[at]! * share;
      g += data[at + 1]! * share;
      b += data[at + 2]! * share;
      a += solid * share;
    }
  };
  const cornerSeen = (x: number, y: number) =>
    seenThrough(sight, x - 0.5, y - 0.5, spot, false) ||
    seenThrough(sight, x + 0.5, y - 0.5, spot, false) ||
    seenThrough(sight, x - 0.5, y + 0.5, spot, false) ||
    seenThrough(sight, x + 0.5, y + 0.5, spot, false);
  for (let row = 0; row < box.h; row++)
    for (let column = 0; column < box.w; column++) {
      const [x, y] = [box.x + column + 0.5, box.y + row + 0.5];
      let [across, down] = [MOST, MOST];
      if (seenThrough(sight, x, y, middle)) {
        const [u, v] = [middle[0]!, middle[1]!];
        const farU = Math.abs(middle[2]!) + Math.abs(middle[4]!);
        const farV = Math.abs(middle[3]!) + Math.abs(middle[5]!);
        if (u < -farU || v < -farV || u > width + farU || v > height + farV) continue;
        across = readings(Math.hypot(middle[2]!, middle[3]!));
        down = readings(Math.hypot(middle[4]!, middle[5]!));
      } else if (!cornerSeen(x, y)) continue;
      // Where nothing is squeezed the steps alone place each reading to a thousandth of a pixel.
      const even = across === FEWEST && down === FEWEST;
      r = g = b = a = 0;
      for (let j = 0; j < down; j++)
        for (let i = 0; i < across; i++) {
          const [dx, dy] = [(i + 0.5) / across - 0.5, (j + 0.5) / down - 0.5];
          if (even)
            read(
              middle[0]! + dx * middle[2]! + dy * middle[4]!,
              middle[1]! + dx * middle[3]! + dy * middle[5]!,
            );
          else if (seenThrough(sight, x + dx, y + dy, spot, false)) read(spot[0]!, spot[1]!);
        }
      if (a === 0) continue;
      const at = (row * box.w + column) * 4;
      out[at] = (r / a) * 255;
      out[at + 1] = (g / a) * 255;
      out[at + 2] = (b / a) * 255;
      out[at + 3] = a / (across * down);
    }
  return out;
}

// What the shader reads, in the order of BEND_FIELDS. Lines of sight are counted from the box's corner, where
// 32-bit numbers keep more of their digits.
export function bendNumbers(sight: BendSight, { x, y }: Rect): number[] {
  const { eye, way, k, side, nearest, lap, flat, first } = sight;
  const corner = [0, 3, 6].map((n) => way[n]! * x + way[n + 1]! * y + way[n + 2]!);
  const column = (n: number) => [way[n]!, way[3 + n]!, way[6 + n]!];
  return [
    ...eye,
    lap,
    ...corner,
    k,
    ...column(0),
    side,
    ...column(1),
    nearest,
    ...flat,
    first ? 1 : 0,
    0,
  ];
}

export const BEND_FIELDS = `
  eye: vec3f,
  lap: f32,
  corner: vec3f,
  k: f32,
  across: vec3f,
  side: f32,
  down: vec3f,
  nearest: f32,
  flat_turn: vec4f,
  flat_move: vec2f,
  first: f32,`;

const number = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));
// Needs piece, with BEND_FIELDS, and the picture and soft of the card's shader.
export const BEND_SHADER = `
const PI = ${Math.PI};
fn angle_of(y: f32, x: f32) -> f32 {
  let up = abs(y);
  let along = abs(x);
  let most = max(up, along);
  if (most == 0) { return 0; }
  let share = min(up, along) / most;
  let square = share * share;
  let sum = ${ARC.reduce((sum, n) => (sum ? `(${sum}) * square + ${number(n)}` : number(n)), "")};
  var angle = sum * share;
  if (up > along) { angle = PI / 2 - angle; }
  if (x < 0) { angle = PI - angle; }
  return select(angle, -angle, y < 0);
}
struct Spot { hit: bool, at: vec2f, across: vec2f, down: vec2f }
fn on_picture(along: f32, up: f32) -> vec2f {
  return piece.flat_turn.xy * along + piece.flat_turn.zw * up;
}
fn step_by(way: vec3f, d: vec3f, t: f32, sin: f32, cos: f32, facing: f32) -> vec2f {
  let dt = -t * (sin * way.x - piece.side * cos * way.z) / facing;
  let moved = dt * d + t * way;
  return on_picture(cos * moved.x + piece.side * sin * moved.z, moved.y);
}
fn spot_at(p: vec2f) -> Spot {
  let none = Spot(false, vec2f(0), vec2f(0), vec2f(0));
  let k = piece.k;
  let side = piece.side;
  let eye = piece.eye;
  let d = piece.across * p.x + piece.down * p.y + piece.corner;
  let a = k * (d.x * d.x + d.z * d.z);
  let b = k * (eye.x * d.x + eye.z * d.z) - side * d.z;
  let c = k * (eye.x * eye.x + eye.z * eye.z) - 2 * side * eye.z;
  let inside = b * b - a * c;
  if (!(inside >= 0)) { return none; }
  let q = select(-sqrt(inside) - b, sqrt(inside) - b, b < 0);
  let t = select(max(c / q, q / a), min(c / q, q / a), piece.first > 0);
  if (!(t >= piece.nearest)) { return none; }
  let sin = k * (eye.x + t * d.x);
  let cos = 1 - side * k * (eye.z + t * d.z);
  var angle = angle_of(sin, cos) - piece.lap;
  if (angle > PI) { angle -= 2 * PI; }
  if (angle < -PI) { angle += 2 * PI; }
  let at = on_picture(angle / k, eye.y + t * d.y) + piece.flat_move;
  let square = sin * d.x - side * cos * d.z;
  let facing = select(max(square, 1e-6), min(square, -1e-6), square < 0);
  return Spot(true, at, step_by(piece.across, d, t, sin, cos, facing),
    step_by(piece.down, d, t, sin, cos, facing));
}
fn readings(squeeze: f32) -> i32 {
  return i32(clamp(ceil(squeeze - ${SPARE}), ${FEWEST}, ${MOST}));
}
@fragment fn bent(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let here = p.xy - piece.box.xy;
  let size = vec2f(textureDimensions(picture));
  let middle = spot_at(here);
  var across = ${MOST};
  var down = ${MOST};
  if (middle.hit) {
    let far = abs(middle.across) + abs(middle.down);
    if (any(middle.at < -far) || any(middle.at > size + far)) { return vec4f(0); }
    across = readings(length(middle.across));
    down = readings(length(middle.down));
  } else if (!(spot_at(here + vec2f(-0.5, -0.5)).hit || spot_at(here + vec2f(0.5, -0.5)).hit
    || spot_at(here + vec2f(-0.5, 0.5)).hit || spot_at(here + vec2f(0.5, 0.5)).hit)) {
    return vec4f(0);
  }
  let even = across == ${FEWEST} && down == ${FEWEST};
  var sum = vec4f(0);
  for (var j = 0; j < down; j++) {
    for (var i = 0; i < across; i++) {
      let off = (vec2f(f32(i), f32(j)) + 0.5) / vec2f(f32(across), f32(down)) - 0.5;
      var at = middle.at + off.x * middle.across + off.y * middle.down;
      if (!even) {
        let spot = spot_at(here + off);
        if (!spot.hit) { continue; }
        at = spot.at;
      }
      sum += textureSampleLevel(picture, soft, at / size, 0);
    }
  }
  return sum / f32(across * down) * piece.opacity;
}
`;
