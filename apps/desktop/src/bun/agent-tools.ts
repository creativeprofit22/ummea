// Agent edit tools that go through the edit journal: they run without asking (tier `auto`),
// because every edit is tagged with the run and can be undone.
import { defineTool, type AgentTool, type ToolReturn } from "@ummea/agent";
import type { Command, Project } from "@ummea/core";
import { z } from "zod";
import { StaleRevisionError, type Journal } from "./journal";

export const failed = (content: string): ToolReturn => ({ content, isError: true });

// Every failure becomes an error result the model sees; the message names the fix.
export async function guarded(work: () => Promise<ToolReturn>): Promise<ToolReturn> {
  try {
    return await work();
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}

interface JournalTarget {
  readonly journal: Journal;
  readonly projectId: string;
  readonly runId: string;
}

interface JournaledToolSpec<P extends z.ZodObject, R> {
  readonly name: string;
  readonly description: string;
  readonly parameters: P;
  /** File paths in the arguments; the policy keeps them inside the allowed folders. */
  readonly paths?: (args: z.output<P>) => readonly string[];
  readonly timeoutMs?: number;
  /** Slow work, done before the project is loaded so edits made meanwhile don't clash with this one. */
  prepare?(args: z.output<P>, signal: AbortSignal): Promise<R>;
  /** `prepared` is what `prepare` gave; undefined without one. */
  toCommands(
    args: z.output<P>,
    project: Project,
    prepared: R | undefined,
  ): Command[] | Promise<Command[]>;
  /** Advice about a saved edit, added to the result; never a reason to refuse it. */
  notes?(args: z.output<P>, before: Project, after: Project): string | undefined;
}

export function journaledTool<P extends z.ZodObject, R = undefined>(
  target: JournalTarget,
  spec: JournaledToolSpec<P, R>,
): AgentTool {
  return defineTool({
    name: spec.name,
    description: spec.description,
    // Plain number keeps the schema small; a non-matching value just fails as stale.
    parameters: spec.parameters.extend({ baseRevision: z.number().optional() }),
    effect: "write",
    tier: "auto",
    journaled: true,
    ...(spec.timeoutMs === undefined ? {} : { timeoutMs: spec.timeoutMs }),
    ...(spec.paths ? { paths: (args) => spec.paths!(args as z.output<P>) } : {}),
    execute: (input, { signal }) =>
      guarded(async () => {
        const { baseRevision, ...args } = input as z.output<P> & { baseRevision?: number };
        const prepared = await spec.prepare?.(args as z.output<P>, signal);
        const base = target.journal.load(target.projectId);
        // Before building, which could fail on the changed project with a less helpful error.
        if (baseRevision !== undefined && baseRevision !== base.revision)
          throw new StaleRevisionError(baseRevision, base.revision);
        const made = spec.toCommands(args as z.output<P>, base.project, prepared);
        // Awaited only when it has to be, so no other edit lands between the load and the apply.
        const commands = made instanceof Promise ? await made : made;
        // A call already reported as stopped or timed out must not edit afterwards.
        signal.throwIfAborted();
        const done = target.journal.apply(target.projectId, {
          // Without baseRevision the edit lands on the latest state (last write wins).
          baseRevision: baseRevision ?? base.revision,
          commands,
          actor: "agent",
          runId: target.runId,
          label: spec.name,
        });
        const notes = spec.notes?.(args as z.output<P>, base.project, done.project);
        return `Done. Revision ${done.revision}.${notes ? `\n${notes}` : ""}`;
      }),
  });
}
