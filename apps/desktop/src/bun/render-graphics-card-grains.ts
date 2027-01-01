// Soft particles as streaks on the graphics card: grainCover (packages/core/src/grain-streak.ts) for every
// pixel of every grain, in one draw call a layer. Part of render-graphics-card.ts's shader.
import { type GrainField, GRAIN_MATHS, grainReach, partsOf } from "@ummea/core";
import type { Rect } from "./render-graphics-blur";

const { LEAF_WIDTH, LEAST, NODES, WEIGHTS, SLOW } = GRAIN_MATHS;

// piece.to_picture takes a step in pixels to the grains' own space; its corner, widest(), is the most one grows there.
export const GRAIN_SHADER = `
struct Grain {
  @builtin(position) at: vec4f,
  @location(0) @interpolate(flat) path: vec4f,
  @location(1) @interpolate(flat) size: vec4f,
  @location(2) @interpolate(flat) leaf: vec4f,
  @location(3) @interpolate(flat) colour: vec4f,
}
// path: its middle, then its travel. size: radius, softness, reach and parts. leaf: its turn and by how much,
// how flat and by how much; all 0 for a disc.
@vertex fn grain_corner(
  @builtin(vertex_index) i: u32,
  @location(0) path: vec4f,
  @location(1) size: vec4f,
  @location(2) leaf: vec4f,
  @location(3) colour: vec4f,
) -> Grain {
  let long = length(path.zw);
  var along = vec2f(1, 0);
  if (long > 1e-6) { along = path.zw / long; }
  let side = vec2f(f32(i & 1), f32(i >> 1)) * 2 - 1;
  let off = along * side.x * (long / 2 + size.z) + vec2f(-along.y, along.x) * side.y * size.z;
  let at = (path.xy + path.zw / 2 + off + piece.origin) / piece.frame;
  return Grain(vec4f(2 * at.x - 1, 1 - 2 * at.y, 0, 1), path, size, leaf, colour);
}

fn widest() -> f32 { return piece.to_picture[0].z; }

struct Lens { back: mat2x2f, R: f32, off: f32, band: f32 }
fn lens_of(r: f32, half: f32, soft: f32, turn: f32) -> Lens {
  let own = mat2x2f(cos(turn), -sin(turn), sin(turn), cos(turn))
    * mat2x2f(piece.to_picture[0].xy, piece.to_picture[1].xy);
  let R = (r * r + half * half) / (2 * half);
  return Lens(own, R, R - half, soft * half);
}
fn solid_at(lens: Lens, p: vec2f) -> f32 {
  let away = vec2f(p.x, select(p.y + lens.off, p.y - lens.off, p.y < 0));
  let far = length(away);
  var n = vec2f(1, 0);
  if (far > 0) { n = away / far; }
  let s = clamp(0.5 - (far - lens.R) / max(lens.band, length(n * lens.back)), 0, 1);
  return s * s * (3 - 2 * s);
}
fn spent(lens: Lens, px: vec2f, travel: vec2f, t0: f32, t1: f32) -> f32 {
  let p = lens.back * px;
  let v = lens.back * travel;
  if (dot(travel, travel) < ${SLOW * SLOW}) {
    return solid_at(lens, p - v * (t0 + t1) / 2) * (t1 - t0);
  }
  let half = max(lens.band, widest()) / 2;
  let speed = dot(v, v);
  let ys = vec2f(p.y - lens.off, p.y + lens.off);
  let near = (p.x * v.x + ys * v.y) / speed;
  let across = p.x * v.y - ys * v.x;
  let miss = across * across / speed;
  let outer = (lens.R + half) * (lens.R + half);
  if (any(miss >= vec2f(outer))) { return 0; }
  let reach = sqrt((outer - miss) / speed);
  let start = max(near.x - reach.x, near.y - reach.y);
  let end = min(near.x + reach.x, near.y + reach.y);
  let begin = max(t0, start);
  let stop = min(t1, end);
  if (stop <= begin) { return 0; }
  var solid = (start + end) / 2;
  var faded = solid;
  let depth = max(0, lens.R - half);
  let inner = depth * depth;
  if (all(miss < vec2f(inner))) {
    let deep = sqrt((inner - miss) / speed);
    let opens = max(near.x - deep.x, near.y - deep.y);
    let shuts = min(near.x + deep.x, near.y + deep.y);
    if (shuts > opens) { solid = opens; faded = shuts; }
  }
  solid = clamp(solid, begin, stop);
  faded = clamp(faded, begin, stop);
  let nodes = array<f32, 4>(${NODES.join()});
  let weights = array<f32, 4>(${WEIGHTS.join()});
  var sum = faded - solid;
  for (var n = 0; n < 4; n++) {
    let before = mix(begin, solid, nodes[n]);
    let after = mix(faded, stop, nodes[n]);
    sum += weights[n] * ((solid - begin) * solid_at(lens, p - v * before)
      + (stop - faded) * solid_at(lens, p - v * after));
  }
  return sum;
}
@fragment fn grain_fill(one: Grain) -> @location(0) vec4f {
  let px = one.at.xy - piece.origin - one.path.xy;
  let r = one.size.x;
  let soft = one.size.y;
  var cover = 0.0;
  if (one.leaf.z <= 0) {
    cover = spent(lens_of(r, r, soft, 0), px, one.path.zw, 0, 1);
  } else {
    let count = one.size.w;
    for (var n = 0.0; n < count; n += 1) {
      let mid = (n + 0.5) / count;
      let half = max(${LEAST} * widest(), r * ${LEAF_WIDTH} * (one.leaf.z + one.leaf.w * mid));
      let lens = lens_of(max(r, half), half, soft, one.leaf.x + one.leaf.y * mid);
      cover += spent(lens, px, one.path.zw, n / count, (n + 1) / count);
    }
  }
  return vec4f(one.colour.rgb, 1) * min(1, cover) * one.colour.a * piece.opacity;
}
`;

const FLOATS = 16;
export const GRAIN_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: FLOATS * 4,
  stepMode: "instance",
  attributes: [0, 1, 2, 3].map((n) => ({
    shaderLocation: n,
    offset: n * 16,
    format: "float32x4" as const,
  })),
};

// What the shader reads for each grain, moved by -margin, and the box round them all.
export function packGrains({ grains, back }: GrainField, margin: number) {
  const data = new Float32Array(grains.length * FLOATS);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  grains.forEach((grain, n) => {
    const { dx, dy, r, soft, colour, strength, turn = [0, 0], flat = [0, 0] } = grain;
    const [x, y] = [grain.x - margin, grain.y - margin];
    const reach = grainReach(grain, back);
    const [red, green, blue] = colour;
    data.set([x, y, dx, dy, r, soft, reach, partsOf(grain), ...turn, ...flat], n * FLOATS);
    data.set([red / 255, green / 255, blue / 255, strength], n * FLOATS + 12);
    x0 = Math.min(x0, x - reach, x + dx - reach);
    y0 = Math.min(y0, y - reach, y + dy - reach);
    x1 = Math.max(x1, x + reach, x + dx + reach);
    y1 = Math.max(y1, y + reach, y + dy + reach);
  });
  const [x, y] = [Math.floor(x0), Math.floor(y0)];
  const box: Rect = { x, y, w: Math.ceil(x1) - x, h: Math.ceil(y1) - y };
  return { data, box };
}
