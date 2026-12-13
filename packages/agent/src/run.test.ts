import { describe, expect, it } from "bun:test";

import { costMicroUsd, usageFromApi } from "./cost";
import { z } from "zod";

import { runAgent, type RunAgentOptions, type TurnReport } from "./run";
import { appInfoTool, createFakeClaudeCode, type FakeTurn } from "./testing";
import { defineTool } from "./tool";
import type { ToolCallEvent } from "./tool-server";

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
        name: "app_info",
        isError: false,
        text: '{"name":"ummea","version":"0.0.0"}',
        images: [],
      },
    ]);
    expect(text.join("")).toBe("Checking.This is ummea 0.0.0.");
    expect(tools).toEqual([{ name: "app_info", ms: expect.any(Number), isError: false }]);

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
    expect(silent.error).toBe("Claude Code ended without a result.");
    const duplicate = await runAgent({ ...baseOptions(), tools: [appInfo, appInfo] });
    expect(duplicate).toMatchObject({ stop: "error", error: 'Duplicate tool name "app_info".' });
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
