// Focus blur on the graphics card: the same few blurred copies, mixed by the same shares, as the canvas
// makes (render-graphics-focus.ts), in one go for a picture already on the card.
import type { FocusLine } from "@ummea/core";
import { type Card, FULL_FRAME, TEXTURE } from "./gpu";
import { inside, type Rect } from "./render-graphics-blur";
import type { CardDraw, Held } from "./render-graphics-card";
import { focusMaths } from "./render-graphics-focus";

const SHADER = `
${FULL_FRAME}
struct Copy {
  line: vec3f,
  most: f32,
  origin: vec2f,
  margin: f32,
  shrink: f32,
  own: f32,
  before: f32,
  after: f32,
  reach: f32,
  along: vec2f,
  weights: array<vec4f, 3>,
}
@group(0) @binding(0) var<uniform> copy: Copy;
@group(0) @binding(1) var soft: sampler;
@group(1) @binding(0) var picture: texture_2d<f32>;

// Nothing outside it: a read past the edge may give any colour.
fn texel(at: vec2i) -> vec4f {
  if (any(at < vec2i(0)) || any(at >= vec2i(textureDimensions(picture)))) { return vec4f(0); }
  return textureLoad(picture, at, 0);
}

@fragment fn halve(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let at = 2 * vec2i(p.xy);
  return (texel(at) + texel(at + vec2i(1, 0)) + texel(at + vec2i(0, 1)) + texel(at + vec2i(1, 1))) / 4;
}

@fragment fn spread(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let reach = i32(copy.reach);
  var sum = vec4f(0);
  for (var i = -reach; i <= reach; i++) {
    let n = abs(i);
    sum += copy.weights[n / 4][n % 4] * texel(vec2i(p.xy) + i * vec2i(copy.along));
  }
  return sum;
}

// The copy, enlarged, as far as it shows here.
@fragment fn mixed(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let at = p.xy + copy.origin;
  let s = min(copy.most, abs(dot(copy.line, vec3f(at, 1))));
  let next = select(copy.after, copy.before, s < copy.own);
  let share = max(0, 1 - (s - copy.own) / (next - copy.own));
  let uv = (at + copy.margin) / copy.shrink / vec2f(textureDimensions(picture));
  return textureSampleLevel(picture, soft, uv, 0) * share;
}
`;
export const WORK_FORMAT = "rgba16float";

// Canvas blur(Npx) is three plain averages in a row, over 2N, 2N and 2N + 1 pixels: the weights of a pixel
// and of those to one side.
export function blurWeights(setting: number): number[] {
  let weights = [1];
  for (const wide of [2 * setting, 2 * setting, 2 * setting + 1])
    weights = Array.from({ length: weights.length + wide - 1 }, (_, i) =>
      weights.reduce((sum, w, k) => sum + (k <= i && i < k + wide ? w / wide : 0), 0),
    );
  return weights.slice((weights.length - 1) / 2);
}

type Passes = ReturnType<typeof passesFor>;
const passes = new WeakMap<Card, Passes>();

function passesFor(card: Card, { settings, picture }: CardDraw["layouts"]) {
  const { device } = card;
  const module = device.createShaderModule({ code: SHADER });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [settings, picture] });
  const pipeline = (entryPoint: string, blend?: GPUBlendState) =>
    device.createRenderPipeline({
      layout,
      vertex: { module, entryPoint: "full_frame" },
      fragment: {
        module,
        entryPoint,
        targets: [{ format: WORK_FORMAT, ...(blend ? { blend } : {}) }],
      },
    });
  const added = { srcFactor: "one", dstFactor: "one" } as const;
  return {
    halve: pipeline("halve"),
    spread: pipeline("spread"),
    mixed: pipeline("mixed", { color: added, alpha: added }),
  };
}

// Halving a picture and spreading it along rows and columns, as focus blur and light both do.
export function softener(card: Card, draw: CardDraw) {
  const passesHere = () => {
    let made = passes.get(card);
    if (!made) passes.set(card, (made = passesFor(card, draw.layouts)));
    return made;
  };
  const pass = (
    encoder: GPUCommandEncoder,
    pipeline: GPURenderPipeline,
    from: Held,
    to: Held,
    { x, y, w, h }: Rect,
    values: readonly number[],
    loadOp: GPULoadOp = "clear",
  ) => {
    const p = draw.begin(encoder, to.texture, loadOp);
    p.setPipeline(pipeline);
    draw.set(p, values);
    p.setBindGroup(1, from.bind);
    p.setScissorRect(x, y, w, h);
    p.draw(3);
    p.end();
  };
  // weights: a pixel's, then those to one side; twelve at most.
  const blur = (
    encoder: GPUCommandEncoder,
    from: Held,
    across: Held,
    down: Held,
    box: Rect,
    weights: readonly number[],
  ) => {
    const { spread } = passesHere();
    const values = (x: number, y: number) => [
      ...Array.from({ length: 11 }, () => 0),
      weights.length - 1,
      x,
      y,
      0,
      0,
      ...weights,
    ];
    pass(encoder, spread, from, across, box, values(1, 0));
    pass(encoder, spread, across, down, box, values(0, 1));
  };
  return { passesHere, pass, blur };
}

// outside: room kept around the frame besides, which the softened picture then covers too.
export function cardFocus(card: Card, draw: CardDraw, width: number, height: number, outside = 0) {
  const maths = focusMaths(width, height, outside);
  const { copies, most, margin, roomW, roomH } = maths;
  let room: Held | null = null;
  // The room at half, a quarter and so on, from 1 up.
  const smaller: Held[] = [];
  let across: Held | null = null;
  let down: Held | null = null;
  const work = (shrink: number) =>
    draw.hold(roomW / shrink, roomH / shrink, TEXTURE.TARGET, WORK_FORMAT);
  const { passesHere, pass, blur } = softener(card, draw);

  return {
    ...maths,
    // Where the item is drawn, moved by the margin.
    room: () => (room ??= draw.hold(roomW, roomH, TEXTURE.TARGET)),
    // The room's picture softened along the line, which is in the frame's pixels as is the box it comes
    // back with; null when none of it shows. drawn: where the room was drawn on, in its own pixels.
    soften: (encoder: GPUCommandEncoder, drawn: Rect, line: FocusLine) => {
      const box = maths.boxOf(drawn, line);
      const seen = inside(
        { ...box, x: box.x - margin + outside, y: box.y - margin + outside },
        width + 2 * outside,
        height + 2 * outside,
      );
      if (!seen) return null;
      const shown = { ...seen, x: seen.x - outside, y: seen.y - outside };
      const { halve, mixed } = passesHere();
      const on = draw.hold(shown.w, shown.h, TEXTURE.TARGET, WORK_FORMAT);
      const bends = maths.bendsOver(line, shown);
      const boxAt = (shrink: number) => ({
        x: box.x / shrink,
        y: box.y / shrink,
        w: box.w / shrink,
        h: box.h / shrink,
      });
      let halved = 1;
      let loadOp: GPULoadOp = "clear";
      for (const [i, { shrink, setting, radius }] of copies.entries()) {
        if (!bends.some((s) => maths.share(i, s) > 0)) continue;
        for (; halved < shrink; halved *= 2) {
          const to = (smaller[Math.log2(halved)] ??= work(2 * halved));
          const from = halved === 1 ? room! : smaller[Math.log2(halved) - 1]!;
          pass(encoder, halve, from, to, boxAt(2 * halved), []);
        }
        let copy = shrink === 1 ? room! : smaller[Math.log2(shrink) - 1]!;
        const before = copies[i - 1]?.radius ?? -1;
        const after = copies[i + 1]?.radius ?? 2 * radius + 1;
        if (setting) {
          const weights = blurWeights(setting);
          across ??= work(1);
          down ??= work(1);
          blur(encoder, copy, across, down, boxAt(shrink), weights);
          // As large as the room whatever the copy's size, which is what mixed divides by.
          copy = down;
        }
        const values = [...line, most, shown.x, shown.y, margin, shrink, radius, before, after, 0];
        pass(encoder, mixed, copy, on, { ...shown, x: 0, y: 0 }, values, loadOp);
        loadOp = "load";
      }
      return { on, box: shown };
    },
  };
}
