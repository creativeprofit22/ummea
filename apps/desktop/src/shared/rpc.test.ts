import { expect, mock, test } from "bun:test";
import { defineElectrobunRPC, type RPCTransport } from "electrobun/rpc";
import { COMMAND_TIMEOUT_MS } from "../bun/claude-code";
import { claudeAccount, readyMarker, readyTime, shellBunRPCConfig } from "../bun/rpc";
import { afterSignIn, gpuLabel, planLabel, shellViewRPCConfig } from "../views/main/handlers";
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

const current: GpuStatus = { state: "failed", adapter: null, error: "no adapter" };
const video = { path: "C:/app/views/main/sample.mp4", url: "views://main/sample.mp4" };

function setup() {
  const ready = mock((_ready: ViewReady) => {});
  const gpu = mock((_status: GpuStatus) => {});
  const bun = defineElectrobunRPC<ShellRPC, "bun">(
    "bun",
    shellBunRPCConfig({
      sampleVideo: () => video,
      gpuStatus: () => current,
      onReady: ready,
      account: claudeAccount({
        claude: () => Promise.reject(new Error("unused")),
        openUrl: () => true,
        signInDone: () => {},
        log: () => {},
      }),
    }),
  );
  const view = defineElectrobunRPC<ShellRPC, "webview">(
    "webview",
    shellViewRPCConfig({ onGpuStatus: gpu, onClaudeSignInDone: () => {} }),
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
  const status = { state: "ok" as const, adapter: "NVIDIA GeForce GTX 1080", error: null };
  bun.send.gpuStatus(status);
  await Bun.sleep(0);
  expect(gpu).toHaveBeenCalledWith(status);
});

test("startup bench fails loudly when the video failed", () => {
  expect(readyTime(readyMarker({ ms: 1, videoOk: true }, 1234))).toBe(1234);
  const failed = readyMarker(
    { ms: 1, videoOk: false, error: "MEDIA_ERR_SRC_NOT_SUPPORTED (4): x" },
    1234,
  );
  expect(() => readyTime(failed)).toThrow("failed: MEDIA_ERR_SRC_NOT_SUPPORTED (4): x");
});

test("GPU still starting is not shown as a failure", () => {
  expect(gpuLabel({ state: "starting", adapter: null, error: null })).toBe("starting");
  expect(gpuLabel({ state: "failed", adapter: null, error: "no adapter" })).toBe(
    "failed: no adapter",
  );
});

test("window pulls the current GPU status it may have missed before mounting", async () => {
  const { view } = setup();
  expect(await view.request.gpuStatus()).toEqual(current);
});

test("plan label names the Claude plan", () => {
  expect(planLabel({ loggedIn: true, subscriptionType: "max" })).toBe("Claude Max plan");
  expect(planLabel({ loggedIn: true, subscriptionType: null })).toBe("Claude plan");
});

test("a finished sign-in only changes a sign-in still on screen", () => {
  const waiting = { phase: "waiting", url: "https://x", submitting: true } as const;
  expect(afterSignIn(waiting, { loggedIn: true, subscriptionType: "pro" })).toEqual({
    phase: "signed-in",
    status: { loggedIn: true, subscriptionType: "pro" },
  });
  expect(afterSignIn(waiting, { error: "Claude sign-in failed (exit 1): bad" })).toEqual({
    phase: "signed-out",
    error: "Claude sign-in failed (exit 1): bad",
  });
  // Cancelled from the window: the late "Sign-in cancelled." is not shown as an error.
  expect(afterSignIn({ phase: "signed-out" }, { error: "Sign-in cancelled." })).toEqual({
    phase: "signed-out",
  });
});

test("the window waits longer than Claude Code's own command limit", () => {
  const config = shellViewRPCConfig({ onGpuStatus: () => {}, onClaudeSignInDone: () => {} });
  expect(config.maxRequestTime ?? 1000).toBeGreaterThan(COMMAND_TIMEOUT_MS);
});
