// Casts layer shadows, and bounds what a shadowed fill costs.
import { captionColour } from "./caption-style";
import { layerBounds, type Box, type ShapeLayer } from "./draw-shape";
import type { Canvas2D, Palette } from "./draw-types";

export type LayerShadow = NonNullable<ShapeLayer["shadow"]>;

export function applyShadow(ctx: Canvas2D, shadow: LayerShadow, height: number, palette: Palette) {
  ctx.shadowColor = captionColour(shadow.color, palette);
  ctx.shadowBlur = (shadow.blurPermille * height) / 1000;
  ctx.shadowOffsetX = (shadow.offsetXPermille * height) / 1000;
  ctx.shadowOffsetY = (shadow.offsetYPermille * height) / 1000;
}

export const shadowReach = (ctx: Canvas2D) =>
  2 * ctx.shadowBlur + Math.abs(ctx.shadowOffsetX) + Math.abs(ctx.shadowOffsetY) + 4;

// A shape's pixel bounds with its mitre corners (at most 5 stroke widths out) and own rotation.
export function shadowedBounds(layer: ShapeLayer, width: number, height: number, morph: number) {
  const b = layerBounds(layer, width, height, morph);
  const grow = (5 * layer.strokeWidthPermille * height) / 1000;
  const a = ((layer.rotationMilliDegrees ?? 0) / 1000 / 180) * Math.PI;
  const [c, s] = [Math.abs(Math.cos(a)), Math.abs(Math.sin(a))];
  const [w, h] = [b.width + 2 * grow, b.height + 2 * grow];
  const [turnedW, turnedH] = [w * c + h * s, w * s + h * c];
  return {
    x: b.x + (b.width - turnedW) / 2,
    y: b.y + (b.height - turnedH) / 2,
    width: turnedW,
    height: turnedH,
  };
}

export function fillBox(ctx: Canvas2D, box: Box, radius: number) {
  if (radius <= 0) {
    ctx.fillRect(box.x, box.y, box.w, box.h);
    return;
  }
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.w, box.h, radius);
  ctx.fill();
}

// Skia draws a shadowed pattern fill through image-filter layers, about 3x the cost of a flat
// one. An opaque texture casts a flat rect's shadow, so that rect is drawn off canvas with its
// shadow offset back, and the caller's fill then draws unshadowed. False when ctx can't move.
export function castShadowApart(
  ctx: Canvas2D,
  box: Box,
  radius: number,
  width: number,
  height: number,
): boolean {
  const m = ctx.getTransform?.();
  if (!m || !ctx.setTransform) return false;
  const right =
    m.e +
    Math.max(0, m.a * box.x, m.a * (box.x + box.w)) +
    Math.max(0, m.c * box.y, m.c * (box.y + box.h));
  // Far enough that the moved rect ends left of the canvas, however large the card.
  const away = Math.max(2 * (width + height), Math.ceil(right) + 1);
  ctx.save();
  ctx.setTransform(m.a, m.b, m.c, m.d, m.e - away, m.f);
  ctx.shadowOffsetX += away;
  ctx.fillStyle = "#808080";
  fillBox(ctx, box, radius);
  ctx.restore();
  ctx.shadowColor = "#00000000";
  return true;
}

// Skia draws a shadowed pattern fill through full-canvas layers (Blink's CompositedDraw); a clip
// around the fill and its shadow bounds them. The clip keeps the canvas's top-left corner, as
// moving the layers' origin changed pixels; given in user space, as setTransform rounds.
export function clipShadowedFill(ctx: Canvas2D, box: Box) {
  const m = ctx.getTransform?.();
  const det = m ? m.a * m.d - m.b * m.c : 0;
  if (!m || det === 0) return;
  const corners = [
    [box.x, box.y],
    [box.x + box.w, box.y],
    [box.x, box.y + box.h],
    [box.x + box.w, box.y + box.h],
  ] as const;
  const pad = shadowReach(ctx);
  const right = Math.ceil(Math.max(...corners.map(([x, y]) => m.a * x + m.c * y + m.e)) + pad);
  const bottom = Math.ceil(Math.max(...corners.map(([x, y]) => m.b * x + m.d * y + m.f)) + pad);
  const user = (x: number, y: number): [number, number] => [
    (m.d * (x - m.e) - m.c * (y - m.f)) / det,
    (m.a * (y - m.f) - m.b * (x - m.e)) / det,
  ];
  ctx.beginPath();
  ctx.moveTo(...user(-1, -1));
  ctx.lineTo(...user(Math.max(0, right), -1));
  ctx.lineTo(...user(Math.max(0, right), Math.max(0, bottom)));
  ctx.lineTo(...user(-1, Math.max(0, bottom)));
  ctx.closePath();
  ctx.clip();
}
