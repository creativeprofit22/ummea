import { expect, mock, test } from "bun:test";
import { defineElectrobunRPC, type RPCTransport } from "electrobun/rpc";
import { shellBunRPCConfig } from "../bun/rpc";
import { shellViewRPCConfig } from "../views/main/handlers";
import type { GpuStatus, ShellRPC, ViewReady } from "./rpc-schema";

type Handler = (message: unknown) => void;

// In-memory stand-in for the socket Electrobun uses between the two sides.
function linkedTransports(): [RPCTransport, RPCTransport] {
  const handlers: [Handler | undefined, Handler | undefined] = [undefined, undefined];
  const side = (self: 0 | 1): RPCTransport => ({
    send: (data) => queueMicrotask(() => handlers[self === 0 ? 1 : 0]?.(structuredClone(data))),
    registerHandler: (handler) => {
      handlers[self] = handler;
    },
  });
  return [side(0), side(1)];
}

const video = { path: "C:/app/views/main/sample.mp4", url: "views://main/sample.mp4" };

function setup() {
  const ready = mock((_ready: ViewReady) => {});
  const gpu = mock((_status: GpuStatus) => {});
  const bun = defineElectrobunRPC<ShellRPC, "bun">(
    "bun",
    shellBunRPCConfig({ sampleVideo: () => video, onReady: ready }),
  );
  const view = defineElectrobunRPC<ShellRPC, "webview">(
    "webview",
    shellViewRPCConfig({ onGpuStatus: gpu }),
  );
  const [a, b] = linkedTransports();
  bun.setTransport(a);
  view.setTransport(b);
  return { bun, view, ready, gpu };
}

test("window asks the main process for the sample video", async () => {
  const { view } = setup();
  expect(await view.request.sampleVideo()).toEqual(video);
});

test("viewReady reaches the main process; malformed ones are dropped", async () => {
  const { view, ready } = setup();
  view.send.viewReady({ ms: 120, videoOk: false, error: "MEDIA_ERR_SRC_NOT_SUPPORTED (4): x" });
  view.send.viewReady({ ms: "soon", videoOk: true } as unknown as ViewReady);
  await Bun.sleep(0);
  expect(ready).toHaveBeenCalledTimes(1);
  expect(ready).toHaveBeenCalledWith({
    ms: 120,
    videoOk: false,
    error: "MEDIA_ERR_SRC_NOT_SUPPORTED (4): x",
  });
});

test("main process sends GPU status to the window", async () => {
  const { bun, gpu } = setup();
  const status = { ok: true, adapter: "NVIDIA GeForce GTX 1080", error: null };
  bun.send.gpuStatus(status);
  await Bun.sleep(0);
  expect(gpu).toHaveBeenCalledWith(status);
});
