// Wires the real Agent SDK `query` and ummea's own Claude Code into the agent engine, with plain
// log lines per turn, per tool call and per run.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import {
  errorText,
  formatUsd,
  promptTokens,
  runAgent,
  type AgentTool,
  type Policy,
  type PromptBlock,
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

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DELETE_TRIES = 10;
const DELETE_WAIT_MS = 200;

// Removes one saved conversation from `configDir`. Asks again until the SDK finds nothing, so a
// Windows file lock or a late write by a closing Claude Code is covered.
async function deleteSavedSession(configDir: string, id: string): Promise<void> {
  const sdk = await import("@anthropic-ai/claude-agent-sdk");
  // The SDK reads its folder from this process, and would fall back to the user's own ~/.claude.
  process.env.CLAUDE_CONFIG_DIR = configDir;
  let last: unknown;
  let gone = false;
  for (let tries = 0; !gone && tries < DELETE_TRIES; tries++) {
    if (tries > 0) await Bun.sleep(DELETE_WAIT_MS);
    try {
      await sdk.deleteSession(id);
      last = new Error("it kept being written again");
    } catch (error) {
      last = error;
      gone = /\bnot found\b/.test(errorText(error));
    }
  }
  if (!gone) throw last;
  // The SDK can leave the session's own subfolder behind.
  const projects = join(configDir, "projects");
  if (!existsSync(projects)) return;
  for (const project of readdirSync(projects))
    rmSync(join(projects, project, id), {
      recursive: true,
      force: true,
      maxRetries: DELETE_TRIES,
      retryDelay: DELETE_WAIT_MS,
    });
}

export interface AgentRequest {
  readonly system: string;
  readonly prompt: string | readonly PromptBlock[];
  readonly tools: readonly AgentTool[];
  readonly policy?: Policy;
  readonly signal?: AbortSignal;
  readonly session?: { readonly id: string; readonly resume: boolean };
  readonly maxTurns?: number;
  readonly maxCostMicroUsd?: number;
  readonly onText?: (text: string) => void;
  readonly onTool?: (call: ToolCallEvent) => void;
  readonly onTurn?: (turn: TurnReport) => void;
}

export interface AgentTransportOptions {
  readonly claudeCode: Pick<ClaudeCode, "executable" | "env" | "cwd">;
  readonly log: (line: string) => void;
  readonly query?: QueryFn;
  readonly model?: string;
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
        model: options.model ?? DEFAULT_AGENT_MODEL,
        log,
        ...(request.signal ? { signal: request.signal } : {}),
        ...(request.session ? { session: request.session } : {}),
        ...(request.maxTurns === undefined ? {} : { maxTurns: request.maxTurns }),
        ...(request.maxCostMicroUsd === undefined
          ? {}
          : { maxCostMicroUsd: request.maxCostMicroUsd }),
        ...(request.onText ? { onText: request.onText } : {}),
        onTurn: (turn) => {
          log(
            `agent turn ${turn.turn}: ${promptTokens(turn.usage)} in / ${turn.usage.output} out, ~${formatUsd(turn.costMicroUsd)} USD`,
          );
          request.onTurn?.(turn);
        },
        onTool: (call) => {
          log(
            `agent tool ${call.name}: ${call.ms} ms${call.isError ? ` (error): ${call.summary}` : ""}`,
          );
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
    // Never throws: a conversation left behind must not fail a finished run.
    async deleteSession(id: string): Promise<void> {
      try {
        const configDir = claudeCode.env.CLAUDE_CONFIG_DIR;
        if (!configDir) throw new Error("ummea's Claude folder is unknown");
        if (!UUID.test(id)) throw new Error("the id is not a UUID");
        await deleteSavedSession(configDir, id);
        log(`agent conversation ${id} deleted`);
      } catch (error) {
        log(`agent conversation ${id} could not be deleted: ${errorText(error)}`);
      }
    },
  };
}
