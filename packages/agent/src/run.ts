import { addUsage, costMicroUsd, usageFromApi, ZERO_USAGE, type TokenUsage } from "./cost";
import { createPolicy, type PermissionDecision, type Policy } from "./policy";
import type { AgentTool } from "./tool";
import { createToolServer, type ToolCallEvent, type ToolServer } from "./tool-server";
import { asRecord, errorText, linkAbort, notify } from "./util";

// Drives one agent run through Claude Code via the Agent SDK's `query`, which the app injects.
// These are the parts of the SDK's types this package uses, so it never imports the SDK.

const TOOL_SERVER_NAME = "ummea";
const TOOL_PREFIX = `mcp__${TOOL_SERVER_NAME}__`;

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

interface RunTally {
  readonly turns: number;
  readonly usage: TokenUsage;
  // An estimate at API list prices; a Claude plan is not billed per token.
  readonly costMicroUsd: number;
  readonly durationMs: number;
}

export type RunResult =
  | (RunTally & { readonly ok: true; readonly stop: "done"; readonly text: string })
  | (RunTally & {
      readonly ok: false;
      readonly stop: Exclude<RunStop, "done">;
      readonly text: string;
      readonly error: string;
      // Claude rejected the sign-in itself; false for limits, network and server errors.
      readonly authFailed: boolean;
    });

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

const DEFAULT_MAX_TURNS = 20;
const VERSION = "0.0.0";

export interface TurnTracker {
  // Feeds one assistant message body; `fallbackModel` is used when it names none.
  see(body: Record<string, unknown>, fallbackModel: string): void;
  // Sets the open turn's output count from a `message_delta`, which is cumulative for its message.
  seeOutput(outputTokens: unknown): void;
  close(): void;
  readonly reports: readonly TurnReport[];
}

// One Claude message id is one turn; its blocks arrive as separate messages, latest usage wins.
// Their output count is only a placeholder, so one from `seeOutput` beats it.
export function createTurnTracker(onTurn?: (turn: TurnReport) => void): TurnTracker {
  const reports: TurnReport[] = [];
  let open:
    | { id: string | undefined; model: string; usage: TokenUsage; finalOutput?: number }
    | undefined;
  const close = () => {
    if (!open) return;
    const report: TurnReport = {
      turn: reports.length + 1,
      model: open.model,
      usage: open.usage,
      costMicroUsd: costMicroUsd(open.model, open.usage),
    };
    open = undefined;
    reports.push(report);
    notify("onTurn", onTurn, report);
  };
  return {
    reports,
    close,
    see(body, fallbackModel) {
      const id = typeof body.id === "string" ? body.id : undefined;
      const model = typeof body.model === "string" ? body.model : fallbackModel;
      // A message without an id can't be matched to the open turn, so it is a turn of its own.
      if (id === undefined || open?.id !== id) {
        close();
        open = { id, model, usage: usageFromApi(body.usage) };
      } else {
        const usage = usageFromApi(body.usage);
        open.usage = { ...usage, output: open.finalOutput ?? usage.output };
      }
    },
    seeOutput(outputTokens) {
      if (!open || typeof outputTokens !== "number") return;
      if (!Number.isSafeInteger(outputTokens) || outputTokens < 0) return;
      open.finalOutput = outputTokens;
      open.usage = { ...open.usage, output: outputTokens };
    },
  };
}

function buildQueryOptions(
  options: RunAgentOptions,
  server: ToolServer,
  policy: Policy,
  controller: AbortController,
): QueryOptions {
  return {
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
  };
}

export type ResultStop =
  | { readonly stop: "done"; readonly text: string }
  | { readonly stop: Exclude<RunStop, "done">; readonly text: string; readonly error: string };

export function stopFromResult(message: Record<string, unknown>): ResultStop {
  const text = typeof message.result === "string" ? message.result : "";
  if (message.subtype === "success" && message.is_error !== true) return { stop: "done", text };
  if (message.subtype === "error_max_turns") {
    return {
      stop: "max_turns",
      text,
      error: "The agent ran out of turns. Start a new run to carry on.",
    };
  }
  const errors = Array.isArray(message.errors) ? message.errors.map(String) : [];
  const fallback =
    typeof message.subtype === "string"
      ? message.subtype
      : "Claude Code ended with an unknown result.";
  return { stop: "error", text, error: errors.join("; ") || text || fallback };
}

// Only for errors that came without the SDK's structured error field.
const AUTH_ERROR_TEXT = /^(failed to authenticate|not logged in)\b/i;

export async function runAgent(options: RunAgentOptions): Promise<RunResult> {
  const started = performance.now();
  const controller = new AbortController();
  const unlink = linkAbort(options.signal, controller);

  const turns = createTurnTracker(options.onTurn);
  const reports = turns.reports;
  // The latest assistant message's SDKAssistantMessageError, undefined once one succeeds.
  let apiError: string | undefined;
  const finish = (end: ResultStop): RunResult => {
    turns.close();
    const tally = {
      turns: reports.length,
      usage: reports.reduce((total, turn) => addUsage(total, turn.usage), ZERO_USAGE),
      costMicroUsd: reports.reduce((total, turn) => total + turn.costMicroUsd, 0),
      durationMs: Math.round(performance.now() - started),
    };
    if (end.stop === "done") return { ...end, ...tally, ok: true };
    const authFailed =
      end.stop === "error" &&
      (apiError === undefined
        ? AUTH_ERROR_TEXT.test(end.error)
        : apiError === "authentication_failed");
    return { ...end, ...tally, ok: false, authFailed };
  };
  const fail = (error: string) => finish({ stop: "error", text: "", error });

  const cancelled = () => finish({ stop: "aborted", text: "", error: "Run cancelled." });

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
      options: buildQueryOptions(options, server, policy, controller),
    });

    for await (const raw of messages) {
      const message = asRecord(raw);
      if (message.parent_tool_use_id != null) continue;
      if (message.type === "stream_event") {
        const event = asRecord(message.event);
        const delta = asRecord(event.delta);
        if (event.type === "content_block_delta" && delta.type === "text_delta") {
          if (typeof delta.text === "string") notify("onText", options.onText, delta.text);
        } else if (event.type === "message_start") {
          // A message with no blocks sends no assistant message; its delta must not hit the last turn.
          turns.close();
        } else if (event.type === "message_delta") {
          turns.seeOutput(asRecord(event.usage).output_tokens);
        }
      } else if (message.type === "assistant") {
        apiError = typeof message.error === "string" ? message.error : undefined;
        turns.see(asRecord(message.message), options.model);
      } else if (message.type === "result") {
        return finish(stopFromResult(message));
      }
    }
    if (controller.signal.aborted) return cancelled();
    return fail("Claude Code ended without a result.");
  } catch (error) {
    if (controller.signal.aborted) return cancelled();
    return fail(errorText(error));
  } finally {
    unlink();
    await server?.close().catch((error: unknown) => {
      console.error(`agent run: closing tool server failed: ${errorText(error)}`);
    });
  }
}
