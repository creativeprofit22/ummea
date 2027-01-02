// kie.ai model table, request types, errors and pricing.

export type KieKind = "image" | "video" | "audio";
export type KieRequest = {
  kind: KieKind;
  prompt: string;
  draft: boolean;
  /** Ignored by image-to-video: the start image sets the shape. */
  aspectRatio?: string;
  /** Whole seconds; video and music only. */
  seconds?: number;
  /** Public https URL: the video's first frame, or the image's reference. */
  startImageUrl?: string;
  /** Local png/jpg/jpeg/webp reference; image only, uploaded to kie.ai inside generate. */
  referencePath?: string;
  /** Audio only: a piece of music instead of an effect. */
  music?: boolean;
  /** Effects only, like "Dm" or "F#". */
  soundKey?: string;
  /** Effects only. */
  bpm?: number;
  /** Music only. */
  title?: string;
};

// 1 credit = $0.005 (kie.ai/pricing, checked 2026-12-20).
export const KIE_MICRO_USD_PER_CREDIT = 5_000;

export const KIE_IMAGE_DRAFT = "gpt-image-2-6/economy-text-to-image";
export const KIE_IMAGE_FINAL = "gpt-image-2-6/flare-text-to-image";
export const KIE_IMAGE_DRAFT_REF = "gpt-image-2-6/economy-image-to-image";
export const KIE_IMAGE_FINAL_REF = "gpt-image-2-6/flare-image-to-image";
export const KIE_VIDEO_DRAFT = "google/gemini-omni-flash-1-2";
export const KIE_VIDEO_FINAL = "minimax-h3/text-to-video";
export const KIE_VIDEO_FROM_IMAGE = "minimax-h3/image-to-video";
// Suno; each task returns two takes.
export const KIE_SOUND = "ai-music-api/sounds";
export const KIE_MUSIC = "ai-music-api/generate";
export type KieModelId =
  | typeof KIE_SOUND
  | typeof KIE_MUSIC
  | typeof KIE_IMAGE_DRAFT
  | typeof KIE_IMAGE_FINAL
  | typeof KIE_IMAGE_DRAFT_REF
  | typeof KIE_IMAGE_FINAL_REF
  | typeof KIE_VIDEO_DRAFT
  | typeof KIE_VIDEO_FINAL
  | typeof KIE_VIDEO_FROM_IMAGE;

export type KieModel = {
  kind: KieKind;
  unit: "image" | "second" | "task";
  microUsdPerUnit: number;
  maxPrompt: number;
  /** null: the model takes no aspect ratio. */
  aspectRatios: readonly string[] | null;
  seconds: readonly [number, number] | null;
  startImage: "none" | "optional" | "required";
};

const H3_RATIOS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
const ECONOMY_RATIOS = ["auto", "1:1", "16:9", "9:16", "3:2", "2:3", "21:9", "4:3"] as const;
const FLARE_RATIOS = [
  "auto",
  "1:1",
  "3:2",
  "2:3",
  "4:3",
  "3:4",
  "5:4",
  "4:5",
  "16:9",
  "9:16",
  "2:1",
  "1:2",
  "21:9",
  "9:21",
  "3:1",
  "1:3",
] as const;
// Fields and prices from docs.kie.ai model pages and kie.ai model pricing, checked 2026-12-20.
export const KIE_MODELS: Record<KieModelId, KieModel> = {
  // 5 credits per 1K image.
  [KIE_IMAGE_DRAFT]: {
    kind: "image",
    unit: "image",
    microUsdPerUnit: 5 * KIE_MICRO_USD_PER_CREDIT,
    maxPrompt: 20_000,
    aspectRatios: ECONOMY_RATIOS,
    seconds: null,
    startImage: "none",
  },
  // Token-priced; 242 credits is supa's worst case for one 2K high image. creditsConsumed is charged.
  [KIE_IMAGE_FINAL]: {
    kind: "image",
    unit: "image",
    microUsdPerUnit: 242 * KIE_MICRO_USD_PER_CREDIT,
    maxPrompt: 32_000,
    aspectRatios: FLARE_RATIOS,
    seconds: null,
    startImage: "none",
  },
  // kie.ai/pricing lists gpt-image-2-6-economy from 5 credits per image (checked 2026-12-21).
  [KIE_IMAGE_DRAFT_REF]: {
    kind: "image",
    unit: "image",
    microUsdPerUnit: 5 * KIE_MICRO_USD_PER_CREDIT,
    maxPrompt: 20_000,
    aspectRatios: ECONOMY_RATIOS,
    seconds: null,
    startImage: "required",
  },
  // The 242 worst case plus one reference image's input tokens, rounded up.
  [KIE_IMAGE_FINAL_REF]: {
    kind: "image",
    unit: "image",
    microUsdPerUnit: 250 * KIE_MICRO_USD_PER_CREDIT,
    maxPrompt: 32_000,
    aspectRatios: FLARE_RATIOS,
    seconds: null,
    startImage: "required",
  },
  // 4 credits/s at 360p, the only resolution sent.
  [KIE_VIDEO_DRAFT]: {
    kind: "video",
    unit: "second",
    microUsdPerUnit: 4 * KIE_MICRO_USD_PER_CREDIT,
    maxPrompt: 20_000,
    aspectRatios: ["16:9", "9:16"],
    seconds: [3, 15],
    startImage: "optional",
  },
  // 13 credits/s at 2K, the only resolution sent.
  [KIE_VIDEO_FINAL]: {
    kind: "video",
    unit: "second",
    microUsdPerUnit: 13 * KIE_MICRO_USD_PER_CREDIT,
    maxPrompt: 7_000,
    aspectRatios: H3_RATIOS,
    seconds: [4, 15],
    startImage: "none",
  },
  // Suno effects 2.5 credits and music 12, both as billed in SOUND-1 (2027-01-01).
  [KIE_SOUND]: {
    kind: "audio",
    unit: "task",
    microUsdPerUnit: 2.5 * KIE_MICRO_USD_PER_CREDIT,
    maxPrompt: 500,
    aspectRatios: null,
    seconds: null,
    startImage: "none",
  },
  [KIE_MUSIC]: {
    kind: "audio",
    unit: "task",
    microUsdPerUnit: 12 * KIE_MICRO_USD_PER_CREDIT,
    maxPrompt: 1_000,
    aspectRatios: null,
    seconds: [10, 360],
    startImage: "none",
  },
  [KIE_VIDEO_FROM_IMAGE]: {
    kind: "video",
    unit: "second",
    microUsdPerUnit: 13 * KIE_MICRO_USD_PER_CREDIT,
    maxPrompt: 7_000,
    aspectRatios: null,
    seconds: [4, 15],
    startImage: "required",
  },
};

export type KieErrorCode =
  | "invalid"
  | "no_key"
  | "over_budget"
  | "refused"
  | "failed"
  | "timeout"
  | "cancelled"
  | "bad_reply"
  | "network";

/** Why a status check can't succeed by asking again, or not for long. */
export type KieStatusProblem = "key_rejected" | "no_audio_link";

// Messages never carry the key, the prompt or a URL.
export class KieError extends Error {
  chargedMicroUsd = 0;
  constructor(
    readonly code: KieErrorCode,
    message: string,
    /** True when kie.ai may have billed it: the task was sent. */
    readonly billed: boolean,
    /** Credits kie.ai reported for a failed task, when it did. */
    readonly creditsConsumed: number | null = null,
    readonly problem?: KieStatusProblem,
  ) {
    super(message);
    this.name = "KieError";
  }
}

export function resolveModel(kind: KieKind, draft: boolean, startImage?: string): KieModelId {
  if (kind === "image")
    return startImage
      ? draft
        ? KIE_IMAGE_DRAFT_REF
        : KIE_IMAGE_FINAL_REF
      : draft
        ? KIE_IMAGE_DRAFT
        : KIE_IMAGE_FINAL;
  if (kind === "audio") return KIE_SOUND;
  if (draft) return KIE_VIDEO_DRAFT;
  return startImage ? KIE_VIDEO_FROM_IMAGE : KIE_VIDEO_FINAL;
}

export function estimateMicroUsd(model: KieModelId, seconds?: number): number {
  const spec = KIE_MODELS[model];
  return spec.unit === "second" ? spec.microUsdPerUnit * (seconds ?? 0) : spec.microUsdPerUnit;
}

export const creditsToMicroUsd = (credits: number) => Math.ceil(credits * KIE_MICRO_USD_PER_CREDIT);

// kie.ai's reported credits win; else the estimate if the task may have been billed; else 0.
export function chargedMicroUsd(credits: number | null, billed: boolean, estimate: number) {
  if (credits !== null) return creditsToMicroUsd(credits);
  return billed ? estimate : 0;
}
