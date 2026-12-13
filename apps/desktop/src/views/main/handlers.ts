import type { ElectrobunRPCConfig } from "electrobun/rpc";
import type {
  ClaudeSignInResult,
  ClaudeStatus,
  GpuStatus,
  ShellRPC,
} from "../../shared/rpc-schema";

export function gpuLabel(gpu: GpuStatus | null): string {
  if (gpu === null || gpu.state === "starting") return "starting";
  if (gpu.state === "ok") return `ok, adapter ${gpu.adapter}`;
  return `failed: ${gpu.error ?? "unknown"}`;
}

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

export function shellViewRPCConfig(deps: {
  onGpuStatus: (status: GpuStatus) => void;
  onClaudeSignInDone: (result: ClaudeSignInResult) => void;
}): ElectrobunRPCConfig<ShellRPC, "webview"> {
  return {
    // Electrobun's 1 s default is shorter than Claude Code's own 30 s command limit.
    maxRequestTime: 35_000,
    handlers: {
      requests: {},
      messages: {
        gpuStatus: (status) => deps.onGpuStatus(status),
        claudeSignInDone: (result) => deps.onClaudeSignInDone(result),
      },
    },
  };
}
