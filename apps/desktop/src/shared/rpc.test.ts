import { expect, mock, test } from "bun:test";
import { defineElectrobunRPC, type RPCTransport } from "electrobun/rpc";
import type { RunManager } from "../bun/agent-runs";
import { COMMAND_TIMEOUT_MS } from "../bun/claude-code";
import type { ProjectStore } from "../bun/projects";
import type { ProviderKeys } from "../bun/secrets";
import { claudeAccount, readyMarker, readyTime, shellBunRPCConfig } from "../bun/rpc";
import {
  afterSignIn,
  cancelFailed,
  codeFailed,
  isBusy,
  planLabel,
  shellViewRPCConfig,
  signInFailed,
  signInOpened,
  statusState,
  type AccountState,
} from "../views/main/handlers";
import type { MediaImportEvent, ShellRPC, ViewReady } from "./rpc-schema";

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

const video = { url: "views://main/sample.mp4" };

function setup() {
  const ready = mock((_ready: ViewReady) => {});
  const viewError = mock((_error: string) => {});
  const imported = mock((_event: MediaImportEvent) => {});
  const logs: string[] = [];
  const bun = defineElectrobunRPC<ShellRPC, "bun">(
    "bun",
    shellBunRPCConfig({
      sampleVideo: () => video,
      onReady: ready,
      onViewError: viewError,
      account: claudeAccount({
        claude: () => Promise.reject(new Error("unused")),
        openUrl: () => true,
        signInDone: () => {},
        statusChanged: () => {},
        log: () => {},
      }),
      projects: {} as ProjectStore,
      mediaImported: () => {},
      runs: {} as RunManager,
      keys: {} as ProviderKeys,
      log: (line) => logs.push(line),
    }),
  );
  const view = defineElectrobunRPC<ShellRPC, "webview">(
    "webview",
    shellViewRPCConfig({
      onClaudeSignInDone: () => {},
      onClaudeStatusChanged: () => {},
      onMediaImported: imported,
    }),
  );
  const [a, b] = linkedTransports();
  bun.setTransport(a);
  view.setTransport(b);
  return { bun, view, ready, viewError, imported, logs };
}

test("window asks the main process for the sample video", async () => {
  const { view } = setup();
  expect(await view.request.sampleVideo()).toEqual(video);
});

test("viewReady reaches the main process; malformed ones are dropped with a log line", async () => {
  const { view, ready, logs } = setup();
  view.send.viewReady({ ms: 120, videoOk: false, error: "MEDIA_ERR_SRC_NOT_SUPPORTED (4): x" });
  view.send.viewReady({ ms: "soon", videoOk: true } as unknown as ViewReady);
  view.send.viewReady({ ms: 1, videoOk: false, error: { code: 4 } } as unknown as ViewReady);
  await Bun.sleep(0);
  expect(ready).toHaveBeenCalledTimes(1);
  const dropped = "viewReady dropped: malformed message";
  expect(logs).toEqual([dropped, dropped]);
  expect(ready).toHaveBeenCalledWith({
    ms: 120,
    videoOk: false,
    error: "MEDIA_ERR_SRC_NOT_SUPPORTED (4): x",
  });
});

test("a pushed import result reaches the window", async () => {
  const { bun, imported } = setup();
  const event = { importId: "i", projectId: "p", error: "Project changed" };
  bun.send.mediaImported(event);
  await Bun.sleep(0);
  expect(imported.mock.calls).toEqual([[event]]);
});

test("startup bench fails loudly when the video failed", () => {
  expect(readyTime(readyMarker({ ms: 1, videoOk: true }, 1234))).toBe(1234);
  const failed = readyMarker(
    { ms: 1, videoOk: false, error: "MEDIA_ERR_SRC_NOT_SUPPORTED (4): x" },
    1234,
  );
  expect(() => readyTime(failed)).toThrow("failed: MEDIA_ERR_SRC_NOT_SUPPORTED (4): x");
});

test("plan label names the Claude plan", () => {
  expect(planLabel({ loggedIn: true, subscriptionType: "max" })).toBe("Claude Max plan");
  expect(planLabel({ loggedIn: true, subscriptionType: null })).toBe("Claude plan");
});

test("a finished sign-in lands while waiting, and a success also after a reload", () => {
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

  const success = { loggedIn: true, subscriptionType: "pro" };
  const failure = { error: "Sign-in cancelled." };
  const reloaded: AccountState[] = [
    { phase: "signed-out" },
    { phase: "checking" },
    { phase: "check-failed", error: "offline" },
  ];
  for (const state of reloaded) {
    expect(afterSignIn(state, success)).toEqual({ phase: "signed-in", status: success });
    expect(afterSignIn(state, failure)).toBe(state);
    expect(afterSignIn(state, { loggedIn: false, subscriptionType: null })).toBe(state);
  }
  const unaffected: AccountState[] = [
    { phase: "opening" },
    { phase: "signed-in", status: success },
    { phase: "signing-out", status: success },
    { phase: "sign-out-failed", status: success, error: "busy" },
  ];
  for (const state of unaffected) {
    expect(afterSignIn(state, success)).toBe(state);
    expect(afterSignIn(state, failure)).toBe(state);
  }
});

test("the window waits longer than Claude Code's own command limit", () => {
  const config = shellViewRPCConfig({
    onClaudeSignInDone: () => {},
    onClaudeStatusChanged: () => {},
    onMediaImported: () => {},
  });
  expect(config.maxRequestTime ?? 1000).toBeGreaterThan(COMMAND_TIMEOUT_MS);
});

test("account helpers: status, busy and late replies", () => {
  const status = { loggedIn: true, subscriptionType: "pro" };
  expect(statusState(status)).toEqual({ phase: "signed-in", status });
  expect(statusState({ loggedIn: false, subscriptionType: null })).toEqual({ phase: "signed-out" });

  const waiting: AccountState = { phase: "waiting", url: "u", submitting: false };
  expect(isBusy({ phase: "checking" })).toBe(true);
  expect(isBusy({ phase: "opening" })).toBe(true);
  expect(isBusy({ phase: "signing-out", status })).toBe(true);
  expect(isBusy({ ...waiting, submitting: true })).toBe(true);
  expect(isBusy(waiting)).toBe(false);
  expect(isBusy({ phase: "signed-out" })).toBe(false);

  const opening: AccountState = { phase: "opening" };
  const signedOut: AccountState = { phase: "signed-out" };
  expect(signInOpened("u")(opening)).toEqual(waiting);
  expect(signInOpened("u")(signedOut)).toBe(signedOut);
  expect(signInFailed("x")(opening)).toEqual({ phase: "signed-out", error: "x" });
  expect(signInFailed("x")(signedOut)).toBe(signedOut);
  expect(codeFailed("bad")({ ...waiting, submitting: true })).toEqual({ ...waiting, error: "bad" });
  expect(codeFailed("bad")(signedOut)).toBe(signedOut);
  expect(cancelFailed("timeout")(signedOut)).toEqual({ phase: "signed-out", error: "timeout" });
  expect(cancelFailed("timeout")(opening)).toBe(opening);
});

test("a drawing error in the window reaches the log; malformed ones are dropped", async () => {
  const { view, viewError, logs } = setup();
  view.send.viewError({ error: "rows is undefined" });
  view.send.viewError({} as { error: string });
  await Bun.sleep(0);
  expect(logs).toEqual([
    "window failed to draw: rows is undefined",
    "viewError dropped: malformed message",
  ]);
  expect(viewError).toHaveBeenCalledTimes(1);
  expect(viewError).toHaveBeenCalledWith("rows is undefined");
});
