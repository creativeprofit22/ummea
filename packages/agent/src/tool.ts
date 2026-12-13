import type { z } from "zod";

// `read` looks at project or media state and changes nothing; `write` changes something the
// user can undo. AGENT-2 maps these onto the permission tiers.
export const TOOL_EFFECTS = ["read", "write"] as const;
export type ToolEffect = (typeof TOOL_EFFECTS)[number];

export interface ToolContext {
  readonly signal: AbortSignal;
  readonly toolCallId: string;
}

// Plain text, or text with `isError` for a handled failure the model should see as an error.
export type ToolReturn = string | { readonly content: string; readonly isError?: boolean };

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.ZodType;
  readonly effect: ToolEffect;
  // When set, the return value is parsed with it and sent as JSON; a failing value is withheld.
  readonly outputSchema?: z.ZodType;
  execute(args: unknown, context: ToolContext): Promise<unknown>;
}

interface ToolSpecBase<P extends z.ZodType> {
  readonly name: string;
  readonly description: string;
  readonly parameters: P;
  readonly effect: ToolEffect;
}

export interface PlainToolSpec<P extends z.ZodType> extends ToolSpecBase<P> {
  readonly outputSchema?: undefined;
  execute(args: z.output<P>, context: ToolContext): Promise<ToolReturn>;
}

export interface TypedToolSpec<P extends z.ZodType, O extends z.ZodType> extends ToolSpecBase<P> {
  readonly outputSchema: O;
  execute(args: z.output<P>, context: ToolContext): Promise<z.input<O>>;
}

export function defineTool<P extends z.ZodType, O extends z.ZodType>(
  spec: TypedToolSpec<P, O>,
): AgentTool;
export function defineTool<P extends z.ZodType>(spec: PlainToolSpec<P>): AgentTool;
export function defineTool<P extends z.ZodType, O extends z.ZodType>(
  spec: PlainToolSpec<P> | TypedToolSpec<P, O>,
): AgentTool {
  const { outputSchema, execute, ...rest } = spec;
  return {
    ...rest,
    ...(outputSchema !== undefined ? { outputSchema } : {}),
    // The tool server only calls `execute` with the output of `parameters.safeParse`.
    execute: (args, context) => execute(args as z.output<P>, context),
  };
}

// Claude Code's MCP client accepts tool names of this shape.
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

function isToolEffect(value: unknown): value is ToolEffect {
  return typeof value === "string" && (TOOL_EFFECTS as readonly string[]).includes(value);
}

// A failure here is a programming error, so it throws.
export function assertValidTools(tools: readonly AgentTool[]): void {
  const seen = new Set<string>();
  for (const tool of tools) {
    if (!TOOL_NAME.test(tool.name)) throw new Error(`Tool name "${tool.name}" is not valid.`);
    if (!isToolEffect((tool as { readonly effect?: unknown }).effect)) {
      throw new Error(`Tool "${tool.name}" must declare effect: read or write.`);
    }
    if (seen.has(tool.name)) throw new Error(`Duplicate tool name "${tool.name}".`);
    seen.add(tool.name);
  }
}
