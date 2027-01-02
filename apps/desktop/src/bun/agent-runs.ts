// Agent runs on a project, started from the window: one live run per project, events streamed
// back through `send`, one self-check after a build that changed the timeline, and
// restore-to-before-run through the journal.
import { createPolicy, errorText, VIDEO_AGENT_PROMPT, type RunResult } from "@ummea/agent";
import { sequenceEndFrame, type Project } from "@ummea/core";
import type { ProjectBudget, RunEvent, RunTotals } from "../shared/rpc-schema";
import type { AgentRequest } from "./agent-transport";
import type { Log } from "./ffmpeg";
import { exportFrame } from "./frame-tools";
import type { Journal, Snapshot } from "./journal";
import type { ProjectStore } from "./projects";
import { runSelfCheck } from "./self-check";
import type { VideoToolsContext } from "./video-shared";
import { createVideoTools } from "./video-tools";

export interface RunTransport {
  run(request: AgentRequest): Promise<RunResult>;
  // Removes a run's saved conversation; logs a failure instead of throwing.
  deleteSession(id: string): Promise<void>;
}

export interface RunManagerOptions {
  readonly journal: Journal;
  readonly projects: Pick<ProjectStore, "open">;
  // Lazy: Claude Code is only resolved when the first run starts.
  readonly transport: () => Promise<RunTransport>;
  readonly toolsContext: Pick<
    VideoToolsContext,
    | "appDataDir"
    | "toolsDir"
    | "cacheDir"
    | "getKey"
    | "fetch"
    | "run"
    | "stock"
    | "kie"
    | "library"
    | "sounds"
    | "paid"
  >;
  readonly send: (event: RunEvent) => void;
  // Whether Claude accepted the sign-in; not called when a run ends without showing it.
  readonly signInUsed: (accepted: boolean) => void;
  readonly log: Log;
  // Test seam: replaces the check after a build.
  readonly selfCheck?: typeof runSelfCheck;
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
  readonly fullSizeFrames?: boolean;
}

// The tools and policy a run gets; scripts/agent-bench.ts loads this so it runs what the app runs.
export function buildRunSetup(options: RunSetupOptions) {
  const { toolsContext: ctx, journal, projectId, runId, folder, log } = options;
  const tools = createVideoTools({
    ...ctx,
    journal,
    projectId,
    runId,
    log,
    projectFolder: folder,
    fullSizeFrames: options.fullSizeFrames ?? false,
  });
  // No `ask`: ask-tier tools are denied with the policy's own text until the app can ask.
  const policy = createPolicy({
    tools,
    projectId,
    roots: folder ? [folder, ctx.appDataDir] : [ctx.appDataDir],
    budget: { get: (ctx.paid ?? journal).budget, charge: journal.charge },
  });
  return { tools, policy };
}

type LiveRun = {
  readonly projectId: string;
  readonly runId: string;
  readonly folder: string | null;
  // What a viewer could see change, as it was before the run.
  readonly before: string;
  readonly controller: AbortController;
  checkRunId?: string;
};

// A sequence's plan shows nowhere in the picture or sound.
const visible = ({ sequences, look, style }: Project) =>
  JSON.stringify([sequences.map(({ plan: _plan, ...shown }) => shown), look, style]);

const totals = ({ turns, costMicroUsd, durationMs }: RunTotals): RunTotals => ({
  turns,
  costMicroUsd,
  durationMs,
});

const NO_TOTALS: RunTotals = { turns: 0, costMicroUsd: 0, durationMs: 0 };

const runEnd = (build: RunTotals, check: RunTotals | null) => ({
  turns: build.turns + (check?.turns ?? 0),
  costMicroUsd: build.costMicroUsd + (check?.costMicroUsd ?? 0),
  durationMs: build.durationMs + (check?.durationMs ?? 0),
  build,
  check,
});

export function createRunManager(options: RunManagerOptions): RunManager {
  const { journal, log, send } = options;
  const live = new Map<string, LiveRun>();

  // A finished build that left something new to look at gets one check.
  function needsCheck(run: LiveRun, stop: RunResult["stop"]): boolean {
    if ((stop !== "done" && stop !== "max_turns") || run.controller.signal.aborted) return false;
    const edited = journal.history(run.projectId).some((e) => e.runId === run.runId && !e.undone);
    if (!edited) return false;
    const { project } = journal.load(run.projectId);
    const shown = project.sequences.find((s) => s.id === project.activeSequenceId);
    return shown !== undefined && sequenceEndFrame(shown) > 0 && visible(project) !== run.before;
  }

  // The build is already done, so a view that can't be told must not fail the run.
  function tell(event: RunEvent) {
    try {
      send(event);
    } catch (error) {
      log(`agent run ${event.runId} event ${event.type} failed: ${errorText(error)}`);
    }
  }

  async function check(
    run: LiveRun,
    build: AgentRequest,
    ask: RunTransport["run"],
  ): Promise<RunTotals | null> {
    const { projectId, runId, folder } = run;
    const ids = { runId, projectId };
    const { toolsContext } = options;
    const checkRunId = crypto.randomUUID();
    try {
      const { tools, policy } = buildRunSetup({
        toolsContext,
        journal,
        projectId,
        runId: checkRunId,
        folder,
        log,
        fullSizeFrames: true,
      });
      run.checkRunId = checkRunId;
      log(`agent run ${runId} starts its check ${checkRunId}`);
      tell({ ...ids, type: "check_started", checkRunId });
      const { onText, onTool, onTurn } = build;
      const result = await (options.selfCheck ?? runSelfCheck)({
        journal,
        projectId,
        sessionId: runId,
        checkRunId,
        tools,
        policy,
        run: ask,
        picture: (project, frame, signal) =>
          exportFrame({ ...toolsContext, log }, project, frame, { signal }),
        signal: run.controller.signal,
        log,
        watch: {
          ...(onText ? { onText } : {}),
          ...(onTool ? { onTool } : {}),
          ...(onTurn ? { onTurn } : {}),
        },
      });
      const { stop, text, error, edits } = result;
      const spent = totals(result);
      tell({ ...ids, type: "check_done", checkRunId, stop, text, error, edits, ...spent });
      return spent;
    } catch (error) {
      log(`agent run ${runId} check failed: ${errorText(error)}`);
      return null;
    }
  }

  async function play(run: LiveRun, request: AgentRequest) {
    const { projectId, runId } = run;
    const ids = { runId, projectId };
    let transport: RunTransport | undefined;
    let final: RunEvent;
    try {
      const claude = await options.transport();
      transport = claude;
      const ask = async (asked: AgentRequest) => {
        const result = await claude.run(asked);
        if (result.ok) options.signInUsed(true);
        else if (result.authFailed) options.signInUsed(false);
        return result;
      };
      // Saved so the check can carry on the same conversation; deleted below.
      const result = await ask({ ...request, session: { id: runId, resume: false } });
      const checked = needsCheck(run, result.stop) ? await check(run, request, ask) : null;
      const end = runEnd(totals(result), checked);
      final = result.ok
        ? { ...ids, type: "done", text: result.text, ...end }
        : { ...ids, type: "failed", stop: result.stop, error: result.error, ...end };
    } catch (error) {
      // Usually a missing Claude Code binary or sign-in; claude-code.ts's message names the fix.
      const message = errorText(error);
      log(`agent run ${runId} could not start: ${message}`);
      final = { ...ids, type: "failed", stop: "error", error: message, ...runEnd(NO_TOTALS, null) };
    } finally {
      await transport?.deleteSession(runId);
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
      const { folder, project } = options.projects.open(projectId);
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
      const run: LiveRun = { projectId, runId, folder, before: visible(project), controller };
      live.set(runId, run);
      log(`agent run ${runId} started on project ${projectId}`);
      play(run, {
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
        const message = errorText(error);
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
      if (live.has(runId) || [...live.values()].some((run) => run.checkRunId === runId))
        throw new Error(`Run ${runId} is still going. Cancel the run first.`);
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
