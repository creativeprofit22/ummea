// Draws a form: one of its real layers at rest, its dots in between.
import type { Canvas2D, FormDrawer, Palette, RestingDots, SwarmDot } from "./draw-types";
import { strokeSpill } from "./draw-shape";
import { type FormLayer, type FormTarget, isTarget } from "./form-ends";
import type { FlownGrain } from "./grain-streak";
import { formAt, formGrains, formStage } from "./particle-form";
import { pathGrains, pathRests, sweeps } from "./path-form";
import { parseColour } from "./texture";

type FormScene = {
  width: number;
  height: number;
  palette: Palette;
  // The item's formPermille.
  formed: number;
  // The item's flowPermille.
  flow: number | undefined;
  // What else changes how its real layers look.
  count: number;
  letters: number;
  form: FormDrawer | undefined;
  // Paints soft dots in flight over the whole shutter, given how far they have flown as it opens and closes.
  grains?: ((flown: (flownAt: FlownAt) => FlownGrain<Colour>[]) => void) | undefined;
};
type Colour = SwarmDot["colour"];
type FlownAt = readonly [open: number, close: number];

// The canvas draws small circles unevenly, up to a tenth too small, so dots are shapes of twelve sides, as
// large as the circle they stand for: truer, and the same as the graphics card's.
const STEP = Math.PI / 6;
const SAME_AREA = Math.sqrt(STEP / Math.sin(STEP));
const CORNERS = Array.from({ length: 12 }, (_, n) => ({
  x: SAME_AREA * Math.cos(n * STEP),
  y: SAME_AREA * Math.sin(n * STEP),
}));

function traceDot(c: Canvas2D, { x, y, r }: SwarmDot): void {
  CORNERS.forEach((corner, n) => {
    if (n) c.lineTo(x + r * corner.x, y + r * corner.y);
    else c.moveTo(x + r * corner.x, y + r * corner.y);
  });
  c.closePath();
}

// drawn: its ends as they show now. Its dots are found on the layer as set, so they hold still while a
// line of fixed width gets thinner or thicker under them.
export function drawForm(
  ctx: Canvas2D,
  layer: FormLayer,
  drawn: Pick<FormLayer, "from" | "to">,
  { width, height, palette, formed, flow, count, letters, form, grains }: FormScene,
  drawEnd: (c: Canvas2D, end: FormTarget) => void,
): void {
  if (formed <= 0 || formed >= 1000) {
    const end = formed <= 0 ? drawn.from : drawn.to;
    // At rest all of it is the far copy's.
    if (isTarget(end) && layer.show !== "near") drawEnd(ctx, end);
    return;
  }
  if (!form) throw new Error("Particles that form a layer need a form drawer");
  const { flown, real } = formStage({ ...layer, ...drawn }, formed);
  const colours = layer.colors?.map((c) => parseColour(c, palette));
  const swirl = (layer.swirlPermille ?? 1000) / 1000;
  const swarm = form.dots(layer, flow);
  const drawFlying = () =>
    grains?.(([open, close]) => {
      const soft = (layer.softnessPermille ?? 0) / 1000;
      return sweeps(layer)
        ? pathGrains(layer, swarm, open, close, colours, width, height)
        : formGrains(swarm, open, close, swirl, colours, soft, width, height);
    });
  if (layer.show === "near") return drawFlying();
  // The swap is over, with only spare dots left.
  if (real?.share === 1 && isTarget(real.end)) {
    drawEnd(ctx, real.end);
    return drawFlying();
  }
  // One path and one fill per colour, so thousands of dots cost a few fills.
  const fills = new Map<string, SwarmDot[]>();
  const resting = { from: [] as SwarmDot[], to: [] as SwarmDot[] };
  const placed = sweeps(layer)
    ? pathRests(swarm, flown, width, height)
    : formAt(swarm, flown, swirl, colours, width, height);
  for (const dot of placed) {
    if (dot.rests) {
      resting[dot.rests].push(dot);
      continue;
    }
    const [r, g, b, a] = dot.colour;
    if (a < 1 || grains) continue;
    const key = `rgba(${r},${g},${b},${a / 255})`;
    const list = fills.get(key);
    if (list) list.push(dot);
    else fills.set(key, [dot]);
  }
  const rests = (["from", "to"] as const).flatMap((side): RestingDots[] => {
    const [set, end] = [layer[side], drawn[side]];
    if (!resting[side].length || !isTarget(end)) return [];
    const spill =
      set.kind === "shape" && end.kind === "shape" ? strokeSpill(ctx, set, end, width, height) : 0;
    const dots = spill ? resting[side].map((dot) => ({ ...dot, r: dot.r + spill })) : resting[side];
    // As when its dots were found: its shadow comes with the real layer.
    const { shadow: _shadow, ...bare } = end;
    const key = `${flow}|${count}|${letters}|${JSON.stringify(bare)}`;
    return [{ key, dots, paint: (c) => drawEnd(c, bare as FormTarget) }];
  });
  const seeThrough = swarm.seeThrough || colours?.some(([, , , a]) => a < 255);
  if (!real && !seeThrough && form.swarm?.(ctx, layer, rests, [...fills.values()].flat()))
    return drawFlying();
  const drawDots = (c: Canvas2D) => {
    const fill = (style: unknown, dots: readonly SwarmDot[]) => {
      c.fillStyle = style;
      c.beginPath();
      for (const dot of dots) traceDot(c, dot);
      c.fill();
    };
    for (const { key, paint, dots } of rests) fill(form.picture(c, key, paint), dots);
    for (const [colour, list] of fills) fill(colour, list);
  };
  if (!real || !isTarget(real.end)) drawDots(ctx);
  else {
    const { end, share } = real;
    form.mix(ctx, share, drawDots, (c) => drawEnd(c, end));
  }
  drawFlying();
}
