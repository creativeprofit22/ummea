import type { QueryFn, QueryOptions, QueryParams } from "../run";
import type { JsonRpcTransport } from "../tool-server";
import type { ToolImage } from "../tool";
import { asRecord } from "../util";

// Stands in for the Agent SDK's `query` and Claude Code: it connects to the in-process tool
// servers the way the SDK does, plays scripted model turns, asks `canUseTool` before every tool
// call and records what happened. No binary, no network.

export type FakeTurn =
  | {
      readonly id?: string;
      readonly model?: string;
      readonly text?: string;
      // The name as Claude Code sees it: `mcp__ummea__app_info`, or a built-in like `Bash`.
      readonly tool?: { readonly name: string; readonly input?: Record<string, unknown> };
      // A raw Anthropic usage block with the turn's final counts.
      readonly usage?: Record<string, unknown>;
    }
  // `apiError` is the SDK's SDKAssistantMessageError, sent on an assistant message first.
  | { readonly fail: string; readonly apiError?: string }
  | { readonly hang: true };

export interface FakeToolResult {
  // The full name the turn called, e.g. `mcp__ummea__app_info`, on every path.
  readonly name: string;
  readonly isError: boolean;
  readonly text: string;
  // Image blocks in the result, in order.
  readonly images: { readonly mimeType: string; readonly data: string }[];
}

export interface FakeRun {
  // Text blocks joined by a blank line when the prompt was a list of blocks.
  readonly prompt: string;
  readonly promptImages: readonly ToolImage[];
  readonly options: QueryOptions;
  readonly tools: { readonly name: string; readonly inputSchema: unknown }[];
  readonly toolResults: FakeToolResult[];
  readonly denied: string[];
  // True once the reader read past the result to the end.
  closed: boolean;
}

export interface FakeClaudeCode {
  readonly query: QueryFn;
  readonly runs: FakeRun[];
}

function rpcClient() {
  const pending = new Map<number, (reply: Record<string, unknown>) => void>();
  let next = 0;
  const transport: JsonRpcTransport = {
    async start() {},
    async send(message) {
      const reply = asRecord(message);
      if (typeof reply.id === "number") pending.get(reply.id)?.(reply);
    },
  };
  // Resolves with the reply's `result`; a JSON-RPC error rejects, as Claude Code would surface it.
  const request = (method: string, params?: unknown) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++next;
      pending.set(id, (reply) => {
        pending.delete(id);
        if (reply.error === undefined) return resolve(asRecord(reply.result));
        const error = asRecord(reply.error);
        reject(new Error(`${method} failed (${String(error.code)}): ${String(error.message)}`));
      });
      transport.onmessage?.({ jsonrpc: "2.0", id, method, params });
    });
  const notify = (method: string) => transport.onmessage?.({ jsonrpc: "2.0", method });
  return { transport, request, notify };
}

// Real assistant messages carry only a start-of-message output count; `message_delta` has the final one.
const PLACEHOLDER_OUTPUT_TOKENS = 1;

const aborted = () => new Error("Claude Code process aborted by user");

async function readPrompt(prompt: QueryParams["prompt"]) {
  if (typeof prompt === "string") return { prompt, promptImages: [] };
  const texts: string[] = [];
  const promptImages: ToolImage[] = [];
  for await (const { message } of prompt)
    for (const block of message.content) {
      if (block.type === "text") texts.push(block.text);
      else promptImages.push({ data: block.source.data, mimeType: block.source.media_type });
    }
  return { prompt: texts.join("\n\n"), promptImages };
}

// Each run plays the next script; runs past the last script play the last one again.
export function createFakeClaudeCode(...scripts: (readonly FakeTurn[])[]): FakeClaudeCode {
  const runs: FakeRun[] = [];
  let started = 0;

  async function* play(
    asked: QueryParams["prompt"],
    options: QueryOptions,
  ): AsyncGenerator<unknown, void> {
    const script = scripts[Math.min(started++, scripts.length - 1)] ?? [];
    const run: FakeRun = {
      ...(await readPrompt(asked)),
      options,
      tools: [],
      toolResults: [],
      denied: [],
      closed: false,
    };
    runs.push(run);
    yield* playScript(script, run, options);
    run.closed = true;
  }

  async function* playScript(
    script: readonly FakeTurn[],
    run: FakeRun,
    options: QueryOptions,
  ): AsyncGenerator<unknown, void> {
    const signal = options.abortController.signal;
    const servers = new Map<string, ReturnType<typeof rpcClient>>();
    for (const [name, config] of Object.entries(options.mcpServers)) {
      const client = rpcClient();
      await config.instance.connect(client.transport);
      await client.request("initialize", { protocolVersion: "2025-11-25", capabilities: {} });
      client.notify("notifications/initialized");
      const list = await client.request("tools/list");
      for (const tool of Array.isArray(list.tools) ? list.tools : []) {
        const entry = asRecord(tool);
        run.tools.push({
          name: `mcp__${name}__${String(entry.name)}`,
          inputSchema: entry.inputSchema,
        });
      }
      servers.set(name, client);
    }
    yield { type: "system", subtype: "init", tools: run.tools.map((tool) => tool.name) };

    let turns = 0;
    let lastText = "";
    for (const step of script) {
      if (signal.aborted) throw aborted();
      if ("fail" in step) {
        if (step.apiError !== undefined) {
          yield {
            type: "assistant",
            parent_tool_use_id: null,
            error: step.apiError,
            message: { model: "<synthetic>", content: [{ type: "text", text: step.fail }] },
          };
        }
        yield {
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          errors: [step.fail],
        };
        return;
      }
      if ("hang" in step) {
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        throw aborted();
      }
      turns += 1;
      if (turns > options.maxTurns) {
        yield { type: "result", subtype: "error_max_turns", is_error: true, num_turns: turns - 1 };
        return;
      }
      const id = step.id ?? `msg_${turns}`;
      const finalOutput = step.usage?.output_tokens;
      const usage =
        finalOutput === undefined
          ? (step.usage ?? {})
          : { ...step.usage, output_tokens: PLACEHOLDER_OUTPUT_TOKENS };
      const messageEnd =
        finalOutput === undefined
          ? []
          : [
              {
                type: "stream_event",
                parent_tool_use_id: null,
                event: { type: "message_delta", usage: { output_tokens: finalOutput } },
              },
            ];
      const message = (content: unknown) => ({
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          id,
          model: step.model ?? options.model,
          content: [content],
          usage,
        },
      });
      if (step.text !== undefined) {
        const half = Math.ceil(step.text.length / 2);
        for (const piece of [step.text.slice(0, half), step.text.slice(half)]) {
          yield {
            type: "stream_event",
            parent_tool_use_id: null,
            event: {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: piece },
            },
          };
        }
        yield message({ type: "text", text: step.text });
        lastText = step.text;
        if (!step.tool) yield* messageEnd;
      }
      if (step.tool) {
        const input = step.tool.input ?? {};
        const toolUseId = `toolu_${turns}`;
        yield message({ type: "tool_use", id: toolUseId, name: step.tool.name, input });
        yield* messageEnd;
        const result = await callTool(run, servers, options, step.tool.name, input, signal);
        run.toolResults.push(result);
        yield {
          type: "user",
          parent_tool_use_id: null,
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: toolUseId,
                content: result.text,
                is_error: result.isError,
              },
            ],
          },
        };
      }
    }
    yield {
      type: "result",
      subtype: "success",
      is_error: false,
      result: lastText,
      num_turns: turns,
    };
  }

  return { query: ({ prompt, options }) => play(prompt, options), runs };
}

async function callTool(
  run: FakeRun,
  servers: Map<string, ReturnType<typeof rpcClient>>,
  options: QueryOptions,
  name: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
): Promise<FakeToolResult> {
  const decision = await options.canUseTool(name, input, { signal });
  if (decision.behavior === "deny") {
    run.denied.push(name);
    return { name, isError: true, text: decision.message, images: [] };
  }
  const [, server = "", tool = ""] = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name) ?? [];
  const client = servers.get(server);
  if (!client) return { name, isError: true, text: `No such tool: ${name}`, images: [] };
  const reply = await client.request("tools/call", {
    name: tool,
    arguments: decision.updatedInput,
  });
  const content = Array.isArray(reply.content) ? reply.content : [];
  const blocks = content.map(asRecord);
  const text = blocks
    .filter((block) => block.type === "text")
    .map((block) => String(block.text ?? ""))
    .join("");
  const images = blocks
    .filter((block) => block.type === "image")
    .map((block) => ({ mimeType: String(block.mimeType), data: String(block.data) }));
  return { name, isError: reply.isError === true, text, images };
}
