import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("passes pictures, the session and the limits on to the run", async () => {
  const fake = createFakeClaudeCode([{ text: "ok" }]);
  const transport = createAgentTransport({ claudeCode, log: () => {}, query: fake.query });
  const image = { data: "AAAA", mimeType: "image/jpeg" as const };
  const id = crypto.randomUUID();
  const usage = { input_tokens: 0, output_tokens: 100_000 };
  await transport.run({
    system: "",
    prompt: [
      { type: "text", text: "Look" },
      { type: "image", image },
    ],
    tools: [appInfo],
    session: { id, resume: true },
    maxTurns: 7,
  });
  expect(fake.runs[0]).toMatchObject({
    prompt: "Look",
    promptImages: [image],
    options: { resume: id, persistSession: true, maxTurns: 7 },
  });
  const dear = createFakeClaudeCode([{ text: "a", usage }, { text: "b" }]);
  const capped = createAgentTransport({ claudeCode, log: () => {}, query: dear.query });
  expect(
    await capped.run({ system: "", prompt: "", tools: [appInfo], maxCostMicroUsd: 1_000_000 }),
  ).toMatchObject({ stop: "max_cost" });
});

test("the real SDK deletes only the asked conversation, and never outside ummea's folder", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "ummea-sessions-"));
  const before = process.env.CLAUDE_CONFIG_DIR;
  try {
    const project = join(configDir, "projects", "C--cc");
    const [mine, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const line = (id: string) =>
      `${JSON.stringify({ type: "user", sessionId: id, message: { role: "user", content: "x" } })}\n`;
    for (const id of [mine, other]) {
      mkdirSync(join(project, id), { recursive: true });
      writeFileSync(join(project, id, "tool.txt"), "x");
      writeFileSync(join(project, `${id}.jsonl`), line(id));
    }
    const logs: string[] = [];
    const log = (entry: string) => logs.push(entry);
    const transport = createAgentTransport({
      claudeCode: { ...claudeCode, env: { CLAUDE_CONFIG_DIR: configDir } },
      log,
    });

    process.env.CLAUDE_CONFIG_DIR = configDir;
    await createAgentTransport({ claudeCode: { ...claudeCode, env: {} }, log }).deleteSession(mine);
    await transport.deleteSession("../x");
    expect(logs.splice(0)).toEqual([
      `agent conversation ${mine} could not be deleted: ummea's Claude folder is unknown`,
      "agent conversation ../x could not be deleted: the id is not a UUID",
    ]);
    expect(existsSync(join(project, `${mine}.jsonl`))).toBe(true);

    delete process.env.CLAUDE_CONFIG_DIR;
    await transport.deleteSession(mine);
    // A second call finds nothing, which is fine.
    await transport.deleteSession(mine);
    expect(logs).toEqual([
      `agent conversation ${mine} deleted`,
      `agent conversation ${mine} deleted`,
    ]);
    expect(existsSync(join(project, `${mine}.jsonl`))).toBe(false);
    expect(existsSync(join(project, mine))).toBe(false);
    expect(existsSync(join(project, `${other}.jsonl`))).toBe(true);
    expect(existsSync(join(project, other, "tool.txt"))).toBe(true);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("a caller's broken callback is written to the app's log", async () => {
  const lines: string[] = [];
  const fake = createFakeClaudeCode([{ text: "ok" }]);
  const transport = createAgentTransport({
    claudeCode,
    log: (line) => lines.push(line),
    query: fake.query,
  });
  const result = await transport.run({
    system: "",
    prompt: "",
    tools: [appInfo],
    onTurn: () => {
      throw new Error("view gone");
    },
  });
  expect(result.ok).toBe(true);
  expect(lines).toContain("agent run: onTurn callback failed: view gone");
});
