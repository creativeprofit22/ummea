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

export type FontFamily = z.infer<typeof fontFamilySchema>;

export const TYPE_ROLES = ["display", "text", "accent", "mono"] as const;
export type TypeRole = (typeof TYPE_ROLES)[number];

export type TypeScale = { baseVertical: number; baseWide: number; ratio: number };

// Pixel size of a scale step: base × ratio^step × the frame's short side, unrounded.
export function typeSize(step: number, type: TypeScale, width: number, height: number): number {
  const base = height > width ? type.baseVertical : type.baseWide;
  return base * type.ratio ** step * Math.min(width, height);
}
