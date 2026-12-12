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

export type ShellRPC = {
  bun: RPCSchema<{
    requests: {
      sampleVideo: { params: undefined; response: SampleVideo };
      gpuStatus: { params: undefined; response: GpuStatus };
    };
    messages: {
      viewReady: ViewReady;
    };
  }>;
  webview: RPCSchema<{
    requests: Record<never, never>;
    messages: {
      gpuStatus: GpuStatus;
    };
  }>;
};
