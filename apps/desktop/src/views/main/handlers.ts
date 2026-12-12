import type { ElectrobunRPCConfig } from "electrobun/rpc";
import type { GpuStatus, ShellRPC } from "../../shared/rpc-schema";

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
