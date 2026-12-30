import { z } from "zod";

// Must match apps/desktop/assets/fonts/manifest.json (render.test.ts checks it); core can't read apps.
export const BUNDLED_FONT_FAMILIES = [
  "Inter",
  "Archivo",
  "Anton",
  "Instrument Serif",
  "Fraunces",
  "Bricolage Grotesque",
  "JetBrains Mono",
] as const;

export const fontFamilySchema = z.enum(BUNDLED_FONT_FAMILIES, {
  error: (issue) =>
    `unknown font family ${JSON.stringify(issue.input)}; bundled: ${BUNDLED_FONT_FAMILIES.join(", ")}`,
});

export const TYPE_ROLES = ["display", "text", "accent", "mono"] as const;

export type TypeScale = { baseVertical: number; baseWide: number; ratio: number };

const FIT_STEPS = 20;
// The size of try `k` as text shrinks to fit: fixed 5% steps (no float search, so every run picks the
// same size), down to floor.
export const fitSize = (start: number, floor: number, k: number): number =>
  Math.max(floor, start * (1 - k / FIT_STEPS));

// Pixel size of a scale step: base × ratio^step × the frame's short side, unrounded.
export function typeSize(step: number, type: TypeScale, width: number, height: number): number {
  const base = height > width ? type.baseVertical : type.baseWide;
  return base * type.ratio ** step * Math.min(width, height);
}
