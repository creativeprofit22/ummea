import { addUsage, costMicroUsd, usageFromApi, ZERO_USAGE, type TokenUsage } from "./cost";
import { createPolicy, type PermissionDecision, type Policy } from "./policy";
import type { AgentTool } from "./tool";
import { createToolServer, type ToolCallEvent, type ToolServer } from "./tool-server";
import { asRecord, errorText } from "./util";

// Drives one agent run through Claude Code via the Agent SDK's `query`, which the app injects.
// These are the parts of the SDK's types this package uses, so it never imports the SDK.

export const TOOL_SERVER_NAME = "ummea";
export const TOOL_PREFIX = `mcp__${TOOL_SERVER_NAME}__`;

export type { PermissionDecision } from "./policy";

export interface QueryOptions {
  readonly pathToClaudeCodeExecutable: string;
  readonly env: Record<string, string | undefined>;
  readonly cwd: string;
  readonly systemPrompt: string;
  readonly model: string;
  readonly maxTurns: number;
  readonly abortController: AbortController;
  // `[]` turns every Claude Code built-in tool off.
  readonly tools: string[];
  // `[]` ignores the user's Claude Code settings, CLAUDE.md files and hooks.
  readonly settingSources: [];
  readonly strictMcpConfig: true;
  readonly persistSession: false;
  readonly includePartialMessages: true;
  readonly mcpServers: Record<
    string,
    { readonly type: "sdk"; readonly name: string; readonly instance: ToolServer }
  >;
  readonly canUseTool: (
    toolName: string,
    input: Record<string, unknown>,
    options: { readonly signal: AbortSignal },
  ) => Promise<PermissionDecision>;
}

export interface QueryParams {
  readonly prompt: string;
  readonly options: QueryOptions;
}

export type QueryFn = (params: QueryParams) => AsyncIterable<unknown>;

export interface TurnReport {
  readonly turn: number;
  readonly model: string;
  readonly usage: TokenUsage;
  readonly costMicroUsd: number;
}

export type RunStop = "done" | "max_turns" | "aborted" | "error";

export interface RunResult {
  readonly ok: boolean;
  readonly stop: RunStop;
  readonly text: string;
  readonly error?: string;
  readonly turns: number;
  readonly usage: TokenUsage;
  // An estimate at API list prices; a Claude plan is not billed per token.
  readonly costMicroUsd: number;
  readonly durationMs: number;
}

export interface RunAgentOptions {
  readonly query: QueryFn;
  readonly executable: string;
  readonly env: Record<string, string | undefined>;
  readonly cwd: string;
  readonly system: string;
  readonly prompt: string;
  readonly tools: readonly AgentTool[];
  // Decides each tool call; without one, auto tools without paths run; path tools and paid budget/ask tools are denied.
  readonly policy?: Policy;
  readonly model: string;
  readonly maxTurns?: number;
  readonly signal?: AbortSignal;
  readonly onText?: (text: string) => void;
  readonly onTool?: (event: ToolCallEvent) => void;
  readonly onTurn?: (turn: TurnReport) => void;
}

export const DEFAULT_MAX_TURNS = 20;
const VERSION = "0.0.0";

export async function runAgent(options: RunAgentOptions): Promise<RunResult> {
  const started = performance.now();
  const controller = new AbortController();
  const stop = () => controller.abort();
  options.signal?.addEventListener("abort", stop, { once: true });
  if (options.signal?.aborted) controller.abort();

  const reports: TurnReport[] = [];
  let open: { id: string | undefined; model: string; usage: TokenUsage } | undefined;
  // One Claude message id is one turn; its blocks arrive as separate messages, latest usage wins.
  const closeTurn = () => {
    if (!open) return;
    const report: TurnReport = {
      turn: reports.length + 1,
      model: open.model,
      usage: open.usage,
      costMicroUsd: costMicroUsd(open.model, open.usage),
    };
    open = undefined;
    reports.push(report);
    options.onTurn?.(report);
  };
  const finish = (stopReason: RunStop, text: string, error?: string): RunResult => {
    closeTurn();
    return {
      ok: stopReason === "done",
      stop: stopReason,
      text,
      ...(error !== undefined ? { error } : {}),
      turns: reports.length,
      usage: reports.reduce((total, turn) => addUsage(total, turn.usage), ZERO_USAGE),
      costMicroUsd: reports.reduce((total, turn) => total + turn.costMicroUsd, 0),
      durationMs: Math.round(performance.now() - started),
    };
  };

  const cancelled = () => finish("aborted", "", "Run cancelled.");

  let server: ToolServer | undefined;
  try {
    if (controller.signal.aborted) return cancelled();
    server = createToolServer({
      name: TOOL_SERVER_NAME,
      version: VERSION,
      tools: options.tools,
      signal: controller.signal,
      ...(options.onTool ? { onCall: options.onTool } : {}),
    });
    const policy = options.policy ?? createPolicy({ tools: options.tools, roots: [] });
    const messages = options.query({
      prompt: options.prompt,
      options: {
        pathToClaudeCodeExecutable: options.executable,
        env: options.env,
        cwd: options.cwd,
        systemPrompt: options.system,
        model: options.model,
        maxTurns: options.maxTurns ?? DEFAULT_MAX_TURNS,
        abortController: controller,
        tools: [],
        settingSources: [],
        strictMcpConfig: true,
        persistSession: false,
        includePartialMessages: true,
        mcpServers: {
          [TOOL_SERVER_NAME]: { type: "sdk", name: TOOL_SERVER_NAME, instance: server },
        },
        canUseTool: async (toolName, input, { signal }) =>
          toolName.startsWith(TOOL_PREFIX)
            ? policy.decide(toolName.slice(TOOL_PREFIX.length), input, signal)
            : {
                behavior: "deny",
                message: `Tool "${toolName}" is not available here. Use one of your listed tools.`,
              },
      },
    });

    for await (const raw of messages) {
      const message = asRecord(raw);
      if (message.parent_tool_use_id != null) continue;
      if (message.type === "stream_event") {
        const event = asRecord(message.event);
        const delta = asRecord(event.delta);
        if (event.type === "content_block_delta" && delta.type === "text_delta") {
          if (typeof delta.text === "string") options.onText?.(delta.text);
        }
      } else if (message.type === "assistant") {
        const body = asRecord(message.message);
        const id = typeof body.id === "string" ? body.id : undefined;
        const model = typeof body.model === "string" ? body.model : options.model;
        // A message without an id can't be matched to the open turn, so it is a turn of its own.
        if (id === undefined || open?.id !== id) {
          closeTurn();
          open = { id, model, usage: usageFromApi(body.usage) };
        } else {
          open.usage = usageFromApi(body.usage);
        }
      } else if (message.type === "result") {
        const text = typeof message.result === "string" ? message.result : "";
        if (message.subtype === "success" && message.is_error !== true) return finish("done", text);
        if (message.subtype === "error_max_turns") {
          return finish("max_turns", text, "The agent ran out of turns.");
        }
        const errors = Array.isArray(message.errors) ? message.errors.map(String) : [];
        const fallback =
          typeof message.subtype === "string"
            ? message.subtype
            : "Claude Code ended with an unknown result.";
        return finish("error", text, errors.join("; ") || text || fallback);
      }
    }
    if (controller.signal.aborted) return cancelled();
    return finish("error", "", "Claude Code ended without a result.");
  } catch (error) {
    if (controller.signal.aborted) return cancelled();
    return finish("error", "", errorText(error));
  } finally {
    options.signal?.removeEventListener("abort", stop);
    await server?.close().catch(() => undefined);
  }
}
