// Draws a particles layer: dots, streaks, shards, smoke, glass and lightning.
import { captionColour } from "./caption-style";
import type { Canvas2D, Palette } from "./draw-types";
import { particlesAt, type Particle, type ParticlesLayer } from "./particles";

const OPACITY_STEPS = 32;

function particlePath(ctx: Canvas2D, p: Particle, shape: "dot" | "leaf" | "streak" | "shard") {
  const c = Math.cos(p.angle);
  const s = Math.sin(p.angle);
  if (shape === "dot") {
    const r = p.size / 2;
    ctx.moveTo(p.x + r, p.y);
    ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
    return;
  }
  if (shape === "streak") {
    // Blunt head, tapering to a point behind it.
    const w = p.size / 2;
    ctx.moveTo(p.x + c * w, p.y + s * w);
    ctx.lineTo(p.x - s * w, p.y + c * w);
    ctx.lineTo(p.x - c * p.length, p.y - s * p.length);
    ctx.lineTo(p.x + s * w, p.y - c * w);
    ctx.closePath();
    return;
  }
  if (shape === "leaf") throw new Error("Leaves are drawn as grains");
  // Uneven triangle, so spinning shards glint rather than look like stamps.
  for (const [k, [turn, r]] of [
    [0, 0.7],
    [2.3, 0.4],
    [4.1, 0.55],
  ].entries()) {
    const x = p.x + Math.cos(p.angle + turn!) * r! * p.size;
    const y = p.y + Math.sin(p.angle + turn!) * r! * p.size;
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// `#rrggbb` or `#rrggbbaa` at `share` of its own alpha.
function withAlpha(hex: string, share: number): string {
  const own = hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1;
  const a = Math.round(Math.min(1, Math.max(0, own * share)) * 255);
  return hex.slice(0, 7) + a.toString(16).padStart(2, "0");
}

function polylines(ctx: Canvas2D, lines: readonly number[][], close: boolean) {
  for (const pts of lines) {
    ctx.moveTo(pts[0]!, pts[1]!);
    for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k]!, pts[k + 1]!);
    if (close) ctx.closePath();
  }
}

// Glow without shadowBlur: wide faint halo, mid glow, coloured body, then a white-hot core.
const BOLT_PASSES = [
  { width: 9, alpha: 0.2, core: false },
  { width: 4, alpha: 0.45, core: false },
  { width: 1.8, alpha: 0.9, core: false },
  { width: 0.8, alpha: 1, core: true },
] as const;

function drawBolts(ctx: Canvas2D, list: readonly Particle[], colour: string, alpha: number) {
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const pass of BOLT_PASSES) {
    ctx.globalAlpha = alpha * pass.alpha;
    ctx.strokeStyle = pass.core ? "#ffffff" : colour;
    for (const branch of [false, true]) {
      ctx.lineWidth = list[0]!.size * pass.width * (branch ? 0.6 : 1);
      ctx.beginPath();
      for (const p of list)
        polylines(ctx, branch ? p.points!.slice(1) : p.points!.slice(0, 1), false);
      ctx.stroke();
    }
  }
}

// Soft lit puff: a radial gradient whose centre sits up and left, as if lit from above.
function drawPuff(ctx: Canvas2D, p: Particle, hex: string) {
  const r = p.size / 2;
  const g = ctx.createRadialGradient(p.x - r * 0.3, p.y - r * 0.3, 0, p.x, p.y, r);
  g.addColorStop(0, hex);
  g.addColorStop(0.35, withAlpha(hex, 0.55));
  g.addColorStop(0.7, withAlpha(hex, 0.15));
  g.addColorStop(1, withAlpha(hex, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
  ctx.fill();
}

// One path and one fill per colour and opacity step, so thousands of particles cost a few fills.
export function drawParticles(
  ctx: Canvas2D,
  layer: ParticlesLayer,
  seconds: number,
  width: number,
  height: number,
  palette: Palette,
) {
  const groups = new Map<string, { colour: string; step: number; list: Particle[] }>();
  for (const p of particlesAt(layer, seconds, width, height)) {
    const step = Math.round(p.opacity * OPACITY_STEPS);
    if (step <= 0 || p.size <= 0) continue;
    const key = `${p.colour}|${step}`;
    const group = groups.get(key);
    if (group) group.list.push(p);
    else groups.set(key, { colour: p.colour, step, list: [p] });
  }
  const alpha = ctx.globalAlpha;
  const shape = layer.shape;
  for (const { colour, step, list } of groups.values()) {
    const a = (alpha * step) / OPACITY_STEPS;
    const css = captionColour(colour, palette);
    ctx.globalAlpha = a;
    if (shape === "lightning") {
      // Bolt widths follow size, so group them by it too.
      const bySize = new Map<number, Particle[]>();
      for (const p of list) bySize.set(p.size, [...(bySize.get(p.size) ?? []), p]);
      for (const bolts of bySize.values()) drawBolts(ctx, bolts, css, a);
    } else if (shape === "smoke") {
      for (const p of list) drawPuff(ctx, p, css);
    } else if (shape === "glass") {
      ctx.fillStyle = css;
      ctx.beginPath();
      for (const p of list) polylines(ctx, p.points!, true);
      ctx.fill();
      // A thin bright edge is what makes a flat triangle read as glass.
      ctx.globalAlpha = a * 0.7;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = height / 1080;
      ctx.lineJoin = "round";
      ctx.stroke();
    } else {
      ctx.fillStyle = css;
      ctx.beginPath();
      for (const p of list) particlePath(ctx, p, shape);
      ctx.fill();
    }
  }
  ctx.globalAlpha = alpha;
}
