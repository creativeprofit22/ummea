// The layers inside a form, the particles layer that flies from one of them to the other.
import type { GraphicsLayer } from "./timeline";

export type FormLayer = Extract<GraphicsLayer, { shape: "form" }>;
export type FormEnd = FormLayer["from"];
export type FormTarget = Extract<FormEnd, { kind: "text" | "rect" | "shape" }>;

export const isForm = (layer: GraphicsLayer): layer is FormLayer =>
  layer.kind === "particles" && layer.shape === "form";
export const isTarget = (end: FormEnd): end is FormTarget =>
  end.kind !== "area" && end.kind !== "line";

// The real layers a layer draws, with where each sits in it: itself, or a form's targets.
export function solidLayers(
  layer: GraphicsLayer,
): { layer: GraphicsLayer; path: ("from" | "to")[] }[] {
  if (!isForm(layer)) return [{ layer, path: [] }];
  return (["from", "to"] as const).flatMap((key) => {
    const end = layer[key];
    return isTarget(end) ? [{ layer: end, path: [key] }] : [];
  });
}
