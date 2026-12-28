// The light of glowing layers made on the graphics card: the same passes with the same numbers as the canvas
// makes (render-graphics-light.ts).
import {
  type GlowRoom,
  type GlowSizes,
  glowSizes,
  type GlowStep,
  GRAIN,
  NOISE_SIDE,
  type OverlayItem,
} from "@ummea/core";
import { type Card, TEXTURE } from "./gpu";
import { inside, type Rect } from "./render-graphics-blur";
import {
  around,
  type CardDraw,
  type CardReader,
  type CardStacker,
  type Held,
  type Summed,
} from "./render-graphics-card";
import { softener, WORK_FORMAT } from "./render-graphics-card-focus";
import {
  blackFrame,
  type KeyOf,
  keyOfMoments,
  momentsOf,
  type SourceTimes,
} from "./render-graphics-light";

const SHADER = `
struct Light {
  box: vec4f,
  onto: vec2f,
  origin: vec2f,
  shrink: f32,
  margin: f32,
  strength: f32,
  share: f32,
  hot: f32,
  weight: f32,
}
@group(0) @binding(0) var<uniform> light: Light;
@group(0) @binding(1) var soft: sampler;
@group(1) @binding(0) var picture: texture_2d<f32>;
@group(2) @binding(0) var summed: texture_2d<f32>;

@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let unit = vec2f(f32(i & 1), f32(i >> 1));
  let at = (light.box.xy + unit * light.box.zw) / light.onto;
  return vec4f(2 * at.x - 1, 1 - 2 * at.y, 0, 1);
}
fn to_linear(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn from_linear(c: vec3f) -> vec3f {
  return select(1.055 * pow(max(c, vec3f(1e-9)), vec3f(1 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}
fn most_of(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

// A layer's averaged picture as light.
@fragment fn emit(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let sum = textureLoad(picture, vec2i(p.xy), 0);
  if (sum.a <= 0) { return vec4f(0); }
  return vec4f(to_linear(min(vec3f(1), sum.rgb / sum.a)) * sum.a / (255 * light.weight), 0);
}
// The next smaller size, enlarged twice.
@fragment fn grow(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let uv = (p.xy + light.origin) / 2 / vec2f(textureDimensions(picture));
  return vec4f(textureSampleLevel(picture, soft, uv, 0).rgb, 0);
}
// One size's own share. How far it burns towards white goes in alpha.
@fragment fn own(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let c = textureLoad(picture, vec2i(p.xy + light.origin), 0).rgb * light.strength;
  let bright = most_of(c);
  let burn = light.hot * (1 - exp(-3 * bright * bright));
  return vec4f(c * light.share, -log(1 - 0.98 * to_linear(vec3f(burn)).r));
}
fn falling(p: vec2f) -> vec4f {
  let at = p / light.shrink + light.margin - light.origin;
  return textureSampleLevel(picture, soft, at / vec2f(textureDimensions(picture)), 0);
}
@fragment fn fall(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return vec4f(falling(p.xy).rgb, 0);
}
// Over its own layer the light gives way to the white of its hot centre.
@fragment fn centre(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let solid = textureLoad(summed, vec2i(p.xy), 0).a / (255 * light.weight);
  return vec4f(vec3f(falling(p.xy).a * solid), solid);
}
@fragment fn hide(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return vec4f(0, 0, 0, textureLoad(picture, vec2i(p.xy), 0).a / (255 * light.weight));
}

// As glowNoise.
fn noise(at: vec2u, colour: u32) -> f32 {
  var n = ((at.x % ${NOISE_SIDE}u) * 0x9e3779b1u) ^ ((at.y % ${NOISE_SIDE}u) * 0x85ebca77u)
    ^ ((colour + 1u) * 0xc2b2ae3du);
  n = (n ^ (n >> 15)) * 0x2c1b3c6du;
  n = (n ^ (n >> 12)) * 0x297a2d39u;
  return min(0.99999, f32(n ^ (n >> 15)) / 4294967296);
}
fn bell(at: vec2u, n: u32) -> f32 { return noise(at, n) + noise(at, n + 1) - 1; }
// As glowGrain.
fn grain(at: vec2u) -> vec3f {
  let half = (at % ${NOISE_SIDE}u) / 2;
  return ${GRAIN} * (bell(at, 3) + vec3f(bell(half, 5), bell(half, 7), bell(half, 9)));
}
@fragment fn finish(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let c = max(vec3f(0), textureLoad(picture, vec2i(p.xy), 0).rgb);
  let most = most_of(c);
  if (most <= 0) { return vec4f(0, 0, 0, 1); }
  let level = 255 * from_linear(c * (1 - exp(-most)) / most);
  let at = vec2u(p.xy);
  let fine = vec3f(noise(at, 0), noise(at, 1), noise(at, 2));
  let noisy = level + fine + min(1, most_of(level) / ${GRAIN}) * grain(at);
  return vec4f(floor(clamp(noisy, vec3f(0), vec3f(255))) / 255, 1);
}
`;

type Passes = ReturnType<typeof passesFor>;
const passes = new WeakMap<Card, Passes>();

function passesFor({ device }: Card, { settings, picture, sum }: CardDraw["layouts"]) {
  const module = device.createShaderModule({ code: SHADER });
  const pipeline = (
    entryPoint: string,
    pictures: GPUBindGroupLayout[],
    left?: GPUBlendFactor,
    format: GPUTextureFormat = WORK_FORMAT,
  ) => {
    const mix = left && ({ srcFactor: "one", dstFactor: left } as const);
    return device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [settings, ...pictures] }),
      vertex: { module, entryPoint: "corner" },
      fragment: {
        module,
        entryPoint,
        targets: [{ format, ...(mix ? { blend: { color: mix, alpha: mix } } : {}) }],
      },
      primitive: { topology: "triangle-strip" },
    });
  };
  return {
    emit: pipeline("emit", [sum]),
    grow: pipeline("grow", [picture], "one"),
    own: pipeline("own", [picture], "one"),
    fall: pipeline("fall", [picture], "one"),
    centre: pipeline("centre", [picture, sum], "one-minus-src-alpha"),
    hide: pipeline("hide", [sum], "one-minus-src-alpha"),
    finish: pipeline("finish", [picture], undefined, "rgba8unorm"),
  };
}

type Values = {
  origin?: readonly [number, number];
  strength?: number;
  share?: number;
  hot?: number;
  weight?: number;
};
// A step's light over a box of the room.
type Lit = { on: Held; box: Rect };

// inRoom stacks at the room's working size, onFrame on the frame.
export function cardLight(
  card: Card,
  draw: CardDraw,
  { width, height }: { width: number; height: number },
  room: GlowRoom,
  inRoom: CardStacker,
  onFrame: CardStacker,
  read: CardReader,
  keyOf: KeyOf,
  sourceTimes: SourceTimes,
) {
  const { device } = card;
  const { hold, begin, send, set } = draw;
  const { passesHere: softPasses, pass: soften, blur } = softener(card, draw);
  const shrink = height / room.height;
  const whole = { x: 0, y: 0, w: width, h: height };
  // The room at each size, from full down.
  const levels: Held[] = [];
  let across: Held | null = null;
  let down: Held | null = null;
  let total: Held | null = null;
  // Each step's last light, so one holding still under something moving is blurred once.
  const kept = new Map<string, { key: string; lit: Lit | null }>();

  const work = (w: number, h: number) => hold(w, h, TEXTURE.TARGET, WORK_FORMAT);
  const levelAt = (n: number) => (levels[n] ??= work(room.w / 2 ** n, room.h / 2 ** n));
  const passesHere = () => {
    let made = passes.get(card);
    if (!made) passes.set(card, (made = passesFor(card, draw.layouts)));
    return made;
  };
  const cover = (
    pass: GPURenderPassEncoder,
    pipeline: GPURenderPipeline,
    pictures: readonly Held[],
    box: Rect,
    onto: { w: number; h: number },
    { origin = [0, 0], strength = 1, share = 1, hot = 0, weight = 1 }: Values = {},
  ) => {
    pass.setPipeline(pipeline);
    const where = [box.x, box.y, box.w, box.h, onto.w, onto.h, ...origin];
    set(pass, [...where, shrink, room.margin, strength, share, hot, weight]);
    pictures.forEach((held, n) => pass.setBindGroup(n + 1, held.bind));
    pass.draw(4);
  };

  // Where light from an area of the room can fall, on whole pixels of the smallest size.
  const reachOf = (area: Rect, reach: number, grid: number): Rect => {
    const low = (n: number) => Math.max(0, grid * Math.floor((n - reach) / grid));
    const high = (n: number, most: number) => Math.min(most, grid * Math.ceil((n + reach) / grid));
    const [x, y] = [low(area.x), low(area.y)];
    return { x, y, w: high(area.x + area.w, room.w) - x, h: high(area.y + area.h, room.h) - y };
  };

  const lightFrom = (source: Summed, { light }: GlowStep, { weights, shares }: GlowSizes): Lit => {
    const { emit, grow, own } = passesHere();
    const { strength, hot } = light;
    const last = shares.length - 1;
    const box = reachOf(source.area, (light.reachPermille * room.height) / 1000 + 1, 2 ** last);
    const boxAt = (n: number) => ({
      x: box.x / 2 ** n,
      y: box.y / 2 ** n,
      w: box.w / 2 ** n,
      h: box.h / 2 ** n,
    });
    const encoder = device.createCommandEncoder();
    const first = begin(encoder, levelAt(0).texture);
    cover(first, emit, [source.on], source.area, room, { weight: source.weight });
    first.end();
    for (let n = 1; n <= last; n++)
      soften(encoder, softPasses().halve, levelAt(n - 1), levelAt(n), boxAt(n), []);
    across ??= work(room.w, room.h);
    down ??= work(room.w, room.h);
    const on = work(box.w, box.h);
    for (let n = last; n >= 0; n--) {
      blur(encoder, levelAt(n), across, down, boxAt(n), weights);
      // Each sum takes the place of the size it was made from; the last is kept, box by itself.
      const pass = begin(encoder, n ? levelAt(n).texture : on.texture);
      const onto = n ? { w: room.w / 2 ** n, h: room.h / 2 ** n } : box;
      const at = n ? boxAt(n) : { ...box, x: 0, y: 0 };
      const origin = n ? ([0, 0] as const) : ([box.x, box.y] as const);
      if (n < last) cover(pass, grow, [levelAt(n + 1)], at, onto, { origin });
      const share = shares[n]!;
      cover(pass, own, [down], at, onto, { origin, strength, share, hot: n ? 0 : hot });
      pass.end();
    }
    send(encoder);
    return { on, box };
  };

  const forget = (slot: string) => {
    const lit = kept.get(slot)?.lit;
    if (lit) card.free(lit.on.texture);
    kept.delete(slot);
  };
  const keptLightOf = (step: GlowStep, frame: number, times: readonly number[]) => {
    const slot = step.source[0]!.id;
    const moments = momentsOf(step.source, frame, sourceTimes(step, times), keyOf);
    const key = `${step.light.strength}|${keyOfMoments(moments)}`;
    const known = kept.get(slot);
    if (known?.key === key) return known.lit;
    forget(slot);
    const source = inRoom.sumOf(step.source, frame, moments);
    const sizes = glowSizes((step.light.reachPermille * room.height) / 1000);
    const lit = source && lightFrom(source, step, sizes);
    kept.set(slot, { key, lit });
    return lit;
  };

  const onTotal = (paint: (pass: GPURenderPassEncoder) => void, loadOp: GPULoadOp = "load") => {
    const encoder = device.createCommandEncoder();
    const pass = begin(encoder, (total ??= work(width, height)).texture, loadOp);
    paint(pass);
    pass.end();
    send(encoder);
  };
  const coverOf = (items: readonly OverlayItem[], frame: number, times: readonly number[]) =>
    items.length ? onFrame.sumOf(items, frame, momentsOf(items, frame, times, keyOf)) : null;

  // The light over the frame as opaque pixels, black where there is none.
  return (
    steps: readonly GlowStep[],
    frame: number,
    times: readonly number[],
  ): Promise<Uint8Array> =>
    card.work(async () => {
      const { fall, centre, hide, finish } = passesHere();
      const used = new Set(steps.map((s) => s.source[0]!.id));
      for (const slot of kept.keys()) if (!used.has(slot)) forget(slot);
      let area: Rect | null = null;
      for (const step of steps) {
        const lit = keptLightOf(step, frame, times);
        if (lit) {
          const { on, box } = lit;
          const x = Math.floor((box.x - room.margin) * shrink);
          const y = Math.floor((box.y - room.margin) * shrink);
          const falls = inside(
            { x, y, w: Math.ceil(box.w * shrink), h: Math.ceil(box.h * shrink) },
            width,
            height,
          );
          const origin = [box.x, box.y] as const;
          if (falls) {
            onTotal(
              (pass) => cover(pass, fall, [on], falls, whole, { origin }),
              area ? "load" : "clear",
            );
            area = area ? around([area, falls])! : falls;
            const own = coverOf(step.source, frame, times);
            if (own)
              onTotal((pass) =>
                cover(pass, centre, [on, own.on], own.area, whole, { origin, weight: own.weight }),
              );
          }
        }
        const over = area && coverOf(step.over, frame, times);
        if (over)
          onTotal((pass) =>
            cover(pass, hide, [over.on], over.area, whole, { weight: over.weight }),
          );
      }
      const pixels = blackFrame(width, height);
      if (!area) return pixels;
      const shown = area;
      return read(shown, (pass) => cover(pass, finish, [total!], shown, whole), pixels);
    });
}
