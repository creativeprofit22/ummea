import { addUsage, costMicroUsd, usageFromApi, ZERO_USAGE, type TokenUsage } from "./cost";
import { createPolicy, type PermissionDecision, type Policy } from "./policy";
import type { AgentTool, ToolImage } from "./tool";
import { createToolServer, type ToolCallEvent, type ToolServer } from "./tool-server";
import { asRecord, errorText, linkAbort, notify, consoleLog, type Log } from "./util";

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
  // Off unless the run has a session. `sessionId` names a new one, `resume` continues a saved one.
  readonly persistSession: boolean;
  readonly sessionId?: string;
  readonly resume?: string;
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

export type PromptBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly image: ToolImage };

type ApiBlock =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image";
      readonly source: {
        readonly type: "base64";
        readonly media_type: ToolImage["mimeType"];
        readonly data: string;
      };
    };

export interface UserMessage {
  readonly type: "user";
  readonly parent_tool_use_id: null;
  readonly message: { readonly role: "user"; readonly content: ApiBlock[] };
}

export interface QueryParams {
  readonly prompt: string | AsyncIterable<UserMessage>;
  readonly options: QueryOptions;
}

export type QueryFn = (params: QueryParams) => AsyncIterable<unknown>;

export interface TurnReport {
  readonly turn: number;
  readonly model: string;
  readonly usage: TokenUsage;
  readonly costMicroUsd: number;
}

export type RunStop = "done" | "max_turns" | "max_cost" | "aborted" | "error";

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
  // Blocks are sent together as one user message.
  readonly prompt: string | readonly PromptBlock[];
  readonly tools: readonly AgentTool[];
  // Decides each tool call; without one, auto tools without paths run; path tools and paid budget/ask tools are denied.
  readonly policy?: Policy;
  readonly model: string;
  readonly maxTurns?: number;
  // Ends the run as `max_cost` by our own count, this run only; a request under way can pass it.
  readonly maxCostMicroUsd?: number;
  // Saves the conversation under this UUID, or carries on the one saved there. Default: not saved.
  readonly session?: { readonly id: string; readonly resume: boolean };
  readonly signal?: AbortSignal;
  readonly onText?: (text: string) => void;
  readonly onTool?: (event: ToolCallEvent) => void;
  readonly onTurn?: (turn: TurnReport) => void;
  // Where failures that don't end the run are written; default: console.error.
  readonly log?: Log;
}

const DEFAULT_MAX_TURNS = 20;
// How long a saved conversation may take to finish writing after its result.
const CLOSE_WAIT_MS = 5000;
const VERSION = "0.0.0";

export interface TurnTracker {
  // Feeds one assistant message body; `fallbackModel` is used when it names none.
  see(body: Record<string, unknown>, fallbackModel: string): void;
  // Sets the open turn's output count from a `message_delta`, which is cumulative for its message.
  seeOutput(outputTokens: unknown): void;
  close(): void;
  // Every turn so far, the open one included.
  spentMicroUsd(): number;
  readonly reports: readonly TurnReport[];
}

// One Claude message id is one turn; its blocks arrive as separate messages, latest usage wins.
// Their output count is only a placeholder, so one from `seeOutput` beats it.
export function createTurnTracker(onTurn?: (turn: TurnReport) => void, log?: Log): TurnTracker {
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
    notify("onTurn", onTurn, report, log);
  };
  return {
    reports,
    close,
    spentMicroUsd: () =>
      reports.reduce((total, turn) => total + turn.costMicroUsd, 0) +
      (open ? costMicroUsd(open.model, open.usage) : 0),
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

async function* userMessage(blocks: readonly PromptBlock[]): AsyncGenerator<UserMessage, void> {
  const content = blocks.map((block): ApiBlock =>
    block.type === "text"
      ? { type: "text", text: block.text }
      : {
          type: "image",
          source: {
            type: "base64",
            media_type: block.image.mimeType,
            data: block.image.data,
          },
        },
  );
  yield { type: "user", parent_tool_use_id: null, message: { role: "user", content } };
}

function sessionOptions(session: RunAgentOptions["session"]) {
  if (!session) return { persistSession: false };
  return session.resume
    ? { persistSession: true, resume: session.id }
    : { persistSession: true, sessionId: session.id };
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
    ...sessionOptions(options.session),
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

interface RunProgress {
  readonly started: number;
  readonly turns: TurnTracker;
  // The latest assistant message's SDKAssistantMessageError, undefined once one succeeds.
  apiError: string | undefined;
  // Set once the result message arrives; it stands whatever happens while closing.
  result: RunResult | undefined;
  // True when our cost limit, not the caller, aborted the run.
  overCost: boolean;
}

function isAuthFailure(end: ResultStop, apiError: string | undefined): boolean {
  if (end.stop !== "error") return false;
  if (apiError !== undefined) return apiError === "authentication_failed";
  return AUTH_ERROR_TEXT.test(end.error);
}

function finishRun(end: ResultStop, { started, turns, apiError }: RunProgress): RunResult {
  turns.close();
  const { reports } = turns;
  const tally: RunTally = {
    turns: reports.length,
    usage: reports.reduce((total, turn) => addUsage(total, turn.usage), ZERO_USAGE),
    costMicroUsd: turns.spentMicroUsd(),
    durationMs: Math.round(performance.now() - started),
  };
  if (end.stop === "done") return { ...end, ...tally, ok: true };
  return { ...end, ...tally, ok: false, authFailed: isAuthFailure(end, apiError) };
}

type TextObserver = Pick<RunAgentOptions, "onText" | "log">;

function readTextDelta(delta: Record<string, unknown>, { onText, log }: TextObserver): void {
  if (delta.type !== "text_delta" || typeof delta.text !== "string") return;
  notify("onText", onText, delta.text, log);
}

function readStreamEvent(
  event: Record<string, unknown>,
  turns: TurnTracker,
  observer: TextObserver,
): void {
  switch (event.type) {
    case "content_block_delta":
      return readTextDelta(asRecord(event.delta), observer);
    case "message_start":
      // A message with no blocks sends no assistant message; its delta must not hit the last turn.
      return turns.close();
    case "message_delta":
      return turns.seeOutput(asRecord(event.usage).output_tokens);
  }
}

// Returns how the run ended once the result message arrives, undefined before that.
function readMessage(
  message: Record<string, unknown>,
  progress: RunProgress,
  options: RunAgentOptions,
): ResultStop | undefined {
  // Sub-agent messages are not part of this run's turns or text.
  if (message.parent_tool_use_id != null) return undefined;
  switch (message.type) {
    case "stream_event":
      readStreamEvent(asRecord(message.event), progress.turns, options);
      return undefined;
    case "assistant":
      progress.apiError = typeof message.error === "string" ? message.error : undefined;
      progress.turns.see(asRecord(message.message), options.model);
      return undefined;
    case "result":
      return stopFromResult(message);
    default:
      return undefined;
  }
}

function startToolServer(options: RunAgentOptions, signal: AbortSignal): ToolServer {
  return createToolServer({
    name: TOOL_SERVER_NAME,
    version: VERSION,
    tools: options.tools,
    signal,
    ...(options.onTool ? { onCall: options.onTool } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
}

function startQuery(
  options: RunAgentOptions,
  server: ToolServer,
  controller: AbortController,
): AsyncIterable<unknown> {
  const policy = options.policy ?? createPolicy({ tools: options.tools, roots: [] });
  return options.query({
    prompt: typeof options.prompt === "string" ? options.prompt : userMessage(options.prompt),
    options: buildQueryOptions(options, server, policy, controller),
  });
}

// Reads the stream into `progress`, aborting the run once it passes its cost limit.
async function readMessages(
  messages: AsyncIterable<unknown>,
  progress: RunProgress,
  options: RunAgentOptions,
  controller: AbortController,
): Promise<void> {
  const maxCost = options.maxCostMicroUsd ?? Number.POSITIVE_INFINITY;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    for await (const raw of messages) {
      // Past the cost limit nothing more counts, not even a result already on its way.
      if (progress.result || progress.overCost) continue;
      const end = readMessage(asRecord(raw), progress, options);
      if (end) {
        progress.result = finishRun(end, progress);
        if (!options.session) return;
        // Read on until Claude Code closes, so the saved conversation is complete.
        closeTimer = setTimeout(() => controller.abort(), CLOSE_WAIT_MS);
      } else if (!controller.signal.aborted && progress.turns.spentMicroUsd() >= maxCost) {
        progress.overCost = true;
        controller.abort();
      }
    }
  } finally {
    clearTimeout(closeTimer);
  }
}

// The run's outcome once nothing more will be read; `error` applies only if nothing else ended it.
function settleRun(progress: RunProgress, signal: AbortSignal, error: string): RunResult {
  if (progress.result) return progress.result;
  if (!signal.aborted) return finishRun({ stop: "error", text: "", error }, progress);
  return finishRun(
    progress.overCost
      ? { stop: "max_cost", text: "", error: "The agent reached its cost limit." }
      : { stop: "aborted", text: "", error: "Run cancelled." },
    progress,
  );
}

export async function runAgent(options: RunAgentOptions): Promise<RunResult> {
  const progress: RunProgress = {
    started: performance.now(),
    turns: createTurnTracker(options.onTurn, options.log),
    apiError: undefined,
    result: undefined,
    overCost: false,
  };
  const controller = new AbortController();
  const unlink = linkAbort(options.signal, controller);
  const settle = (error: string) => settleRun(progress, controller.signal, error);

  let server: ToolServer | undefined;
  try {
    if (!controller.signal.aborted) {
      server = startToolServer(options, controller.signal);
      await readMessages(startQuery(options, server, controller), progress, options, controller);
    }
    return settle("Claude Code ended without a result.");
  } catch (error) {
    return settle(errorText(error));
  } finally {
    unlink();
    await server?.close().catch((error: unknown) => {
      (options.log ?? consoleLog)(`agent run: closing tool server failed: ${errorText(error)}`);
    });
  }
}
