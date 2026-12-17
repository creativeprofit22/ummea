// Agent runs on a project, started from the window: one live run per project, events streamed
// back through `send`, and restore-to-before-run through the journal.
import { createPolicy, VIDEO_AGENT_PROMPT, type RunResult } from "@ummea/agent";
import type { ProjectBudget, RunEvent } from "../shared/rpc-schema";
import type { AgentRequest } from "./agent-transport";
import type { Log } from "./ffmpeg";
import type { Journal, Snapshot } from "./journal";
import type { ProjectStore } from "./projects";
import type { VideoToolsContext } from "./video-shared";
import { createVideoTools } from "./video-tools";

export interface RunTransport {
  run(request: AgentRequest): Promise<RunResult>;
}

export interface RunManagerOptions {
  readonly journal: Journal;
  readonly projects: Pick<ProjectStore, "open">;
  // Lazy: Claude Code is only resolved when the first run starts.
  readonly transport: () => Promise<RunTransport>;
  readonly toolsContext: Pick<
    VideoToolsContext,
    "appDataDir" | "toolsDir" | "cacheDir" | "getKey" | "fetch" | "run"
  >;
  readonly send: (event: RunEvent) => void;
  readonly log: Log;
}

export interface RunManager {
  start(projectId: string, brief: string): { runId: string };
  cancel(runId: string): void;
  restoreBeforeRun(projectId: string, runId: string, baseRevision: number): Snapshot;
  setBudget(projectId: string, limitMicroUsd: number): ProjectBudget;
}

// Paid jobs run inside this until the user sets their own: $5, about 21 hours of transcripts.
export const DEFAULT_BUDGET_MICRO_USD = 5_000_000;

export interface RunSetupOptions {
  readonly toolsContext: RunManagerOptions["toolsContext"];
  readonly journal: Journal;
  readonly projectId: string;
  readonly runId: string;
  readonly folder: string | null;
  readonly log: Log;
}

// The tools and policy a run gets; scripts/agent-bench.ts loads this so it runs what the app runs.
export function buildRunSetup(options: RunSetupOptions) {
  const { toolsContext: ctx, journal, projectId, runId, folder, log } = options;
  const tools = createVideoTools({ ...ctx, journal, projectId, runId, log, projectFolder: folder });
  // No `ask`: ask-tier tools are denied with the policy's own text until the app can ask.
  const policy = createPolicy({
    tools,
    projectId,
    roots: folder ? [folder, ctx.appDataDir] : [ctx.appDataDir],
    budget: { get: journal.budget, charge: journal.charge },
  });
  return { tools, policy };
}

type LiveRun = { projectId: string; controller: AbortController };

export function createRunManager(options: RunManagerOptions): RunManager {
  const { journal, log, send } = options;
  const live = new Map<string, LiveRun>();

  async function play(projectId: string, runId: string, request: AgentRequest) {
    const ids = { runId, projectId };
    let final: RunEvent;
    try {
      const result = await (await options.transport()).run(request);
      final = result.ok
        ? {
            ...ids,
            type: "done",
            text: result.text,
            turns: result.turns,
            costMicroUsd: result.costMicroUsd,
            durationMs: result.durationMs,
          }
        : {
            ...ids,
            type: "failed",
            stop: result.stop === "done" ? "error" : result.stop,
            error:
              result.stop === "max_turns"
                ? "The agent ran out of turns. Start a new run to carry on."
                : (result.error ?? "The run failed without a reason."),
            costMicroUsd: result.costMicroUsd,
          };
    } catch (error) {
      // Usually a missing Claude Code binary or sign-in; claude-code.ts's message names the fix.
      const message = error instanceof Error ? error.message : String(error);
      log(`agent run ${runId} could not start: ${message}`);
      final = { ...ids, type: "failed", stop: "error", error: message, costMicroUsd: 0 };
    } finally {
      live.delete(runId);
    }
    send(final);
  }

  return {
    start(projectId, brief) {
      for (const run of live.values()) {
        if (run.projectId === projectId) {
          throw new Error(
            "A run is already going on this project. Cancel it or wait for it to finish.",
          );
        }
      }
      const { folder } = options.projects.open(projectId);
      if (!journal.budget(projectId)) journal.setBudget(projectId, DEFAULT_BUDGET_MICRO_USD);
      const runId = crypto.randomUUID();
      const controller = new AbortController();
      const { tools, policy } = buildRunSetup({
        toolsContext: options.toolsContext,
        journal,
        projectId,
        runId,
        folder,
        log,
      });
      const ids = { runId, projectId };
      live.set(runId, { projectId, controller });
      log(`agent run ${runId} started on project ${projectId}`);
      play(projectId, runId, {
        system: VIDEO_AGENT_PROMPT,
        prompt: brief,
        tools,
        policy,
        signal: controller.signal,
        onText: (delta) => send({ ...ids, type: "text", delta }),
        onTool: (call) =>
          send({
            ...ids,
            type: "tool",
            name: call.name,
            ms: call.ms,
            isError: call.isError,
            summary: call.summary,
          }),
        onTurn: (turn) =>
          send({ ...ids, type: "turn", turn: turn.turn, costMicroUsd: turn.costMicroUsd }),
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        log(`agent run ${runId} final event failed: ${message}`);
      });
      return { runId };
    },
    cancel(runId) {
      const run = live.get(runId);
      if (!run) throw new Error(`Run ${runId} isn't going; it may have finished already.`);
      run.controller.abort();
      log(`agent run ${runId} cancel requested`);
    },
    restoreBeforeRun(projectId, runId, baseRevision) {
      if (live.has(runId)) throw new Error(`Run ${runId} is still going. Cancel the run first.`);
      const { project, revision } = journal.restoreBeforeRun(projectId, runId, baseRevision);
      log(`project ${projectId} restored to before run ${runId} (revision ${revision})`);
      return { project, revision };
    },
    setBudget(projectId, limitMicroUsd) {
      const set = journal.setBudget(projectId, limitMicroUsd);
      log(`project ${projectId} budget set to ${set.limitMicroUsd} micro-USD`);
      return set;
    },
  };
}
