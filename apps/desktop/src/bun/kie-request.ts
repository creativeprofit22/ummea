// kie.ai request checks and each model's task body.
import {
  KIE_IMAGE_DRAFT,
  KIE_IMAGE_DRAFT_REF,
  KIE_IMAGE_FINAL,
  KIE_IMAGE_FINAL_REF,
  KIE_MODELS,
  KIE_MUSIC,
  KIE_SOUND,
  KIE_VIDEO_DRAFT,
  KIE_VIDEO_FINAL,
  KIE_VIDEO_FROM_IMAGE,
  KieError,
  resolveModel,
  type KieModel,
  type KieModelId,
  type KieRequest,
} from "./kie-models";

export const modelFor = (req: KieRequest) =>
  req.kind === "audio" && req.music
    ? KIE_MUSIC
    : resolveModel(req.kind, req.draft, req.startImageUrl ?? req.referencePath);

export const invalid = (message: string) => new KieError("invalid", message, false);

const isHttpsUrl = (url: string) => {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
};

function checkPrompt(spec: KieModel, prompt: string): void {
  const length = prompt.trim().length;
  if (length === 0) throw invalid("The prompt is empty");
  if (length > spec.maxPrompt) throw invalid(`The prompt is over ${spec.maxPrompt} characters`);
}

function checkAspectRatio(model: KieModelId, spec: KieModel, ratio = ""): void {
  if (spec.aspectRatios && !spec.aspectRatios.includes(ratio))
    throw invalid(`Aspect ratio must be one of ${spec.aspectRatios.join(", ")} for ${model}`);
}

function checkSeconds(model: KieModelId, spec: KieModel, s: number | undefined): void {
  if (!spec.seconds) {
    if (s !== undefined)
      throw invalid(
        spec.kind === "audio" ? "Suno effects take no length" : "Seconds are for video only",
      );
    return;
  }
  const [min, max] = spec.seconds;
  const whole = s !== undefined && Number.isInteger(s);
  if (!whole || s < min || s > max)
    throw invalid(
      `${spec.kind === "audio" ? "Music" : "Video"} length must be whole seconds from ${min} to ${max} for ${model}`,
    );
}

function checkReference(model: KieModelId, spec: KieModel, req: KieRequest): void {
  if (req.referencePath !== undefined && req.kind !== "image")
    throw invalid("A reference file is for images only");
  const hasReference = req.startImageUrl !== undefined || req.referencePath !== undefined;
  if (!hasReference) {
    if (spec.startImage === "required") throw invalid(`${model} needs a reference image`);
    return;
  }
  if (spec.startImage === "none") throw invalid(`${model} takes no reference image`);
  if (req.startImageUrl !== undefined && !isHttpsUrl(req.startImageUrl))
    throw invalid("The reference image must be a public https URL");
}

export function checkRequest(model: KieModelId, req: KieRequest): void {
  const spec = KIE_MODELS[model];
  if (spec.kind !== req.kind) throw invalid(`${model} makes ${spec.kind}, not ${req.kind}`);
  checkPrompt(spec, req.prompt);
  checkAspectRatio(model, spec, req.aspectRatio);
  checkSeconds(model, spec, req.seconds);
  checkReference(model, spec, req);
}

export const SUNO_VERSION = "V6_1";

// Each model's own input fields (docs.kie.ai; supa tests/fixtures/kie).
export function taskInput(model: KieModelId, req: KieRequest): Record<string, unknown> {
  const prompt = req.prompt.trim();
  switch (model) {
    case KIE_IMAGE_DRAFT:
      return { prompt, aspect_ratio: req.aspectRatio, output_format: "png" };
    case KIE_IMAGE_DRAFT_REF:
      return {
        prompt,
        input_urls: [req.startImageUrl],
        aspect_ratio: req.aspectRatio,
        output_format: "png",
      };
    // Fixed at 2K high so the worst-case price stays true.
    case KIE_IMAGE_FINAL:
      return {
        prompt,
        aspect_ratio: req.aspectRatio,
        resolution: "2K",
        quality: "high",
        output_format: "png",
      };
    case KIE_IMAGE_FINAL_REF:
      return {
        prompt,
        input_urls: [req.startImageUrl],
        aspect_ratio: req.aspectRatio,
        resolution: "2K",
        quality: "high",
        output_format: "png",
      };
    case KIE_SOUND:
      return {
        model: SUNO_VERSION,
        prompt,
        sound_loop: false,
        ...(req.soundKey ? { sound_key: req.soundKey } : {}),
        ...(req.bpm ? { sound_tempo: req.bpm } : {}),
      };
    // Custom mode is what takes a length; without vocals it needs no lyrics.
    case KIE_MUSIC:
      return {
        model: SUNO_VERSION,
        custom_mode: true,
        instrumental: true,
        title: (req.title ?? "ummea").slice(0, 80),
        style: prompt,
        duration: req.seconds,
      };
    case KIE_VIDEO_DRAFT:
      return {
        prompt,
        duration: req.seconds,
        aspect_ratio: req.aspectRatio,
        resolution: "360p",
        ...(req.startImageUrl ? { first_frame_url: req.startImageUrl } : {}),
      };
    case KIE_VIDEO_FINAL:
      return { prompt, aspect_ratio: req.aspectRatio, duration: req.seconds, resolution: "2K" };
    case KIE_VIDEO_FROM_IMAGE:
      return {
        prompt,
        first_frame_url: req.startImageUrl,
        duration: req.seconds,
        resolution: "2K",
      };
  }
}
