import { z } from "zod";

import { checkToolOutput, WITHHELD_OUTPUT_TEXT } from "./output-check";
import { assertValidTools, type AgentTool, type ToolImage } from "./tool";
import { asRecord, consoleLog, errorText, formatIssues, linkAbort, notify, type Log } from "./util";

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
  // First line of the result text, at most SUMMARY_CHARS, for run logs and the app's tool rows.
  readonly summary: string;
}

const SUMMARY_CHARS = 160;

export function resultSummary(result: ToolCallResult): string {
  const first = result.content.find((block) => block.type === "text");
  const line = first?.type === "text" ? (first.text.trim().split("\n")[0] ?? "") : "";
  return line.length > SUMMARY_CHARS ? `${line.slice(0, SUMMARY_CHARS - 1)}…` : line;
}

export interface ToolServerOptions {
  readonly name: string;
  readonly version: string;
  readonly tools: readonly AgentTool[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onCall?: (event: ToolCallEvent) => void;
  // Where failures no caller sees are written; default: console.error.
  readonly log?: Log;
}

export interface ToolServer {
  connect(transport: JsonRpcTransport): Promise<void>;
  close(): Promise<void>;
}

type ToolContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };

export interface ToolCallResult {
  readonly content: readonly ToolContentBlock[];
  readonly isError?: true;
}

const DEFAULT_TOOL_TIMEOUT_MS = 120_000;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

type RpcId = string | number;
type Message = { readonly id?: unknown; readonly method?: unknown; readonly params?: unknown };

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

// zod names shared parts __schema0, __schema1...; they are referenced hundreds of times, so send d0.
function shortenRefs(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(shortenRefs);
  if (typeof node !== "object" || node === null) return node;
  const short = (name: string) => name.replace(/^(#\/\$defs\/)?__schema(\d+)$/, "$1d$2");
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => {
      if (key === "$ref" && typeof value === "string") return [key, short(value)];
      if (key !== "$defs") return [key, shortenRefs(value)];
      const defs = Object.entries(value as Record<string, unknown>);
      return [key, Object.fromEntries(defs.map(([name, def]) => [short(name), shortenRefs(def)]))];
    }),
  );
}

type Limits = { type?: unknown; minimum?: number; exclusiveMinimum?: number; maximum?: number };
const BOUNDS = ["type", "minimum", "maximum"];

// zod points each bounded number at the plain number it was made from too, which adds nothing once the
// field's own type and limits are as strict.
function dropLooserNumbers(schema: Record<string, unknown>): Record<string, unknown> {
  const defs = (schema.$defs ?? {}) as Record<string, Limits>;
  const adds = (def: Limits | undefined, own: Limits) =>
    !def ||
    Object.keys(def).some((key) => !BOUNDS.includes(key)) ||
    def.type !== own.type ||
    (def.maximum !== undefined && !(own.maximum! <= def.maximum)) ||
    (def.minimum !== undefined && !((own.minimum ?? own.exclusiveMinimum)! >= def.minimum));
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node !== "object" || node === null) return node;
    const { $ref, ...own } = node as Record<string, unknown>;
    const looser =
      typeof $ref === "string" && !adds(defs[$ref.slice("#/$defs/".length)], own as Limits);
    const kept = looser ? own : node;
    return Object.fromEntries(Object.entries(kept).map(([key, value]) => [key, walk(value)]));
  };
  return walk(schema) as Record<string, unknown>;
}

// A shared part referenced once costs more than writing it where it is used, which means the same.
function inlineOnce(schema: Record<string, unknown>): Record<string, unknown> {
  const { $defs, ...rest } = schema;
  if (!$defs) return schema;
  const defs = $defs as Record<string, Record<string, unknown>>;
  const uses = new Map<string, number>();
  const nameOf = (ref: unknown) => String(ref).slice("#/$defs/".length);
  JSON.stringify(schema, (key, value) => {
    if (key === "$ref") uses.set(nameOf(value), (uses.get(nameOf(value)) ?? 0) + 1);
    return value;
  });
  const written = new Set<string>();
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node !== "object" || node === null) return node;
    const { $ref, ...own } = node as Record<string, unknown>;
    const name = nameOf($ref);
    const def = $ref !== undefined && uses.get(name) === 1 ? defs[name] : undefined;
    // Two limits of one kind both hold, so neither may replace the other.
    if (def && !Object.keys(own).some((key) => key !== "description" && key in def)) {
      written.add(name);
      return walk({ ...def, ...own });
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value)]));
  };
  const root = walk(rest) as Record<string, unknown>;
  const kept = Object.entries(defs).map(([name, def]) => [name, walk(def)] as const);
  return { ...root, $defs: Object.fromEntries(kept.filter(([name]) => !written.has(name))) };
}

// Repeated parts (such as the timeline item union) are sent once under $defs and referenced.
function inputSchema(tool: AgentTool): Record<string, unknown> {
  const { $schema: _drop, ...schema } = z.toJSONSchema(tool.parameters, {
    io: "input",
    reused: "ref",
  });
  const short = shortenRefs(dropFormatPatterns(schema)) as Record<string, unknown>;
  return inlineOnce(dropLooserNumbers(short));
}

function toResult(tool: AgentTool, returned: unknown, log: Log): ToolCallResult {
  if (tool.outputSchema) {
    const checked = checkToolOutput(tool.outputSchema, returned);
    if (checked.ok) return text(checked.value);
    // Issues hold field paths and codes only, never values, so they are safe to log.
    log(`tool server: ${tool.name} output failed its schema: ${checked.error.issues.join("; ")}`);
    return text(WITHHELD_OUTPUT_TEXT, true);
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
  const log = options.log ?? consoleLog;
  const byName = new Map(options.tools.map((tool) => [tool.name, tool]));
  const running = new Map<RpcId, AbortController>();
  let transport: JsonRpcTransport | undefined;

  async function callTool(id: RpcId, params: Record<string, unknown>): Promise<ToolCallResult> {
    const name = typeof params.name === "string" ? params.name : "";
    const tool = byName.get(name);
    if (!tool) return text(`Unknown tool "${name}".`, true);
    const parsed = tool.parameters.safeParse(params.arguments ?? {});
    if (!parsed.success) {
      const issues = formatIssues(parsed.error.issues, "message").join("; ");
      return text(`Invalid arguments for "${name}": ${issues}`, true);
    }
    const timeoutMs = tool.timeoutMs ?? options.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    const controller = new AbortController();
    running.set(id, controller);
    const unlink = linkAbort(options.signal, controller);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = performance.now();
    let result: ToolCallResult;
    try {
      const cancelled = text(`Tool "${name}" was cancelled.`, true);
      // An abort that fired before the listener below is never re-dispatched to it.
      if (controller.signal.aborted) result = cancelled;
      else {
        const stopped = new Promise<ToolCallResult>((resolve) => {
          timer = setTimeout(() => {
            resolve(text(`Tool "${name}" timed out after ${timeoutMs / 1000} s.`, true));
            controller.abort();
          }, timeoutMs);
          controller.signal.addEventListener("abort", () => resolve(cancelled), { once: true });
        });
        const ran = tool
          .execute(parsed.data, { signal: controller.signal })
          .then((returned) => toResult(tool, returned, log));
        result = await Promise.race([ran, stopped]);
      }
    } catch (error) {
      result = text(errorText(error), true);
    } finally {
      clearTimeout(timer);
      running.delete(id);
      unlink();
    }
    const event: ToolCallEvent = {
      name,
      ms: Math.round(performance.now() - started),
      isError: result.isError === true,
      summary: resultSummary(result),
    };
    notify("onCall", options.onCall, event, log);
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
                message: errorText(error),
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
          const reason = errorText(error);
          log(`tool server: reply to ${method} failed: ${reason}`);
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
