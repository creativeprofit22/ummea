import type { RPCSchema } from "electrobun/rpc";

export type SampleVideo = { path: string; url: string };

/** error: the exact MediaError code and message when the video failed. */
export type ViewReady = { ms: number; videoOk: boolean; error?: string };

/** error: the exact WebGPU failure when state is "failed", else null. */
export type GpuStatus = {
  state: "starting" | "ok" | "failed";
  adapter: string | null;
  error: string | null;
};

/** ummea's own Claude Code sign-in; never carries the token. */
export type ClaudeStatus = { loggedIn: boolean; subscriptionType: string | null };

/** error: the message claude-code.ts built when sign-in failed or was cancelled. */
export type ClaudeSignInResult = ClaudeStatus | { error: string };

export type ShellRPC = {
  bun: RPCSchema<{
    requests: {
      sampleVideo: { params: undefined; response: SampleVideo };
      gpuStatus: { params: undefined; response: GpuStatus };
      claudeStatus: { params: undefined; response: ClaudeStatus };
      claudeSignInStart: { params: undefined; response: { url: string } };
      claudeSignInCode: { params: { code: string }; response: undefined };
      claudeSignInCancel: { params: undefined; response: undefined };
      claudeSignOut: { params: undefined; response: ClaudeStatus };
    };
    messages: {
      viewReady: ViewReady;
    };
  }>;
  webview: RPCSchema<{
    requests: Record<never, never>;
    messages: {
      gpuStatus: GpuStatus;
      claudeSignInDone: ClaudeSignInResult;
    };
  }>;
};
