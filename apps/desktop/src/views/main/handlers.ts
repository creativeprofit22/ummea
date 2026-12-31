import type { ElectrobunRPCConfig } from "electrobun/rpc";
import type {
  ClaudeSignInResult,
  ClaudeStatus,
  MediaImportEvent,
  ShellRPC,
} from "../../shared/rpc-schema";

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function planLabel(status: ClaudeStatus): string {
  const plan = status.subscriptionType;
  if (!plan) return "Claude plan";
  return `Claude ${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan`;
}

export type AccountState =
  | { phase: "checking" }
  | { phase: "check-failed"; error: string }
  // expired: a login is still saved but Claude rejects it; kept while signing in again.
  | { phase: "signed-out"; expired?: boolean; error?: string }
  | { phase: "opening"; expired?: boolean }
  | { phase: "waiting"; expired?: boolean; url: string; submitting: boolean; error?: string }
  | { phase: "signed-in"; status: ClaudeStatus }
  | { phase: "signing-out"; status: ClaudeStatus }
  | { phase: "sign-out-failed"; status: ClaudeStatus; error: string };

// A success also counts while signed out or checking: a reload loses the waiting step, not the
// sign-in. Late errors there stay hidden. A sign-in's link always arrives before its result, so a
// result that lands while "opening" belongs to an earlier, cancelled attempt.
export function afterSignIn(state: AccountState, result: ClaudeSignInResult): AccountState {
  if (
    state.phase === "signed-out" ||
    state.phase === "checking" ||
    state.phase === "check-failed"
  ) {
    return "loggedIn" in result && result.loggedIn ? statusState(result) : state;
  }
  if (state.phase !== "waiting") return state;
  if ("error" in result) {
    return { phase: "signed-out", expired: state.expired, error: result.error };
  }
  return result.loggedIn
    ? { phase: "signed-in", status: result }
    : { phase: "signed-out", error: "Claude Code still reports signed out." };
}

export function statusState(status: ClaudeStatus): AccountState {
  if (status.needsSignIn) return { phase: "signed-out", expired: true };
  return status.loggedIn ? { phase: "signed-in", status } : { phase: "signed-out" };
}

const BUSY_PHASES = new Set<AccountState["phase"]>(["checking", "opening", "signing-out"]);
export const isBusy = (state: AccountState): boolean =>
  BUSY_PHASES.has(state.phase) || (state.phase === "waiting" && state.submitting);

type Update = (current: AccountState) => AccountState;
// A pushed result or status is newer than a check still under way, so it wins.
export const checkDone =
  (next: AccountState): Update =>
  (current) =>
    current.phase === "checking" ? next : current;
// Never interrupts a sign-in or sign-out on screen; those end with their own fresh status.
export const statusChanged =
  (status: ClaudeStatus): Update =>
  (current) =>
    current.phase === "opening" || current.phase === "waiting" || current.phase === "signing-out"
      ? current
      : statusState(status);
export const signInStarted: Update = (current) => ({
  phase: "opening",
  expired: current.phase === "signed-out" && current.expired,
});
export const signInCancelled: Update = (current) => ({
  phase: "signed-out",
  expired: (current.phase === "opening" || current.phase === "waiting") && current.expired,
});
// Late replies only land while their step is still on screen; a cancel already moved on.
export const signInOpened =
  (url: string): Update =>
  (current) =>
    current.phase === "opening"
      ? { phase: "waiting", expired: current.expired, url, submitting: false }
      : current;
export const signInFailed =
  (error: string): Update =>
  (current) =>
    current.phase === "opening"
      ? { phase: "signed-out", expired: current.expired, error }
      : current;
// A cancel that never reached the main process: its sign-in may still be running.
export const cancelFailed =
  (error: string): Update =>
  (current) =>
    current.phase === "signed-out" ? { ...current, error } : current;
export const codeFailed =
  (error: string): Update =>
  (current) =>
    current.phase === "waiting" ? { ...current, submitting: false, error } : current;

export function shellViewRPCConfig(deps: {
  onClaudeSignInDone: (result: ClaudeSignInResult) => void;
  onClaudeStatusChanged: (status: ClaudeStatus) => void;
  onMediaImported: (event: MediaImportEvent) => void;
}): ElectrobunRPCConfig<ShellRPC, "webview"> {
  return {
    // Electrobun's 1 s default is shorter than claude-code.ts's 30 s limit on each Claude Code step.
    maxRequestTime: 35_000,
    handlers: {
      requests: {},
      messages: {
        claudeSignInDone: (result) => deps.onClaudeSignInDone(result),
        claudeStatusChanged: (status) => deps.onClaudeStatusChanged(status),
        mediaImported: (event) => deps.onMediaImported(event),
      },
    },
  };
}
