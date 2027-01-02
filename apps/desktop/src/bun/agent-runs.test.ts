import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createFakeClaudeCode, type FakeTurn } from "@ummea/agent/testing";
import { defineElectrobunRPC, type RPCTransport } from "electrobun/rpc";
import type { RunEvent, RunTotals, ShellRPC } from "../shared/rpc-schema";
import { DEFAULT_BUDGET_MICRO_USD, createRunManager } from "./agent-runs";
import { createAgentTransport } from "./agent-transport";
import { DEFAULT_BUILD } from "@ummea/core";
import { runFfmpeg } from "./ffmpeg";
import { openJournal } from "./journal";
import { resolveTools } from "./toolchain";
import { ASSEMBLYAI_MICRO_USD_PER_HOUR } from "./transcribe";
import { createProjectStore } from "./projects";
import { claudeAccount, shellBunRPCConfig } from "./rpc";
import { runSelfCheck } from "./self-check";
import { createProviderKeys, createSecrets, type SecretStore } from "./secrets";

type Handler = (message: unknown) => void;

function linkedTransports(): [RPCTransport, RPCTransport] {
  const handlers: [Handler | undefined, Handler | undefined] = [undefined, undefined];
  const side = (self: 0 | 1): RPCTransport => ({
    send: (data) => queueMicrotask(() => handlers[self === 0 ? 1 : 0]?.(structuredClone(data))),
    registerHandler: (handler) => {
      handlers[self] = handler;
    },
  });
  return [side(0), side(1)];
}

const root = mkdtempSync(join(tmpdir(), "ummea-runs-"));
const journal = openJournal(":memory:");
const projects = createProjectStore({
  journal,
  projectsDir: join(root, "projects"),
  measureSound: async () => null,
  probe: async () => {
    throw new Error("no probing in this test");
  },
  log: () => {},
});
afterAll(() => {
  journal.close();
  rmSync(root, { recursive: true, force: true });
});

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: Error) => error.message,
  );

const memoryStore = (): SecretStore => {
  const values = new Map<string, string>();
  return {
    get: async (o) => values.get(o.name) ?? null,
    set: async (o) => void values.set(o.name, o.value),
    delete: async (o) => values.delete(o.name),
  };
};

const GOOD_KEY = "fake-good-key";
const WRONG_KEY = "fake-wrong-key";
const OFFLINE_KEY = "fake-offline-key";

// AssemblyAI stand-in: the good key gets 200, the offline key a network error, anything else 401.
const fakeFetch = (async (_url: string, init?: RequestInit) => {
  const key = new Headers(init?.headers).get("authorization");
  if (key === OFFLINE_KEY) throw new Error(`connect failed for ${key}`);
  return new Response("{}", { status: key === GOOD_KEY ? 200 : 401 });
}) as typeof fetch;

const realToolsDir = resolve(import.meta.dir, "../../../../.gg/tools");

type SelfCheck = typeof runSelfCheck;
const checkResult = { stop: "done", text: "", error: null, edits: "none" } as const;
const noCheck: SelfCheck = async () => ({
  ...checkResult,
  turns: 0,
  costMicroUsd: 0,
  durationMs: 0,
});

function setup(
  script: readonly FakeTurn[] | FakeTurn[][] = [],
  missingClaude?: string,
  toolsDir?: string,
  { selfCheck }: { selfCheck: SelfCheck } = { selfCheck: noCheck },
) {
  const scripts = Array.isArray(script[0]) ? (script as FakeTurn[][]) : [script as FakeTurn[]];
  const fake = createFakeClaudeCode(...scripts);
  // Deleted conversations, with the event types the view had been sent by then.
  const deleted: { id: string; after: string[] }[] = [];
  const sent: RunEvent[] = [];
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const events: RunEvent[] = [];
  const signInUsed: boolean[] = [];
  const waiters: (() => void)[] = [];
  const runs = createRunManager({
    journal,
    projects,
    transport: async () => {
      if (missingClaude) throw new Error(missingClaude);
      const transport = createAgentTransport({
        claudeCode: { executable: "claude", env: {}, cwd: root },
        log,
        query: fake.query,
      });
      return {
        run: transport.run,
        deleteSession: async (id) =>
          void deleted.push({ id, after: sent.filter((e) => e.runId === id).map((e) => e.type) }),
      };
    },
    selfCheck,
    toolsContext: {
      appDataDir: root,
      toolsDir: toolsDir ?? join(root, "tools"),
      cacheDir: join(root, "cache"),
      getKey: async () => null,
    },
    // The run's events reach the view through the same RPC as the requests.
    send: (event) => {
      sent.push(event);
      bun.send.runEvent(event);
    },
    signInUsed: (accepted) => signInUsed.push(accepted),
    log,
  });
  const unused = () => {
    throw new Error("not used in this test");
  };
  const bun = defineElectrobunRPC<ShellRPC, "bun">(
    "bun",
    shellBunRPCConfig({
      sampleVideo: () => ({ url: "" }),
      onReady: () => {},
      onViewError: () => {},
      account: claudeAccount({
        claude: unused,
        openUrl: () => false,
        signInDone: () => {},
        statusChanged: () => {},
        log,
      }),
      projects,
      mediaImported: unused,
      runs,
      keys: createProviderKeys({
        secrets: createSecrets("test", memoryStore()),
        fetch: fakeFetch,
        log,
      }),
      log,
    }),
  );
  const view = defineElectrobunRPC<ShellRPC, "webview">("webview", {
    handlers: {
      requests: {},
      messages: {
        runEvent: (event) => {
          events.push(event);
          for (const wake of waiters.splice(0)) wake();
        },
      },
    },
  });
  const [a, b] = linkedTransports();
  bun.setTransport(a);
  view.setTransport(b);
  const finished = async (runId: string) => {
    const last = () =>
      events.find((e) => e.runId === runId && (e.type === "done" || e.type === "failed"));
    while (!last()) await new Promise<void>((resolve) => waiters.push(resolve));
    return last()!;
  };
  return { view, bun, events, logs, fake, finished, signInUsed, deleted };
}

const captionEdit = (sequenceId: string) => {
  const trackId = crypto.randomUUID();
  const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
  return {
    commands: [
      {
        type: "addTrack",
        sequenceId,
        index: 0,
        track: { id: trackId, kind: "caption", items: [] },
      },
      {
        type: "addItem",
        sequenceId,
        trackId,
        index: 0,
        item: {
          id: crypto.randomUUID(),
          kind: "caption",
          range: { in: t(0), out: t(60) },
          text: "Hello",
        },
      },
    ],
  };
};

test("a run streams text, tool rows, turn costs and done over RPC; its edit is tagged", async () => {
  const made = projects.create("Run me");
  const projectId = made.project.id;
  const sequenceId = made.project.activeSequenceId!;
  const usage = { input_tokens: 1000, output_tokens: 50 };
  const { view, events, fake, finished } = setup([
    { text: "Looking.", tool: { name: "mcp__ummea__read_project" }, usage },
    { tool: { name: "mcp__ummea__edit_timeline", input: captionEdit(sequenceId) }, usage },
    { text: "Added a caption.", usage },
  ]);
  const { runId } = await view.request.startRun({ projectId, brief: "Add a caption" });
  const done = await finished(runId);

  expect(fake.runs[0]?.prompt).toBe("Add a caption");
  expect(fake.runs[0]?.denied).toEqual([]);
  expect(done).toMatchObject({
    type: "done",
    runId,
    projectId,
    text: "Added a caption.",
    turns: 3,
  });
  expect(events.every((e) => e.runId === runId && e.projectId === projectId)).toBe(true);
  expect(events.map((e) => e.type)).toEqual([
    "text",
    "text",
    "tool",
    "turn",
    "tool",
    // A turn is counted when the next message starts, so the edit turn closes after its text.
    "text",
    "text",
    "turn",
    "turn",
    "check_started",
    "check_done",
    "done",
  ]);
  const tools = events.filter((e) => e.type === "tool");
  expect(tools.map((e) => [e.name, e.isError])).toEqual([
    ["read_project", false],
    ["edit_timeline", false],
  ]);
  expect(tools[0]?.summary.length).toBeGreaterThan(0);
  expect(tools[0]?.summary.length).toBeLessThanOrEqual(160);
  // Sonnet 5.5: 1000 × $2 + 50 × $10 per million = 2500 micro-USD a turn.
  const turns = events.filter((e) => e.type === "turn");
  expect(turns.map((e) => e.costMicroUsd)).toEqual([2500, 2500, 2500]);
  expect(done).toMatchObject({ costMicroUsd: 7500 });
  const history = journal.history(projectId);
  expect(history.at(-1)).toMatchObject({ actor: "agent", runId, undone: false });
});

test("one run per project; cancel stops it fast; restore waits for the run to end", async () => {
  const made = projects.create("Busy");
  const projectId = made.project.id;
  const { view, finished } = setup([{ hang: true }]);
  const { runId } = await view.request.startRun({ projectId, brief: "Take your time" });
  expect(await failure(view.request.startRun({ projectId, brief: "Another" }))).toBe(
    "A run is already going on this project. Cancel it or wait for it to finish.",
  );
  expect(await failure(view.request.restoreBeforeRun({ projectId, runId, baseRevision: 0 }))).toBe(
    `Run ${runId} is still going. Cancel the run first.`,
  );

  const started = performance.now();
  await view.request.cancelRun({ runId });
  expect(await finished(runId)).toMatchObject({ type: "failed", stop: "aborted" });
  expect(performance.now() - started).toBeLessThan(1000);
  expect(await failure(view.request.cancelRun({ runId }))).toBe(
    `Run ${runId} isn't going; it may have finished already.`,
  );

  // The slot is free again.
  const next = await view.request.startRun({ projectId, brief: "Again" });
  await view.request.cancelRun({ runId: next.runId });
  await finished(next.runId);
});

test("restore before a run brings back the project as it was, one revision on", async () => {
  const made = projects.create("Undo me");
  const projectId = made.project.id;
  const before = journal.load(projectId);
  const { view, finished } = setup([
    {
      tool: {
        name: "mcp__ummea__edit_timeline",
        input: captionEdit(made.project.activeSequenceId!),
      },
    },
    { text: "Done." },
  ]);
  const { runId } = await view.request.startRun({ projectId, brief: "Edit" });
  expect((await finished(runId)).type).toBe("done");
  const after = journal.load(projectId);
  expect(after.revision).toBe(before.revision + 1);

  const restored = await view.request.restoreBeforeRun({
    projectId,
    runId,
    baseRevision: after.revision,
  });
  expect(restored).toEqual({ project: before.project, revision: after.revision + 1 });
  expect(
    await failure(
      view.request.restoreBeforeRun({ projectId, runId, baseRevision: after.revision + 1 }),
    ),
  ).toBe(`Run ${runId} has no edits to undo`);
  expect(
    await failure(view.request.restoreBeforeRun({ projectId, runId: "x", baseRevision: 0 })),
  ).toStartWith("Bad request");
});

test("a run that can't reach Claude Code ends with a failed event, not a hang", async () => {
  const made = projects.create("No Claude");
  const missing = "Claude Code binary is missing: x. Reinstall ummea.";
  const { view, finished } = setup([], missing);
  const projectId = made.project.id;
  const { runId } = await view.request.startRun({ projectId, brief: "Go" });
  expect(await finished(runId)).toMatchObject({ type: "failed", stop: "error", error: missing });
  const again = await view.request.startRun({ projectId, brief: "Go" });
  await finished(again.runId);
  expect(await failure(view.request.startRun({ projectId, brief: "" }))).toStartWith("Bad request");
});

test("the account hears of a rejected sign-in and of a working one, not of other failures", async () => {
  const outcomes = [
    { turn: { fail: "OAuth token revoked", apiError: "authentication_failed" }, heard: [false] },
    { turn: { fail: "Usage limit reached", apiError: "rate_limit" }, heard: [] },
    { turn: { text: "Done." }, heard: [true] },
  ];
  for (const { turn, heard } of outcomes) {
    const { view, finished, signInUsed } = setup([turn]);
    const projectId = projects.create("Sign-in").project.id;
    const { runId } = await view.request.startRun({ projectId, brief: "Go" });
    await finished(runId);
    expect(signInUsed).toEqual(heard);
  }
});

test("keys: missing, set, rejected, unreachable and removed; the value never leaves", async () => {
  const { view, logs } = setup();
  const provider = "assemblyai" as const;
  const replies: unknown[] = [];
  const keep = <T>(reply: T) => {
    replies.push(reply);
    return reply;
  };
  expect(keep(await view.request.checkKey({ provider }))).toEqual({ provider, status: "missing" });
  expect(keep(await view.request.setKey({ provider, value: ` ${GOOD_KEY}\n` }))).toEqual({
    provider,
    status: "ok",
  });
  expect(keep(await view.request.setKey({ provider, value: WRONG_KEY }))).toEqual({
    provider,
    status: "rejected",
  });
  expect(keep(await failure(view.request.setKey({ provider, value: OFFLINE_KEY })))).toBe(
    "Couldn't reach AssemblyAI to check the key. Check the connection and try again.",
  );
  for (const value of ["has space", "x".repeat(201)]) {
    expect(keep(await failure(view.request.setKey({ provider, value })))).toBe(
      "That doesn't look like an AssemblyAI key. Paste the whole key: 1-200 characters, no spaces.",
    );
  }
  expect(keep(await view.request.removeKey({ provider }))).toEqual({ provider, status: "missing" });
  expect(keep(await view.request.checkKey({ provider }))).toEqual({ provider, status: "missing" });
  expect(
    keep(
      await failure(
        view.request.checkKey({ provider: "openai" } as unknown as { provider: typeof provider }),
      ),
    ),
  ).toStartWith("Bad request");

  const seen = JSON.stringify([replies, logs]);
  for (const secret of [GOOD_KEY, WRONG_KEY, OFFLINE_KEY]) expect(seen).not.toContain(secret);
  expect(logs).toContain("key assemblyai removed");
});

test("budget: runs get a default; set over RPC, a paid read_transcript is allowed and charged", async () => {
  const fresh = projects.create("Default budget");
  const first = setup([{ text: "Hi." }]);
  const started = await first.view.request.startRun({ projectId: fresh.project.id, brief: "Hi" });
  await first.finished(started.runId);
  expect(journal.budget(fresh.project.id)).toEqual({
    limitMicroUsd: DEFAULT_BUDGET_MICRO_USD,
    spentMicroUsd: 0,
  });

  const { ffmpeg } = await resolveTools(DEFAULT_BUILD, realToolsDir);
  const clip = join(root, "talk.mp4");
  await runFfmpeg(
    ffmpeg,
    [
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000:duration=1",
      "-c:a",
      "aac",
      "-y",
      clip,
    ],
    { label: "talk fixture" },
  );
  const projectId = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  const sequenceId = crypto.randomUUID();
  journal.createProject({
    id: projectId,
    name: "Paid",
    assets: [{ id: assetId, name: "talk", path: clip, media: "audio" }],
    sequences: [
      {
        id: sequenceId,
        name: "Main",
        rate: { numerator: 30, denominator: 1 },
        width: 160,
        height: 90,
        audioSampleRate: 48_000,
        tracks: [],
      },
    ],
    activeSequenceId: sequenceId,
  });
  const { view, fake, finished } = setup(
    [{ tool: { name: "mcp__ummea__read_transcript", input: { assetId } } }, { text: "Read it." }],
    undefined,
    realToolsDir,
  );
  expect(await view.request.setBudget({ projectId, limitMicroUsd: 1_000_000 })).toEqual({
    limitMicroUsd: 1_000_000,
    spentMicroUsd: 0,
  });
  expect(await failure(view.request.setBudget({ projectId, limitMicroUsd: -1 }))).toStartWith(
    "Bad request",
  );
  const { runId } = await view.request.startRun({ projectId, brief: "Read the talk" });
  expect((await finished(runId)).type).toBe("done");
  expect(fake.runs[0]?.denied).toEqual([]);
  expect(journal.budget(projectId)).toEqual({
    limitMicroUsd: 1_000_000,
    spentMicroUsd: Math.ceil((1 / 3600) * ASSEMBLYAI_MICRO_USD_PER_HOUR),
  });
});

test("a run whose final event can't be sent logs it instead of rejecting unhandled", async () => {
  const made = projects.create("Send fails");
  const logs: string[] = [];
  let failed!: () => void;
  const logged = new Promise<void>((resolve) => (failed = resolve));
  const runs = createRunManager({
    journal,
    projects,
    transport: async () => ({
      run: async () => ({
        ok: true,
        stop: "done",
        text: "Done.",
        turns: 0,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
        costMicroUsd: 0,
        durationMs: 0,
      }),
      deleteSession: async () => {},
    }),
    toolsContext: {
      appDataDir: root,
      toolsDir: join(root, "tools"),
      cacheDir: join(root, "cache"),
      getKey: async () => null,
    },
    signInUsed: () => {},
    send: (event) => {
      if (event.type === "done") throw new Error("view gone");
    },
    log: (line) => {
      logs.push(line);
      if (line.includes("final event failed")) failed();
    },
  });
  const { runId } = runs.start(made.project.id, "Go");
  await logged;
  expect(logs).toContain(`agent run ${runId} final event failed: view gone`);
});

const editTurn = (sequenceId: string, input: object = captionEdit(sequenceId)): FakeTurn => ({
  tool: { name: "mcp__ummea__edit_timeline", input: input as Record<string, unknown> },
});
const readTurn: FakeTurn = { tool: { name: "mcp__ummea__read_project" } };

test("a build that changed the timeline gets exactly one check, with separate and joint totals", async () => {
  const spent: RunTotals = { turns: 2, costMicroUsd: 500, durationMs: 40 };
  const outOfTurns = Array.from({ length: 20 }, () => readTurn);
  for (const [ending, type] of [
    [[{ text: "Built." }], "done"],
    [outOfTurns, "failed"],
  ] as const) {
    const made = projects.create("Check me");
    const projectId = made.project.id;
    const asked: Parameters<SelfCheck>[0][] = [];
    const { view, events, finished, deleted } = setup(
      [editTurn(made.project.activeSequenceId!), ...ending],
      undefined,
      undefined,
      {
        selfCheck: async (options) => {
          asked.push(options);
          return { ...checkResult, text: "Fixed one.", edits: "kept", ...spent };
        },
      },
    );
    const { runId } = await view.request.startRun({ projectId, brief: "Build" });
    const end = await finished(runId);
    if (end.type !== "done" && end.type !== "failed") throw new Error("no end");
    expect(end).toMatchObject({ type, ...(type === "failed" ? { stop: "max_turns" } : {}) });
    expect(end.check).toEqual(spent);
    expect(end.build.turns).toBe(type === "done" ? 2 : 20);
    for (const key of ["turns", "costMicroUsd", "durationMs"] as const)
      expect(end[key]).toBe(end.build[key] + spent[key]);

    expect(asked).toHaveLength(1);
    const { checkRunId, sessionId } = asked[0]!;
    expect(sessionId).toBe(runId);
    expect(checkRunId).not.toBe(runId);
    expect(events.filter((e) => e.type.startsWith("check_"))).toEqual([
      { runId, projectId, type: "check_started", checkRunId },
      {
        runId,
        projectId,
        type: "check_done",
        checkRunId,
        stop: "done",
        error: null,
        text: "Fixed one.",
        edits: "kept",
        ...spent,
      },
    ]);
    // The conversation goes after the check and before the final event.
    expect(deleted.map((d) => d.id)).toEqual([runId]);
    expect(deleted[0]!.after.at(-1)).toBe("check_done");
  }
});

test("no check after a failed, cancelled, unchanged or empty build; the conversation still goes", async () => {
  const emptyTrack = (sequenceId: string) => ({
    commands: [captionEdit(sequenceId).commands[0]],
  });
  const cases: [string, (sequenceId: string) => FakeTurn[], string][] = [
    ["nothing changed", () => [{ text: "Looks fine." }], "done"],
    [
      "edited and undone",
      (id) => [editTurn(id), { tool: { name: "mcp__ummea__undo" } }, { text: "Undone." }],
      "done",
    ],
    ["empty timeline", (id) => [editTurn(id, emptyTrack(id)), { text: "A track." }], "done"],
    ["error", (id) => [editTurn(id), { fail: "Server error" }], "failed"],
    [
      "sign-in",
      (id) => [editTurn(id), { fail: "Revoked", apiError: "authentication_failed" }],
      "failed",
    ],
    ["cancel", (id) => [editTurn(id), { hang: true }], "failed"],
  ];
  for (const [name, script, type] of cases) {
    const made = projects.create(name);
    const projectId = made.project.id;
    const { view, events, finished, deleted } = setup(script(made.project.activeSequenceId!));
    const { runId } = await view.request.startRun({ projectId, brief: "Go" });
    if (name === "cancel") {
      while (!events.some((e) => e.type === "tool")) await Bun.sleep(1);
      await view.request.cancelRun({ runId });
    }
    const end = await finished(runId);
    expect([name, end.type]).toEqual([name, type]);
    expect(end).toMatchObject({ check: null });
    expect(events.some((e) => e.type === "check_started")).toBe(false);
    expect(deleted.map((d) => d.id)).toEqual([runId]);
  }
});

test("a run that only saves a plan gets no check, as nothing looks different", async () => {
  const made = projects.create("Plan only");
  const projectId = made.project.id;
  const sequenceId = made.project.activeSequenceId!;
  const value = { leads: "voice", parts: [] };
  const savePlan = {
    commands: [{ type: "setProperty", target: "sequence", id: sequenceId, key: "plan", value }],
  };
  const { view, events, finished } = setup([
    [editTurn(sequenceId), { text: "Built." }],
    [editTurn(sequenceId, savePlan), { text: "Planned." }],
  ]);
  const checked: boolean[] = [];
  for (const brief of ["Build", "Plan"]) {
    const { runId } = await view.request.startRun({ projectId, brief });
    expect((await finished(runId)).type).toBe("done");
    checked.push(events.some((e) => e.runId === runId && e.type === "check_started"));
  }
  expect(checked).toEqual([true, false]);
  expect(journal.load(projectId).project.sequences[0]!.plan as object).toEqual(value);
});

test("cancelling the run stops its check, and the build's result stands", async () => {
  const made = projects.create("Cancel the check");
  const projectId = made.project.id;
  let started!: (checkRunId: string) => void;
  const checking = new Promise<string>((resolve) => (started = resolve));
  const { view, finished, deleted } = setup(
    [editTurn(made.project.activeSequenceId!), { text: "Built." }],
    undefined,
    undefined,
    {
      selfCheck: async ({ signal, checkRunId }) => {
        started(checkRunId);
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        return { ...checkResult, stop: "aborted", turns: 1, costMicroUsd: 1, durationMs: 1 };
      },
    },
  );
  const { runId } = await view.request.startRun({ projectId, brief: "Build" });
  const checkRunId = await checking;
  for (const id of [runId, checkRunId])
    expect(
      await failure(view.request.restoreBeforeRun({ projectId, runId: id, baseRevision: 1 })),
    ).toBe(`Run ${id} is still going. Cancel the run first.`);
  await view.request.cancelRun({ runId });
  expect(await finished(runId)).toMatchObject({
    type: "done",
    text: "Built.",
    check: { turns: 1 },
  });
  expect(deleted.map((d) => d.id)).toEqual([runId]);
});

test("the real check carries on the build's conversation, and its edits undo apart from the build's", async () => {
  const projectId = crypto.randomUUID();
  const sequenceId = crypto.randomUUID();
  const trackId = crypto.randomUUID();
  const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
  const add = (from: number, to: number) => ({
    commands: [
      {
        type: "addItem",
        sequenceId,
        trackId,
        index: 0,
        item: {
          id: crypto.randomUUID(),
          kind: "caption",
          range: { in: t(from), out: t(to) },
          text: "Hi",
        },
      },
    ],
  });
  const { project: empty } = journal.createProject({
    id: projectId,
    name: "Small",
    assets: [],
    sequences: [
      {
        id: sequenceId,
        name: "Main",
        rate: { numerator: 30, denominator: 1 },
        width: 160,
        height: 90,
        audioSampleRate: 48_000,
        tracks: [{ id: trackId, kind: "caption", items: [] }],
      },
    ],
    activeSequenceId: sequenceId,
  });
  const { view, events, fake, finished } = setup(
    [
      [editTurn(sequenceId, add(0, 3)), { text: "Built." }],
      [editTurn(sequenceId, add(3, 4)), { text: "Fixed." }],
    ],
    undefined,
    realToolsDir,
    // Full-size pictures are rendered in video-tools.test.ts; here they are only counted.
    {
      selfCheck: (options) =>
        runSelfCheck({
          ...options,
          picture: async () => ({ data: "AAAA", mimeType: "image/jpeg" }),
        }),
    },
  );
  const { runId } = await view.request.startRun({ projectId, brief: "Build" });
  expect(await finished(runId)).toMatchObject({ type: "done", text: "Built.", turns: 4 });
  const checked = events.find((e) => e.type === "check_done");
  expect(checked).toMatchObject({ stop: "done", error: null, text: "Fixed.", edits: "kept" });

  const [build, check] = fake.runs;
  expect(fake.runs).toHaveLength(2);
  expect(build!.options).toMatchObject({ sessionId: runId, persistSession: true });
  expect(check!.options).toMatchObject({ resume: runId, persistSession: true, maxTurns: 15 });
  // The cached start of the conversation: same prompt, same tools.
  expect(check!.options.systemPrompt).toBe(build!.options.systemPrompt);
  expect(check!.tools).toEqual(build!.tools);
  // The sheet and the three frames.
  expect(check!.promptImages).toHaveLength(4);
  expect(check!.prompt).toContain("Frame 2, full size:");

  if (checked?.type !== "check_done") throw new Error("no check");
  const restore = async (id: string) =>
    view.request.restoreBeforeRun({
      projectId,
      runId: id,
      baseRevision: journal.load(projectId).revision,
    });
  const items = (snapshot: { project: typeof empty }) =>
    snapshot.project.sequences[0]!.tracks[0]!.items.length;
  expect(items(await restore(checked.checkRunId))).toBe(1);
  journal.redo(projectId, journal.load(projectId).revision);
  expect((await restore(runId)).project).toEqual(empty);
}, 30_000);
