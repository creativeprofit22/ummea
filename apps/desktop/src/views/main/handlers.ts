import type { ElectrobunRPCConfig } from "electrobun/rpc";
import type { GpuStatus, ShellRPC } from "../../shared/rpc-schema";

export function gpuLabel(gpu: GpuStatus | null): string {
  if (gpu === null || gpu.state === "starting") return "starting";
  if (gpu.state === "ok") return `ok, adapter ${gpu.adapter}`;
  return `failed: ${gpu.error ?? "unknown"}`;
}

export function shellViewRPCConfig(deps: {
  onGpuStatus: (status: GpuStatus) => void;
}): ElectrobunRPCConfig<ShellRPC, "webview"> {
  return {
    handlers: {
      requests: {},
      messages: {
        gpuStatus: (status) => deps.onGpuStatus(status),
      },
    },
  };
}
