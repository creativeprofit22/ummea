// kie.ai images, video, Suno sounds: POST createTask, poll recordInfo with backoff under a total
// wait cap, download the result without the key; generate charges the project budget once.
// Mechanics after supa-video-produzah media-generation (kie.rs, http.rs, job.rs, cost_ledger.rs).
// kie.ai has no cancel endpoint: cancel stops our side; a submitted task keeps running and bills.
import { statSync } from "node:fs";
import { extname } from "node:path";
import { NetError, type ProviderNet } from "./provider-net";
import { OverBudgetError, type PaidBudget } from "./paid-budget";
import { KIE_KEY, type Secrets } from "./secrets";
import {
  KieError,
  chargedMicroUsd,
  estimateMicroUsd,
  type KieKind,
  type KieModelId,
  type KieRequest,
} from "./kie-models";
import { keyRejected, parse, readTaskRecord, resultExt, scrub, type TaskDone } from "./kie-reply";
import { checkRequest, invalid, modelFor, taskInput } from "./kie-request";

export {
  KIE_IMAGE_DRAFT,
  KIE_IMAGE_DRAFT_REF,
  KIE_IMAGE_FINAL,
  KIE_IMAGE_FINAL_REF,
  KIE_MICRO_USD_PER_CREDIT,
  KIE_MODELS,
  KIE_VIDEO_DRAFT,
  KIE_VIDEO_FINAL,
  KIE_VIDEO_FROM_IMAGE,
  KieError,
  chargedMicroUsd,
  creditsToMicroUsd,
  estimateMicroUsd,
  resolveModel,
  type KieErrorCode,
  type KieKind,
  type KieModelId,
  type KieRequest,
} from "./kie-models";
export { readTaskRecord, resultExt } from "./kie-reply";
export { checkRequest, taskInput } from "./kie-request";

export type KieResult = {
  path: string;
  bytes: number;
  model: KieModelId;
  taskId: string;
  seconds: number | null;
  chargedMicroUsd: number;
};
export type PollPolicy = { initialMs: number; maxMs: number; maxWaitMs: number };
type PollOptions = { signal?: AbortSignal; maxWaitMs?: number; kind?: KieKind };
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
export const KIE_MAX_WAIT_MS = 20 * 60_000;
const DEFAULT_POLL: PollPolicy = {
  initialMs: 2_000,
  maxMs: 15_000,
  maxWaitMs: KIE_MAX_WAIT_MS,
};
const REFUSALS: Record<number, string> = {
  401: "kie.ai rejected the key",
  402: "not enough kie.ai credits",
  429: "kie.ai is rate limiting; try again shortly",
};
const refusal = (code: number) => REFUSALS[code] ?? `kie.ai refused the task (code ${code})`;

const uploadRefused = (code: number) =>
  new KieError("refused", `kie.ai upload: ${refusal(code)}`, false);

// Checks the reference file locally, before anything is sent.
function referenceType(path: string) {
  const ext = extname(path).toLowerCase();
  const mime = REFERENCE_TYPES[ext];
  if (!mime) throw invalid("The reference image must be png, jpg or webp");
  const size = statSync(path, { throwIfNoEntry: false })?.size;
  if (size === undefined) throw invalid("The reference image file is missing");
  if (size > MAX_REFERENCE_BYTES) throw invalid("The reference image is over 10 MB");
  return { ext, mime };
}

function uploadFailure(error: unknown): KieError {
  if (!(error instanceof NetError)) return new KieError("network", "kie.ai upload failed", false);
  if (error.status) return uploadRefused(error.status);
  if (error.code === "cancelled") return new KieError("cancelled", "cancelled", false);
  return new KieError("network", `kie.ai upload failed: ${error.message}`, false);
}

function isHttps(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

function uploadedUrl(text: string): string {
  const reply = parse(text);
  if (typeof reply?.code === "number" && reply.code !== 200) throw uploadRefused(reply.code);
  const url = reply?.data?.downloadUrl;
  if (!isHttps(url)) throw new KieError("bad_reply", "kie.ai upload returned no usable URL", false);
  return url;
}

const defaultSleep: Sleep = (ms) => Bun.sleep(ms);

export function createKie(deps: {
  net: ProviderNet;
  secrets: Secrets;
  budget: PaidBudget;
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
    onSent?: (sent: boolean) => void,
  ) {
    if (signal?.aborted) throw cancelled(false);
    let text: string;
    try {
      ({ text } = await deps.net.request("kie", `${BASE}/createTask`, {
        method: "POST",
        json: { model, input: taskInput(model, req) },
        credential: bearer(apiKey),
        signal,
        onSent,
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
      throw new KieError("refused", refusal(code) + reason(req, reply, apiKey), false);
    const taskId = reply?.data?.taskId;
    if (typeof taskId !== "string" || !TASK_ID.test(taskId))
      throw new KieError("bad_reply", "kie.ai returned no usable task id", true);
    return taskId;
  }

  // What kie.ai says about a refused sound, often its prompt.
  const reason = (req: KieRequest, reply: { msg?: unknown }, apiKey: string) =>
    req.kind === "audio" && typeof reply.msg === "string" && reply.msg.trim()
      ? `: ${scrub(reply.msg.slice(0, 160).trim(), [apiKey, req.prompt.trim()])}`
      : "";

  // Free and before the task, so every failure here is unbilled. kie.ai deletes it after 24 hours.
  async function uploadWith(apiKey: string, path: string, signal?: AbortSignal): Promise<string> {
    const { ext, mime } = referenceType(path);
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
      throw uploadFailure(error);
    }
    return uploadedUrl(text);
  }

  async function statusText(apiKey: string, taskId: string, signal?: AbortSignal) {
    try {
      const { text } = await deps.net.request(
        "kie",
        `${BASE}/recordInfo?taskId=${encodeURIComponent(taskId)}`,
        { credential: bearer(apiKey), signal },
      );
      return text;
    } catch (error) {
      const failure = fromNet(error, "kie.ai status check");
      if (error instanceof NetError && keyRejected(error.status))
        throw new KieError(failure.code, failure.message, failure.billed, null, "key_rejected");
      throw failure;
    }
  }

  async function pollWith(
    apiKey: string,
    taskId: string,
    opts: PollOptions = {},
  ): Promise<TaskDone> {
    const maxWait = opts.maxWaitMs ?? policy.maxWaitMs;
    const started = now();
    let interval = policy.initialMs;
    for (;;) {
      await pause(interval, opts.signal);
      const done = readTaskRecord(await statusText(apiKey, taskId, opts.signal), apiKey, opts.kind);
      if (done) return done;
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

  function reserve(projectId: string, kind: KieRequest["kind"], estimate: number) {
    try {
      return deps.budget.reserve(projectId, kind, estimate);
    } catch (error) {
      if (error instanceof OverBudgetError) throw new KieError("over_budget", error.message, false);
      throw error;
    }
  }

  // Swaps a local reference file for its uploaded URL; a failed upload charges nothing.
  async function attachReference(
    apiKey: string,
    req: KieRequest,
    secs: () => string,
    signal?: AbortSignal,
  ): Promise<KieRequest> {
    if (req.referencePath === undefined) return req;
    try {
      const startImageUrl = await uploadWith(apiKey, req.referencePath, signal);
      return { ...req, startImageUrl, referencePath: undefined };
    } catch (error) {
      const failure =
        error instanceof KieError ? error : new KieError("network", "kie.ai upload failed", false);
      failure.message = scrub(failure.message, [apiKey, req.prompt.trim(), req.referencePath]);
      deps.log(`kie image failed: ${failure.message} in ${secs()} s, charged 0 micro-USD`);
      throw failure;
    }
  }

  type TaskRun = { billed: boolean; credits: number | null } & (
    | { failure: null; result: Omit<KieResult, "chargedMicroUsd"> }
    | { failure: KieError }
  );

  // Never throws: reports whether kie.ai may have billed, and what it said it charged.
  async function runTask(
    apiKey: string,
    model: KieModelId,
    req: KieRequest,
    projectFolder: string,
    signal?: AbortSignal,
  ): Promise<TaskRun> {
    let billed = false;
    let credits: number | null = null;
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
      const seconds = req.kind === "video" ? (req.seconds ?? null) : null;
      const result = { path: file.path, bytes: file.bytes, model, taskId, seconds };
      return { billed, credits, failure: null, result };
    } catch (error) {
      const failure =
        error instanceof KieError ? error : new KieError("network", "kie.ai call failed", billed);
      return {
        billed: billed || failure.billed,
        credits: failure.creditsConsumed ?? credits,
        failure,
      };
    }
  }

  return {
    createTask: async (req: KieRequest, signal?: AbortSignal, onSent?: (sent: boolean) => void) => {
      if (req.referencePath !== undefined)
        throw invalid("A reference file needs generate, which uploads it first");
      const model = modelFor(req);
      checkRequest(model, req);
      return createWith(await key(), model, req, signal, onSent);
    },
    poll: async (taskId: string, opts: PollOptions = {}) => pollWith(await key(), taskId, opts),
    download,

    // Charges once for pictures and video; callers of createTask charge for themselves.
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
      if (req.kind === "audio") throw invalid("Sounds are made with make_sound");
      const apiKey = await key();
      const estimate = estimateMicroUsd(model, req.seconds);
      const release = reserve(projectId, req.kind, estimate);
      let run: TaskRun;
      let charged: number;
      try {
        req = await attachReference(apiKey, req, secs, signal);
        run = await runTask(apiKey, model, req, projectFolder, signal);
        charged = chargedMicroUsd(run.credits, run.billed, estimate);
        if (charged > 0) deps.budget.charge(projectId, charged);
      } finally {
        release();
      }
      if (run.failure) {
        const { failure } = run;
        failure.chargedMicroUsd = charged;
        failure.message = scrub(failure.message, [apiKey, req.prompt.trim()]);
        deps.log(
          `kie ${req.kind} failed: ${failure.message} in ${secs()} s, charged ${charged} micro-USD`,
        );
        throw failure;
      }
      deps.log(`kie ${req.kind} done in ${secs()} s, charged ${charged} micro-USD`);
      return { ...run.result, chargedMicroUsd: charged };
    },
  };
}

export type Kie = ReturnType<typeof createKie>;
