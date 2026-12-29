import { describe, expect, it, spyOn } from "bun:test";
import { z } from "zod";

import { defineTool } from "./tool";
import {
  createToolServer,
  resultSummary,
  type JsonRpcTransport,
  type ToolServerOptions,
} from "./tool-server";

// A client like the Agent SDK's: one request at a time, answered through `send`.
function connectClient(options: Partial<ToolServerOptions> = {}) {
  const pending = new Map<unknown, (reply: Record<string, unknown>) => void>();
  const transport: JsonRpcTransport = {
    async send(message) {
      const reply = message as Record<string, unknown>;
      pending.get(reply.id)?.(reply);
    },
  };
  const calls: unknown[] = [];
  const server = createToolServer({
    name: "ummea",
    version: "0.0.0",
    tools: [add, slow, broken, typed],
    onCall: (event) => calls.push(event),
    ...options,
  });
  let next = 0;
  const request = (method: string, params?: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++next;
      pending.set(id, resolve);
      transport.onmessage?.({ jsonrpc: "2.0", id, method, params });
    });
  return { server, transport, request, calls, ready: server.connect(transport) };
}

const add = defineTool({
  name: "add",
  description: "Add two numbers.",
  parameters: z.object({ a: z.number(), b: z.number() }),
  effect: "read",
  tier: "auto",
  execute: async ({ a, b }) => String(a + b),
});
const slow = defineTool({
  name: "slow",
  description: "Never finishes on its own.",
  parameters: z.object({}),
  effect: "read",
  tier: "auto",
  execute: (_args, { signal }) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("x"))),
    ),
});
const broken = defineTool({
  name: "broken",
  description: "Throws.",
  parameters: z.object({}),
  effect: "write",
  tier: "ask",
  execute: async () => {
    throw new Error("disk full");
  },
});
const typed = defineTool({
  name: "typed",
  description: "Returns JSON.",
  parameters: z.object({ good: z.boolean() }),
  effect: "read",
  tier: "auto",
  outputSchema: z.object({ id: z.string() }),
  execute: async ({ good }) => (good ? { id: "c1" } : ({ id: 7 } as unknown as { id: string })),
});

const resultText = (reply: Record<string, unknown>) =>
  (reply.result as { content: { text: string }[] }).content[0]?.text;
const isError = (reply: Record<string, unknown>) =>
  (reply.result as { isError?: boolean }).isError === true;

describe("tool server", () => {
  it("answers initialize, ping and tools/list with JSON schemas", async () => {
    const { request, ready } = connectClient();
    await ready;
    const init = await request("initialize", { protocolVersion: "2025-11-25" });
    expect(init.result).toEqual({
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "ummea", version: "0.0.0" },
    });
    expect((await request("ping")).result).toEqual({});
    const list = (await request("tools/list")).result as { tools: Record<string, unknown>[] };
    expect(list.tools.map((tool) => tool.name)).toEqual(["add", "slow", "broken", "typed"]);
    expect(list.tools[0]?.inputSchema).toMatchObject({
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
    });
    expect(list.tools[0]?.inputSchema).not.toHaveProperty("$schema");
  });

  it("sends repeated parts once and formats without their regex", async () => {
    const id = z.uuid();
    const pair = defineTool({
      name: "pair",
      description: "Two ids.",
      parameters: z.object({ a: id, b: id }),
      effect: "read",
      tier: "auto",
      execute: async () => "ok",
    });
    const { request } = connectClient({ tools: [pair] });
    const list = (await request("tools/list")).result as { tools: { inputSchema: unknown }[] };
    const schema = JSON.stringify(list.tools[0]?.inputSchema);
    expect(schema).toContain('"$ref":"#/$defs/d0"');
    expect(schema).not.toContain("__schema");
    expect(schema).toContain('"format":"uuid"');
    expect(schema).not.toContain("pattern");
    const ok = await request("tools/call", { name: "pair", arguments: { a: "x", b: "y" } });
    expect(isError(ok)).toBe(true);
  });

  it("writes a part used once where it is used, with every limit kept", async () => {
    const once = z.object({ size: z.number().min(1).max(9) }).describe("inner");
    const twice = z.string().min(2).max(5);
    const nested = defineTool({
      name: "nested",
      description: "Nested parts.",
      parameters: z.object({
        a: once.optional().describe("outer"),
        b: twice,
        c: z.object({ d: twice }).optional(),
      }),
      effect: "read",
      tier: "auto",
      execute: async () => "ok",
    });
    const { request } = connectClient({ tools: [nested] });
    const list = (await request("tools/list")).result as { tools: { inputSchema: object }[] };
    const schema = list.tools[0]!.inputSchema as {
      properties: Record<string, unknown>;
      $defs: Record<string, unknown>;
    };
    expect(schema.properties.a).toMatchObject({
      type: "object",
      description: "outer",
      properties: { size: { minimum: 1, maximum: 9 } },
    });
    expect(Object.values(schema.$defs)).toEqual([{ type: "string", minLength: 2, maxLength: 5 }]);
    const refs = [...JSON.stringify(schema).matchAll(/"\$ref":"#\/\$defs\/([^"]+)"/g)];
    expect(refs.map(([, name]) => name)).toEqual(Array(2).fill(Object.keys(schema.$defs)[0]));
  });

  it("leaves out a shared number that a field's own limits already cover, and keeps one that adds a limit", async () => {
    const whole = z.number().int();
    const share = whole.min(0).max(1_000);
    const sizes = defineTool({
      name: "sizes",
      description: "Sizes.",
      parameters: z.object({
        plain: whole,
        again: whole,
        share: share.describe("part"),
        above: whole.positive(),
      }),
      effect: "read",
      tier: "auto",
      execute: async () => "ok",
    });
    const { request } = connectClient({ tools: [sizes] });
    const list = (await request("tools/list")).result as { tools: { inputSchema: object }[] };
    const { properties } = list.tools[0]!.inputSchema as { properties: Record<string, object> };
    expect(properties.share).toEqual({
      type: "integer",
      minimum: 0,
      maximum: 1_000,
      description: "part",
    });
    expect(properties.above).toMatchObject({ exclusiveMinimum: 0 });
    expect(properties.above).toHaveProperty("$ref");
  });

  it("calls a tool with checked arguments", async () => {
    const { request, calls } = connectClient();
    const reply = await request("tools/call", { name: "add", arguments: { a: 2, b: 3 } });
    expect(resultText(reply)).toBe("5");
    expect(isError(reply)).toBe(false);
    expect(calls).toEqual([{ name: "add", ms: expect.any(Number), isError: false, summary: "5" }]);
  });

  it("returns tool errors for bad arguments, unknown tools, throws and bad output", async () => {
    const { request } = connectClient();
    const bad = await request("tools/call", { name: "add", arguments: { a: "2" } });
    expect(isError(bad)).toBe(true);
    expect(resultText(bad)).toContain('Invalid arguments for "add": a:');
    const unknown = await request("tools/call", { name: "nope" });
    expect(resultText(unknown)).toBe('Unknown tool "nope".');
    const thrown = await request("tools/call", { name: "broken", arguments: {} });
    expect([isError(thrown), resultText(thrown)]).toEqual([true, "disk full"]);
    const good = await request("tools/call", { name: "typed", arguments: { good: true } });
    expect(resultText(good)).toBe('{"id":"c1"}');
    const withheld = await request("tools/call", { name: "typed", arguments: { good: false } });
    expect(resultText(withheld)).toBe("Tool output failed validation; payload withheld");
  });

  it("times a call out and honours abort and cancel", async () => {
    const timed = connectClient({ timeoutMs: 20 });
    const reply = await timed.request("tools/call", { name: "slow", arguments: {} });
    expect(resultText(reply)).toBe('Tool "slow" timed out after 0.02 s.');

    const patient = defineTool({
      name: "patient",
      description: "Has its own limit.",
      parameters: z.object({}),
      effect: "read",
      tier: "auto",
      timeoutMs: 5000,
      execute: async () => {
        await Bun.sleep(60);
        return "finished";
      },
    });
    const brief = defineTool({
      name: "brief",
      description: "Has its own limit.",
      parameters: z.object({}),
      effect: "read",
      tier: "auto",
      timeoutMs: 30,
      execute: () => new Promise<string>(() => {}),
    });
    const own = connectClient({ timeoutMs: 20, tools: [patient, brief] });
    const outlasted = await own.request("tools/call", { name: "patient", arguments: {} });
    expect(resultText(outlasted)).toBe("finished");
    const fired = await own.request("tools/call", { name: "brief", arguments: {} });
    expect(resultText(fired)).toBe('Tool "brief" timed out after 0.03 s.');

    const controller = new AbortController();
    const aborted = connectClient({ signal: controller.signal });
    const pending = aborted.request("tools/call", { name: "slow", arguments: {} });
    controller.abort();
    expect(resultText(await pending)).toBe('Tool "slow" was cancelled.');

    const cancelled = connectClient();
    const waiting = cancelled.request("tools/call", { name: "slow", arguments: {} });
    cancelled.transport.onmessage?.({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 1 },
    });
    expect(isError(await waiting)).toBe(true);
  });

  it("never runs a tool once the run is already aborted", async () => {
    let ran = false;
    const edit = defineTool({
      name: "edit",
      description: "Records that it ran.",
      parameters: z.object({}),
      effect: "write",
      tier: "auto",
      journaled: true,
      execute: async () => {
        ran = true;
        return "done";
      },
    });
    const controller = new AbortController();
    controller.abort();
    const { request, calls } = connectClient({
      signal: controller.signal,
      tools: [edit],
      timeoutMs: 1000,
    });
    const reply = await request("tools/call", { name: "edit", arguments: {} });
    expect([isError(reply), resultText(reply), ran]).toEqual([
      true,
      'Tool "edit" was cancelled.',
      false,
    ]);
    expect(calls).toHaveLength(1);
  });

  it("rejects unknown methods with a JSON-RPC error", async () => {
    const { request } = connectClient();
    expect((await request("resources/list")).error).toEqual({
      code: -32601,
      message: "Method not found: resources/list",
    });
  });

  it("reports a non-Error throw as an internal error with its value", async () => {
    const locked = defineTool({
      name: "locked",
      description: "Arguments whose check throws.",
      parameters: z.object({}).refine(() => {
        throw "ledger locked";
      }),
      effect: "read",
      tier: "auto",
      execute: async () => "unreachable",
    });
    const { request } = connectClient({ tools: [locked] });
    const reply = await request("tools/call", { name: "locked", arguments: {} });
    expect(reply.error).toEqual({ code: -32603, message: "ledger locked" });
  });

  it("keeps a finished call's result when onCall throws, and logs it", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { request } = connectClient({
        onCall: () => {
          throw new Error("view gone");
        },
      });
      const reply = await request("tools/call", { name: "add", arguments: { a: 1, b: 2 } });
      expect(reply.error).toBeUndefined();
      expect(resultText(reply)).toBe("3");
      expect(logged).toHaveBeenCalledWith("agent run: onCall callback failed: view gone");
    } finally {
      logged.mockRestore();
    }
  });

  it("logs a reply the transport could not send", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const transport: JsonRpcTransport = {
        send: () => Promise.reject(new Error("transport closed")),
      };
      await createToolServer({ name: "ummea", version: "0.0.0", tools: [add] }).connect(transport);
      transport.onmessage?.({ jsonrpc: "2.0", id: 1, method: "ping" });
      await Bun.sleep(0);
      expect(logged).toHaveBeenCalledWith("tool server: reply to ping failed: transport closed");
    } finally {
      logged.mockRestore();
    }
  });

  it("logs a tool output that failed its schema", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { request } = connectClient();
      await request("tools/call", { name: "typed", arguments: { good: false } });
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged.mock.calls[0]?.[0]).toStartWith(
        "tool server: typed output failed its schema: ",
      );
      expect(logged.mock.calls[0]?.[0]).toContain("id");
      expect(logged.mock.calls[0]?.[0]).not.toContain("7");
    } finally {
      logged.mockRestore();
    }
  });
});

describe("tool server images", () => {
  const picture = defineTool({
    name: "picture",
    description: "Returns a picture.",
    parameters: z.object({}),
    effect: "read",
    tier: "auto",
    execute: async () => ({
      content: "1 frame",
      images: [{ data: "AAEC", mimeType: "image/jpeg" as const }],
    }),
  });

  it("sends images as MCP image blocks after the text", async () => {
    const { request } = connectClient({ tools: [picture] });
    const reply = await request("tools/call", { name: "picture", arguments: {} });
    expect(reply.result).toEqual({
      content: [
        { type: "text", text: "1 frame" },
        { type: "image", data: "AAEC", mimeType: "image/jpeg" },
      ],
    });
  });
});

describe("tool call summary", () => {
  it("keeps the first line of the first text block, cut to 160 characters", () => {
    const long = "x".repeat(200);
    expect(resultSummary({ content: [{ type: "text", text: "  done\nmore" }] })).toBe("done");
    expect(resultSummary({ content: [{ type: "text", text: long }] })).toBe(`${"x".repeat(159)}…`);
    expect(resultSummary({ content: [{ type: "image", data: "", mimeType: "image/png" }] })).toBe(
      "",
    );
  });
});
