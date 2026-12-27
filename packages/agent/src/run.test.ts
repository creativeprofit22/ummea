import { describe, expect, it, spyOn } from "bun:test";

import { costMicroUsd, usageFromApi } from "./cost";
import { z } from "zod";

import {
  createTurnTracker,
  runAgent,
  stopFromResult,
  type QueryFn,
  type RunAgentOptions,
  type TurnReport,
} from "./run";
import { appInfoTool, createFakeClaudeCode, type FakeTurn } from "./testing";
import { defineTool } from "./tool";
import type { ToolCallEvent, ToolServer } from "./tool-server";

const appInfo = appInfoTool;

const firstUsage = {
  input_tokens: 1800,
  output_tokens: 40,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};
const secondUsage = { input_tokens: 1840, output_tokens: 96, cache_read_input_tokens: 1200 };

function start(script: readonly FakeTurn[], overrides: Partial<RunAgentOptions> = {}) {
  const fake = createFakeClaudeCode(script);
  const text: string[] = [];
  const turns: TurnReport[] = [];
  const tools: ToolCallEvent[] = [];
  const result = runAgent({
    query: fake.query,
    executable: "C:/fake/claude.exe",
    env: { CLAUDE_CONFIG_DIR: "C:/fake/config" },
    cwd: "C:/fake/project",
    system: "You edit videos.",
    prompt: "Which app is this?",
    tools: [appInfo],
    model: "claude-sonnet-4-5",
    onText: (piece) => text.push(piece),
    onTurn: (turn) => turns.push(turn),
    onTool: (event) => tools.push(event),
    ...overrides,
  });
  return { fake, text, turns, tools, result };
}

describe("runAgent with a fake Claude Code", () => {
  it("finishes ok when the onTool, onText and onTurn observers throw, and logs each", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const boom = (name: string) => () => {
        throw new Error(`${name} broke`);
      };
      const { result } = start(
        [{ text: "Checking.", tool: { name: "mcp__ummea__app_info" } }, { text: "Done." }],
        { onTool: boom("tool"), onText: boom("text"), onTurn: boom("turn") },
      );
      expect(await result).toMatchObject({ ok: true, stop: "done", text: "Done.", turns: 2 });
      const lines = logged.mock.calls.map((call) => call[0]);
      expect(lines).toContain("agent run: onCall callback failed: tool broke");
      expect(lines).toContain("agent run: onText callback failed: text broke");
      expect(lines).toContain("agent run: onTurn callback failed: turn broke");
    } finally {
      logged.mockRestore();
    }
  });

  it("drives one tool-call turn and a final text turn end to end", async () => {
    const { fake, text, turns, tools, result } = start([
      {
        text: "Checking.",
        tool: { name: "mcp__ummea__app_info" },
        usage: firstUsage,
      },
      { text: "This is ummea 0.0.0.", usage: secondUsage },
    ]);
    const done = await result;

    expect(done).toMatchObject({ ok: true, stop: "done", text: "This is ummea 0.0.0.", turns: 2 });
    const run = fake.runs[0]!;
    expect(run.tools.map((tool) => tool.name)).toEqual(["mcp__ummea__app_info"]);
    expect(run.toolResults).toEqual([
      {
        name: "mcp__ummea__app_info",
        isError: false,
        text: '{"name":"ummea","version":"0.0.0"}',
        images: [],
      },
    ]);
    expect(text.join("")).toBe("Checking.This is ummea 0.0.0.");
    expect(tools).toEqual([
      {
        name: "app_info",
        ms: expect.any(Number),
        isError: false,
        summary: '{"name":"ummea","version":"0.0.0"}',
      },
    ]);

    const first = costMicroUsd("claude-sonnet-4-5", usageFromApi(firstUsage));
    const second = costMicroUsd("claude-sonnet-4-5", usageFromApi(secondUsage));
    expect(first).toBe(1800 * 3 + 40 * 15);
    expect(turns.map((turn) => [turn.turn, turn.costMicroUsd])).toEqual([
      [1, first],
      [2, second],
    ]);
    expect(done.costMicroUsd).toBe(first + second);
    expect(done.usage).toMatchObject({ input: 3640, output: 136, cacheRead: 1200 });
  });

  it("turns Claude Code's built-ins and settings off and points it at our binary", async () => {
    const { fake, result } = start([{ text: "Hi." }], { maxTurns: 5 });
    await result;
    const options = fake.runs[0]!.options;
    expect(options).toMatchObject({
      pathToClaudeCodeExecutable: "C:/fake/claude.exe",
      env: { CLAUDE_CONFIG_DIR: "C:/fake/config" },
      cwd: "C:/fake/project",
      systemPrompt: "You edit videos.",
      model: "claude-sonnet-4-5",
      maxTurns: 5,
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
    });
    expect(Object.keys(options.mcpServers)).toEqual(["ummea"]);
    expect(fake.runs[0]!.prompt).toBe("Which app is this?");
  });

  it("denies every tool that is not one of ours", async () => {
    const { fake, result } = start([
      { tool: { name: "Bash", input: { command: "rm -rf /" } } },
      { tool: { name: "mcp__other__app_info" } },
      { text: "Done." },
    ]);
    expect((await result).ok).toBe(true);
    expect(fake.runs[0]!.denied).toEqual(["Bash", "mcp__other__app_info"]);
    expect(fake.runs[0]!.toolResults.every((tool) => tool.isError)).toBe(true);
  });

  it("fails the run when the tool server answers a call with a JSON-RPC error", async () => {
    const fake = createFakeClaudeCode([
      { tool: { name: "mcp__ummea__app_info" } },
      { text: "Done." },
    ]);
    // Wraps the real server so only `tools/call` comes back as a protocol error.
    const breakToolsCall = (real: ToolServer): ToolServer => ({
      async connect(transport) {
        await real.connect(transport);
        const inner = transport.onmessage;
        transport.onmessage = (message) => {
          const { id, method } = message as { id?: number; method?: string };
          if (method !== "tools/call") return inner?.(message);
          void transport.send({ jsonrpc: "2.0", id, error: { code: -32603, message: "boom" } });
        };
      },
      close: () => real.close(),
    });
    const query: QueryFn = ({ prompt, options }) =>
      fake.query({
        prompt,
        options: {
          ...options,
          mcpServers: Object.fromEntries(
            Object.entries(options.mcpServers).map(([name, config]) => [
              name,
              { ...config, instance: breakToolsCall(config.instance) },
            ]),
          ),
        },
      });
    const { result } = start([], { query });
    const done = await result;
    expect(done).toMatchObject({
      ok: false,
      stop: "error",
      error: expect.stringContaining("boom"),
    });
  });

  it("denies an ask-tier tool by default, since no one can be asked", async () => {
    const publish = defineTool({
      name: "publish",
      description: "Publish the video.",
      parameters: z.object({}),
      effect: "write",
      tier: "ask",
      execute: async () => "published",
    });
    const { fake, result } = start(
      [{ tool: { name: "mcp__ummea__publish" } }, { tool: { name: "mcp__ummea__app_info" } }],
      { tools: [appInfo, publish] },
    );
    expect((await result).ok).toBe(true);
    expect(fake.runs[0]!.denied).toEqual(["mcp__ummea__publish"]);
    expect(fake.runs[0]!.toolResults[0]!.text).toContain("needs the user's OK");
    expect(fake.runs[0]!.toolResults[1]!.isError).toBe(false);
  });

  it("stops at max turns", async () => {
    const { result } = start([{ tool: { name: "mcp__ummea__app_info" } }, { text: "More." }], {
      maxTurns: 1,
    });
    expect(await result).toMatchObject({ ok: false, stop: "max_turns", turns: 1 });
  });

  it("stops on abort without throwing", async () => {
    const controller = new AbortController();
    const { result } = start([{ text: "Thinking.", usage: firstUsage }, { hang: true }], {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 5);
    expect(await result).toMatchObject({ ok: false, stop: "aborted", turns: 1 });

    const already = new AbortController();
    already.abort();
    expect(await start([{ text: "x" }], { signal: already.signal }).result).toMatchObject({
      stop: "aborted",
      turns: 0,
    });
  });

  it("flags a rejected sign-in, not a limit, network or server error", async () => {
    const authFailed = async (turn: FakeTurn) => {
      const result = await start([turn]).result;
      return result.ok ? "ok" : result.authFailed;
    };
    const revoked = "OAuth token revoked · Please run /login";
    expect(await authFailed({ fail: revoked, apiError: "authentication_failed" })).toBe(true);
    // Without the structured error, the text decides.
    expect(await authFailed({ fail: "Failed to authenticate. API Error: 401" })).toBe(true);
    expect(await authFailed({ fail: "Not logged in · Please run /login" })).toBe(true);
    expect(await authFailed({ fail: "Claude usage limit reached", apiError: "rate_limit" })).toBe(
      false,
    );
    // A structured error beats the text.
    expect(await authFailed({ fail: "Not logged in", apiError: "server_error" })).toBe(false);
    expect(await authFailed({ fail: "fetch failed: ECONNRESET" })).toBe(false);
  });

  it("does not flag a sign-in that recovered before the run failed", async () => {
    const result = await runAgent({
      ...baseOptions(),
      query: async function* () {
        yield { type: "assistant", error: "authentication_failed", message: { id: "msg_1" } };
        yield { type: "assistant", message: { id: "msg_2" } };
        yield { type: "result", subtype: "error_during_execution", errors: ["boom"] };
      },
    });
    expect(result).toMatchObject({ ok: false, stop: "error", authFailed: false });
  });

  it("reports errors as results, never throws", async () => {
    expect(await start([{ fail: "Not logged in" }]).result).toMatchObject({
      ok: false,
      stop: "error",
      error: "Not logged in",
    });
    const throwing = await runAgent({
      ...baseOptions(),
      query: () => {
        throw new Error("spawn ENOENT");
      },
    });
    expect(throwing).toMatchObject({ ok: false, stop: "error", error: "spawn ENOENT" });
    const silent = await runAgent({ ...baseOptions(), query: async function* () {} });
    expect(silent).toMatchObject({ error: "Claude Code ended without a result." });
    const duplicate = await runAgent({ ...baseOptions(), tools: [appInfo, appInfo] });
    expect(duplicate).toMatchObject({ stop: "error", error: 'Duplicate tool name "app_info".' });
  });

  it("counts each assistant message without an id as its own turn", async () => {
    const turns: TurnReport[] = [];
    const done = await runAgent({
      ...baseOptions(),
      onTurn: (turn) => turns.push(turn),
      query: async function* () {
        yield { type: "assistant", message: { usage: firstUsage } };
        yield { type: "assistant", message: { usage: secondUsage } };
        yield { type: "result", subtype: "success", result: "ok" };
      },
    });
    expect(done).toMatchObject({ ok: true, turns: 2 });
    expect(turns.map((turn) => turn.turn)).toEqual([1, 2]);
    expect(done.usage).toMatchObject({ input: 3640, output: 136, cacheRead: 1200 });
  });

  const model = "claude-sonnet-4-5";
  const assistant = (id: string, input: number) => ({
    type: "assistant",
    message: { id, model, usage: { input_tokens: input, output_tokens: 3 } },
  });
  const messageDelta = (output: unknown, parent: string | null = null) => ({
    type: "stream_event",
    parent_tool_use_id: parent,
    event: { type: "message_delta", usage: { output_tokens: output } },
  });

  it("takes each turn's final output count from message_delta", async () => {
    const turns: TurnReport[] = [];
    const done = await runAgent({
      ...baseOptions(),
      onTurn: (turn) => turns.push(turn),
      query: async function* () {
        yield messageDelta(999);
        yield assistant("msg_1", 1000);
        yield assistant("msg_1", 1000);
        yield messageDelta(200);
        yield messageDelta(500);
        yield messageDelta(9000, "toolu_sub");
        yield messageDelta("9000");
        yield assistant("msg_1", 1000);
        yield assistant("msg_2", 2000);
        yield messageDelta(700);
        yield { type: "result", subtype: "success", result: "ok" };
      },
    });
    const usages = [
      usageFromApi({ input_tokens: 1000, output_tokens: 500 }),
      usageFromApi({ input_tokens: 2000, output_tokens: 700 }),
    ];
    expect(turns.map((turn) => turn.usage)).toEqual(usages);
    expect(turns.map((turn) => turn.costMicroUsd)).toEqual([
      1000 * 3 + 500 * 15,
      2000 * 3 + 700 * 15,
    ]);
    expect(done).toMatchObject({ ok: true, turns: 2, costMicroUsd: 3000 * 3 + 1200 * 15 });
    expect(done.usage).toMatchObject({ input: 3000, output: 1200 });
  });

  it("does not put an empty message's output count on the turn before it", async () => {
    const done = await runAgent({
      ...baseOptions(),
      query: async function* () {
        yield assistant("msg_1", 1000);
        yield messageDelta(500);
        yield { type: "stream_event", event: { type: "message_start", message: { id: "msg_2" } } };
        yield messageDelta(2);
        yield { type: "result", subtype: "success", result: "ok" };
      },
    });
    expect(done).toMatchObject({ turns: 1, usage: { input: 1000, output: 500 } });
  });

  it("keeps the counts seen so far when a run is aborted", async () => {
    const controller = new AbortController();
    const done = await runAgent({
      ...baseOptions(),
      signal: controller.signal,
      query: async function* () {
        yield assistant("msg_1", 1000);
        yield messageDelta(500);
        yield assistant("msg_2", 2000);
        controller.abort();
        throw new Error("Claude Code process aborted by user");
      },
    });
    expect(done).toMatchObject({
      stop: "aborted",
      turns: 2,
      usage: { input: 3000, output: 503 },
      costMicroUsd: 3000 * 3 + 503 * 15,
    });
  });

  it("passes on only the main agent's text deltas", async () => {
    const text: string[] = [];
    const delta = (body: unknown, parent: string | null = null) => ({
      type: "stream_event",
      parent_tool_use_id: parent,
      event: { type: "content_block_delta", delta: body },
    });
    const done = await runAgent({
      ...baseOptions(),
      onText: (piece) => text.push(piece),
      query: async function* () {
        yield delta({ type: "text_delta", text: "Hi" });
        yield delta({ type: "text_delta", text: "sub" }, "toolu_sub");
        yield delta({ type: "text_delta", text: 7 });
        yield delta({ type: "input_json_delta", text: "{}" });
        yield delta(undefined);
        yield { type: "stream_event" };
        yield { type: "stream_event", event: { type: "ping" } };
        yield { type: "system" };
        yield null;
        yield {
          type: "result",
          parent_tool_use_id: "toolu_sub",
          subtype: "success",
          result: "sub",
        };
        yield delta({ type: "text_delta", text: " there" });
        yield { type: "result", subtype: "success", result: "ok" };
      },
    });
    expect(text).toEqual(["Hi", " there"]);
    expect(done).toMatchObject({ ok: true, text: "ok", turns: 0 });
  });

  it("reports the last turn before it closes the message stream", async () => {
    const order: string[] = [];
    await runAgent({
      ...baseOptions(),
      onTurn: () => order.push("turn"),
      query: async function* () {
        try {
          yield assistant("msg_1", 1000);
          yield { type: "result", subtype: "success", result: "ok" };
        } finally {
          order.push("closed");
        }
      },
    });
    expect(order).toEqual(["turn", "closed"]);
  });

  it("reports a cancel when an aborted stream just ends", async () => {
    const controller = new AbortController();
    const done = await runAgent({
      ...baseOptions(),
      signal: controller.signal,
      query: async function* () {
        yield assistant("msg_1", 1000);
        controller.abort();
      },
    });
    expect(done).toMatchObject({
      ok: false,
      stop: "aborted",
      error: "Run cancelled.",
      authFailed: false,
      turns: 1,
    });
  });

  it("names an unknown result instead of reporting undefined", async () => {
    const done = await runAgent({
      ...baseOptions(),
      query: async function* () {
        yield { type: "result" };
      },
    });
    expect(done).toMatchObject({
      ok: false,
      stop: "error",
      error: "Claude Code ended with an unknown result.",
    });
  });
});

describe("runAgent with a saved session, pictures and a cost limit", () => {
  const session = { id: "00000000-0000-4000-8000-000000000001", resume: false };

  it("sends text and pictures as one user message, in order", async () => {
    let sent: unknown[] = [];
    const image = { data: "AAAA", mimeType: "image/jpeg" as const };
    await runAgent({
      ...baseOptions(),
      prompt: [
        { type: "text", text: "Frame 3:" },
        { type: "image", image },
      ],
      query: async function* ({ prompt }) {
        if (typeof prompt !== "string") sent = await Array.fromAsync(prompt);
        yield { type: "result", subtype: "success", result: "ok" };
      },
    });
    expect(sent).toEqual([
      {
        type: "user",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            { type: "text", text: "Frame 3:" },
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } },
          ],
        },
      },
    ]);
    const fake = createFakeClaudeCode([{ text: "ok" }]);
    await runAgent({ ...baseOptions(), query: fake.query, prompt: [{ type: "image", image }] });
    expect(fake.runs[0]).toMatchObject({ prompt: "", promptImages: [image] });
  });

  it("saves under the id, resumes it without a fork, and reads to the end; otherwise saves nothing", async () => {
    const fake = createFakeClaudeCode([{ text: "built" }], [{ text: "checked" }]);
    const run = (over: Partial<RunAgentOptions>) =>
      runAgent({ ...baseOptions(), query: fake.query, ...over });
    expect((await run({ session })).text).toBe("built");
    expect((await run({ session: { ...session, resume: true } })).text).toBe("checked");
    await run({});
    const [saved, resumed, plain] = fake.runs.map((r) => r.options);
    expect(saved).toMatchObject({ persistSession: true, sessionId: session.id });
    expect(saved).not.toHaveProperty("resume");
    expect(resumed).toMatchObject({ persistSession: true, resume: session.id });
    expect(resumed).not.toHaveProperty("sessionId");
    expect(resumed).not.toHaveProperty("forkSession");
    expect(plain).toMatchObject({ persistSession: false });
    expect(plain).not.toHaveProperty("sessionId");
    expect(fake.runs.map((r) => r.closed)).toEqual([true, true, false]);
  });

  it("keeps the result when Claude Code fails or hangs while closing", async () => {
    const result = { type: "result", subtype: "success", result: "ok" };
    const failing = await runAgent({
      ...baseOptions(),
      session,
      query: async function* () {
        yield result;
        throw new Error("exit code 1");
      },
    });
    expect(failing).toMatchObject({ ok: true, text: "ok" });

    const waits: unknown[] = [];
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      ms: number,
    ) => {
      waits.push(ms);
      queueMicrotask(run);
      return 0;
    }) as unknown as typeof setTimeout);
    try {
      const hanging = await runAgent({
        ...baseOptions(),
        session,
        query: async function* ({ options }) {
          yield result;
          const { signal } = options.abortController;
          if (!signal.aborted) await new Promise((done) => signal.addEventListener("abort", done));
          throw new Error("aborted");
        },
      });
      expect(hanging).toMatchObject({ ok: true, text: "ok" });
      expect(waits).toEqual([5000]);
    } finally {
      timer.mockRestore();
    }
  });

  it("stops at the cost limit, counting the turn in progress and only this run", async () => {
    // Sonnet 4.5: 100,000 output tokens are $1.50.
    const usage = { input_tokens: 0, output_tokens: 100_000 };
    const turn: FakeTurn = { tool: { name: "mcp__ummea__app_info" }, usage };
    const { fake, result } = start([turn, turn, turn, { text: "Done." }], {
      maxCostMicroUsd: 3_000_000,
    });
    expect(await result).toMatchObject({
      ok: false,
      stop: "max_cost",
      error: "The agent reached its cost limit.",
      turns: 2,
      costMicroUsd: 3_000_000,
      authFailed: false,
    });
    expect(fake.runs[0]!.toolResults.filter((r) => !r.isError)).toHaveLength(1);
    const under = start([turn, { text: "Done." }], { maxCostMicroUsd: 3_000_000 });
    expect(await under.result).toMatchObject({ ok: true, turns: 2 });
  });

  const spend = {
    type: "assistant",
    message: { id: "msg_1", usage: { input_tokens: 0, output_tokens: 100_000 } },
  };
  const success = { type: "result", subtype: "success", result: "ok" };

  it("ignores a result that arrives after the cost limit, even if the stream then throws", async () => {
    for (const throws of [false, true]) {
      const done = await runAgent({
        ...baseOptions(),
        maxCostMicroUsd: 1,
        query: async function* () {
          yield spend;
          yield { ...spend, message: { ...spend.message, id: "msg_2" } };
          yield success;
          if (throws) throw new Error("aborted");
        },
      });
      expect(done).toMatchObject({ ok: false, stop: "max_cost", turns: 1 });
    }
  });

  it("reports a cancel, not the cost limit, when the caller aborted first", async () => {
    const controller = new AbortController();
    const done = await runAgent({
      ...baseOptions(),
      signal: controller.signal,
      maxCostMicroUsd: 1,
      query: async function* () {
        controller.abort();
        yield spend;
      },
    });
    expect(done).toMatchObject({ stop: "aborted", turns: 1 });
  });

  it("counts nothing after a saved run's result", async () => {
    const done = await runAgent({
      ...baseOptions(),
      session,
      maxCostMicroUsd: 1,
      query: async function* () {
        yield success;
        yield spend;
        yield { ...success, result: "late" };
      },
    });
    expect(done).toMatchObject({ ok: true, text: "ok", turns: 0, costMicroUsd: 0 });
  });

  it("keeps an unsaved run's result when closing the stream throws", async () => {
    const done = await runAgent({
      ...baseOptions(),
      query: async function* () {
        try {
          yield success;
        } finally {
          // oxlint-disable-next-line no-unsafe-finally
          throw new Error("close failed");
        }
      },
    });
    expect(done).toMatchObject({ ok: true, text: "ok" });
  });
});

function baseOptions(): RunAgentOptions {
  return {
    query: createFakeClaudeCode([{ text: "x" }]).query,
    executable: "claude",
    env: {},
    cwd: ".",
    system: "",
    prompt: "",
    tools: [appInfo],
    model: "claude-sonnet-4-5",
  };
}

describe("stopFromResult", () => {
  it("maps success to done with the result text", () => {
    expect(stopFromResult({ type: "result", subtype: "success", result: "Hi" })).toEqual({
      stop: "done",
      text: "Hi",
    });
  });

  it("maps a success flagged as an error to error, using the text", () => {
    expect(
      stopFromResult({ type: "result", subtype: "success", is_error: true, result: "Bad key" }),
    ).toEqual({ stop: "error", text: "Bad key", error: "Bad key" });
  });

  it("maps error_max_turns to max_turns", () => {
    expect(stopFromResult({ type: "result", subtype: "error_max_turns" })).toEqual({
      stop: "max_turns",
      text: "",
      error: "The agent ran out of turns. Start a new run to carry on.",
    });
  });

  it("prefers listed errors, then the subtype, then a generic message", () => {
    expect(
      stopFromResult({ type: "result", subtype: "error_during_execution", errors: ["a", "b"] }),
    ).toEqual({ stop: "error", text: "", error: "a; b" });
    expect(stopFromResult({ type: "result", subtype: "error_during_execution" })).toMatchObject({
      error: "error_during_execution",
    });
    expect(stopFromResult({ type: "result" })).toMatchObject({
      error: "Claude Code ended with an unknown result.",
    });
  });
});

describe("createTurnTracker", () => {
  it("counts each id-less message as its own turn", () => {
    const seen: TurnReport[] = [];
    const tracker = createTurnTracker((turn) => seen.push(turn));
    tracker.see({ usage: firstUsage }, "claude-sonnet-4-5");
    tracker.see({ usage: secondUsage }, "claude-sonnet-4-5");
    tracker.close();
    expect(tracker.reports.map((turn) => turn.turn)).toEqual([1, 2]);
    expect(seen).toEqual([...tracker.reports]);
  });

  it("keeps one turn per id with the latest usage, and uses the fallback model", () => {
    const tracker = createTurnTracker();
    tracker.see({ id: "msg_1", usage: firstUsage }, "claude-sonnet-4-5");
    tracker.see({ id: "msg_1", usage: secondUsage }, "claude-sonnet-4-5");
    tracker.see({ id: "msg_2", model: "claude-opus-4-1", usage: firstUsage }, "claude-sonnet-4-5");
    tracker.close();
    tracker.close();
    expect(tracker.reports).toEqual([
      {
        turn: 1,
        model: "claude-sonnet-4-5",
        usage: usageFromApi(secondUsage),
        costMicroUsd: costMicroUsd("claude-sonnet-4-5", usageFromApi(secondUsage)),
      },
      {
        turn: 2,
        model: "claude-opus-4-1",
        usage: usageFromApi(firstUsage),
        costMicroUsd: costMicroUsd("claude-opus-4-1", usageFromApi(firstUsage)),
      },
    ]);
  });
});
