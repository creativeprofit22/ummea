// Reference measure → style preset draft, plus the diff and merge used to layer it over a project's style.
import {
  stylePresetSchema,
  withoutJobEasings,
  type ReadonlyStylePreset,
  type StylePresetOverrides,
} from "@ummea/core";
import { z } from "zod";
import type { ReferenceMeasure } from "./reference";
import type { FastEdges } from "./reference-edges";
import type { ShotElements } from "./reference-elements";
import { byAccentTie, round, VIVID_CHROMA, type Swatch } from "./reference-colour";

// Reference → preset draft. Neutral points and scales are ummea taste defaults, not standards.
const NEUTRAL = { chroma: 20, spreadL: 22, meanL: 50 };
// Below this Lab chroma a swatch reads as grey, so it never becomes an accent.
const ACCENT_MIN_CHROMA = 10;
const clampRound = (n: number, lo: number, hi: number) => {
  const v = round(Math.min(hi, Math.max(lo, n)), 2);
  return Math.abs(v) < 0.05 ? 0 : v;
};
const chroma = (s: Swatch) => Math.hypot(s.lab[1], s.lab[2]);

export function draftPalette(swatches: Swatch[], accents: Swatch[]): Record<string, string> {
  const [bg, ...rest] = swatches;
  if (!bg) return {};
  const take = (pick: (s: Swatch) => number, keep: (s: Swatch) => boolean = () => true) => {
    let best = -1;
    rest.forEach((s, i) => {
      if (keep(s) && (best < 0 || pick(s) > pick(rest[best]!))) best = i;
    });
    return best < 0 ? undefined : rest.splice(best, 1)[0];
  };
  const out: Record<string, string> = { bg: bg.hex };
  const ink = take((s) => Math.abs(s.lab[0] - bg.lab[0]));
  if (ink) out.ink = ink.hex;
  // Accent slots: vivid main swatches first, then extra accents in order (near ties: most distinct first), then any coloured swatch.
  const extra = [...accents].sort(byAccentTie(swatches));
  const pickAccent = () =>
    take(chroma, (s) => chroma(s) >= VIVID_CHROMA) ??
    extra.shift() ??
    take(chroma, (s) => chroma(s) >= ACCENT_MIN_CHROMA);
  const accent = pickAccent();
  if (accent) out.accent = accent.hex;
  const accent2 = pickAccent();
  if (accent2) out.accent2 = accent2.hex;
  const surface = take((s) => -Math.abs(s.lab[0] - bg.lab[0]));
  if (surface) out.surface = surface.hex;
  if (ink) {
    const [lo, hi] = [Math.min(bg.lab[0], ink.lab[0]), Math.max(bg.lab[0], ink.lab[0])];
    const mid = (lo + hi) / 2;
    const sub = take(
      (s) => -Math.abs(s.lab[0] - mid),
      (s) => s.lab[0] > lo && s.lab[0] < hi,
    );
    if (sub) out.sub = sub.hex;
  }
  return out;
}

export type MotionTiming = { moveSeconds?: number; gapSeconds?: number };
// Fewer readings than this say nothing; longer spans are holds or drifts, not one move or one stagger.
const MOVE_SAMPLES = 5;
const GAP_SAMPLES = 4;
const MOVE_MAX_S = 2;
const GAP_MAX_S = 1;

const medianOf = (values: number[], least: number) => {
  if (values.length < least) return undefined;
  values.sort((a, b) => a - b);
  return round(values[values.length >> 1]!, 2);
};

// Typical length of one element's move or growth, and time between element starts inside a shot.
export function motionTiming(shots: ShotElements[]): MotionTiming {
  const moves = shots.flatMap((s) =>
    s.elements.flatMap((e) =>
      (e.motions ?? [])
        .filter((m) => m.channel === "position" || m.channel === "size")
        .map((m) => m.toS - m.fromS)
        .filter((d) => d > 0 && d <= MOVE_MAX_S),
    ),
  );
  const gaps = shots.flatMap((s) => {
    // Elements already there when the shot opens didn't start in it.
    const starts = [...new Set(s.elements.map((e) => e.fromS))]
      .filter((t) => t > s.startS + 0.001)
      .sort((a, b) => a - b);
    return starts
      .slice(1)
      .map((t, i) => t - starts[i]!)
      .filter((d) => d <= GAP_MAX_S);
  });
  const moveSeconds = medianOf(moves, MOVE_SAMPLES);
  const gapSeconds = medianOf(gaps, GAP_SAMPLES);
  return {
    ...(moveSeconds !== undefined && { moveSeconds }),
    ...(gapSeconds !== undefined && { gapSeconds }),
  };
}

// Says what was read about motion blur; only a sharp reading changes the draft.
function blurNote(edges: FastEdges | undefined): string {
  if (!edges) return "motion blur not read; pass elements: true to read it";
  const { verdict, moves } = edges;
  if (verdict === "sharp")
    return `fast moves stay sharp (${moves} read), so motion blur is off (blurSamples 1)`;
  if (verdict === "blurred") return `fast moves are motion-blurred (${moves} read); blur unchanged`;
  return `can't tell if fast moves are sharp or blurred (${moves} read); blur unchanged`;
}

// Preset fields a reference suggests, before diffing against the current preset.
export function lookDraft(measure: ReferenceMeasure): {
  style: StylePresetOverrides;
  notes: string[];
} {
  const notes: string[] = [];
  const style: StylePresetOverrides = {};
  if (measure.shotsS.length >= 3) {
    const { p10, median, p90 } = measure.shotS;
    style.pacing = {
      shotMinS: round(p10, 2),
      shotDefaultS: round(Math.max(median, p10), 2),
      shotMaxS: round(Math.max(p90, median, p10), 2),
      hookFirstCutS: round(measure.cutsS[0]!, 2),
    };
  } else notes.push(`pacing unchanged: ${measure.shotsS.length} shot(s) is too few to read`);
  const g = measure.grade;
  const palette = draftPalette(measure.swatches, measure.accents);
  style.colour = {
    palette,
    grade: {
      exposure: clampRound((g.meanL - NEUTRAL.meanL) / 50, -1, 1),
      contrast: clampRound((g.spreadL - NEUTRAL.spreadL) / 40, -0.5, 0.5),
      saturation: clampRound((g.meanChroma - NEUTRAL.chroma) / 40, -0.6, 0.6),
      temperature: clampRound(g.warmthB / 30, -0.5, 0.5),
      tint: clampRound(g.tintA / 30, -0.5, 0.5),
    },
  };
  const missing = ["surface", "ink", "sub", "accent", "accent2"].filter((k) => !(k in palette));
  if (missing.length > 0) notes.push(`palette keeps current ${missing.join(", ")}`);
  const entrance = { high: "slam", medium: "pop", calm: "tiltIn" } as const;
  style.motion = { entrance: entrance[measure.energy.level] };
  if (measure.fastEdges?.verdict === "sharp") style.motion.blurSamples = 1;
  notes.push(blurNote(measure.fastEdges));
  if (measure.timing && Object.keys(measure.timing).length > 0) style.motionFeel = measure.timing;
  const { strokeWidthPermille, grain } = measure.surface ?? {};
  if (strokeWidthPermille !== undefined) style.shape = { strokeWidthPermille };
  if (grain) {
    style.texture = { kind: "noise", colors: ["bg", "surface"] };
    notes.push("background grain seen; only its presence is measured, not the kind of texture");
  }
  if (measure.beatsS.length > 0) {
    const { p10, median, p90 } = measure.beatS;
    const n = measure.beatsS.length;
    notes.push(
      `new element about every ${round(median, 1)} s inside shots (${round(p10, 1)}-${round(p90, 1)} s, ${n} beat${n === 1 ? "" : "s"})`,
    );
  }
  return { style, notes };
}

type Tree = { [key: string]: unknown };
const isTree = (v: unknown): v is Tree => typeof v === "object" && v !== null && !Array.isArray(v);

// Only the leaves that differ from the current resolved preset; empty groups drop out.
export function diffStyle(draft: Tree, current: Tree | ReadonlyStylePreset): Tree {
  const out: Tree = {};
  for (const [key, value] of Object.entries(draft)) {
    const now = (current as Tree)[key];
    if (isTree(value)) {
      const inner = diffStyle(value, isTree(now) ? now : {});
      if (Object.keys(inner).length > 0) out[key] = inner;
    } else if (!Bun.deepEquals(value, now)) out[key] = value;
  }
  return out;
}

// Deep merge for layering a draft over a project's saved style; b wins. As when styles resolve, a single
// motion easing in b means every job, so it replaces a's job easings.
export function mergeStyle(a: Tree, b: Tree): Tree {
  const out: Tree = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const saved = out[key];
    if (isTree(value) && isTree(saved)) {
      const allJobs = key === "motionFeel" && (value.easing ?? null) !== null;
      out[key] = mergeStyle(allJobs ? withoutJobEasings(saved) : saved, value);
    } else out[key] = value;
  }
  return out;
}

function dropNulls(merged: Tree, patch: Tree, schema?: unknown): Tree {
  const out: Tree = { ...merged };
  const fields: Tree = schema instanceof z.ZodObject ? schema.shape : {};
  for (const [key, value] of Object.entries(patch)) {
    const field = fields[key];
    // Some settings (a shape's shadow, dashes) take null as "none", which must override the look.
    if (value === null) {
      if (!(field instanceof z.ZodNullable)) delete out[key];
    } else if (isTree(value)) out[key] = dropNulls(out[key] as Tree, value, field);
  }
  return out;
}

// The style to save after an edit: the patch over the saved style, where null removes a setting or group
// unless the setting itself takes null.
export function patchStyle(saved: Tree, patch: unknown): unknown {
  // Not an object: hand it on so the project schema rejects it.
  return isTree(patch) ? dropNulls(mergeStyle(saved, patch), patch, stylePresetSchema) : patch;
}
