import type { z } from "zod";

export const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

// Aborts the child when the parent aborts, including a parent that already did; returns the unlink.
export function linkAbort(
  parent: AbortSignal | undefined,
  controller: AbortController,
): () => void {
  const stop = () => controller.abort();
  parent?.addEventListener("abort", stop, { once: true });
  if (parent?.aborted) controller.abort();
  return () => parent?.removeEventListener("abort", stop);
}

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export type Log = (line: string) => void;
// Used when the caller passes no log of its own.
export const consoleLog: Log = (line) => console.error(line);

// Observers only watch: one that throws is logged, never turned into a failed call or run.
export function notify<T>(
  name: string,
  observer: ((value: T) => void) | undefined,
  value: T,
  log: Log = consoleLog,
) {
  try {
    observer?.(value);
  } catch (error) {
    log(`agent run: ${name} callback failed: ${errorText(error)}`);
  }
}

// "code" keeps rejected values out of the text; messages can quote them.
export const formatIssues = (
  issues: readonly z.core.$ZodIssue[],
  detail: "message" | "code",
): string[] =>
  issues.map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue[detail]}`);
