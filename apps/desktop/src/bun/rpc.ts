import type { ElectrobunRPCConfig } from "electrobun/rpc";
import type { GpuStatus, SampleVideo, ShellRPC, ViewReady } from "../shared/rpc-schema";

export type ShellDeps = {
  sampleVideo: () => SampleVideo;
  gpuStatus: () => GpuStatus;
  onReady: (ready: ViewReady) => void;
};

export function shellBunRPCConfig(deps: ShellDeps): ElectrobunRPCConfig<ShellRPC, "bun"> {
  return {
    handlers: {
      requests: {
        sampleVideo: () => deps.sampleVideo(),
        gpuStatus: () => deps.gpuStatus(),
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

// Startup bench ready file: a timestamp on success, `failed: <error>` when the video failed.
export function readyMarker(ready: ViewReady, now: number): string {
  return ready.videoOk ? String(now) : `failed: ${ready.error ?? "unknown"}`;
}

export function readyTime(marker: string): number {
  const at = Number(marker);
  if (marker.trim() === "" || !Number.isFinite(at)) throw new Error(`app not ready: ${marker}`);
  return at;
}
