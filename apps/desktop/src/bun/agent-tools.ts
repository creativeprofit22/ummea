// Agent edit tools that go through the edit journal: they run without asking (tier `auto`),
// because every edit is tagged with the run and can be undone.
import { defineTool, type AgentTool } from "@ummea/agent";
import type { Command, Project } from "@ummea/core";
import type { z } from "zod";
import type { Journal } from "./journal";

export interface JournalTarget {
  readonly journal: Journal;
  readonly projectId: string;
  readonly runId: string;
}

export interface JournaledToolSpec<P extends z.ZodType> {
  readonly name: string;
  readonly description: string;
  readonly parameters: P;
  toCommands(args: z.output<P>, project: Project): Command[];
}

export function journaledTool<P extends z.ZodType>(
  target: JournalTarget,
  spec: JournaledToolSpec<P>,
): AgentTool {
  return defineTool({
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    effect: "write",
    tier: "auto",
    journaled: true,
    execute: async (args) => {
      try {
        const base = target.journal.load(target.projectId);
        const done = target.journal.apply(target.projectId, {
          baseRevision: base.revision,
          commands: spec.toCommands(args, base.project),
          actor: "agent",
          runId: target.runId,
          label: spec.name,
        });
        return `Done. Revision ${done.revision}.`;
      } catch (error) {
        return { content: error instanceof Error ? error.message : String(error), isError: true };
      }
    },
  });
}
