import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineElectrobunRPC, type RPCTransport } from "electrobun/rpc";
import type {
  ClaudeSignInResult,
  ClaudeStatus,
  MediaImportEvent,
  ShellRPC,
} from "../shared/rpc-schema";
import { type ClaudeCode, createClaudeCode, MAX_CODE_LENGTH } from "./claude-code";
import { openJournal } from "./journal";
import { createProjectStore, type Probe } from "./projects";
import { claudeAccount, shellBunRPCConfig } from "./rpc";

type Handler = (message: unknown) => void;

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

const roots: string[] = [];
const journal = openJournal(":memory:");
const projectsDir = mkdtempSync(join(tmpdir(), "ummea-rpc-projects-"));
roots.push(projectsDir);
// A fake probe keeps this test off FFmpeg; projects.test.ts probes real files.
const fakeProbe: Probe = async () => ({
  durationUs: 2_000_000,
  video: { width: 640, height: 360, rate: { numerator: 30, denominator: 1 } },
  audio: [{ index: 0 }],
});
afterAll(() => {
  journal.close();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Runs and keys have their own suite (agent-runs.test.ts).
const unused = () => {
  throw new Error("not used in this test");
};

const fakeCli = [process.execPath, join(import.meta.dir, "fake-claude-cli.ts")];

// `expect(p).rejects` stalls on a promise that already has a catch handler.
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: Error) => error.message,
  );

function setup(
  claude = () => {
    const userDataDir = mkdtempSync(join(tmpdir(), "ummea-rpc-"));
    roots.push(userDataDir);
    return createClaudeCode({ userDataDir, command: fakeCli });
  },
  probe = fakeProbe,
) {
  const opened: string[] = [];
  const logs: string[] = [];
  const results: ClaudeSignInResult[] = [];
  const pushed: ClaudeStatus[] = [];
  const pushWaiters: (() => void)[] = [];
  const imports: MediaImportEvent[] = [];
  let resolveImport: (event: MediaImportEvent) => void = () => {};
  const nextImport = () =>
    new Promise<MediaImportEvent>((resolve) => {
      resolveImport = resolve;
    });
  const nextPush = () => new Promise<void>((resolve) => pushWaiters.push(resolve));
  let resolveDone: (result: ClaudeSignInResult) => void = () => {};
  const nextDone = () =>
    new Promise<ClaudeSignInResult>((resolve) => {
      resolveDone = resolve;
    });
  const once = claude();
  const account = claudeAccount({
    claude: () => once,
    openUrl: (url) => {
      opened.push(url);
      return true;
    },
    signInDone: (result) => {
      results.push(result);
      resolveDone(result);
    },
    statusChanged: (status) => bun.send.claudeStatusChanged(status),
    log: (line) => logs.push(line),
  });
  const bun = defineElectrobunRPC<ShellRPC, "bun">(
    "bun",
    shellBunRPCConfig({
      sampleVideo: () => ({ url: "" }),
      onReady: () => {},
      onViewError: () => {},
      account,
      projects: createProjectStore({
        journal,
        projectsDir,
        measureSound: async () => null,
        probe,
        log: (line) => logs.push(line),
      }),
      mediaImported: (event) => bun.send.mediaImported(event),
      runs: { start: unused, cancel: unused, restoreBeforeRun: unused, setBudget: unused },
      keys: { set: unused, check: unused, remove: unused },
      log: (line) => logs.push(line),
    }),
  );
  const view = defineElectrobunRPC<ShellRPC, "webview">("webview", {
    handlers: {
      requests: {},
      messages: {
        claudeStatusChanged: (status) => {
          pushed.push(status);
          for (const wake of pushWaiters.splice(0)) wake();
        },
        mediaImported: (event) => {
          imports.push(event);
          resolveImport(event);
        },
      },
    },
  });
  const [a, b] = linkedTransports();
  bun.setTransport(a);
  view.setTransport(b);
  return {
    view,
    account,
    opened,
    logs,
    results,
    nextDone,
    pushed,
    nextPush,
    imports,
    nextImport,
  };
}

test("status starts signed out", async () => {
  const { view } = setup();
  expect(await view.request.claudeStatus()).toEqual({ loggedIn: false, subscriptionType: null });
});

test("sign in opens the page, takes the pasted code and reports the plan", async () => {
  const { view, opened, logs, nextDone } = setup();
  const done = nextDone();
  const { url } = await view.request.claudeSignInStart();
  expect(url).toStartWith("https://claude.com/cai/oauth/authorize");
  expect(opened).toEqual([url]);
  await view.request.claudeSignInCode({ code: "good-code" });
  expect(await done).toEqual({ loggedIn: true, subscriptionType: "max" });
  expect(await view.request.claudeStatus()).toEqual({ loggedIn: true, subscriptionType: "max" });
  expect(logs.join("\n")).not.toContain("fake-token");

  const signedOut = { loggedIn: false, subscriptionType: null };
  expect(await view.request.claudeSignOut()).toEqual(signedOut);
  expect(await view.request.claudeStatus()).toEqual(signedOut);
});

function brokenCli(broken: Partial<ClaudeCode>) {
  return async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), "ummea-rpc-"));
    roots.push(userDataDir);
    return { ...(await createClaudeCode({ userDataDir, command: fakeCli })), ...broken };
  };
}

test("a sign-out that worked is reported even when the status can't be read", async () => {
  const { view } = setup(
    brokenCli({
      signOut: async () => {},
      status: () => Promise.reject(new Error("status timed out")),
    }),
  );
  expect(await view.request.claudeSignOut()).toEqual({ loggedIn: false, subscriptionType: null });
});

test("a failed sign-out reaches the window", async () => {
  const { view, logs } = setup(
    brokenCli({ signOut: () => Promise.reject(new Error("Claude sign-out failed (exit 1).")) }),
  );
  expect(await failure(view.request.claudeSignOut())).toBe("Claude sign-out failed (exit 1).");
  expect(logs).not.toContain("claude signed out");
});

test("a rejected login needs a sign-in until one succeeds, a run works or the user signs out", async () => {
  const { view, account, nextDone, pushed, nextPush } = setup();
  const signIn = async () => {
    const done = nextDone();
    await view.request.claudeSignInStart();
    await view.request.claudeSignInCode({ code: "good-code" });
    return done;
  };
  const working = { loggedIn: true, subscriptionType: "max" };
  const rejected = { ...working, needsSignIn: true };
  await signIn();
  account.signInUsed(true);

  let push = nextPush();
  account.signInUsed(false);
  account.signInUsed(false);
  await push;
  expect(pushed).toEqual([rejected]);
  expect(await view.request.claudeStatus()).toEqual(rejected);

  // Signing in again works without signing out first.
  expect(await signIn()).toEqual(working);
  expect(await view.request.claudeStatus()).toEqual(working);

  push = nextPush();
  account.signInUsed(false);
  await push;
  push = nextPush();
  account.signInUsed(true);
  await push;
  expect(pushed).toEqual([rejected, rejected, working]);

  // Signing out while the push is still reading the status: the stale push is dropped.
  account.signInUsed(false);
  await view.request.claudeSignOut();
  await signIn();
  expect(await view.request.claudeStatus()).toEqual(working);
  expect(pushed).toHaveLength(3);
});

test("a new sign-in replaces one the window lost; cancel frees the slot", async () => {
  const { view, opened, results, nextDone } = setup();
  await view.request.claudeSignInStart();
  // The window reloaded or its cancel was lost: starting again replaces the stuck sign-in.
  const done = nextDone();
  await view.request.claudeSignInStart();
  expect(opened).toHaveLength(2);
  expect(results).toEqual([]);
  expect(await failure(view.request.claudeSignOut())).toBe(
    "Cancel the Claude sign-in in progress first.",
  );
  await view.request.claudeSignInCancel();
  expect(await done).toEqual({ error: "Sign-in cancelled." });
  expect(results).toHaveLength(1);
  const again = nextDone();
  await view.request.claudeSignInStart();
  await view.request.claudeSignInCancel();
  await again;
});

test("a cancel while Claude Code is still loading stops the sign-in", async () => {
  const { view, opened, results, nextDone } = setup(() => {
    const userDataDir = mkdtempSync(join(tmpdir(), "ummea-rpc-"));
    roots.push(userDataDir);
    return Bun.sleep(50).then(() => createClaudeCode({ userDataDir, command: fakeCli }));
  });
  const start = failure(view.request.claudeSignInStart());
  await view.request.claudeSignInCancel();
  expect(await start).toBe("Sign-in cancelled.");
  expect(opened).toEqual([]);
  expect(results).toEqual([]);
  const done = nextDone();
  const { url } = await view.request.claudeSignInStart();
  expect(opened).toEqual([url]);
  await view.request.claudeSignInCancel();
  expect(await done).toEqual({ error: "Sign-in cancelled." });
});

test("a wrong code ends the sign-in with Claude Code's error", async () => {
  const { view, nextDone } = setup();
  const done = nextDone();
  await view.request.claudeSignInStart();
  expect(await failure(view.request.claudeSignInCode({ code: "two words" }))).toBe(
    "That sign-in code doesn't look right. Copy the whole code from the page.",
  );
  // Claude Code asks again instead of quitting; the reply reaches the window.
  expect(await failure(view.request.claudeSignInCode({ code: "half-code" }))).toBe(
    "That doesn't look like the full code. Copy all of it, including the # in the middle.",
  );
  expect(await failure(view.request.claudeSignInCode({ code: "bad#code" }))).toBe(
    "OAuth error: Invalid code",
  );
  expect(await done).toEqual({
    error: "Claude sign-in failed (exit 1): OAuth error: Invalid code",
  });
});

test("an empty or over-long code gets the friendly message; one at the limit reaches Claude Code", async () => {
  const { view, logs, nextDone } = setup();
  const friendly = "That sign-in code doesn't look right. Copy the whole code from the page.";
  const done = nextDone();
  await view.request.claudeSignInStart();
  for (const length of [0, MAX_CODE_LENGTH + 1, 100_000]) {
    const code = "x".repeat(length);
    expect(await failure(view.request.claudeSignInCode({ code }))).toBe(friendly);
  }
  const longest = "x".repeat(MAX_CODE_LENGTH);
  expect(await failure(view.request.claudeSignInCode({ code: longest }))).toBe(
    "That doesn't look like the full code. Copy all of it, including the # in the middle.",
  );
  expect(logs.join("\n")).not.toContain("xxxx");
  await view.request.claudeSignInCancel();
  await done;
});

test("code without a sign-in, and a missing binary, fail loudly", async () => {
  const { view } = setup(() => Promise.reject(new Error("Claude Code binary is missing: x")));
  expect(await failure(view.request.claudeSignInCode({ code: "good-code" }))).toBe(
    "No Claude sign-in is in progress.",
  );
  expect(
    await failure(view.request.claudeSignInCode({} as unknown as { code: string })),
  ).toStartWith("Bad request");
  expect(await failure(view.request.claudeStatus())).toBe("Claude Code binary is missing: x");
  expect(await failure(view.request.claudeSignInStart())).toBe("Claude Code binary is missing: x");
});

function stalling(mode: string) {
  return () => {
    const userDataDir = mkdtempSync(join(tmpdir(), "ummea-rpc-"));
    roots.push(userDataDir);
    return createClaudeCode({
      userDataDir,
      command: fakeCli,
      baseEnv: { ...process.env, FAKE_LOGIN: mode },
      waitMs: 300,
    });
  };
}

test("a code Claude Code never answers times out and frees the next submit", async () => {
  const { view, nextDone } = setup(stalling("hang"));
  const done = nextDone();
  await view.request.claudeSignInStart();
  const started = performance.now();
  expect(await failure(view.request.claudeSignInCode({ code: "good-code" }))).toBe(
    "Claude Code didn't answer within 0.3 s.",
  );
  expect(performance.now() - started).toBeLessThan(2000);
  expect(await failure(view.request.claudeSignInCode({ code: "good-code" }))).toBe(
    "Claude Code didn't answer within 0.3 s.",
  );
  await view.request.claudeSignInCancel();
  expect(await done).toEqual({ error: "Sign-in cancelled." });
});

test("a sign-in link that never comes times out and stops the sign-in", async () => {
  const { view, results } = setup(stalling("no-link"));
  expect(await failure(view.request.claudeSignInStart())).toBe(
    "Claude Code didn't answer within 0.3 s.",
  );
  expect(await failure(view.request.claudeSignInCode({ code: "good-code" }))).toBe(
    "No Claude sign-in is in progress.",
  );
  await Bun.sleep(100);
  expect(results).toEqual([]);
});

test("create, import, list and open a project over RPC; bad params are refused", async () => {
  const { view, imports, nextImport } = setup();
  const made = await view.request.projectCreate({ name: "Over RPC" });
  const { id } = made.project;
  const clip = join(projectsDir, "clip.mp4");
  writeFileSync(clip, "");
  const pushed = nextImport();
  const { importId } = await view.request.mediaImport({ projectId: id, paths: [clip] });
  expect(await pushed).toMatchObject({
    importId,
    projectId: id,
    revision: 1,
    added: [{ name: "clip.mp4", media: "video", durationUs: 2_000_000 }],
    failed: [],
  });
  expect((await view.request.projectList())[0]).toMatchObject({ id, name: "Over RPC" });
  const opened = await view.request.projectOpen({ projectId: id });
  expect(opened).toMatchObject({ revision: 1, folder: made.folder });
  expect(opened.project.assets).toHaveLength(1);
  const renamed = await view.request.projectRename({ projectId: id, name: "New", baseRevision: 1 });
  expect(renamed).toMatchObject({ revision: 2, project: { name: "New" } });
  expect(await failure(view.request.projectOpen({ projectId: "nope" }))).toStartWith("Bad request");
  expect(await failure(view.request.mediaImport({ projectId: id, paths: [] }))).toStartWith(
    "Bad request",
  );
  expect(
    await failure(view.request.projectRename({ projectId: id, name: "  ", baseRevision: 2 })),
  ).toStartWith("Bad request");
  await Bun.sleep(5);
  expect(imports).toHaveLength(1);
});

test("an import answers while files are still being read, then pushes added, failed and notes", async () => {
  const gate = Promise.withResolvers<void>();
  const { view, imports, nextImport } = setup(undefined, async (path) => {
    await gate.promise;
    return fakeProbe(path);
  });
  const { project } = await view.request.projectCreate({ name: "Slow import" });
  const clip = join(projectsDir, "slow.mp4");
  const logo = join(projectsDir, "logo.svg");
  const missing = join(projectsDir, "missing.mp4");
  writeFileSync(clip, "");
  writeFileSync(
    logo,
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="red"/></svg>',
  );
  const pushed = nextImport();
  const { importId } = await view.request.mediaImport({
    projectId: project.id,
    paths: [clip, logo, missing],
  });
  await Bun.sleep(20);
  expect(imports).toEqual([]);
  gate.resolve();
  const event = await pushed;
  if ("error" in event) throw new Error(event.error);
  expect(event).toMatchObject({ importId, projectId: project.id, revision: 1 });
  expect(event.added.map((a) => a.media).sort()).toEqual(["image", "video"]);
  expect(event.failed).toEqual([{ path: missing, reason: "file not found" }]);
  expect(event.notes).toHaveLength(1);
});

test("an import's result never arrives before its importId", async () => {
  const { view, imports, nextImport } = setup();
  const { project } = await view.request.projectCreate();
  const pushed = nextImport();
  const { importId } = await view.request.mediaImport({
    projectId: project.id,
    paths: [join(projectsDir, "missing.mp4")],
  });
  expect(imports).toEqual([]);
  expect(await pushed).toMatchObject({ importId, added: [], failed: [{}] });
});

test("a failing import pushes and logs its error; an unknown project is refused at once", async () => {
  const { view, logs, imports, nextImport } = setup();
  const { project } = await view.request.projectCreate();
  const clip = join(projectsDir, "stale.mp4");
  writeFileSync(clip, "");
  const pushed = nextImport();
  const { importId } = await view.request.mediaImport({
    projectId: project.id,
    paths: [clip],
    baseRevision: 7,
  });
  const error = "Project changed: expected revision 7, found 0. Reload and retry.";
  expect(await pushed).toEqual({ importId, projectId: project.id, error });
  expect(logs).toContain(`import ${importId} failed: ${error}`);

  const unknown = "00000000-0000-4000-8000-000000000001";
  const reason = `Project ${unknown} does not exist`;
  expect(await failure(view.request.mediaImport({ projectId: unknown, paths: [clip] }))).toBe(
    reason,
  );
  expect(logs).toContain(`request mediaImport failed: ${reason}`);
  await Bun.sleep(5);
  expect(imports).toHaveLength(1);
});

test("a failed request is logged by name, without what was typed into a key or code box", async () => {
  const { view, logs } = setup();
  const projectId = "00000000-0000-4000-8000-000000000001";
  const reason = await failure(view.request.projectOpen({ projectId }));
  expect(reason).not.toBe("resolved");
  expect(logs).toContain(`request projectOpen failed: ${reason}`);

  await failure(view.request.setKey({ provider: "kie", value: "typed-key" }));
  await failure(view.request.claudeSignInCode({ code: "typed-code" }));
  expect(logs).toContain("request setKey failed");
  expect(logs).toContain("request claudeSignInCode failed");
});
