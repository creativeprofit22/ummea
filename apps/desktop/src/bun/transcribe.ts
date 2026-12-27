// AssemblyAI transcription (ported from supa 7de30c35 crates/analysis/src/assemblyai_transcription.rs):
// FFmpeg extracts mono 16 kHz FLAC, which is uploaded, transcribed, polled, then always deleted.
// The key goes only into the authorization header; logs carry id, outcome, delete status and timings.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { audioInput } from "./analyse";
import { elapsed, FfmpegError, runFfmpeg, type Log } from "./ffmpeg";
import { isKeyShaped } from "../shared/key-shape";

const ASSEMBLYAI_BASE_URL = "https://api.assemblyai.com";
// assemblyai-stt-3-7 handles its 32 languages; universal-2 covers the rest (owner decision 2026-12-12).
// Changing the models or transcript parsing: bump TRANSCRIPT_VERSION.
export const SPEECH_MODELS = ["assemblyai-stt-3-7", "universal-2"] as const;
// $0.21 model + $0.02 speaker labels per hour of audio (docs/research/agent.md, checked 2026-12-12).
export const ASSEMBLYAI_MICRO_USD_PER_HOUR = 230_000;
// Part of the transcript cache name.
export const TRANSCRIPT_VERSION = 1;
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const MAX_SMALL_BODY_BYTES = 1024 * 1024;
const MAX_ATTEMPTS = 4;

export type TranscriptErrorCode =
  | "assemblyai_key_missing"
  | "assemblyai_key_rejected"
  | "assemblyai_unavailable"
  | "assemblyai_failed"
  | "cancelled";

const MESSAGES: Record<TranscriptErrorCode, string> = {
  assemblyai_key_missing: "No AssemblyAI key is saved",
  assemblyai_key_rejected: "AssemblyAI rejected the key",
  assemblyai_unavailable: "AssemblyAI is unavailable right now",
  assemblyai_failed: "AssemblyAI could not transcribe the audio",
  cancelled: "Transcription was cancelled",
};

// Fixed messages only: provider text and the key are never echoed.
export class TranscriptError extends Error {
  constructor(readonly code: TranscriptErrorCode) {
    super(MESSAGES[code]);
    this.name = "TranscriptError";
  }
}

export type Timing = {
  pollMs: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  retryAfterCapMs: number;
  deadlineMs: number;
  deleteTimeoutMs: number;
};

export const TRANSCRIPT_DEADLINE_MS = 60 * 60_000;
const DEFAULT_TIMING: Timing = {
  pollMs: 3_000,
  backoffBaseMs: 1_000,
  backoffCapMs: 30_000,
  retryAfterCapMs: 60_000,
  deadlineMs: TRANSCRIPT_DEADLINE_MS,
  deleteTimeoutMs: 30_000,
};

type Word = {
  text: string;
  startMs: number;
  endMs: number;
  confidence?: number;
  speaker?: string;
};

export type Transcript = {
  languageCode: string | null;
  speechModel: string | null;
  text: string;
  words: Word[];
};

type TranscribeOptions = {
  audio: Uint8Array<ArrayBuffer>;
  durationMs: number;
  key: string;
  fetch?: typeof globalThis.fetch;
  timing?: Partial<Timing>;
  signal?: AbortSignal;
  log?: Log;
};

export async function extractFlac(
  ffmpeg: string,
  source: string,
  tmpDir: string,
  options: { signal?: AbortSignal; log?: Log; run?: typeof runFfmpeg } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const { run = runFfmpeg, signal, log } = options;
  const dir = mkdtempSync(join(tmpDir, "assemblyai-audio-"));
  try {
    const out = join(dir, "input.flac");
    const args = [...audioInput(source), "-ac", "1", "-ar", "16000"];
    try {
      await run(ffmpeg, [...args, "-c:a", "flac", "-f", "flac", "-y", out], {
        signal,
        log,
        label: "extract flac",
      });
    } catch (error) {
      if (error instanceof FfmpegError && error.code === "cancelled")
        throw new TranscriptError("cancelled");
      throw error;
    }
    const size = statSync(out).size;
    if (size === 0 || size > MAX_UPLOAD_BYTES)
      throw new Error(`extracted audio is ${size === 0 ? "empty" : "over 512 MiB"}`);
    return new Uint8Array(await Bun.file(out).arrayBuffer());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type RawWord = {
  text?: unknown;
  start?: unknown;
  end?: unknown;
  confidence?: unknown;
  speaker?: unknown;
};
type RawTranscript = {
  status?: unknown;
  text?: unknown;
  words?: RawWord[] | null;
  language_code?: unknown;
  speech_model_used?: unknown;
};

const trimmed = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const stringOrNull = (value: unknown) => (typeof value === "string" ? value : null);
const clamp = (value: number, max: number) => Math.min(Math.max(Math.round(value), 0), max);

// Clamps a word into [0, durationMs] and gives it at least 1 ms.
function wordSpan(start: number, end: number, durationMs: number) {
  const startMs = clamp(start, durationMs - 1);
  const endMs = clamp(end, durationMs);
  if (endMs > startMs) return { startMs, endMs };
  const bumped = Math.min(startMs + 1, durationMs);
  return { startMs: bumped - 1, endMs: bumped };
}

// Names speakers speaker_0, speaker_1, ... in order of first appearance.
function speakerNamer() {
  const seen: string[] = [];
  return (speaker: unknown): string | undefined => {
    if (typeof speaker !== "string" || !speaker) return undefined;
    let index = seen.indexOf(speaker);
    if (index < 0) index = seen.push(speaker) - 1;
    return `speaker_${index}`;
  };
}

function mapWord(
  raw: RawWord,
  durationMs: number,
  nameSpeaker: (speaker: unknown) => string | undefined,
): Word | null {
  const text = trimmed(raw.text);
  if (!text) return null;
  if (typeof raw.start !== "number" || typeof raw.end !== "number")
    throw new TranscriptError("assemblyai_failed");
  const word: Word = { text, ...wordSpan(raw.start, raw.end, durationMs) };
  const c = raw.confidence;
  if (typeof c === "number" && c >= 0 && c <= 1) word.confidence = c;
  const speaker = nameSpeaker(raw.speaker);
  if (speaker) word.speaker = speaker;
  return word;
}

export function mapWords(response: RawTranscript, durationMs: number): Transcript {
  if (!Number.isFinite(durationMs) || durationMs < 1)
    throw new TranscriptError("assemblyai_failed");
  const text = trimmed(response.text);
  const nameSpeaker = speakerNamer();
  const words: Word[] = [];
  for (const raw of Array.isArray(response.words) ? response.words : []) {
    const word = mapWord(raw, durationMs, nameSpeaker);
    if (word) words.push(word);
  }
  // No words and no text is silence; text without words can't be timed.
  if (words.length === 0 && text) throw new TranscriptError("assemblyai_failed");
  return {
    languageCode: stringOrNull(response.language_code),
    speechModel: stringOrNull(response.speech_model_used),
    text,
    words,
  };
}

function retryAfterMs(response: Response): number | null {
  const value = response.headers.get("retry-after")?.trim();
  return value && /^\d+$/.test(value) ? Number(value) * 1000 : null;
}

function retryWaitMs(response: Response, backoff: number, capMs: number): number {
  const after = retryAfterMs(response);
  return after === null ? backoff : Math.min(after, capMs);
}

const REJECTED_STATUSES: Record<number, TranscriptErrorCode> = {
  401: "assemblyai_key_rejected",
  403: "assemblyai_key_rejected",
};

// The error a non-2xx status ends with, or null when 429 and 5xx should be retried.
function failureCode(status: number): TranscriptErrorCode | null {
  const rejected = REJECTED_STATUSES[status];
  if (rejected) return rejected;
  return status === 429 || status >= 500 ? null : "assemblyai_failed";
}

async function readResponseJson(response: Response, maxBytes: number): Promise<unknown> {
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > maxBytes) throw new TranscriptError("assemblyai_failed");
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new TranscriptError("assemblyai_failed");
  }
}

type RequestBody = { data: BodyInit; type: string };
type Attempt = { done: true; value: unknown } | { done: false; wait: number };

type ClientOptions = {
  base: string;
  authorization: string;
  timing: Timing;
  signal?: AbortSignal;
  fetch: typeof globalThis.fetch;
  deadlineAt: number;
};

function createClient({
  base,
  authorization,
  timing,
  signal,
  fetch: doFetch,
  deadlineAt,
}: ClientOptions) {
  const stopReason = () =>
    signal?.aborted
      ? new TranscriptError("cancelled")
      : performance.now() >= deadlineAt
        ? new TranscriptError("assemblyai_unavailable")
        : null;

  const pause = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const remaining = deadlineAt - performance.now();
      if (remaining <= 0) return reject(new TranscriptError("assemblyai_unavailable"));
      const onAbort = () => {
        clearTimeout(timer);
        reject(new TranscriptError("cancelled"));
      };
      const timer = setTimeout(
        () => {
          signal?.removeEventListener("abort", onAbort);
          if (ms > remaining) reject(new TranscriptError("assemblyai_unavailable"));
          else resolve();
        },
        Math.min(ms, remaining),
      );
      signal?.addEventListener("abort", onAbort, { once: true });
    });

  const throwIfStopped = () => {
    const stop = stopReason();
    if (stop) throw stop;
  };

  const fetchOnce = (method: string, path: string, body?: RequestBody) => {
    const deadline = AbortSignal.timeout(Math.max(1, deadlineAt - performance.now()));
    const headers: Record<string, string> = body
      ? { authorization, "content-type": body.type }
      : { authorization };
    return doFetch(`${base}${path}`, {
      method,
      headers,
      body: body?.data,
      redirect: "manual",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
  };

  // One try: the parsed body, or how long to wait before the next try.
  async function attempt(
    method: string,
    path: string,
    maxBytes: number,
    body: RequestBody | undefined,
    backoff: number,
  ): Promise<Attempt> {
    try {
      const response = await fetchOnce(method, path, body);
      if (response.ok) return { done: true, value: await readResponseJson(response, maxBytes) };
      await response.body?.cancel().catch(() => {});
      const code = failureCode(response.status);
      if (code) throw new TranscriptError(code);
      return { done: false, wait: retryWaitMs(response, backoff, timing.retryAfterCapMs) };
    } catch (error) {
      if (error instanceof TranscriptError) throw error;
      throwIfStopped();
      return { done: false, wait: backoff }; // network error
    }
  }

  // One request with retries for 429, 5xx and network errors.
  async function send(
    method: string,
    path: string,
    maxBytes: number,
    body?: RequestBody,
  ): Promise<unknown> {
    let backoff = timing.backoffBaseMs;
    for (let tries = 1; tries <= MAX_ATTEMPTS; tries++) {
      throwIfStopped();
      const result = await attempt(method, path, maxBytes, body, backoff);
      if (result.done) return result.value;
      if (tries === MAX_ATTEMPTS) break;
      await pause(result.wait);
      backoff = Math.min(backoff * 2, timing.backoffCapMs);
    }
    throw new TranscriptError("assemblyai_unavailable");
  }

  // Best effort, even after cancel: deleting the transcript also deletes the upload.
  async function remove(id: string): Promise<string> {
    try {
      const response = await doFetch(`${base}/v2/transcript/${id}`, {
        method: "DELETE",
        headers: { authorization },
        redirect: "manual",
        signal: AbortSignal.timeout(timing.deleteTimeoutMs),
      });
      const deleted = String(response.status);
      await response.body?.cancel().catch(() => {});
      return deleted;
    } catch {
      return "unsent";
    }
  }

  return { send, pause, remove };
}

type Client = ReturnType<typeof createClient>;

// Rejects bad input before any request; returns the key to send.
function checkInput({ signal, audio, key }: TranscribeOptions): string {
  if (signal?.aborted) throw new TranscriptError("cancelled");
  if (audio.byteLength === 0 || audio.byteLength > MAX_UPLOAD_BYTES)
    throw new TranscriptError("assemblyai_failed");
  if (!key) throw new TranscriptError("assemblyai_key_missing");
  // A key fetch() can't put in a header would make it throw with the value; reject it first.
  if (!isKeyShaped(key)) throw new TranscriptError("assemblyai_key_rejected");
  return key;
}

async function uploadAudio(send: Client["send"], audio: Uint8Array<ArrayBuffer>) {
  const upload = (await send("POST", "/v2/upload", MAX_SMALL_BODY_BYTES, {
    data: audio,
    type: "application/octet-stream",
  })) as { upload_url?: unknown };
  const url = upload?.upload_url;
  if (typeof url !== "string" || !url) throw new TranscriptError("assemblyai_failed");
  return url;
}

async function submitTranscript(send: Client["send"], audioUrl: string) {
  const request = {
    audio_url: audioUrl,
    speech_models: SPEECH_MODELS,
    language_detection: true,
    speaker_labels: true,
    // Keeps "um"/"uh" for the filler-word tools.
    disfluencies: true,
  };
  const submitted = (await send("POST", "/v2/transcript", MAX_SMALL_BODY_BYTES, {
    data: JSON.stringify(request),
    type: "application/json",
  })) as { id?: unknown };
  const id = submitted?.id;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id))
    throw new TranscriptError("assemblyai_failed");
  return id;
}

const PENDING_STATUSES = new Set<unknown>(["queued", "processing"]);

async function pollTranscript(
  { send, pause }: Client,
  id: string,
  pollMs: number,
  durationMs: number,
): Promise<Transcript> {
  for (;;) {
    const response = (await send(
      "GET",
      `/v2/transcript/${id}`,
      MAX_TRANSCRIPT_BYTES,
    )) as RawTranscript;
    if (response?.status === "completed") return mapWords(response, durationMs);
    if (!PENDING_STATUSES.has(response?.status)) throw new TranscriptError("assemblyai_failed");
    await pause(pollMs);
  }
}

export async function transcribe(options: TranscribeOptions): Promise<Transcript> {
  const timing = { ...DEFAULT_TIMING, ...options.timing };
  const { signal, log } = options;
  const started = performance.now();
  const key = checkInput(options);
  const client = createClient({
    base: ASSEMBLYAI_BASE_URL,
    authorization: key,
    timing,
    signal,
    fetch: options.fetch ?? globalThis.fetch,
    deadlineAt: started + timing.deadlineMs,
  });

  const audioUrl = await uploadAudio(client.send, options.audio);
  const uploadedMs = elapsed(started);
  const id = await submitTranscript(client.send, audioUrl);

  let outcome = "completed";
  try {
    return await pollTranscript(client, id, timing.pollMs, options.durationMs);
  } catch (error) {
    outcome = error instanceof TranscriptError ? error.code : "assemblyai_failed";
    throw error;
  } finally {
    const deleted = await client.remove(id);
    log?.(
      `assemblyai transcript ${id}: outcome ${outcome}, delete status ${deleted}, done in ${elapsed(started)} ms (upload ${uploadedMs} ms)`,
    );
  }
}
