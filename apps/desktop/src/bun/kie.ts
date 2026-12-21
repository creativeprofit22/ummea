// kie.ai image and video generation: POST createTask, poll recordInfo with backoff under a total
// wait cap, download the result without the key, charge the project budget once.
// Mechanics after supa-video-produzah media-generation (kie.rs, http.rs, job.rs, cost_ledger.rs).
// kie.ai has no cancel endpoint: cancel stops our side; a submitted task keeps running and bills.
import { statSync } from "node:fs";
import { extname } from "node:path";
import type { Journal } from "./journal";
import { NetError, type ProviderNet } from "./provider-net";
import { KIE_KEY, type Secrets } from "./secrets";

export type KieKind = "image" | "video";
export type KieRequest = {
  kind: KieKind;
  prompt: string;
  draft: boolean;
  /** Ignored by image-to-video: the start image sets the shape. */
  aspectRatio?: string;
  /** Whole seconds; video only. */
  seconds?: number;
  /** Public https URL: the video's first frame, or the image's reference. */
  startImageUrl?: string;
  /** Local png/jpg/jpeg/webp reference; image only, uploaded to kie.ai inside generate. */
  referencePath?: string;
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
export type KieModelId =
  | typeof KIE_IMAGE_DRAFT
  | typeof KIE_IMAGE_FINAL
  | typeof KIE_IMAGE_DRAFT_REF
  | typeof KIE_IMAGE_FINAL_REF
  | typeof KIE_VIDEO_DRAFT
  | typeof KIE_VIDEO_FINAL
  | typeof KIE_VIDEO_FROM_IMAGE;

type KieModel = {
  kind: KieKind;
  unit: "image" | "second";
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
  if (draft) return KIE_VIDEO_DRAFT;
  return startImage ? KIE_VIDEO_FROM_IMAGE : KIE_VIDEO_FINAL;
}

const modelFor = (req: KieRequest) =>
  resolveModel(req.kind, req.draft, req.startImageUrl ?? req.referencePath);

const invalid = (message: string) => new KieError("invalid", message, false);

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
    if (s !== undefined) throw invalid("Seconds are for video only");
    return;
  }
  const [min, max] = spec.seconds;
  const whole = s !== undefined && Number.isInteger(s);
  if (!whole || s < min || s > max)
    throw invalid(`Video length must be whole seconds from ${min} to ${max} for ${model}`);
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

export function estimateMicroUsd(model: KieModelId, seconds?: number): number {
  const spec = KIE_MODELS[model];
  return spec.unit === "image" ? spec.microUsdPerUnit : spec.microUsdPerUnit * (seconds ?? 0);
}

export const creditsToMicroUsd = (credits: number) => Math.ceil(credits * KIE_MICRO_USD_PER_CREDIT);

export type KieResult = {
  path: string;
  bytes: number;
  model: KieModelId;
  taskId: string;
  seconds: number | null;
  chargedMicroUsd: number;
};
export type PollPolicy = { initialMs: number; maxMs: number; maxWaitMs: number };
type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

const BASE = "https://api.kie.ai/api/v1/jobs";
const UPLOAD = "https://kieai.redpandaai.co/api/file-base64-upload";
const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
const REFERENCE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};
const TASK_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const DEFAULT_POLL: PollPolicy = { initialMs: 2_000, maxMs: 15_000, maxWaitMs: 20 * 60_000 };
const REFUSALS: Record<number, string> = {
  401: "kie.ai rejected the key",
  402: "not enough kie.ai credits",
  429: "kie.ai is rate limiting; try again shortly",
};
const refusal = (code: number) => REFUSALS[code] ?? `kie.ai refused the task (code ${code})`;
const usd = (microUsd: number) => `$${(microUsd / 1_000_000).toFixed(2)}`;

// oxlint-disable-next-line typescript/no-explicit-any -- provider replies are untyped JSON
type Json = any;
const parse = (text: string): Json => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

function scrub(text: string, hidden: (string | null | undefined)[]): string {
  let safe = text.replace(/\b(?:https?|oss):\/\/\S+/gi, "[url]");
  for (const value of hidden)
    if (value && value.length >= 4) safe = safe.split(value).join("[hidden]");
  return safe;
}

export function resultExt(kind: KieKind, url: string): string {
  if (kind === "video") return "mp4";
  let ext = "";
  try {
    ext = new URL(url).pathname.split(".").pop()?.toLowerCase() ?? "";
  } catch {}
  return ["png", "jpg", "jpeg", "webp"].includes(ext) ? ext : "png";
}

const defaultSleep: Sleep = (ms) => Bun.sleep(ms);

export function createKie(deps: {
  net: ProviderNet;
  secrets: Secrets;
  budget: Pick<Journal, "budget" | "charge">;
  log: (line: string) => void;
  sleep?: Sleep;
  now?: () => number;
  poll?: Partial<PollPolicy>;
}) {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const policy = { ...DEFAULT_POLL, ...deps.poll };

  async function key(): Promise<string> {
    const value = await deps.secrets.get(KIE_KEY);
    if (!value) throw new KieError("no_key", "No kie.ai key saved; add it in Settings", false);
    return value;
  }
  const bearer = (value: string) => ({ header: "authorization", value: `Bearer ${value}` });
  const cancelled = (billed: boolean) => new KieError("cancelled", "cancelled", billed);

  // Waits, rejecting as soon as the signal aborts.
  async function pause(ms: number, signal?: AbortSignal) {
    if (signal?.aborted) throw cancelled(true);
    if (!signal) return sleep(ms);
    let onAbort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(cancelled(true));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      await Promise.race([sleep(ms, signal), aborted]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    if (signal.aborted) throw cancelled(true);
  }

  // After submit every failure may have been billed (supa may_have_been_billed).
  function fromNet(error: unknown, what: string): KieError {
    if (error instanceof KieError) return error;
    if (error instanceof NetError)
      return error.code === "cancelled"
        ? cancelled(true)
        : new KieError("network", `${what} failed: ${error.message}`, true);
    return new KieError("network", `${what} failed`, true);
  }

  async function createWith(
    apiKey: string,
    model: KieModelId,
    req: KieRequest,
    signal?: AbortSignal,
  ) {
    if (signal?.aborted) throw cancelled(false);
    let text: string;
    try {
      ({ text } = await deps.net.request("kie", `${BASE}/createTask`, {
        method: "POST",
        json: { model, input: taskInput(model, req) },
        credential: bearer(apiKey),
        signal,
      }));
    } catch (error) {
      // A 4xx answer means kie.ai refused it, so nothing ran.
      if (error instanceof NetError && error.status && error.status < 500)
        throw new KieError("refused", refusal(error.status), false);
      // Cancelled while queued behind another kie.ai call or waiting to retry: never reached kie.ai.
      if (error instanceof NetError && error.code === "cancelled" && !error.sent)
        throw cancelled(false);
      throw fromNet(error, "kie.ai task create");
    }
    const reply = parse(text);
    const code = reply?.code;
    if (typeof code === "number" && code !== 200)
      throw new KieError("refused", refusal(code), false);
    const taskId = reply?.data?.taskId;
    if (typeof taskId !== "string" || !TASK_ID.test(taskId))
      throw new KieError("bad_reply", "kie.ai returned no usable task id", true);
    return taskId;
  }

  // Free and before the task, so every failure here is unbilled. kie.ai deletes it after 24 hours.
  async function uploadWith(apiKey: string, path: string, signal?: AbortSignal): Promise<string> {
    const ext = extname(path).toLowerCase();
    const mime = REFERENCE_TYPES[ext];
    if (!mime) throw invalid("The reference image must be png, jpg or webp");
    const size = statSync(path, { throwIfNoEntry: false })?.size;
    if (size === undefined) throw invalid("The reference image file is missing");
    if (size > MAX_REFERENCE_BYTES) throw invalid("The reference image is over 10 MB");
    if (signal?.aborted) throw cancelled(false);
    const base64 = Buffer.from(await Bun.file(path).bytes()).toString("base64");
    let text: string;
    try {
      ({ text } = await deps.net.request("kie", UPLOAD, {
        method: "POST",
        // A random name, so the user's file name never leaves the machine.
        json: {
          base64Data: `data:${mime};base64,${base64}`,
          uploadPath: "ummea",
          fileName: `ref-${crypto.randomUUID()}${ext}`,
        },
        credential: bearer(apiKey),
        signal,
      }));
    } catch (error) {
      if (error instanceof NetError && error.status)
        throw new KieError("refused", `kie.ai upload: ${refusal(error.status)}`, false);
      if (error instanceof NetError && error.code === "cancelled") throw cancelled(false);
      const why = error instanceof NetError ? `: ${error.message}` : "";
      throw new KieError("network", `kie.ai upload failed${why}`, false);
    }
    const reply = parse(text);
    if (typeof reply?.code === "number" && reply.code !== 200)
      throw new KieError("refused", `kie.ai upload: ${refusal(reply.code)}`, false);
    const url = reply?.data?.downloadUrl;
    let https = false;
    try {
      https = typeof url === "string" && new URL(url).protocol === "https:";
    } catch {}
    if (!https) throw new KieError("bad_reply", "kie.ai upload returned no usable URL", false);
    return url as string;
  }

  async function pollWith(
    apiKey: string,
    taskId: string,
    opts: { signal?: AbortSignal; maxWaitMs?: number } = {},
  ): Promise<{ url: string; creditsConsumed: number | null }> {
    const maxWait = opts.maxWaitMs ?? policy.maxWaitMs;
    const started = now();
    const bad = (what: string) => new KieError("bad_reply", `kie.ai ${what}`, true);
    let interval = policy.initialMs;
    for (;;) {
      await pause(interval, opts.signal);
      let text: string;
      try {
        ({ text } = await deps.net.request(
          "kie",
          `${BASE}/recordInfo?taskId=${encodeURIComponent(taskId)}`,
          { credential: bearer(apiKey), signal: opts.signal },
        ));
      } catch (error) {
        throw fromNet(error, "kie.ai status check");
      }
      const record = parse(text);
      if (record?.code !== 200) throw bad("refused to report the task");
      const data = record.data;
      const credits =
        typeof data?.creditsConsumed === "number" &&
        Number.isFinite(data.creditsConsumed) &&
        data.creditsConsumed >= 0
          ? (data.creditsConsumed as number)
          : null;
      switch (data?.state) {
        case "success": {
          const url = parse(typeof data.resultJson === "string" ? data.resultJson : "")
            ?.resultUrls?.[0];
          if (typeof url !== "string" || url.length === 0) throw bad("returned no result URL");
          return { url, creditsConsumed: credits };
        }
        case "fail": {
          const failCode =
            typeof data.failCode === "string" || typeof data.failCode === "number"
              ? String(data.failCode).slice(0, 20)
              : "?";
          const why = typeof data.failMsg === "string" ? data.failMsg.slice(0, 160).trim() : "";
          const message = scrub(`kie.ai task failed (code ${failCode})${why ? `: ${why}` : ""}`, [
            apiKey,
          ]);
          throw new KieError("failed", message, true, credits);
        }
        case "waiting":
        case "queuing":
        case "generating":
          break;
        default:
          throw bad("reported an unknown task state");
      }
      interval = Math.min(interval * 2, policy.maxMs);
      if (now() - started + interval > maxWait)
        throw new KieError("timeout", "kie.ai did not finish in time", true);
    }
  }

  async function download(
    url: string,
    opts: { projectFolder: string; name: string; maxBytes: number; signal?: AbortSignal },
  ) {
    try {
      return await deps.net.download("kie-files", url, opts);
    } catch (error) {
      throw fromNet(error, "kie.ai result download");
    }
  }

  return {
    createTask: async (req: KieRequest, signal?: AbortSignal) => {
      if (req.referencePath !== undefined)
        throw invalid("A reference file needs generate, which uploads it first");
      const model = modelFor(req);
      checkRequest(model, req);
      return createWith(await key(), model, req, signal);
    },
    poll: async (taskId: string, opts: { signal?: AbortSignal; maxWaitMs?: number } = {}) =>
      pollWith(await key(), taskId, opts),
    download,

    // The only path that charges: once, with what kie.ai reports, else the estimate if sent.
    async generate(
      projectId: string,
      projectFolder: string,
      req: KieRequest,
      signal?: AbortSignal,
    ): Promise<KieResult> {
      const started = performance.now();
      const secs = () => ((performance.now() - started) / 1000).toFixed(1);
      const model = modelFor(req);
      checkRequest(model, req);
      const apiKey = await key();
      const estimate = estimateMicroUsd(model, req.seconds);
      const budget = deps.budget.budget(projectId);
      const left = (budget?.limitMicroUsd ?? 0) - (budget?.spentMicroUsd ?? 0);
      if (estimate > left)
        throw new KieError(
          "over_budget",
          budget
            ? `This ${req.kind} costs about ${usd(estimate)}; the budget has ${usd(Math.max(0, left))} left`
            : `This ${req.kind} costs about ${usd(estimate)}; set a budget for this project first`,
          false,
        );

      if (req.referencePath !== undefined) {
        try {
          const startImageUrl = await uploadWith(apiKey, req.referencePath, signal);
          req = { ...req, startImageUrl, referencePath: undefined };
        } catch (error) {
          const failure =
            error instanceof KieError
              ? error
              : new KieError("network", "kie.ai upload failed", false);
          failure.message = scrub(failure.message, [apiKey, req.prompt.trim(), req.referencePath]);
          deps.log(`kie image failed: ${failure.message} in ${secs()} s, charged 0 micro-USD`);
          throw failure;
        }
      }

      let billed = false;
      let credits: number | null = null;
      let failure: KieError | null = null;
      let result: Omit<KieResult, "chargedMicroUsd"> | null = null;
      try {
        const taskId = await createWith(apiKey, model, req, signal);
        billed = true;
        const done = await pollWith(apiKey, taskId, { signal });
        credits = done.creditsConsumed;
        const file = await download(done.url, {
          projectFolder,
          name: `kie-${taskId.slice(0, 100)}.${resultExt(req.kind, done.url)}`,
          maxBytes: req.kind === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES,
          signal,
        });
        result = {
          path: file.path,
          bytes: file.bytes,
          model,
          taskId,
          seconds: req.kind === "video" ? (req.seconds ?? null) : null,
        };
      } catch (error) {
        failure =
          error instanceof KieError ? error : new KieError("network", "kie.ai call failed", billed);
        billed ||= failure.billed;
        credits = failure.creditsConsumed ?? credits;
      }

      const charged = credits !== null ? creditsToMicroUsd(credits) : billed ? estimate : 0;
      if (charged > 0) deps.budget.charge(projectId, charged);
      if (failure) {
        failure.chargedMicroUsd = charged;
        failure.message = scrub(failure.message, [apiKey, req.prompt.trim()]);
        deps.log(
          `kie ${req.kind} failed: ${failure.message} in ${secs()} s, charged ${charged} micro-USD`,
        );
        throw failure;
      }
      deps.log(`kie ${req.kind} done in ${secs()} s, charged ${charged} micro-USD`);
      return { ...result!, chargedMicroUsd: charged };
    },
  };
}

export type Kie = ReturnType<typeof createKie>;
