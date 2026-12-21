import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPolicy } from "@ummea/agent";
import { createGenTools } from "./gen-tools";
import { openJournal, type Budget, type Journal } from "./journal";
import {
  KIE_IMAGE_DRAFT,
  KIE_IMAGE_DRAFT_REF,
  KIE_IMAGE_FINAL,
  KIE_IMAGE_FINAL_REF,
  KIE_VIDEO_DRAFT,
  KIE_VIDEO_FINAL,
  KIE_VIDEO_FROM_IMAGE,
  KieError,
  checkRequest,
  type KieModelId,
  createKie,
  estimateMicroUsd,
  resolveModel,
  type KieRequest,
} from "./kie";
import { createProjectStore, type ProjectStore } from "./projects";
import { createProviderNet } from "./provider-net";
import { KIE_KEY, type Secrets } from "./secrets";
import type { VideoToolsContext } from "./video-shared";

const KEY = "kie-test-key";
const PROMPT = "a red maple leaf on dark stone";
const BYTES = new Uint8Array(5_000).map((_, i) => i % 251);
const FILES = "tempfile.1f6cabc.example";

type Seen = { method: string; host: string; path: string; auth: string | null; body: string };
const seen: Seen[] = [];
// oxlint-disable-next-line typescript/no-explicit-any -- fake kie replies
type Json = any;
let createReply: () => Response | Promise<Response>;
let uploadReply: () => Response;
const UPLOADED = "https://kieai.redpandaai.co/files/ummea/ref-1.png";
let states: Json[];

const record = (data: Json) => Response.json({ code: 200, msg: "success", data });
const success = (url: string, extra: Json = {}) =>
  record({ state: "success", resultJson: JSON.stringify({ resultUrls: [url] }), ...extra });

async function route(req: Request, host: string, path: string): Promise<Response> {
  if (host === "api.kie.ai") {
    if (req.headers.get("authorization") !== `Bearer ${KEY}`)
      return Response.json({ code: 401, msg: "bad key" });
    if (path === "/api/v1/jobs/createTask" && req.method === "POST") return createReply();
    if (path === "/api/v1/jobs/recordInfo") {
      const next = states.length > 1 ? states.shift() : states[0];
      return typeof next === "function" ? next() : record(next);
    }
  }
  if (host === "kieai.redpandaai.co" && path === "/api/file-base64-upload" && req.method === "POST")
    return req.headers.get("authorization") === `Bearer ${KEY}`
      ? uploadReply()
      : Response.json({ code: 401, msg: "bad key" });
  if (host === FILES && path.startsWith("/out")) return new Response(BYTES);
  return new Response("not found", { status: 404 });
}

let server: ReturnType<typeof Bun.serve>;
let dir: string;
let journal: Journal;
let store: ProjectStore;
beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const [, host, ...rest] = url.pathname.split("/");
      const path = `/${rest.join("/")}`;
      seen.push({
        method: req.method,
        host: host!,
        path: path + url.search,
        auth: req.headers.get("authorization"),
        body: await req.text(),
      });
      return route(req, host!, path);
    },
  });
  dir = mkdtempSync(join(tmpdir(), "ummea-kie-"));
  journal = openJournal(":memory:");
  store = createProjectStore({
    journal,
    projectsDir: dir,
    probe: async (path) =>
      ({
        durationUs: path.endsWith(".mp4") ? 4_000_000 : null,
        video: { width: 1024, height: 576 },
        audio: [],
      }) as never,
    log: () => {},
  });
});
afterAll(() => {
  server.stop(true);
  journal.close();
  rmSync(dir, { recursive: true, force: true });
});

// Rewrites https://<host>/<path> to the local server so the allowlist sees real kie URLs.
const localFetch = ((input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  return fetch(`http://127.0.0.1:${server.port}/${url.host}${url.pathname}${url.search}`, init);
}) as typeof fetch;

const created = (taskId = "task_abc123") =>
  Response.json({ code: 200, msg: "success", data: { taskId } });
const charges: number[] = [];
let budgets: Map<string, Budget>;
let clock = 0;
let sleeps: number[] = [];
let lines: string[] = [];
let onSleep: (n: number) => void = () => {};

beforeEach(() => {
  seen.length = 0;
  charges.length = 0;
  budgets = new Map([["p1", { limitMicroUsd: 10_000_000, spentMicroUsd: 0 }]]);
  clock = 0;
  sleeps = [];
  lines = [];
  onSleep = () => {};
  createReply = () => created();
  uploadReply = () => Response.json({ code: 200, msg: "ok", data: { downloadUrl: UPLOADED } });
  states = [{ state: "waiting" }, { state: "generating" }, `https://${FILES}/out.png`].map((s) =>
    typeof s === "string" ? () => success(s, { creditsConsumed: 5 }) : s,
  );
});

const mapBudget = {
  budget: (id: string) => budgets.get(id) ?? null,
  charge: (id: string, amount: number) => {
    charges.push(amount);
    const b = budgets.get(id) ?? { limitMicroUsd: 0, spentMicroUsd: 0 };
    b.spentMicroUsd += amount;
    budgets.set(id, b);
    return b;
  },
};
const makeKie = (
  keys: Record<string, string> = { [KIE_KEY]: KEY },
  budget: Pick<Journal, "budget" | "charge"> = mapBudget,
) => {
  const log = (line: string) => lines.push(line);
  const secrets: Secrets = {
    get: async (name) => keys[name] ?? null,
    set: async () => {},
    delete: async () => false,
  };
  return createKie({
    net: createProviderNet({ log, fetch: localFetch, sleep: async () => {} }),
    secrets,
    budget,
    log,
    sleep: async (ms) => {
      clock += ms;
      sleeps.push(ms);
      onSleep(sleeps.length);
    },
    now: () => clock,
    poll: { maxWaitMs: 60_000 },
  });
};

const image = (over: Partial<KieRequest> = {}): KieRequest => ({
  kind: "image",
  prompt: PROMPT,
  draft: true,
  aspectRatio: "16:9",
  ...over,
});
const video = (over: Partial<KieRequest> = {}): KieRequest => ({
  kind: "video",
  prompt: PROMPT,
  draft: false,
  aspectRatio: "16:9",
  seconds: 6,
  ...over,
});
const failure = async (p: Promise<unknown>) => {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(KieError);
  const e = error as KieError;
  expect(e.message).not.toContain(KEY);
  expect(e.message).not.toContain(PROMPT);
  expect(e.message).not.toMatch(/https?:\/\//);
  return e;
};
const folder = () => mkdtempSync(join(dir, "p-"));
const kieCalls = () => seen.filter((s) => s.host === "api.kie.ai").map((s) => s.method);

test("image: created, polled to success, downloaded without the key, charged kie's credits", async () => {
  const project = folder();
  const out = await makeKie().generate("p1", project, image());
  expect(JSON.parse(seen[0]!.body)).toEqual({
    model: KIE_IMAGE_DRAFT,
    input: { prompt: PROMPT, aspect_ratio: "16:9", output_format: "png" },
  });
  expect(seen.map((s) => [s.method, s.host, s.auth])).toEqual([
    ["POST", "api.kie.ai", `Bearer ${KEY}`],
    ["GET", "api.kie.ai", `Bearer ${KEY}`],
    ["GET", "api.kie.ai", `Bearer ${KEY}`],
    ["GET", "api.kie.ai", `Bearer ${KEY}`],
    ["GET", FILES, null],
  ]);
  expect(seen[1]!.path).toBe("/api/v1/jobs/recordInfo?taskId=task_abc123");
  expect(sleeps).toEqual([2_000, 4_000, 8_000]);
  expect(out).toEqual({
    path: join(project, "media", "kie-task_abc123.png"),
    bytes: BYTES.length,
    model: KIE_IMAGE_DRAFT,
    taskId: "task_abc123",
    seconds: null,
    chargedMicroUsd: 25_000,
  });
  expect(new Uint8Array(readFileSync(out.path))).toEqual(BYTES);
  expect(charges).toEqual([25_000]);
  expect(lines.at(-1)).toMatch(/^kie image done in \d+\.\d s, charged 25000 micro-USD$/);
  for (const line of lines) expect(line).not.toContain(KEY);
});

test("final image uses Flare at 2K high; without creditsConsumed the estimate is charged", async () => {
  states = [success(`https://${FILES}/out.webp?sig=x`)].map((r) => () => r.clone());
  const out = await makeKie().generate("p1", folder(), image({ draft: false, aspectRatio: "3:4" }));
  expect(JSON.parse(seen[0]!.body)).toEqual({
    model: KIE_IMAGE_FINAL,
    input: {
      prompt: PROMPT,
      aspect_ratio: "3:4",
      resolution: "2K",
      quality: "high",
      output_format: "png",
    },
  });
  expect(out.path).toEndWith("kie-task_abc123.webp");
  expect(out.chargedMicroUsd).toBe(1_210_000);
  expect(charges).toEqual([estimateMicroUsd(KIE_IMAGE_FINAL)]);
});

test("video: duration sent and seconds billed; a start image switches H3 to image-to-video", async () => {
  states = [() => success(`https://${FILES}/out.mp4`)];
  const out = await makeKie().generate("p1", folder(), video());
  expect(JSON.parse(seen[0]!.body)).toEqual({
    model: KIE_VIDEO_FINAL,
    input: { prompt: PROMPT, aspect_ratio: "16:9", duration: 6, resolution: "2K" },
  });
  expect([out.seconds, out.chargedMicroUsd]).toEqual([6, 6 * 65_000]);
  expect(out.path).toEndWith(".mp4");

  seen.length = 0;
  const start = "https://cdn.example.com/frame.png";
  const fromImage = await makeKie().generate("p1", folder(), video({ startImageUrl: start }));
  expect(JSON.parse(seen[0]!.body)).toEqual({
    model: KIE_VIDEO_FROM_IMAGE,
    input: { prompt: PROMPT, first_frame_url: start, duration: 6, resolution: "2K" },
  });
  expect(fromImage.model).toBe(KIE_VIDEO_FROM_IMAGE);

  seen.length = 0;
  await makeKie().generate("p1", folder(), video({ draft: true, seconds: 3, aspectRatio: "9:16" }));
  expect(JSON.parse(seen[0]!.body)).toEqual({
    model: KIE_VIDEO_DRAFT,
    input: { prompt: PROMPT, duration: 3, aspect_ratio: "9:16", resolution: "360p" },
  });
  expect(charges).toEqual([390_000, 390_000, 60_000]);
});

test("refused on create (code 402): no poll, no charge, says credits", async () => {
  createReply = () => Response.json({ code: 402, msg: "Credits insufficient" });
  const error = await failure(makeKie().generate("p1", folder(), image()));
  expect([error.code, error.billed, error.chargedMicroUsd]).toEqual(["refused", false, 0]);
  expect(error.message).toContain("credits");
  expect(kieCalls()).toEqual(["POST"]);
  expect(charges).toEqual([]);
});

test("a 5xx on create may have been billed, so the estimate is charged", async () => {
  createReply = () => new Response("boom", { status: 500 });
  const error = await failure(makeKie().generate("p1", folder(), image()));
  expect([error.billed, error.chargedMicroUsd]).toEqual([true, 25_000]);
});

test("failed task: charged what kie reports (0), else the estimate; the key never leaks", async () => {
  states = [
    {
      state: "fail",
      failCode: "500",
      failMsg: `bad key ${KEY} at https://x.example/y`,
      creditsConsumed: 0,
    },
  ];
  const zero = await failure(makeKie().generate("p1", folder(), image()));
  expect([zero.code, zero.billed, zero.chargedMicroUsd]).toEqual(["failed", true, 0]);
  expect(zero.message).toContain("code 500");
  expect(charges).toEqual([]);

  states = [{ state: "fail", failCode: 422, failMsg: `refused: ${PROMPT}` }];
  const unknown = await failure(makeKie().generate("p1", folder(), image()));
  expect(unknown.chargedMicroUsd).toBe(25_000);
  expect(charges).toEqual([25_000]);
  for (const line of lines) {
    expect(line).not.toContain(KEY);
    expect(line).not.toContain(PROMPT);
  }
});

test("wait cap: stuck generating fails as not finished in time and charges the estimate", async () => {
  states = [{ state: "generating" }];
  const error = await failure(makeKie().generate("p1", folder(), image()));
  expect([error.code, error.chargedMicroUsd]).toEqual(["timeout", 25_000]);
  expect(error.message).toBe("kie.ai did not finish in time");
  expect(sleeps).toEqual([2_000, 4_000, 8_000, 15_000, 15_000, 15_000]);
  expect(clock).toBeLessThanOrEqual(60_000);
});

test("an unknown state or a bad reply after submit is charged the estimate", async () => {
  states = [{ state: "exploded" }];
  const error = await failure(makeKie().generate("p1", folder(), image()));
  expect([error.code, error.chargedMicroUsd]).toEqual(["bad_reply", 25_000]);
});

test("cancel: before create nothing is sent or charged; during polling the estimate is charged", async () => {
  const early = new AbortController();
  early.abort();
  const before = await failure(makeKie().generate("p1", folder(), image(), early.signal));
  expect([before.code, before.billed, before.chargedMicroUsd]).toEqual(["cancelled", false, 0]);
  expect(seen).toEqual([]);

  const late = new AbortController();
  states = [{ state: "generating" }];
  onSleep = (n) => n === 2 && late.abort();
  const during = await failure(makeKie().generate("p1", folder(), image(), late.signal));
  expect([during.code, during.billed, during.chargedMicroUsd]).toEqual(["cancelled", true, 25_000]);
  expect(kieCalls()).toEqual(["POST", "GET"]);
});

test("missing key: no request, no charge", async () => {
  const error = await failure(makeKie({}).generate("p1", folder(), image()));
  expect([error.code, error.chargedMicroUsd]).toEqual(["no_key", 0]);
  expect(seen).toEqual([]);
  expect(charges).toEqual([]);
});

test("over budget, or no budget set, fails before any request", async () => {
  budgets.set("p1", { limitMicroUsd: 300_000, spentMicroUsd: 0 });
  const over = await failure(makeKie().generate("p1", folder(), video()));
  expect(over.code).toBe("over_budget");
  expect(over.message).toContain("$0.39");
  const none = await failure(makeKie().generate("p2", folder(), image()));
  expect(none.message).toContain("set a budget");
  expect(seen).toEqual([]);
  expect(charges).toEqual([]);
});

test("a result URL on http, an IP or localhost is refused, and charged since it ran", async () => {
  for (const url of [
    "http://files.example/out.png",
    "https://10.0.0.5/out.png",
    "https://localhost/out.png",
  ]) {
    seen.length = 0;
    states = [() => success(url, { creditsConsumed: 5 })];
    const error = await failure(makeKie().generate("p1", folder(), image()));
    expect([error.code, error.chargedMicroUsd], url).toEqual(["network", 25_000]);
    expect(
      seen.some((s) => s.host !== "api.kie.ai"),
      url,
    ).toBe(false);
  }
});

test("requests a model can't express are refused before anything is sent", async () => {
  expect(resolveModel("video", false, "https://a.example/f.png")).toBe(KIE_VIDEO_FROM_IMAGE);
  const bad: KieRequest[] = [
    image({ prompt: "  " }),
    image({ aspectRatio: "5:4" }),
    image({ seconds: 5 }),
    image({ startImageUrl: "http://a.example/f.png" }),
    video({ referencePath: "ref.png" }),
    video({ seconds: 3 }),
    video({ seconds: 6.5 }),
    video({ seconds: undefined }),
    video({ draft: true, aspectRatio: "1:1" }),
    video({ startImageUrl: "http://a.example/f.png" }),
  ];
  const project = folder();
  for (const req of bad) {
    const model = resolveModel(req.kind, req.draft, req.startImageUrl ?? req.referencePath);
    expect(() => checkRequest(model, req), JSON.stringify(req)).toThrow(KieError);
    expect((await failure(makeKie().generate("p1", project, req))).code).toBe("invalid");
  }
  expect(seen).toEqual([]);
  expect(readdirSync(project)).toEqual([]);
});

test("cancel while queued behind another kie.ai call: nothing sent, nothing charged", async () => {
  const kie = makeKie();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  createReply = async () => {
    await held;
    return created();
  };
  const first = kie.generate("p1", folder(), image());
  while (kieCalls().length === 0) await Bun.sleep(1);
  const queued = new AbortController();
  const second = kie.generate("p1", folder(), image(), queued.signal);
  await Bun.sleep(5);
  queued.abort();
  const error = await failure(second);
  expect([error.code, error.billed, error.chargedMicroUsd]).toEqual(["cancelled", false, 0]);
  expect(charges).toEqual([]);
  expect(budgets.get("p1")!.spentMicroUsd).toBe(0);
  expect(kieCalls()).toEqual(["POST"]);
  release();
  await first;
});

test("an image reference picks the image-to-image model; a reference file is for images only", () => {
  expect(resolveModel("image", true, "x")).toBe(KIE_IMAGE_DRAFT_REF);
  expect(resolveModel("image", false, "x")).toBe(KIE_IMAGE_FINAL_REF);
  expect(() =>
    checkRequest(KIE_VIDEO_DRAFT, video({ draft: true, referencePath: "a.png" })),
  ).toThrow("A reference file is for images only");
});

test("createTask refuses a reference file locally: only generate uploads it", async () => {
  const e = await failure(makeKie().createTask(image({ referencePath: "ref.png" })));
  expect(e.code).toBe("invalid");
  expect(seen).toEqual([]);
});

describe("generate_image", () => {
  const signal = new AbortController().signal;
  const text = (r: unknown) => (typeof r === "string" ? r : (r as { content: string }).content);
  const isError = (r: unknown) => typeof r !== "string" && (r as { isError?: boolean }).isError;
  const setup = (limitMicroUsd: number, keys?: Record<string, string>) => {
    const made = store.create("Gen");
    const projectId = made.project.id;
    journal.setBudget(projectId, limitMicroUsd);
    const ctx: VideoToolsContext = {
      journal,
      projectId,
      runId: "run-gen",
      appDataDir: dir,
      toolsDir: dir,
      cacheDir: dir,
      getKey: async () => null,
      log: () => {},
      projectFolder: made.folder,
      kie: makeKie(keys, journal),
    };
    const tools = createGenTools(ctx, {
      probeFor: () => async () =>
        ({ durationUs: null, video: { width: 1024, height: 576 }, audio: [] }) as never,
    });
    const tool = tools[0]!;
    const policy = createPolicy({
      tools,
      projectId,
      roots: [dir],
      budget: { get: journal.budget, charge: journal.charge },
    });
    const run = async (args: Record<string, unknown>) => {
      const decision = await policy.decide("generate_image", args, signal);
      expect(decision.behavior).toBe("allow");
      return tool.execute((decision as { updatedInput: Record<string, unknown> }).updatedInput, {
        signal,
      });
    };
    const spent = () => journal.budget(projectId)!.spentMicroUsd;
    const addFile = async (name: string) => {
      const path = join(made.folder, name);
      writeFileSync(path, BYTES);
      return (await store.import(projectId, [path])).added[0]!.id;
    };
    return { projectId, run, spent, addFile };
  };
  const draft = { prompt: ` ${PROMPT} `, size: "16:9", quality: "draft" };

  test("imports in one agent step with the kie source, charges kie's credits once; undo removes it", async () => {
    const { projectId, run, spent } = setup(1_000_000);
    const before = journal.history(projectId).length;
    const out = await run(draft);
    const [asset] = journal.load(projectId).project.assets;
    expect(text(out)).toBe(
      `Asset ${asset!.id} kie-task_abc123.png image 1024x576. Revision 1. Charged $0.03 (${KIE_IMAGE_DRAFT}).`,
    );
    expect(asset).toMatchObject({
      media: "image",
      source: { provider: "kie", model: KIE_IMAGE_DRAFT, prompt: PROMPT },
    });
    const steps = journal.history(projectId).slice(before);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ actor: "agent", runId: "run-gen" });
    expect(spent()).toBe(5 * 5_000);
    expect(journal.undo(projectId, 1).project.assets).toEqual([]);
  });

  test("over budget: a plain message, no kie.ai request, nothing charged", async () => {
    const { run, spent } = setup(10_000);
    const out = await run({ ...draft, quality: "final" });
    expect(isError(out)).toBe(true);
    expect(text(out)).toContain("costs about");
    expect(text(out)).toContain("left");
    expect(seen).toEqual([]);
    expect(spent()).toBe(0);
  });

  test("missing key: the message names Settings, nothing charged", async () => {
    const { run, spent } = setup(1_000_000, {});
    const out = await run(draft);
    expect(isError(out)).toBe(true);
    expect(text(out)).toContain("Settings");
    expect(seen).toEqual([]);
    expect(spent()).toBe(0);
  });

  test("a reference image is uploaded, then sent to image-to-image; a video asset is refused", async () => {
    const { projectId, run, addFile } = setup(1_000_000);
    const clip = await addFile("clip.mp4");
    const refused = await run({ ...draft, referenceAssetId: clip });
    expect(isError(refused)).toBe(true);
    expect(text(refused)).toContain("not an image");
    expect(seen).toEqual([]);

    const ref = await addFile("my holiday.png");
    await run({ ...draft, referenceAssetId: ref });
    const upload = seen[0]!;
    expect([upload.method, upload.host, upload.auth]).toEqual([
      "POST",
      "kieai.redpandaai.co",
      `Bearer ${KEY}`,
    ]);
    const sent = JSON.parse(upload.body);
    expect(sent.uploadPath).toBe("ummea");
    expect(sent.fileName).toMatch(/^ref-[0-9a-f-]{36}\.png$/);
    expect(sent.base64Data).toBe(`data:image/png;base64,${Buffer.from(BYTES).toString("base64")}`);
    const task = JSON.parse(seen.find((s) => s.path === "/api/v1/jobs/createTask")!.body);
    expect(task.model).toBe(KIE_IMAGE_DRAFT_REF);
    expect(task.input.input_urls).toEqual([UPLOADED]);
    const made = journal.load(projectId).project.assets.at(-1)!;
    expect(made.source).toMatchObject({ provider: "kie", model: KIE_IMAGE_DRAFT_REF });
  });

  test("an upload kie.ai refuses fails before the task and charges nothing", async () => {
    const { run, spent, addFile } = setup(1_000_000);
    const ref = await addFile("ref.png");
    uploadReply = () => Response.json({ code: 401, msg: "bad key" });
    const out = await run({ ...draft, referenceAssetId: ref });
    expect(isError(out)).toBe(true);
    expect(text(out)).toContain("kie.ai rejected the key");
    expect(kieCalls()).toEqual([]);
    expect(spent()).toBe(0);
    expect(lines.at(-1)).toContain("charged 0 micro-USD");
  });
});

test("checkRequest names each refusal, in order, and passes good requests", () => {
  const refusals: [KieModelId, KieRequest, string][] = [
    [KIE_IMAGE_DRAFT, video(), `${KIE_IMAGE_DRAFT} makes image, not video`],
    [KIE_IMAGE_DRAFT, image({ prompt: " \n " }), "The prompt is empty"],
    [KIE_IMAGE_DRAFT, image({ prompt: "x".repeat(20_001) }), "The prompt is over 20000 characters"],
    [KIE_IMAGE_DRAFT, image({ aspectRatio: undefined }), "Aspect ratio must be one of"],
    [KIE_IMAGE_DRAFT, image({ seconds: 5 }), "Seconds are for video only"],
    [KIE_VIDEO_FINAL, video({ seconds: 16 }), "whole seconds from 4 to 15"],
    [KIE_VIDEO_FINAL, video({ referencePath: "a.png" }), "A reference file is for images only"],
    [
      KIE_IMAGE_DRAFT,
      image({ startImageUrl: "https://a.example/f.png" }),
      "takes no reference image",
    ],
    [KIE_IMAGE_DRAFT, image({ referencePath: "a.png" }), "takes no reference image"],
    [KIE_IMAGE_DRAFT_REF, image({ startImageUrl: "not a url" }), "must be a public https URL"],
    [KIE_IMAGE_DRAFT_REF, image(), `${KIE_IMAGE_DRAFT_REF} needs a reference image`],
    [KIE_VIDEO_FROM_IMAGE, video(), `${KIE_VIDEO_FROM_IMAGE} needs a reference image`],
  ];
  for (const [model, req, message] of refusals)
    expect(() => checkRequest(model, req), message).toThrow(message);
  const fine: [KieModelId, KieRequest][] = [
    [KIE_IMAGE_DRAFT, image()],
    [KIE_IMAGE_DRAFT_REF, image({ referencePath: "a.png" })],
    [KIE_IMAGE_FINAL_REF, image({ startImageUrl: "https://a.example/f.png" })],
    [KIE_VIDEO_DRAFT, video({ draft: true, seconds: 3 })],
    [KIE_VIDEO_DRAFT, video({ draft: true, startImageUrl: "https://a.example/f.png" })],
    [
      KIE_VIDEO_FROM_IMAGE,
      video({ aspectRatio: undefined, startImageUrl: "https://a.example/f.png" }),
    ],
  ];
  for (const [model, req] of fine) expect(() => checkRequest(model, req)).not.toThrow();
});
