import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RATE, noteSound } from "@ummea/core/test-signals";
import { appLockHeld } from "./app-lock";
import { createElevenLabs } from "./elevenlabs";
import type { Budget } from "./journal";
import { createKie } from "./kie";
import { createPaidBudget } from "./paid-budget";
import { createProviderNet } from "./provider-net";
import { floatWav } from "./render-stretch";
import { ELEVENLABS_KEY, KIE_KEY } from "./secrets";
import { createSoundGenTools } from "./sound-gen-tools";
import { createSoundLibrary, type LibrarySound, type SoundLibrary } from "./sound-library";
import { createSoundMaker, type SoundMaker } from "./sound-maker";
import { planSound, type SoundAsk } from "./sound-request";
import { toolsDir } from "./video-tools-fixtures";

const KEYS = { [KIE_KEY]: "kie-secret-key", [ELEVENLABS_KEY]: "eleven-secret-key" };
const PROMPT = "one soft bell far away";
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "suno", `${name}.json`), "utf8"));

const root = mkdtempSync(join(tmpdir(), "ummea-maker-"));
const makers: SoundMaker[] = [];
afterAll(() => {
  for (const maker of makers) maker.close();
  rmSync(root, { recursive: true, force: true });
});
const WAV = new Uint8Array(
  floatWav([noteSound([62], { decay: 0.4 }).filter((_, i) => i % 2 === 0)], RATE),
);

type Call = { url: string; method: string; body: any; headers: Record<string, string> };
type Reply = (call: Call, signal: AbortSignal) => Response | Promise<Response>;
const hang: Reply = (_, signal) =>
  new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
const offline: Reply = () => {
  throw new TypeError("connection reset");
};
const created = () => Response.json({ code: 200, data: { taskId: "task_1" } });
const finished = (data = fixture("sound")) => Response.json({ code: 200, data });
const audio = () => new Response(WAV);

// One computer: its folder, budget and the network's answers outlive each app start.
let dir: string;
let calls: Call[];
let lines: string[];
let budgets: Map<string, Budget>;
let charges: number[];
let on: { create: Reply; status: Reply; file: Reply; eleven: Reply };
let clock: number;

beforeEach(() => {
  dir = mkdtempSync(join(root, "pc-"));
  calls = [];
  lines = [];
  charges = [];
  budgets = new Map([["p1", { limitMicroUsd: 1_000_000, spentMicroUsd: 0 }]]);
  on = { create: created, status: () => finished(), file: audio, eleven: audio };
  clock = Date.parse("2027-01-01T12:00:00Z");
});
const jobs = () => (existsSync(join(dir, "jobs")) ? readdirSync(join(dir, "jobs")) : []);
const record = () => JSON.parse(readFileSync(join(dir, "jobs", jobs()[0]!, "job.json"), "utf8"));
const paidCalls = () => calls.filter((c) => c.method === "POST").length;
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 400 && !ready(); i++) await Bun.sleep(5);
  expect(ready()).toBe(true);
};

const measured = { durationS: 2, tonal: false, key: null, voicing: null, tempoBpm: null };
function shelf(refuse?: string) {
  const added: { path: string; name: string; origin: any }[] = [];
  const add = async (path: string, options: any) => {
    expect(existsSync(path)).toBe(true);
    if (refuse) throw new Error(refuse);
    added.push({ path, name: options.name, origin: options.origin });
    const sound = { ...measured, ...options, id: `s${added.length}`, lufs: -20, startS: 0 };
    return { outcome: "added" as const, sound: sound as LibrarySound };
  };
  return { added, add };
}

function app(
  library: Pick<SoundLibrary, "add"> = shelf(),
  more: { keys?: Record<string, string>; waitMs?: number; nap?: () => Promise<void> } = {},
) {
  const log = (line: string) => lines.push(line);
  const fetch = (async (input: string | URL, init: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : null,
      headers: init.headers as Record<string, string>,
    };
    calls.push(call);
    const { host, pathname } = new URL(call.url);
    const answer =
      host === "api.elevenlabs.io"
        ? on.eleven
        : host !== "api.kie.ai"
          ? on.file
          : pathname.endsWith("createTask")
            ? on.create
            : on.status;
    return answer(call, init.signal!);
  }) as unknown as typeof globalThis.fetch;
  const net = createProviderNet({ log, fetch, sleep: async () => {} });
  const keys: Record<string, string> = more.keys ?? KEYS;
  const secrets = {
    get: async (name: string) => keys[name] ?? null,
    set: async () => {},
    delete: async () => false,
  };
  const budget = createPaidBudget({
    budget: (id) => budgets.get(id) ?? null,
    charge: (id, amount) => {
      charges.push(amount);
      const b = budgets.get(id)!;
      b.spentMicroUsd += amount;
      return b;
    },
  });
  const sleep = async (ms: number) => {
    clock += ms;
    await (more.nap?.() ?? Bun.sleep(0));
  };
  const now = () => clock;
  const maker = createSoundMaker({
    dir: join(dir, "jobs"),
    kie: createKie({ net, secrets, budget, log, sleep, now }),
    eleven: createElevenLabs({ net, secrets }),
    budget,
    library,
    toolsDir,
    log,
    sleep,
    now,
    // Read at each call, so a test can shorten one wait only.
    get waitMs() {
      return more.waitMs ?? 20_000;
    },
  });
  makers.push(maker);
  return { maker, budget };
}

const suno = (more: Partial<SoundAsk> = {}): SoundAsk => ({
  prompt: PROMPT,
  name: "Far bell",
  kind: "whoosh",
  seconds: 2,
  service: "suno",
  ...more,
});
const eleven = (more: Partial<SoundAsk> = {}) =>
  suno({ kind: "everyday", service: "elevenlabs", ...more });
const errorOf = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: Error) => e.message,
  );
// Nothing said or logged may carry a key, a link or (in logs) the prompt.
function checkClean(...said: unknown[]) {
  const text = JSON.stringify(said.filter((s) => s !== undefined));
  for (const key of Object.values(KEYS)) expect(text + lines.join("\n")).not.toContain(key);
  expect(text).not.toMatch(/https?:\/\//);
  expect(lines.join("\n")).not.toContain(PROMPT);
  expect(lines.join("\n")).not.toContain("sig=");
}

describe("a sound that works", () => {
  test("Suno: settings sent, both takes kept with price and terms, charged once as billed", async () => {
    const library = shelf();
    const { maker } = app(library);
    const ask = suno({ key: { tonic: "D", mode: "minor" }, bpm: 90 });
    const { outcome } = await maker.make("p1", ask);
    expect(calls[0]!.body).toEqual({
      model: "ai-music-api/sounds",
      input: {
        model: "V6_1",
        prompt: `${PROMPT}, about 2 seconds`,
        sound_loop: false,
        sound_key: "Dm",
        sound_tempo: 90,
      },
    });
    expect(library.added.map((a) => a.name)).toEqual(["Far bell", "Far bell take 2"]);
    expect(library.added[0]!.origin).toMatchObject({
      service: "suno",
      model: "ai-music-api/sounds V6_1",
      priceMicroUsd: 6_250,
      priceIs: "billed",
      terms: expect.stringContaining("Made with Suno through kie.ai"),
    });
    expect(outcome.sounds[0]!.notes[0]).toStartWith("Key unclear");
    expect(charges).toEqual([12_500]);
    expect(jobs()).toEqual([]);
    // Result files come from other hosts and never get the key.
    const files = calls.filter((c) => !c.url.includes("api.kie.ai"));
    expect(files).toHaveLength(2);
    for (const { headers } of files) expect(headers.authorization).toBeUndefined();
    checkClean(outcome);
  });

  test("Suno without a reported price: the estimate is charged and kept as the list price", async () => {
    on.status = () => finished({ ...fixture("sound"), creditsConsumed: null });
    const library = shelf();
    await app(library).maker.make("p1", suno());
    expect(library.added.map((a) => a.origin.priceIs)).toEqual(["list price", "list price"]);
    expect([library.added[0]!.origin.priceMicroUsd, charges]).toEqual([6_250, [12_500]]);
  });

  test.each([
    ["The second hand of a clock sweeping past", 7, true],
    ["a second knock", 7, true],
    ["two soft ones", 1, true],
    ["a 7 second whoosh", 7, false],
    ["a 7-second whoosh", 7, false],
    ["a whoosh, 1.5s", 1.5, false],
    ["a whoosh of Two seconds", 2, false],
    // Another length in the prompt may be one part of the sound, so the asked length is still said.
    ["a 2 second whoosh", 7, true],
    ["a 1.5 second whoosh", 5, true],
  ])("Suno effect %p of %p s: length added %p", (prompt, seconds, added) => {
    expect(planSound(suno({ prompt, seconds })).request.prompt).toBe(
      added ? `${prompt}, about ${seconds} seconds` : prompt,
    );
  });

  test("Suno music: length is a setting, key and tempo go in the words, no vocals", async () => {
    on.status = () => finished(fixture("music"));
    const ask = suno({ kind: "music", seconds: 60, key: { tonic: "F#", mode: "minor" }, bpm: 124 });
    const { outcome } = await app().maker.make("p1", ask);
    expect(calls[0]!.body).toEqual({
      model: "ai-music-api/generate",
      input: {
        model: "V6_1",
        custom_mode: true,
        instrumental: true,
        title: "Far bell",
        style: `${PROMPT}, in F sharp minor, 124 BPM`,
        duration: 60,
      },
    });
    expect([outcome.sounds.length, charges]).toEqual([2, [60_000]]);
  });

  test("ElevenLabs: effects and music, list price, no vocals unless asked", async () => {
    const library = shelf();
    const { maker } = app(library);
    await maker.make("p1", eleven({ seconds: 15 }));
    await maker.make("p1", eleven({ kind: "music", seconds: 30, bpm: 90 }));
    await maker.make("p1", eleven({ kind: "music", seconds: 30, vocals: true }));
    expect(calls.map((c) => [new URL(c.url).pathname, c.body])).toEqual([
      [
        "/v1/sound-generation",
        {
          text: PROMPT,
          duration_seconds: 15,
          model_id: "eleven_text_to_sound_v3",
          loop: false,
        },
      ],
      [
        "/v1/music",
        {
          prompt: `${PROMPT}, 90 BPM`,
          music_length_ms: 30_000,
          model_id: "music_v2_5",
          force_instrumental: true,
        },
      ],
      ["/v1/music", expect.objectContaining({ force_instrumental: false })],
    ]);
    expect(calls[0]!.headers["xi-api-key"]).toBe(KEYS[ELEVENLABS_KEY]!);
    expect(charges).toEqual([30_000, 75_000, 75_000]);
    expect(library.added[0]!.origin.priceIs).toBe("list price");
    checkClean();
  });
});

describe("plain messages", () => {
  test("a missing key names Settings, and nothing is sent or charged", async () => {
    for (const ask of [suno(), eleven()]) {
      const { outcome } = await app(shelf(), { keys: {} }).maker.make("p1", ask);
      expect(outcome.failure).toMatch(/^No (kie\.ai|ElevenLabs) key saved; add it in Settings\./);
      expect(outcome.failure).toContain("Nothing was charged");
    }
    expect([calls, charges, jobs()]).toEqual([[], [], []]);
  });

  test("ElevenLabs refusals: prompt, credit, plan, key and its rights, all free", async () => {
    const cases: [number, object, string][] = [
      [400, { status: "bad_prompt", message: `No: ${PROMPT}` }, "refused the prompt: No: [hidden]"],
      [401, { status: "quota_exceeded", message: "0 left" }, "Not enough ElevenLabs credit"],
      [402, { status: "paid_plan_required" }, "needs a paid plan"],
      [400, { status: "invalid_api_key" }, "rejected the key"],
      [401, { status: "missing_permissions" }, "isn't allowed to make this"],
      [422, {}, "refused the request (status 422)"],
    ];
    for (const [status, detail, says] of cases) {
      on.eleven = () => Response.json({ detail }, { status });
      const { outcome } = await app().maker.make("p1", eleven());
      expect(outcome.failure).toContain(says);
      expect(outcome.failure).toContain("Service suno may make it instead");
      checkClean(outcome.failure);
    }
    expect([charges, jobs()]).toEqual([[], []]);
  });

  test("Suno refuses at once (free), or fails later and is charged what kie.ai says", async () => {
    on.create = () => Response.json({ code: 400, msg: `Blocked words in ${PROMPT}` });
    const { outcome: early } = await app().maker.make("p1", suno());
    expect(early.failure).toContain("Blocked words in [hidden]");
    expect(charges).toEqual([]);
    on.create = created;
    on.status = () =>
      Response.json({
        code: 200,
        data: { state: "fail", failCode: 400, failMsg: "SENSITIVE_WORD_ERROR", creditsConsumed: 0 },
      });
    const { outcome: late } = await app().maker.make("p1", suno());
    expect(late.failure).toContain("SENSITIVE_WORD_ERROR");
    expect([charges, jobs()]).toEqual([[], []]);
    checkClean(early.failure, late.failure);
  });

  test("a service that is down turns every try away: nothing is charged", async () => {
    // A long Retry-After gives up at once; without one the third try is the last.
    for (const headers of [{}, { "retry-after": "60" }] as Record<string, string>[]) {
      on.create = on.eleven = () => new Response("down", { status: 503, headers });
      for (const ask of [suno(), eleven()]) {
        const { outcome } = await app().maker.make("p1", ask);
        expect(outcome.failure).toContain("Nothing was charged");
      }
    }
    expect([paidCalls(), charges, jobs()]).toEqual([8, [], []]);
  });

  test("lengths a service can't make, and sung Suno music, are refused before sending", async () => {
    const { maker } = app();
    for (const [ask, says] of [
      [eleven({ seconds: 45 }), "0.5 to 30 s"],
      [suno({ kind: "music", seconds: 5 }), "10 to 360 s"],
      [suno({ kind: "music", seconds: 60, vocals: true }), "Use service elevenlabs"],
      [eleven({ vocals: true }), "music only"],
      [
        suno({ prompt: `2 seconds ${"x".repeat(491)}` }),
        "Suno takes 500 characters at most for an effect. This prompt is 501; shorten it to 500.",
      ],
    ] as const)
      expect(await errorOf(maker.make("p1", ask))).toContain(says);
    expect(calls).toEqual([]);
  });

  test("a prompt that fits only without the added words is refused, saying so", async () => {
    const { maker } = app();
    expect(await errorOf(maker.make("p1", suno({ prompt: "x".repeat(495) })))).toBe(
      "Suno takes 500 characters at most for an effect, and the length words added to the prompt use 17 of them. This prompt is 495; shorten it to 483.",
    );
    const song = suno({ kind: "music", seconds: 60, bpm: 120, prompt: "x".repeat(995) });
    expect(await errorOf(maker.make("p1", song))).toBe(
      "Suno takes 1000 characters at most for music, and the key or tempo words added to the prompt use 9 of them. This prompt is 995; shorten it to 991.",
    );
    expect([calls, charges, jobs()]).toEqual([[], [], []]);
  });

  test("over the budget: the price and what is left, nothing sent", async () => {
    budgets.set("p1", { limitMicroUsd: 10_000, spentMicroUsd: 2_000 });
    expect(await errorOf(app().maker.make("p1", suno()))).toBe(
      "This sound costs about $0.0125; the budget has $0.008 left",
    );
    expect(await errorOf(app().maker.make("p2", suno()))).toContain("set a budget");
    expect([calls, jobs()]).toEqual([[], []]);
  });
});

test("two jobs want the last of the budget: one runs, the other is told", async () => {
  budgets.set("p1", { limitMicroUsd: 20_000, spentMicroUsd: 0 });
  const { maker, budget } = app();
  const both = [maker.make("p1", suno()), maker.make("p1", suno({ prompt: "another" }))];
  expect(budget.budget("p1")!.spentMicroUsd).toBe(12_500);
  const [first, second] = await Promise.all([both[0], errorOf(both[1]!)]);
  expect(first!.outcome.sounds).toHaveLength(2);
  expect(second).toContain("the budget has $0.0075 left");
  expect(charges).toEqual([12_500]);
  // Nothing stays set aside once it is charged.
  expect(budget.budget("p1")!.spentMicroUsd).toBe(12_500);
});

describe("lost connections", () => {
  test("while waiting or downloading, Suno is asked again and never paid twice", async () => {
    let asked = 0;
    let fetched = 0;
    on.status = (c, s) => (++asked < 4 ? offline(c, s) : finished());
    on.file = (c, s) => (++fetched === 2 ? offline(c, s) : audio());
    const { outcome } = await app().maker.make("p1", suno());
    expect(outcome.sounds).toHaveLength(2);
    expect(paidCalls()).toBe(1);
    // The first take was whole, so only the second was fetched again.
    expect(fetched).toBe(3);
    expect(charges).toEqual([12_500]);
  });

  test("before the answer, both services count it as paid and say so", async () => {
    on.create = offline;
    on.eleven = offline;
    for (const [ask, price] of [
      [suno(), 12_500],
      [eleven(), 4_000],
    ] as const) {
      charges = [];
      const { outcome } = await app().maker.make("p1", ask);
      expect(outcome.failure).toContain("the sound can't be collected");
      expect(outcome.failure).toContain("was charged");
      expect([charges, jobs()]).toEqual([[price], []]);
      checkClean(outcome.failure);
    }
    expect(paidCalls()).toBe(2);
  });

  test("ElevenLabs breaking off in the middle of the sound is paid and never sent again", async () => {
    on.eleven = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(WAV.slice(0, 1000));
            c.error(new Error("reset"));
          },
        }),
      );
    const { outcome } = await app().maker.make("p1", eleven());
    expect(outcome.failure).toContain("was charged");
    expect([paidCalls(), charges]).toEqual([1, [4_000]]);
  });

  test("a download that keeps failing rests, and the next call collects it free", async () => {
    on.file = offline;
    const { maker, budget } = app();
    const { outcome } = await maker.make("p1", suno());
    expect(outcome.failure).toContain("paid for and not lost");
    expect(record()).toMatchObject({ state: "submitted", chargedMicroUsd: 12_500 });
    on.file = audio;
    const again = await maker.make("p1", suno());
    expect(again.outcome.sounds).toHaveLength(2);
    expect([paidCalls(), charges, jobs()]).toEqual([1, [12_500], []]);
    expect(budget.budget("p1")!.spentMicroUsd).toBe(12_500);
  });

  const asks = () => calls.filter((c) => c.url.includes("recordInfo")).length;
  const noLink = () =>
    finished({ ...fixture("sound"), resultJson: JSON.stringify({ data: [{}] }) });
  const KEY_SAYS = "kie.ai rejected the key; check the kie.ai key in Settings";
  const stuck: [string, Reply, string, number][] = [
    ["HTTP 401", () => new Response("no", { status: 401 }), KEY_SAYS, 1],
    ["HTTP 403", () => new Response("no", { status: 403 }), KEY_SAYS, 1],
    ["a 401 in the body", () => Response.json({ code: 401, msg: "bad key" }), KEY_SAYS, 1],
    ["no audio link", noLink, "kie.ai says the sound is finished but gave no audio link", 4],
  ];
  test.each(stuck)("%s rests soon with the reason; a later call collects it", async (...row) => {
    const [, reply, says, times] = row;
    on.status = reply;
    const { maker } = app();
    const { outcome } = await maker.make("p1", suno());
    expect(outcome.failure).toStartWith(`${says}. The sound is paid for and not lost`);
    expect([asks(), charges]).toEqual([times, []]);
    expect(record()).toMatchObject({ state: "submitted", taskId: "task_1" });
    checkClean(outcome.failure);
    on.status = () => finished();
    const again = await maker.make("p1", suno());
    expect(again.outcome.sounds).toHaveLength(2);
    expect([paidCalls(), charges, jobs()]).toEqual([1, [12_500], []]);
  });

  test("a rejected key does not give up a sound past its 14 days", async () => {
    on.status = () => Response.json({ code: 401, msg: "bad key" });
    const { maker } = app();
    await maker.make("p1", suno());
    clock += 16 * 24 * 60 * 60_000;
    const { outcome } = await maker.make("p1", suno());
    expect(outcome.failure).toStartWith(KEY_SAYS);
    expect([charges, jobs().length]).toEqual([[], 1]);
  });

  test("server errors, rate limits and odd replies are still asked again", async () => {
    const replies = [
      ...[500, 500, 502, 429, 429, 429].map((status) => () => new Response("x", { status })),
      ...[1, 2, 3, 4, 5].map(() => () => Response.json({ code: 500, msg: "busy" })),
    ];
    on.status = () => (replies.shift() ?? finished)();
    const { outcome } = await app().maker.make("p1", suno());
    expect(outcome.sounds).toHaveLength(2);
    expect([replies.length, paidCalls(), charges]).toEqual([0, 1, [12_500]]);
  });
});

describe("cancel and slow jobs", () => {
  test("cancelled while queued behind another: nothing sent or charged", async () => {
    on.eleven = hang;
    const { maker } = app();
    maker.make("p1", eleven()).catch(() => {});
    await until(() => calls.length === 1);
    const stop = new AbortController();
    const queued = errorOf(maker.make("p1", eleven({ prompt: "second" }), stop.signal));
    await until(() => jobs().length === 2);
    stop.abort();
    expect(await queued).toBe("Cancelled before anything was sent. Nothing was charged.");
    expect([calls.length, charges, jobs().length]).toEqual([1, [], 1]);
  });

  test("cancelled after sending: it finishes into the library, and the next call gets it free", async () => {
    let answer!: () => void;
    on.eleven = () => new Promise((resolve) => (answer = () => resolve(audio())));
    const library = shelf();
    const { maker } = app(library);
    const stop = new AbortController();
    const first = errorOf(maker.make("p1", eleven(), stop.signal));
    await until(() => calls.length === 1);
    stop.abort();
    expect(await first).toStartWith("Cancelled, but the sound was already ordered");
    answer();
    await maker.idle();
    expect([library.added.length, charges]).toEqual([1, [4_000]]);
    const { outcome } = await maker.make("p1", eleven());
    expect(outcome.sounds).toHaveLength(1);
    expect(paidCalls()).toBe(1);
  });

  test("a slow job stops holding the agent; the same ask joins it, another is told of it", async () => {
    let ready = false;
    on.status = () =>
      ready ? finished() : Response.json({ code: 200, data: { state: "generating" } });
    const limits = { waitMs: 30, nap: () => Bun.sleep(2) };
    const { maker } = app(shelf(), limits);
    expect(await errorOf(maker.make("p1", suno()))).toStartWith("The sound is still being made");
    // A new name alone is still the same sound.
    expect(await errorOf(maker.make("p1", suno({ name: "Bell two" })))).toContain("still being");
    expect(paidCalls()).toBe(1);
    ready = true;
    limits.waitMs = 20_000;
    await maker.idle();
    const { outcome, earlier } = await app(shelf()).maker.make("p1", eleven());
    expect([outcome.sounds.length, earlier]).toEqual([1, []]);
    const other = await maker.make("p1", eleven({ prompt: "other" }));
    expect(other.earlier.map((o) => o.sounds.length)).toEqual([2]);
    expect((await maker.make("p1", eleven({ prompt: "third" }))).earlier).toEqual([]);
  });

  test("two callers of one sound share it; one leaving does not stop the other", async () => {
    const { maker } = app();
    const stop = new AbortController();
    const [gone, kept] = [maker.make("p1", suno(), stop.signal), maker.make("p1", suno())];
    stop.abort();
    expect(await errorOf(gone)).toStartWith("Cancelled, but");
    expect((await kept).outcome.sounds).toHaveLength(2);
    expect([paidCalls(), charges]).toEqual([1, [12_500]]);
  });
});

describe("the app closes", () => {
  // Starts a job that stops at some point, then opens the app again on the same folder.
  const reopen = async (ask: SoundAsk, stuck: () => boolean, library = shelf()) => {
    app(library, { nap: () => new Promise(() => {}) })
      .maker.make("p1", ask)
      .catch(() => {});
    await until(stuck);
    charges = [];
    return { library, ...app(library) };
  };
  const finish = async (maker: SoundMaker) => {
    const found = maker.resume();
    await maker.idle();
    return found;
  };

  test("with no jobs, starting only looks for the folder", () => {
    expect(app().maker.resume()).toBe(0);
    expect([calls, lines, jobs()]).toEqual([[], [], []]);
  });

  test("while Suno works: collected and charged once after the restart", async () => {
    const { maker, library, budget } = await reopen(
      suno(),
      () => jobs().length === 1 && record().state === "submitted",
    );
    expect(maker.resume()).toBe(1);
    // Still set aside, though this app never reserved it.
    expect(budget.budget("p1")!.spentMicroUsd).toBe(12_500);
    await maker.idle();
    expect([library.added.length, charges, paidCalls(), jobs()]).toEqual([2, [12_500], 1, []]);
    const told = await maker.make("p1", eleven());
    expect(told.earlier[0]!.sounds).toHaveLength(2);
  });

  test.each([
    ["billed", 2.5],
    ["list price", null],
  ])("after the charge, during the downloads: not charged again, still %s", async (...row) => {
    const [priceIs, creditsConsumed] = row;
    let n = 0;
    on.status = () => finished({ ...fixture("sound"), creditsConsumed });
    on.file = (c, s) => (++n === 2 ? hang(c, s) : audio());
    app()
      .maker.make("p1", suno())
      .catch(() => {});
    await until(() => n === 2);
    expect(charges).toEqual([12_500]);
    // The price was settled by the first answer, so a later one does not change it.
    on.status = () => finished();
    const library = shelf();
    expect(await finish(app(library).maker)).toBe(1);
    expect([library.added.length, charges, paidCalls(), n]).toEqual([2, [12_500], 1, 3]);
    expect(library.added.map((a) => a.origin.priceIs)).toEqual([priceIs, priceIs]);
  });

  test("before sending: dropped, free", async () => {
    const folder = join(dir, "jobs", crypto.randomUUID());
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "job.json"), JSON.stringify({ ...base(), state: "queued" }));
    expect(await finish(app().maker)).toBe(0);
    expect([jobs(), calls, charges]).toEqual([[], [], []]);
  });

  test("during ElevenLabs' reply: counted as paid, said once, never sent again", async () => {
    on.eleven = hang;
    const { maker } = await reopen(eleven(), () => calls.length === 1);
    expect(record().state).toBe("sending");
    expect(await finish(maker)).toBe(0);
    expect([charges, jobs()]).toEqual([[4_000], []]);
    const { outcome } = await maker.make("p1", eleven());
    expect(outcome.failure).toContain("The app closed while ElevenLabs was answering");
    expect(paidCalls()).toBe(1);
  });

  test("after the file arrived whole: kept, charged once", async () => {
    const folder = join(dir, "jobs", crypto.randomUUID());
    mkdirSync(join(folder, "media"), { recursive: true });
    writeFileSync(join(folder, "media", "take-1.mp3"), WAV);
    writeFileSync(join(folder, "job.json"), JSON.stringify(base()));
    const library = shelf();
    expect(await finish(app(library).maker)).toBe(1);
    expect([library.added.length, charges, calls, jobs()]).toEqual([1, [4_000], [], []]);
  });

  test("another open app's job, and a record that can't be read, are left alone", async () => {
    for (const text of [JSON.stringify({ ...base(), pid: process.ppid }), "{"]) {
      const folder = join(dir, "jobs", crypto.randomUUID());
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "job.json"), text);
    }
    expect(await finish(app().maker)).toBe(0);
    expect([jobs().length, charges]).toEqual([2, []]);
  });

  test("another open app's sound is not ordered twice; once that app is gone it is collected", async () => {
    const lockDir = join(dir, "jobs-open");
    const code = `const { holdAppLock } = await import(${JSON.stringify(join(import.meta.dir, "app-lock.ts"))});
      console.log(holdAppLock(${JSON.stringify(lockDir)}).id); setInterval(() => {}, 1000);`;
    const other = Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "inherit" });
    try {
      const { value } = await other.stdout.getReader().read();
      const owner = new TextDecoder().decode(value).trim();
      const folder = join(dir, "jobs", crypto.randomUUID());
      mkdirSync(folder, { recursive: true });
      const sent = { ...base(), ask: suno(), state: "submitted", taskId: "task_1", owner };
      // The parent's pid stays alive throughout, as a reused pid would.
      const text = JSON.stringify({ ...sent, pid: process.ppid });
      writeFileSync(join(folder, "job.json"), text);
      const library = shelf();
      const { maker } = app(library);
      expect(await errorOf(maker.make("p1", suno({ name: "Bell two" })))).toContain(
        "already being made by another open ummea window",
      );
      expect([calls, charges]).toEqual([[], []]);
      expect(readFileSync(join(folder, "job.json"), "utf8")).toBe(text);
      expect((await maker.make("p1", eleven())).outcome.sounds).toHaveLength(1);
      expect([paidCalls(), charges]).toEqual([1, [4_000]]);

      other.kill();
      await other.exited;
      await until(() => !appLockHeld(lockDir, owner));
      expect((await maker.make("p1", suno())).outcome.sounds).toHaveLength(2);
      expect([paidCalls(), charges, jobs()]).toEqual([1, [4_000, 12_500], []]);
      expect(library.added).toHaveLength(3);
    } finally {
      other.kill();
    }
  });

  test("an older record with a live pid is left alone at first, then collected", async () => {
    const folder = join(dir, "jobs", crypto.randomUUID());
    mkdirSync(folder, { recursive: true });
    const old = { ...base(), ask: suno(), state: "submitted", taskId: "task_1" };
    writeFileSync(join(folder, "job.json"), JSON.stringify({ ...old, pid: process.ppid }));
    const { maker } = app();
    expect(await errorOf(maker.make("p1", suno()))).toContain("another open ummea window");
    clock += 2 * 60 * 60_000;
    expect(await finish(maker)).toBe(1);
    expect([paidCalls(), charges, jobs()]).toEqual([0, [12_500], []]);
  });

  test("kie.ai no longer has it after its 14 days: counted as paid, folder gone", async () => {
    const { maker } = await reopen(suno(), () => jobs().length === 1 && !!record().taskId);
    clock += 16 * 24 * 60 * 60_000;
    on.status = () => Response.json({ code: 422, msg: "expired" });
    await finish(maker);
    expect([charges, jobs()]).toEqual([[12_500], []]);
  });

  const base = () => ({
    v: 1,
    id: crypto.randomUUID(),
    projectId: "p1",
    ask: eleven(),
    state: "sending",
    chargedMicroUsd: null,
    files: [],
    libraryTries: 0,
    pid: process.pid,
    at: new Date(clock).toISOString(),
  });
});

test("a file the library can't take stays on disk with its path, and is not paid for again", async () => {
  const { maker } = app(shelf("is silent"));
  const { outcome } = await maker.make("p1", eleven());
  expect(outcome.kept[0]!.reason).toBe("is silent");
  expect(existsSync(outcome.kept[0]!.path)).toBe(true);
  // Fixed by the next start: same file, no new order.
  const library = shelf();
  const next = app(library).maker;
  next.resume();
  await next.idle();
  expect([library.added.length, paidCalls(), charges, jobs()]).toEqual([1, 1, [4_000], []]);
});

test("make_sound: a real library entry, measured, with ids, price and notes", async () => {
  const library = createSoundLibrary({
    dir: join(dir, "sounds"),
    toolsDir,
    cacheDir: join(dir, "cache"),
    log: () => {},
  });
  const tool = createSoundGenTools({ projectId: "p1", sounds: app(library).maker } as never)[0]!;
  const call = async (input: object) => {
    const out = await tool.execute(tool.parameters.parse(input) as never, {
      signal: new AbortController().signal,
    });
    return (typeof out === "string" ? { content: out } : out) as { content: string };
  };
  const input = { prompt: PROMPT, name: "Far bell", kind: "tonal", seconds: 9, key: "E major" };
  const made = (await call(input)).content;
  const [sound] = library.find({});
  expect(made).toStartWith(
    `Made 1 sound with elevenlabs, charged $0.018. Now in the library.\n${sound!.id} Far bell | tonal |`,
  );
  expect(made).toContain("Note: Measured the note D, asked for E major: place_sounds tunes it");
  expect(made).toMatch(/Note: [\d.]+ s long, asked for 9/);
  expect(sound).toMatchObject({ kindGuessed: false, origin: { prompt: `${PROMPT}, in E major` } });
  const bad = await call({ ...input, key: "loud" });
  expect(bad).toMatchObject({ isError: true });
  library.close();
}, 60_000);
