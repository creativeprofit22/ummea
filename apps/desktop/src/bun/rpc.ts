import type { ElectrobunRPCConfig } from "electrobun/rpc";
import type { SampleVideo, ShellRPC, ViewReady } from "../shared/rpc-schema";

export type ShellDeps = {
  sampleVideo: () => SampleVideo;
  onReady: (ready: ViewReady) => void;
};

export function shellBunRPCConfig(deps: ShellDeps): ElectrobunRPCConfig<ShellRPC, "bun"> {
  return {
    handlers: {
      requests: {
        sampleVideo: () => deps.sampleVideo(),
      },
      messages: {
        viewReady: (ready) => {
          if (typeof ready?.ms !== "number" || typeof ready.videoOk !== "boolean") return;
          deps.onReady(ready);
        },
      },
    },
  };
}
