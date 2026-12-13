import { z } from "zod";

import { checkToolOutput, WITHHELD_OUTPUT_TEXT } from "./output-check";
import { assertValidTools, type AgentTool, type ToolImage } from "./tool";

// Serves AgentTools as an in-process MCP server: the Agent SDK calls `connect` with its own
// transport and relays Claude Code's JSON-RPC messages through it.

export interface JsonRpcTransport {
  onmessage?: ((message: unknown) => void) | undefined;
  onclose?: (() => void) | undefined;
  start?(): Promise<void>;
  send(message: unknown): Promise<void>;
  close?(): Promise<void>;
}

export interface ToolCallEvent {
  readonly name: string;
  readonly ms: number;
  readonly isError: boolean;
}

export interface ToolServerOptions {
  readonly name: string;
  readonly version: string;
  readonly tools: readonly AgentTool[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onCall?: (event: ToolCallEvent) => void;
}

export interface ToolServer {
  connect(transport: JsonRpcTransport): Promise<void>;
  close(): Promise<void>;
}

export type ToolContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };

export interface ToolCallResult {
  readonly content: readonly ToolContentBlock[];
  readonly isError?: true;
}

export const DEFAULT_TOOL_TIMEOUT_MS = 120_000;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

type RpcId = string | number;
type Message = { readonly id?: unknown; readonly method?: unknown; readonly params?: unknown };

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const text = (body: string, isError = false): ToolCallResult =>
  isError
    ? { content: [{ type: "text", text: body }], isError: true }
    : { content: [{ type: "text", text: body }] };

// zod sends a regex next to each format (about 150 characters per uuid); the format alone says
// enough to the model, and the server still checks every call with zod.
function dropFormatPatterns(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(dropFormatPatterns);
  if (typeof node !== "object" || node === null) return node;
  const record = node as Record<string, unknown>;
  const skip = typeof record.format === "string" ? "pattern" : null;
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => key !== skip)
      .map(([key, value]) => [key, dropFormatPatterns(value)]),
  );
}

// Repeated parts (such as the timeline item union) are sent once under $defs and referenced.
function inputSchema(tool: AgentTool): Record<string, unknown> {
  const { $schema: _drop, ...schema } = z.toJSONSchema(tool.parameters, {
    io: "input",
    reused: "ref",
  });
  return dropFormatPatterns(schema) as Record<string, unknown>;
}

function toResult(tool: AgentTool, returned: unknown): ToolCallResult {
  if (tool.outputSchema) {
    const checked = checkToolOutput(tool.outputSchema, returned);
    return checked.ok ? text(checked.value) : text(WITHHELD_OUTPUT_TEXT, true);
  }
  if (typeof returned === "string") return text(returned);
  const shaped = asRecord(returned);
  if (typeof shaped.content === "string") {
    const result = text(shaped.content, shaped.isError === true);
    const images = Array.isArray(shaped.images) ? (shaped.images as ToolImage[]) : [];
    if (images.length === 0) return result;
    return {
      ...result,
      content: [
        ...result.content,
        ...images.map((image) => ({
          type: "image" as const,
          data: image.data,
          mimeType: image.mimeType,
        })),
      ],
    };
  }
  return text(`Tool "${tool.name}" returned no text.`, true);
}

export function createToolServer(options: ToolServerOptions): ToolServer {
  assertValidTools(options.tools);
  const byName = new Map(options.tools.map((tool) => [tool.name, tool]));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  const running = new Map<RpcId, AbortController>();
  let transport: JsonRpcTransport | undefined;

  async function callTool(id: RpcId, params: Record<string, unknown>): Promise<ToolCallResult> {
    const name = typeof params.name === "string" ? params.name : "";
    const tool = byName.get(name);
    if (!tool) return text(`Unknown tool "${name}".`, true);
    const parsed = tool.parameters.safeParse(params.arguments ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map(
        (issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`,
      );
      return text(`Invalid arguments for "${name}": ${issues.join("; ")}`, true);
    }
    const controller = new AbortController();
    running.set(id, controller);
    const stop = () => controller.abort();
    options.signal?.addEventListener("abort", stop, { once: true });
    if (options.signal?.aborted) controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = performance.now();
    let result: ToolCallResult;
    try {
      const stopped = new Promise<ToolCallResult>((resolve) => {
        timer = setTimeout(() => {
          resolve(text(`Tool "${name}" timed out after ${timeoutMs / 1000} s.`, true));
          controller.abort();
        }, timeoutMs);
        controller.signal.addEventListener(
          "abort",
          () => resolve(text(`Tool "${name}" was cancelled.`, true)),
          { once: true },
        );
      });
      const ran = tool
        .execute(parsed.data, { signal: controller.signal, toolCallId: String(id) })
        .then((returned) => toResult(tool, returned));
      result = await Promise.race([ran, stopped]);
    } catch (error) {
      result = text(error instanceof Error ? error.message : String(error), true);
    } finally {
      clearTimeout(timer);
      running.delete(id);
      options.signal?.removeEventListener("abort", stop);
    }
    options.onCall?.({
      name,
      ms: Math.round(performance.now() - started),
      isError: result.isError === true,
    });
    return result;
  }

  async function answer(message: Message): Promise<unknown> {
    const id = message.id as RpcId;
    const params = asRecord(message.params);
    switch (message.method) {
      case "initialize":
        return {
          protocolVersion:
            typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: options.name, version: options.version },
        };
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: options.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: inputSchema(tool),
          })),
        };
      case "tools/call":
        return callTool(id, params);
      default:
        throw { code: METHOD_NOT_FOUND, message: `Method not found: ${String(message.method)}` };
    }
  }

  async function handle(raw: unknown): Promise<void> {
    const message = asRecord(raw) as Message;
    const id = message.id;
    if (typeof id !== "string" && typeof id !== "number") {
      if (message.method === "notifications/cancelled") {
        const requestId = asRecord(message.params).requestId;
        if (typeof requestId === "string" || typeof requestId === "number") {
          running.get(requestId)?.abort();
        }
      }
      return;
    }
    let reply: unknown;
    try {
      reply = { jsonrpc: "2.0", id, result: await answer(message) };
    } catch (error) {
      const known = asRecord(error);
      reply = {
        jsonrpc: "2.0",
        id,
        error:
          typeof known.code === "number"
            ? { code: known.code, message: String(known.message) }
            : {
                code: INTERNAL_ERROR,
                message: error instanceof Error ? error.message : String(error),
              },
      };
    }
    await transport?.send(reply);
  }

  return {
    async connect(next) {
      transport = next;
      next.onmessage = (message) => {
        handle(message).catch((error: unknown) => {
          const method = String(asRecord(message).method);
          const reason = error instanceof Error ? error.message : String(error);
          console.error(`tool server: reply to ${method} failed: ${reason}`);
        });
      };
      await next.start?.();
    },
    async close() {
      for (const controller of running.values()) controller.abort();
      const current = transport;
      transport = undefined;
      await current?.close?.();
    },
  };
}
