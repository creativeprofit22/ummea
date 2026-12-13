import type { AgentTool } from "./tool";

// Decides every tool call by the tool's declared tier. Pure: storage and the user prompt are
// injected, so the agent package stays free of app code.

export type PermissionDecision =
  | { readonly behavior: "allow"; readonly updatedInput: Record<string, unknown> }
  | { readonly behavior: "deny"; readonly message: string };

export interface BudgetState {
  readonly limitMicroUsd: number;
  readonly spentMicroUsd: number;
}

// Set once per project, never per run.
export interface BudgetStore {
  get(projectId: string): BudgetState | null;
  charge(projectId: string, microUsd: number): void;
}

export interface AskRequest {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  readonly reason: string;
}

// Called per call; a yes covers only this exact input, once.
export type AskFn = (request: AskRequest, signal: AbortSignal) => Promise<boolean>;

export interface PolicyOptions {
  readonly tools: readonly AgentTool[];
  readonly projectId?: string;
  // Absolute folders tool paths must stay inside: the project folder and the app data folder.
  readonly roots: readonly string[];
  readonly budget?: BudgetStore;
  readonly ask?: AskFn;
}

export interface Policy {
  decide(
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<PermissionDecision>;
}

const deny = (message: string): PermissionDecision => ({ behavior: "deny", message });
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// String check only (no symlink resolution); fine while tools take paths the app built.
export function normalisePath(path: string): string | null {
  if (path.includes("\0")) return null;
  const slashed = path.replaceAll("\\", "/");
  // UNC shares and `\\?\` device paths.
  if (slashed.startsWith("//")) return null;
  const drive = /^[a-zA-Z]:\//.test(slashed);
  if (!drive && !slashed.startsWith("/")) return null;
  const segments = slashed.split("/").filter((segment) => segment !== "");
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  if (drive) segments[0] = segments[0]!.toLowerCase();
  return drive ? segments.join("/") : `/${segments.join("/")}`;
}

export function isInside(path: string, roots: readonly string[]): boolean {
  const target = normalisePath(path);
  if (target === null) return false;
  return roots.some((root) => {
    const base = normalisePath(root);
    if (base === null) return false;
    return target === base || target.startsWith(base.endsWith("/") ? base : `${base}/`);
  });
}

export function createPolicy(options: PolicyOptions): Policy {
  const tools = new Map(options.tools.map((tool) => [tool.name, tool]));
  for (const root of options.roots) {
    if (normalisePath(root) === null) throw new Error(`Policy root "${root}" is not absolute.`);
  }
  const { budget, projectId } = options;
  if (budget && projectId === undefined) throw new Error("Policy budget needs a projectId.");
  const account = budget && projectId !== undefined ? { budget, projectId } : undefined;

  const askUser = async (
    request: AskRequest,
    signal: AbortSignal,
  ): Promise<PermissionDecision | true> => {
    if (!options.ask)
      return deny(
        `${request.tool} needs the user's OK, which can't be given here. Skip it and tell the user.`,
      );
    let approved: boolean;
    try {
      approved = await options.ask(request, signal);
    } catch (error) {
      return deny(
        `Couldn't ask the user about ${request.tool}: ${errorMessage(error)}. Tell the user.`,
      );
    }
    return approved ? true : deny(`The user said no to ${request.tool}. Don't retry it as is.`);
  };

  return {
    async decide(toolName, input, signal) {
      const tool = tools.get(toolName);
      if (!tool)
        return deny(`Tool "${toolName}" is not available here. Use one of your listed tools.`);

      const parsed = tool.parameters.safeParse(input);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
          .join("; ");
        return deny(`Bad arguments for ${tool.name}: ${issues}. Fix them and retry.`);
      }
      const args = parsed.data as Record<string, unknown>;

      for (const path of tool.paths?.(args) ?? []) {
        if (!isInside(path, options.roots)) {
          return deny(
            `Path not allowed: ${path}. Use a path inside the project or app data folder.`,
          );
        }
      }

      const allow: PermissionDecision = { behavior: "allow", updatedInput: args };
      if (tool.tier === "auto") return allow;

      if (tool.tier === "ask") {
        const answer = await askUser(
          { tool: tool.name, input: args, reason: `${tool.name} needs your OK.` },
          signal,
        );
        return answer === true ? allow : answer;
      }

      let cost: number;
      try {
        cost = (await tool.costMicroUsd?.(args)) ?? Number.NaN;
      } catch (error) {
        return deny(
          `${tool.name} has no valid cost estimate (${errorMessage(error)}), so it can't run. Tell the user.`,
        );
      }
      if (!Number.isFinite(cost) || cost < 0)
        return deny(`${tool.name} has no valid cost estimate, so it can't run. Tell the user.`);
      const state = account?.budget.get(account.projectId);
      const limit = state?.limitMicroUsd ?? 0;
      const spent = state?.spentMicroUsd ?? 0;
      if (spent + cost > limit) {
        const answer = await askUser(
          { tool: tool.name, input: args, reason: `${tool.name} goes over the project budget.` },
          signal,
        );
        if (answer !== true) return answer;
      }
      if (account && cost > 0) account.budget.charge(account.projectId, cost);
      return allow;
    },
  };
}
