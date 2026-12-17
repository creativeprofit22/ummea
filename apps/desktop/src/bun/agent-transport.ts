// Wires the real Agent SDK `query` and ummea's own Claude Code into the agent engine, with plain
// log lines per turn, per tool call and per run.
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import {
  formatUsd,
  promptTokens,
  runAgent,
  type AgentTool,
  type Policy,
  type QueryFn,
  type QueryParams,
  type RunResult,
  type ToolCallEvent,
  type TurnReport,
} from "@ummea/agent";
import type { ClaudeCode } from "./claude-code";

export const DEFAULT_AGENT_MODEL = "claude-sonnet-5-5";

// Loaded on the first run, so app start and tests skip its ~150 ms import.
async function* sdkQuery(params: QueryParams): AsyncGenerator<unknown, void> {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const { mcpServers, ...rest } = params.options;
  const options: Options = {
    ...rest,
    // Our tool server is the part of the MCP SDK's McpServer the Agent SDK calls (`connect`).
    mcpServers: mcpServers as unknown as Options["mcpServers"],
  };
  yield* query({ prompt: params.prompt, options });
}

export interface AgentRequest {
  readonly system: string;
  readonly prompt: string;
  readonly tools: readonly AgentTool[];
  readonly policy?: Policy;
  readonly model?: string;
  readonly maxTurns?: number;
  readonly signal?: AbortSignal;
  readonly onText?: (text: string) => void;
  readonly onTool?: (call: ToolCallEvent) => void;
  readonly onTurn?: (turn: TurnReport) => void;
}

export interface AgentTransportOptions {
  readonly claudeCode: Pick<ClaudeCode, "executable" | "env" | "cwd">;
  readonly log: (line: string) => void;
  readonly query?: QueryFn;
}

export function createAgentTransport(options: AgentTransportOptions) {
  const { claudeCode, log } = options;
  return {
    async run(request: AgentRequest): Promise<RunResult> {
      const result = await runAgent({
        query: options.query ?? sdkQuery,
        executable: claudeCode.executable,
        env: claudeCode.env,
        cwd: claudeCode.cwd,
        system: request.system,
        prompt: request.prompt,
        tools: request.tools,
        ...(request.policy ? { policy: request.policy } : {}),
        model: request.model ?? DEFAULT_AGENT_MODEL,
        ...(request.maxTurns !== undefined ? { maxTurns: request.maxTurns } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(request.onText ? { onText: request.onText } : {}),
        onTurn: (turn) => {
          log(
            `agent turn ${turn.turn}: ${promptTokens(turn.usage)} in / ${turn.usage.output} out, ~${formatUsd(turn.costMicroUsd)} USD`,
          );
          request.onTurn?.(turn);
        },
        onTool: (call) => {
          log(`agent tool ${call.name}: ${call.ms} ms${call.isError ? " (error)" : ""}`);
          request.onTool?.(call);
        },
      });
      const cost = `~${formatUsd(result.costMicroUsd)} USD`;
      log(
        result.ok
          ? `agent run done in ${result.durationMs} ms, ${cost}`
          : `agent run ${result.stop} in ${result.durationMs} ms, ${cost}: ${result.error ?? ""}`,
      );
      return result;
    },
  };
}
