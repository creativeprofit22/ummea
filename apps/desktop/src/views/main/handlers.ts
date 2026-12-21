import type { ElectrobunRPCConfig } from "electrobun/rpc";
import type { ClaudeSignInResult, ClaudeStatus, ShellRPC } from "../../shared/rpc-schema";

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function planLabel(status: ClaudeStatus): string {
  const plan = status.subscriptionType;
  if (!plan) return "Claude plan";
  return `Claude ${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan`;
}

export type AccountState =
  | { phase: "checking" }
  | { phase: "check-failed"; error: string }
  | { phase: "signed-out"; error?: string }
  | { phase: "opening" }
  | { phase: "waiting"; url: string; submitting: boolean; error?: string }
  | { phase: "signed-in"; status: ClaudeStatus }
  | { phase: "signing-out"; status: ClaudeStatus }
  | { phase: "sign-out-failed"; status: ClaudeStatus; error: string };

// A finished sign-in only counts while one is shown; a cancel already went back to signed out.
export function afterSignIn(state: AccountState, result: ClaudeSignInResult): AccountState {
  if (state.phase !== "opening" && state.phase !== "waiting") return state;
  if ("error" in result) return { phase: "signed-out", error: result.error };
  return result.loggedIn
    ? { phase: "signed-in", status: result }
    : { phase: "signed-out", error: "Claude Code still reports signed out." };
}

export const statusState = (status: ClaudeStatus): AccountState =>
  status.loggedIn ? { phase: "signed-in", status } : { phase: "signed-out" };

const BUSY_PHASES = new Set<AccountState["phase"]>(["checking", "opening", "signing-out"]);
export const isBusy = (state: AccountState): boolean =>
  BUSY_PHASES.has(state.phase) || (state.phase === "waiting" && state.submitting);

type Update = (current: AccountState) => AccountState;
// Late replies only land while their step is still on screen; a cancel already moved on.
export const signInOpened =
  (url: string): Update =>
  (current) =>
    current.phase === "opening" ? { phase: "waiting", url, submitting: false } : current;
export const signInFailed =
  (error: string): Update =>
  (current) =>
    current.phase === "opening" ? { phase: "signed-out", error } : current;
// A cancel that never reached the main process: its sign-in may still be running.
export const cancelFailed =
  (error: string): Update =>
  (current) =>
    current.phase === "signed-out" ? { phase: "signed-out", error } : current;
export const codeFailed =
  (error: string): Update =>
  (current) =>
    current.phase === "waiting" ? { ...current, submitting: false, error } : current;

export function shellViewRPCConfig(deps: {
  onClaudeSignInDone: (result: ClaudeSignInResult) => void;
}): ElectrobunRPCConfig<ShellRPC, "webview"> {
  return {
    // Electrobun's 1 s default is shorter than claude-code.ts's 30 s limit on each Claude Code step.
    maxRequestTime: 35_000,
    handlers: {
      requests: {},
      messages: {
        claudeSignInDone: (result) => deps.onClaudeSignInDone(result),
      },
    },
  };
}
