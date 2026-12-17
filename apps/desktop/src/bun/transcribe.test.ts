import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ASSEMBLYAI_MICRO_USD_PER_HOUR,
  SPEECH_MODELS,
  TranscriptError,
  mapWords,
  transcribe,
  type Timing,
} from "./transcribe";

const KEY = "fake-key-3f9c1a7e5b";
const ID = "5551722-f677-48a6-9287-39c0aafd9ac1";
const fixtures = join(import.meta.dir, "fixtures/assemblyai");
const fixture = (name: string) => Bun.file(join(fixtures, `${name}.json`)).text();
const timing: Partial<Timing> = {
  pollMs: 1,
  backoffBaseMs: 1,
  backoffCapMs: 4,
  retryAfterCapMs: 5,
  deadlineMs: 2_000,
  deleteTimeoutMs: 500,
};

type Call = { method: string; path: string; auth: string | null; body: string | null };
type Step =
  | { status: number; file?: string; body?: string; headers?: Record<string, string> }
  | "network"
  | "broken-body";

// Plays scripted responses in order; DELETE is always answered and recorded apart.
function fakeApi(steps: Step[], onCall?: (call: Call) => void) {
  const calls: Call[] = [];
  const queue = [...steps];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : init?.body ? "<bytes>" : null;
    const call = {
      method,
      path: new URL(String(url)).pathname,
      auth: headers.get("authorization"),
      body,
    };
    calls.push(call);
    expect(init?.redirect).toBe("manual");
    if (method === "DELETE") return new Response(await fixture("deleted"), { status: 200 });
    onCall?.(call);
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    const step = queue.shift();
    if (!step) throw new Error(`unexpected ${method} ${call.path}`);
    if (step === "network") throw new TypeError("fetch failed");
    if (step === "broken-body") {
      const stream = new ReadableStream({ start: (c) => c.error(new TypeError("reset")) });
      return new Response(stream, { status: 200 });
    }
    const text = step.body ?? (await fixture(step.file!));
    return new Response(text, { status: step.status, headers: step.headers });
  }) as typeof globalThis.fetch;
  return { fetch, calls, remaining: () => queue.length };
}

const ok = (file: string): Step => ({ status: 200, file });
const happy: Step[] = [
  ok("upload"),
  ok("submitted"),
  ok("queued"),
  ok("processing"),
  ok("completed"),
];
const audio = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 1, 2, 3]);

async function run(
  steps: Step[],
  extra: { signal?: AbortSignal; onCall?: (c: Call) => void } = {},
) {
  const api = fakeApi(steps, extra.onCall);
  const lines: string[] = [];
  let error: unknown = null;
  let result = null;
  try {
    result = await transcribe({
      audio,
      durationMs: 3_000,
      key: KEY,
      fetch: api.fetch,
      timing,
      signal: extra.signal,
      log: (l) => lines.push(l),
    });
  } catch (e) {
    error = e;
  }
  const leak = JSON.stringify([lines, String(error), (error as Error)?.stack ?? ""]);
  expect(leak).not.toContain(KEY);
  return { ...api, lines, error, result };
}

const codeOf = (error: unknown) => (error instanceof TranscriptError ? error.code : String(error));
const deletes = (calls: Call[]) => calls.filter((c) => c.method === "DELETE");

describe("transcribe", () => {
  test("uploads, submits, polls, maps words and deletes", async () => {
    const { calls, result, lines, remaining } = await run(happy);
    expect(remaining()).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /v2/upload",
      "POST /v2/transcript",
      `GET /v2/transcript/${ID}`,
      `GET /v2/transcript/${ID}`,
      `GET /v2/transcript/${ID}`,
      `DELETE /v2/transcript/${ID}`,
    ]);
    expect(calls.every((c) => c.auth === KEY)).toBe(true);
    expect(JSON.parse(calls[1]!.body!)).toEqual({
      audio_url: "https://cdn.assemblyai.com/upload/4b1f9a52-6d3e-4c8a-9f0e-2a7b5c1d8e90",
      speech_models: [...SPEECH_MODELS],
      language_detection: true,
      speaker_labels: true,
      disfluencies: true,
    });
    expect(result).toEqual({
      languageCode: "en",
      speechModel: "assemblyai-stt-3-7",
      text: "Um, so welcome back. Thanks!",
      words: [
        { text: "Um,", startMs: 120, endMs: 380, confidence: 0.91, speaker: "speaker_0" },
        { text: "so", startMs: 400, endMs: 560, confidence: 0.98, speaker: "speaker_0" },
        { text: "welcome", startMs: 580, endMs: 990, confidence: 0.99, speaker: "speaker_0" },
        { text: "back.", startMs: 1000, endMs: 1320, speaker: "speaker_0" },
        { text: "Thanks!", startMs: 2900, endMs: 3000, confidence: 0.95, speaker: "speaker_1" },
      ],
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      new RegExp(
        `^assemblyai transcript ${ID}: outcome completed, delete status 200, done in \\d+ ms`,
      ),
    );
  });

  test("429 with Retry-After and a network error are retried", async () => {
    const limited: Step = { status: 429, file: "rate-limited", headers: { "retry-after": "30" } };
    const started = performance.now();
    const { result, calls } = await run([limited, "network", ...happy]);
    expect(performance.now() - started).toBeLessThan(1_000); // Retry-After capped by timing
    expect(result?.words).toHaveLength(5);
    expect(calls.filter((c) => c.path === "/v2/upload")).toHaveLength(3);
  });

  test("a 2xx whose body fails to read is retried like a network error", async () => {
    const { result, calls } = await run(["broken-body", ...happy]);
    expect(result?.words).toHaveLength(5);
    expect(calls.filter((c) => c.path === "/v2/upload")).toHaveLength(2);
  });

  test("four network errors give assemblyai_unavailable", async () => {
    const { error, calls } = await run(["network", "network", "network", "network"]);
    expect(codeOf(error)).toBe("assemblyai_unavailable");
    expect(calls).toHaveLength(4);
  });

  test("a 500 then success is retried with the upload content type", async () => {
    const types: (string | null)[] = [];
    const api = fakeApi([{ status: 500, file: "rate-limited" }, ...happy]);
    const fetch = ((url: string | URL | Request, init?: RequestInit) => {
      types.push(new Headers(init?.headers).get("content-type"));
      return api.fetch(url, init);
    }) as typeof globalThis.fetch;
    const result = await transcribe({ audio, durationMs: 3_000, key: KEY, fetch, timing });
    expect(result.words).toHaveLength(5);
    expect(types.slice(0, 3)).toEqual([
      "application/octet-stream",
      "application/octet-stream",
      "application/json",
    ]);
  });

  test("5xx four times gives assemblyai_unavailable", async () => {
    const down: Step = { status: 503, file: "rate-limited" };
    const { error, calls } = await run([down, down, down, down]);
    expect(codeOf(error)).toBe("assemblyai_unavailable");
    expect(calls).toHaveLength(4);
  });

  test("401 is assemblyai_key_rejected without retry", async () => {
    const { error, calls } = await run([{ status: 401, file: "unauthorized" }]);
    expect(codeOf(error)).toBe("assemblyai_key_rejected");
    expect(calls).toHaveLength(1);
  });

  test("error status fails without provider text and still deletes", async () => {
    const { error, calls, lines } = await run([ok("upload"), ok("submitted"), ok("error")]);
    expect(codeOf(error)).toBe("assemblyai_failed");
    expect((error as Error).message).toBe("AssemblyAI could not transcribe the audio");
    expect(deletes(calls)).toHaveLength(1);
    expect(lines[0]).toContain("outcome assemblyai_failed, delete status 200");
  });

  test("cancel mid-poll still deletes", async () => {
    const controller = new AbortController();
    let polls = 0;
    const { error, calls } = await run(
      [ok("upload"), ok("submitted"), ok("processing"), ok("processing"), ok("completed")],
      {
        signal: controller.signal,
        onCall: (c) => {
          if (c.method === "GET" && ++polls === 2) controller.abort();
        },
      },
    );
    expect(codeOf(error)).toBe("cancelled");
    expect(deletes(calls)).toHaveLength(1);
  });

  test("deadline gives assemblyai_unavailable and deletes", async () => {
    const api = fakeApi([ok("upload"), ok("submitted"), ...Array(500).fill(ok("processing"))]);
    const error = await transcribe({
      audio,
      durationMs: 3_000,
      key: KEY,
      fetch: api.fetch,
      // Room to reach polling under a loaded parallel run; 500 polls at 5 ms outlast it.
      timing: { ...timing, pollMs: 5, deadlineMs: 300 },
    }).catch((e) => e);
    expect(codeOf(error)).toBe("assemblyai_unavailable");
    expect(deletes(api.calls)).toHaveLength(1);
  });

  const raw = (body: string): Step => ({ status: 200, body });
  test.each([
    {
      name: "403",
      steps: [{ status: 403, file: "unauthorized" }],
      code: "assemblyai_key_rejected",
      requests: 1,
      deleted: 0,
    },
    {
      name: "400",
      steps: [{ status: 400, file: "error" }],
      code: "assemblyai_failed",
      requests: 1,
      deleted: 0,
    },
    {
      name: "non-JSON 2xx",
      steps: [raw("not json")],
      code: "assemblyai_failed",
      requests: 1,
      deleted: 0,
    },
    {
      name: "oversized body",
      steps: [raw("x".repeat(1024 * 1024 + 1))],
      code: "assemblyai_failed",
      requests: 1,
      deleted: 0,
    },
    {
      name: "missing upload_url",
      steps: [raw("{}")],
      code: "assemblyai_failed",
      requests: 1,
      deleted: 0,
    },
    {
      name: "unsafe transcript id",
      steps: [ok("upload"), raw('{"id":"../x"}')],
      code: "assemblyai_failed",
      requests: 2,
      deleted: 0,
    },
    {
      name: "unknown poll status",
      steps: [ok("upload"), ok("submitted"), raw('{"status":"weird"}')],
      code: "assemblyai_failed",
      requests: 3,
      deleted: 1,
    },
  ] as { name: string; steps: Step[]; code: string; requests: number; deleted: number }[])(
    "$name gives $code",
    async ({ steps, code, requests, deleted }) => {
      const { error, calls, remaining } = await run(steps);
      expect(codeOf(error)).toBe(code);
      expect(remaining()).toBe(0);
      expect(calls.filter((c) => c.method !== "DELETE")).toHaveLength(requests);
      expect(deletes(calls)).toHaveLength(deleted);
      expect(calls.some((c) => c.path.includes(".."))).toBe(false);
    },
  );

  test("non-numeric Retry-After falls back to backoff and retries", async () => {
    const limited: Step = { status: 429, file: "rate-limited", headers: { "retry-after": "soon" } };
    const { result, calls } = await run([limited, ...happy]);
    expect(result?.words).toHaveLength(5);
    expect(calls.filter((c) => c.path === "/v2/upload")).toHaveLength(2);
  });

  test("non-ASCII key is rejected before any request", async () => {
    const api = fakeApi([]);
    const error = await transcribe({
      audio,
      durationMs: 1_000,
      key: "cl\u00e9-secr\u00e8te",
      fetch: api.fetch,
      timing,
    }).catch((e) => e);
    expect(codeOf(error)).toBe("assemblyai_key_rejected");
    expect(api.calls).toHaveLength(0);
  });

  test("over-long key is rejected before any request", async () => {
    const api = fakeApi([]);
    const error = await transcribe({
      audio,
      durationMs: 1_000,
      key: "k".repeat(201),
      fetch: api.fetch,
      timing,
    }).catch((e) => e);
    expect(codeOf(error)).toBe("assemblyai_key_rejected");
    expect(api.calls).toHaveLength(0);
  });

  test("an already-aborted signal is cancelled before any request", async () => {
    const api = fakeApi([]);
    const controller = new AbortController();
    controller.abort();
    const error = await transcribe({
      audio,
      durationMs: 1_000,
      key: "",
      fetch: api.fetch,
      timing,
      signal: controller.signal,
    }).catch((e) => e);
    expect(codeOf(error)).toBe("cancelled");
    expect(api.calls).toHaveLength(0);
  });

  test("empty audio fails before the key check and any request", async () => {
    const api = fakeApi([]);
    const error = await transcribe({
      audio: new Uint8Array(0),
      durationMs: 1_000,
      key: "",
      fetch: api.fetch,
      timing,
    }).catch((e) => e);
    expect(codeOf(error)).toBe("assemblyai_failed");
    expect(api.calls).toHaveLength(0);
  });

  test("empty key fails before any request", async () => {
    const api = fakeApi([]);
    const error = await transcribe({
      audio,
      durationMs: 1_000,
      key: "",
      fetch: api.fetch,
      timing,
    }).catch((e) => e);
    expect(codeOf(error)).toBe("assemblyai_key_missing");
    expect(api.calls).toHaveLength(0);
  });
});

describe("mapWords", () => {
  test("clamps to duration and keeps a 1 ms minimum", () => {
    const out = mapWords(
      {
        words: [
          { text: "late", start: 5_000, end: 6_000 },
          { text: "neg", start: -50, end: -10 },
        ],
      },
      1_000,
    );
    expect(out.words).toEqual([
      { text: "late", startMs: 999, endMs: 1_000 },
      { text: "neg", startMs: 0, endMs: 1 },
    ]);
  });

  test("silence is an empty transcript; text without words fails", () => {
    expect(mapWords({ text: "", words: [] }, 1_000).words).toEqual([]);
    expect(() => mapWords({ text: "hello", words: [] }, 1_000)).toThrow(TranscriptError);
  });

  test("rejects a duration that is not a positive number", () => {
    for (const d of [0, 0.5, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => mapWords({ words: [] }, d)).toThrow(TranscriptError);
  });

  test("skips blank or non-text words and fails on a word without times", () => {
    const out = mapWords(
      { words: [{ text: "  " }, { text: 3 }, { text: " hi ", start: 10.4, end: 20.6 }] },
      1_000,
    );
    expect(out.words).toEqual([{ text: "hi", startMs: 10, endMs: 21 }]);
    expect(() => mapWords({ words: [{ text: "a", start: 1 }] }, 1_000)).toThrow(TranscriptError);
    expect(() => mapWords({ words: [{ text: "a", start: "1", end: 2 }] }, 1_000)).toThrow(
      TranscriptError,
    );
  });

  test("a zero-length word gets 1 ms, kept inside the duration", () => {
    const out = mapWords(
      {
        words: [
          { text: "a", start: 500, end: 500 },
          { text: "b", start: 999, end: 900 },
        ],
      },
      1_000,
    );
    expect(out.words).toEqual([
      { text: "a", startMs: 500, endMs: 501 },
      { text: "b", startMs: 999, endMs: 1_000 },
    ]);
  });

  test("keeps confidence only in 0..1 and numbers speakers by first appearance", () => {
    const at = { start: 0, end: 10 };
    const out = mapWords(
      {
        words: [
          { text: "a", ...at, confidence: 0, speaker: "B" },
          { text: "b", ...at, confidence: 1, speaker: "A" },
          { text: "c", ...at, confidence: 1.5, speaker: "B" },
          { text: "d", ...at, confidence: "0.5", speaker: "" },
          { text: "e", ...at, confidence: -0.1, speaker: 7 },
        ],
      },
      1_000,
    );
    expect(out.words.map((w) => [w.confidence, w.speaker])).toEqual([
      [0, "speaker_0"],
      [1, "speaker_1"],
      [undefined, "speaker_0"],
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect("confidence" in out.words[2]!).toBe(false);
    expect("speaker" in out.words[3]!).toBe(false);
  });

  test("trims text and reads language and model only when they are strings", () => {
    const words = [{ text: "hi", start: 0, end: 5 }];
    expect(
      mapWords(
        { text: " hi ", words, language_code: "en", speech_model_used: "universal-2" },
        1_000,
      ),
    ).toEqual({
      languageCode: "en",
      speechModel: "universal-2",
      text: "hi",
      words: [{ text: "hi", startMs: 0, endMs: 5 }],
    });
    expect(
      mapWords({ text: 5, words: null, language_code: 1, speech_model_used: null }, 1_000),
    ).toEqual({ languageCode: null, speechModel: null, text: "", words: [] });
  });
});

test("AssemblyAI price is $0.23 an hour", () => {
  expect(ASSEMBLYAI_MICRO_USD_PER_HOUR / 1e6).toBe(0.23);
});
