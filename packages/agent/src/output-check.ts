import type { z } from "zod";

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

// What the model sees in place of a tool output that failed its declared schema.
export const WITHHELD_OUTPUT_TEXT = "Tool output failed validation; payload withheld";

export interface OutputCheckFailure {
  // Field paths and codes only; never the rejected values.
  readonly issues: readonly string[];
}

// On failure nothing from the raw value is returned, so it cannot reach the model.
export function checkToolOutput(
  schema: z.ZodType,
  returned: unknown,
): Result<string, OutputCheckFailure> {
  const parsed = schema.safeParse(returned);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        issues: parsed.error.issues.map(
          (issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.code}`,
        ),
      },
    };
  }
  const json = JSON.stringify(parsed.data);
  return { ok: true, value: json === undefined ? "null" : json };
}
