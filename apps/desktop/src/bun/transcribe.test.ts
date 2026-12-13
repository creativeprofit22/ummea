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
type Step = { status: number; file: string; headers?: Record<string, string> } | "network";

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
    return new Response(await fixture(step.file), { status: step.status, headers: step.headers });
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
      getKey: async () => KEY,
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
      getKey: async () => KEY,
      fetch: api.fetch,
      timing: { ...timing, pollMs: 5, deadlineMs: 40 },
    }).catch((e) => e);
    expect(codeOf(error)).toBe("assemblyai_unavailable");
    expect(deletes(api.calls)).toHaveLength(1);
  });

  test("missing or unreadable key fails before any request", async () => {
    for (const getKey of [
      async () => null,
      async () => "",
      async () => Promise.reject(new Error(KEY)),
    ]) {
      const api = fakeApi([]);
      const error = await transcribe({
        audio,
        durationMs: 1_000,
        getKey,
        fetch: api.fetch,
        timing,
      }).catch((e) => e);
      expect(codeOf(error)).toBe("assemblyai_key_missing");
      expect(String(error)).not.toContain(KEY);
      expect(api.calls).toHaveLength(0);
    }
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
});

test("AssemblyAI price is $0.23 an hour", () => {
  expect(ASSEMBLYAI_MICRO_USD_PER_HOUR / 1e6).toBe(0.23);
});
