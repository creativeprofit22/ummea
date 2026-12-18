// Caption look data and the pure per-word state behind karaoke highlight and keyword lifts.
// Word state adapted from diffusion-studio-2 @9186df4 modplanet/format/short.ts stripState.
import { z } from "zod";
import { EASING_HELP, easeBetween, easingSpec } from "./motion";
import type { CaptionItem } from "./timeline";
import { TYPE_ROLES } from "./type-scale";

export const PALETTE_COLOURS = ["bg", "surface", "ink", "sub", "accent", "accent2"] as const;
export type PaletteColour = (typeof PALETTE_COLOURS)[number];

const colourRef = z
  .string()
  .refine(
    (s) => /^#[0-9a-fA-F]{6}$/.test(s) || (PALETTE_COLOURS as readonly string[]).includes(s),
    {
      error: (iss) =>
        `not a colour: ${JSON.stringify(iss.input)} (expected #rrggbb or ${PALETTE_COLOURS.join(", ")})`,
    },
  );
const easingRef = z
  .string()
  .max(200)
  .refine((s) => easingSpec(s) !== undefined, {
    error: (iss) => `Unknown easing ${JSON.stringify(iss.input)}: use one of ${EASING_HELP}`,
  });
const frames = z.int().nonnegative();

const captionLookShape = {
  role: z.enum(TYPE_ROLES),
  // Type-scale step (type-scale.ts): 1.5 is about 79 px on 1080x1920.
  step: z.number(),
  weight: z.int().min(100).max(900),
  case: z.enum(["none", "upper"]),
  trackingPercent: z.number(),
  fill: colourRef,
  upcomingFill: colourRef,
  activeFill: colourRef,
  liftFill: colourRef,
  outlineFill: colourRef,
  // Visible outline thickness as a share of the font size; 0 draws none.
  outlineWidth: z.number().min(0),
  box: z.enum(["none", "line", "word"]),
  boxFill: colourRef,
  boxOpacity: z.number().min(0).max(1),
  highlight: z.enum(["none", "colour", "pill"]),
  // show: upcoming words in fill; dim: in upcomingFill; hide: each word appears as it is spoken.
  upcoming: z.enum(["show", "dim", "hide"]),
  activeHoldFrames: frames,
  // Where the block sits inside layout.captionBand.
  position: z.enum(["top", "middle", "bottom"]),
  wordEasing: easingRef,
  wordInFrames: frames,
  liftScale: z.number().positive(),
  liftEasing: easingRef,
  liftInFrames: frames,
};

export const captionLookSchema = z.object(captionLookShape).strict();
export const captionLookOverrideSchema = captionLookSchema.partial();
export type CaptionLook = z.infer<typeof captionLookSchema>;
export type CaptionLookOverride = z.infer<typeof captionLookOverrideSchema>;

export const DEFAULT_CAPTION_LOOK: Readonly<CaptionLook> = Object.freeze({
  role: "text",
  step: 1.5,
  weight: 800,
  case: "none",
  trackingPercent: -1,
  fill: "ink",
  upcomingFill: "sub",
  activeFill: "accent",
  // Distinct from activeFill so a lifted word never merges with the highlighted one next to it.
  liftFill: "accent2",
  outlineFill: "bg",
  outlineWidth: 0.08,
  box: "none",
  boxFill: "bg",
  boxOpacity: 0.7,
  highlight: "colour",
  upcoming: "dim",
  activeHoldFrames: 8,
  position: "bottom",
  wordEasing: "snappy",
  wordInFrames: 6,
  liftScale: 1.25,
  liftEasing: "bouncy",
  liftInFrames: 12,
});

// Palette names resolve to the style's colours; any #… (#rrggbb, #rrggbbaa) passes through.
export const captionColour = (ref: string, palette: Readonly<Record<PaletteColour, string>>) =>
  ref.startsWith("#") ? ref : palette[ref as PaletteColour];

type TimedWord = { startFrame: number; endFrame: number; lift?: true };

export type CaptionWordState = {
  spoken: boolean;
  active: boolean;
  // Eased 0..1 (springs may overshoot); 1 once settled.
  enter: number;
  lift: number;
  // True while either ease is still running, so renders must redraw.
  moving: boolean;
};

const progress = (rel: number, start: number, length: number) =>
  length <= 0 ? 1 : Math.min(1, Math.max(0, (rel - start) / length));

// Words up to relFrame are spoken; the last spoken one is active until endFrame + hold.
// Word starts never go backwards (timeline-check.ts), so the scan stops at the first upcoming word.
export function activeCaptionWord(
  words: readonly TimedWord[],
  relFrame: number,
  holdFrames: number,
): number {
  let last = -1;
  while (last + 1 < words.length && words[last + 1]!.startFrame <= relFrame) last++;
  if (last < 0) return -1;
  return relFrame < words[last]!.endFrame + holdFrames ? last : -1;
}

// relFrame undefined (a still with no time) gives the settled, fully spoken line with no highlight.
export function captionWordStates(
  words: readonly TimedWord[],
  relFrame: number | undefined,
  look: Pick<
    CaptionLook,
    "activeHoldFrames" | "wordEasing" | "wordInFrames" | "liftEasing" | "liftInFrames"
  >,
): CaptionWordState[] {
  if (relFrame === undefined)
    return words.map((w) => ({
      spoken: true,
      active: false,
      enter: 1,
      lift: w.lift ? 1 : 0,
      moving: false,
    }));
  const active = activeCaptionWord(words, relFrame, look.activeHoldFrames);
  return words.map((w, i) => {
    const spoken = w.startFrame <= relFrame;
    const enterK = spoken ? progress(relFrame, w.startFrame, look.wordInFrames) : 0;
    const liftK = spoken && w.lift ? progress(relFrame, w.startFrame, look.liftInFrames) : 0;
    return {
      spoken,
      active: i === active,
      enter: easeBetween(0, 1, enterK, look.wordEasing),
      lift: w.lift ? easeBetween(0, 1, liftK, look.liftEasing) : 0,
      moving: (enterK > 0 && enterK < 1) || (liftK > 0 && liftK < 1),
    };
  });
}

// Identifies what a caption shows at a frame: equal keys draw equal pixels, so stills reuse buffers.
// Ease values are rounded to 3 decimals so blur sub-frames give stable keys.
export function captionStateKey(
  words: readonly TimedWord[] | undefined,
  relFrame: number,
  look: Parameters<typeof captionWordStates>[2],
): string {
  if (!words?.length) return "";
  const states = captionWordStates(words, relFrame, look);
  const spoken = states.filter((s) => s.spoken).length;
  const active = states.findIndex((s) => s.active);
  const moving = states
    .map((s, i) => (s.moving ? `${i}:${s.enter.toFixed(3)}:${s.lift.toFixed(3)}` : ""))
    .filter(Boolean)
    .join(";");
  return `${spoken}/${active}/${moving}`;
}

// The word texts a caption draws (before look.case) and how many fall on each of its own lines:
// timed words when present, else the text's words; the text's line breaks only when counts match.
export function captionDisplay(item: CaptionItem): { words: string[]; breaks: number[] } {
  const words = item.words?.length
    ? item.words.map((w) => w.text)
    : item.text.split(/\s+/).filter(Boolean);
  const paragraphs = item.text.split(/\r?\n/).map((p) => p.split(/\s+/).filter(Boolean).length);
  const breaks =
    paragraphs.reduce((a, b) => a + b, 0) === words.length ? paragraphs : [words.length];
  return { words, breaks };
}

// The drawn words as plain text, one line per kept line break (SRT keeps case as written).
export function captionDisplayText(item: CaptionItem): string {
  const { words, breaks } = captionDisplay(item);
  const lines: string[] = [];
  let next = 0;
  for (const count of breaks) {
    if (count) lines.push(words.slice(next, next + count).join(" "));
    next += count;
  }
  return lines.join("\n");
}
