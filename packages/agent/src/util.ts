import type { z } from "zod";

export const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// "code" keeps rejected values out of the text; messages can quote them.
export const formatIssues = (
  issues: readonly z.core.$ZodIssue[],
  detail: "message" | "code",
): string[] =>
  issues.map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue[detail]}`);
