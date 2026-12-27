import type { z } from "zod";

// `read` doesn't change the project or timeline (caches and draft files are fine); `write` does.
const TOOL_EFFECTS = ["read", "write"] as const;
export type ToolEffect = (typeof TOOL_EFFECTS)[number];

// `auto` runs at once (undo replaces approval), `budget` draws from the project budget,
// `ask` needs the user's OK every call.
const TOOL_TIERS = ["auto", "budget", "ask"] as const;
export type ToolTier = (typeof TOOL_TIERS)[number];

export interface ToolContext {
  readonly signal: AbortSignal;
}

export interface ToolImage {
  // Base64, no data: prefix.
  readonly data: string;
  readonly mimeType: "image/jpeg" | "image/png";
}

// Plain text, or text with `isError` for a handled failure the model should see as an error,
// optionally followed by images.
export type ToolReturn =
  | string
  | {
      readonly content: string;
      readonly isError?: boolean;
      readonly images?: readonly ToolImage[];
    };

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.ZodType;
  readonly effect: ToolEffect;
  readonly tier: ToolTier;
  // Set by tools whose writes go through the edit journal, so they can be undone.
  readonly journaled?: true;
  // How long one call may take; the tool server's default when unset.
  readonly timeoutMs?: number;
  // Estimated cost in micro-USD; required for `budget` tools. May probe media, so it may be async.
  readonly costMicroUsd?: (args: unknown) => number | Promise<number>;
  // Every file path the call touches; the policy keeps them inside the allowed folders.
  readonly paths?: (args: unknown) => readonly string[];
  // When set, the return value is parsed with it and sent as JSON; a failing value is withheld.
  readonly outputSchema?: z.ZodType;
  execute(args: unknown, context: ToolContext): Promise<unknown>;
}

interface ToolSpecBase<P extends z.ZodType> {
  readonly name: string;
  readonly description: string;
  readonly parameters: P;
  readonly effect: ToolEffect;
  readonly tier: ToolTier;
  readonly journaled?: true;
  readonly timeoutMs?: number;
  readonly costMicroUsd?: (args: z.output<P>) => number | Promise<number>;
  readonly paths?: (args: z.output<P>) => readonly string[];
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
  const { outputSchema, execute, costMicroUsd, paths, ...rest } = spec;
  return {
    ...rest,
    ...(outputSchema !== undefined ? { outputSchema } : {}),
    // The policy only calls these with the output of `parameters.safeParse`.
    ...(costMicroUsd ? { costMicroUsd: (args: unknown) => costMicroUsd(args as z.output<P>) } : {}),
    ...(paths ? { paths: (args: unknown) => paths(args as z.output<P>) } : {}),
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
    const tier = (tool as { readonly tier?: unknown }).tier;
    if (typeof tier !== "string" || !(TOOL_TIERS as readonly string[]).includes(tier)) {
      throw new Error(`Tool "${tool.name}" must declare tier: auto, budget or ask.`);
    }
    if (tier === "budget" && typeof tool.costMicroUsd !== "function") {
      throw new Error(`Budget tool "${tool.name}" must declare costMicroUsd.`);
    }
    // Every auto edit must be undoable, so auto writes go through the journal.
    if (tier === "auto" && tool.effect === "write" && tool.journaled !== true) {
      throw new Error(`Auto tool "${tool.name}" writes, so it must be journaled.`);
    }
    if (seen.has(tool.name)) throw new Error(`Duplicate tool name "${tool.name}".`);
    seen.add(tool.name);
  }
}
