import { expect, test } from "bun:test";
import { defineTool } from "@ummea/agent";
import { appInfoTool, createFakeClaudeCode } from "@ummea/agent/testing";
import { z } from "zod";
import { createAgentTransport, DEFAULT_AGENT_MODEL } from "./agent-transport";

const appInfo = appInfoTool;

const claudeCode = {
  executable: "C:/app/claude.exe",
  env: { CLAUDE_CONFIG_DIR: "C:/cfg" },
  cwd: "C:/cc",
};

test("runs a tool-call turn through the injected query and logs cost lines", async () => {
  const fake = createFakeClaudeCode([
    {
      tool: { name: "mcp__ummea__app_info" },
      usage: { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 840 },
    },
    { text: "ummea 0.0.0", usage: { input_tokens: 1840, output_tokens: 96 } },
  ]);
  const lines: string[] = [];
  const transport = createAgentTransport({
    claudeCode,
    log: (line) => lines.push(line),
    query: fake.query,
  });
  const result = await transport.run({ system: "s", prompt: "p", tools: [appInfo] });

  expect(result).toMatchObject({ ok: true, text: "ummea 0.0.0", turns: 2 });
  expect(fake.runs[0]?.options).toMatchObject({
    pathToClaudeCodeExecutable: "C:/app/claude.exe",
    env: { CLAUDE_CONFIG_DIR: "C:/cfg" },
    cwd: "C:/cc",
    model: DEFAULT_AGENT_MODEL,
  });
  expect(lines[0]).toMatch(/^agent tool app_info: \d+ ms$/);
  // Sonnet 5.5: 1000 × $2 + 840 × $0.10 + 50 × $10 per million = 2584 micro-USD; turn 2 is 4640; the total rounds up.
  expect(lines[1]).toBe("agent turn 1: 1840 in / 50 out, ~0.0026 USD");
  expect(lines[2]).toBe("agent turn 2: 1840 in / 96 out, ~0.0047 USD");
  expect(lines[3]).toMatch(/^agent run done in \d+ ms, ~0\.0073 USD$/);
});

test("runs on the chosen model instead of the default", async () => {
  const fake = createFakeClaudeCode([{ text: "ok" }]);
  const transport = createAgentTransport({
    claudeCode,
    log: () => {},
    query: fake.query,
    model: "claude-opus-5-5",
  });
  await transport.run({ system: "", prompt: "", tools: [appInfo] });
  expect(fake.runs[0]?.options.model).toBe("claude-opus-5-5");
});

test("logs a failed run with its reason", async () => {
  const lines: string[] = [];
  const fake = createFakeClaudeCode([{ fail: "Not logged in · Please run /login" }]);
  const transport = createAgentTransport({
    claudeCode,
    log: (line) => lines.push(line),
    query: fake.query,
  });
  expect((await transport.run({ system: "", prompt: "", tools: [appInfo] })).ok).toBe(false);
  expect(lines.at(-1)).toMatch(/^agent run error in \d+ ms, ~0\.0000 USD: Not logged in/);
});

test("passes tool calls and turns on to the caller after logging them", async () => {
  const fake = createFakeClaudeCode([
    { tool: { name: "mcp__ummea__app_info" }, usage: { input_tokens: 10, output_tokens: 5 } },
    { text: "ok" },
  ]);
  const seen: string[] = [];
  const transport = createAgentTransport({
    claudeCode,
    log: (line) => seen.push(`log ${line.split(":")[0]}`),
    query: fake.query,
  });
  await transport.run({
    system: "",
    prompt: "",
    tools: [appInfo],
    onTool: (call) => seen.push(`tool ${call.name} ${call.summary}`),
    onTurn: (turn) => seen.push(`turn ${turn.turn}`),
  });
  expect(seen.slice(0, 4)).toEqual([
    "log agent tool app_info",
    'tool app_info {"name":"ummea","version":"0.0.0"}',
    "log agent turn 1",
    "turn 1",
  ]);
});

test("logs why a tool call failed", async () => {
  const failing = defineTool({
    name: "trim_clip",
    description: "Trims a clip.",
    parameters: z.object({}),
    effect: "read",
    tier: "auto",
    execute: async () => ({ content: "No clip c9 on the timeline\nmore detail", isError: true }),
  });
  const fake = createFakeClaudeCode([{ tool: { name: "mcp__ummea__trim_clip" } }, { text: "ok" }]);
  const lines: string[] = [];
  const transport = createAgentTransport({
    claudeCode,
    log: (line) => lines.push(line),
    query: fake.query,
  });
  await transport.run({ system: "", prompt: "", tools: [failing] });
  expect(lines[0]).toMatch(/^agent tool trim_clip: \d+ ms \(error\): No clip c9 on the timeline$/);
});
