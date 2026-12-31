import type { ElectrobunRPCConfig } from "electrobun/rpc";
import { errorText } from "@ummea/agent";
import { z } from "zod";
import type {
  ClaudeSignInResult,
  ClaudeStatus,
  MediaImportEvent,
  SampleVideo,
  ShellRPC,
  ViewReady,
} from "../shared/rpc-schema";
import type { RunManager } from "./agent-runs";
import type { ClaudeCode, ClaudeCodeStatus, SignIn } from "./claude-code";
import type { ProjectStore } from "./projects";
import { KEY_PROVIDERS, type ProviderKeys } from "./secrets";

type ClaudeAccountDeps = {
  // Lazy: the pinned binary is only resolved when the account is first used.
  claude: () => Promise<ClaudeCode>;
  openUrl: (url: string) => boolean;
  signInDone: (result: ClaudeSignInResult) => void;
  // needsSignIn changed because of an agent run.
  statusChanged: (status: ClaudeStatus) => void;
  log: (line: string) => void;
};

export type ClaudeAccount = {
  status(): Promise<ClaudeStatus>;
  signInStart(): Promise<{ url: string }>;
  signInCode(code: string): Promise<void>;
  signInCancel(): void;
  signOut(): Promise<ClaudeStatus>;
  // An agent run showed whether Claude accepts the saved login.
  signInUsed(accepted: boolean): void;
};

// One sign-in at a time; only status fields and claude-code.ts error messages leave here.
export function claudeAccount(deps: ClaudeAccountDeps): ClaudeAccount {
  let starting = false;
  let cancelRequested = false;
  let active: SignIn | null = null;
  // Settles once the last Claude Code login process has exited.
  let settled: Promise<void> = Promise.resolve();
  // `claude auth status` only says a login is saved; only a run shows that Claude rejects it.
  let rejected = false;
  // Bumped on every account change, so a slower status read never reports an older one.
  let changes = 0;
  const setRejected = (next: boolean) => {
    rejected = next;
    changes += 1;
  };
  const pick = (status: ClaudeCodeStatus): ClaudeStatus => ({
    loggedIn: status.loggedIn,
    subscriptionType: status.subscriptionType,
    ...(status.loggedIn && rejected ? { needsSignIn: true } : {}),
  });

  return {
    status: async () => pick(await (await deps.claude()).status()),
    async signInStart() {
      if (starting) throw new Error("A Claude sign-in is already in progress.");
      if (active) {
        // The window lost this sign-in (reload or a dropped cancel); replace it, silently.
        const old = active;
        active = null;
        old.cancel();
        deps.log("claude sign-in replaced");
      }
      starting = true;
      cancelRequested = false;
      const started = performance.now();
      let signIn: SignIn;
      try {
        await settled;
        signIn = (await deps.claude()).signIn();
      } finally {
        starting = false;
      }
      const exited = signIn.done.then(
        () => undefined,
        () => undefined,
      );
      settled = exited;
      if (cancelRequested) {
        signIn.cancel();
        deps.log("claude sign-in cancelled while starting");
        throw new Error("Sign-in cancelled.");
      }
      active = signIn;
      deps.log("claude sign-in started");
      signIn.done.then(
        (status) => {
          const ms = Math.round(performance.now() - started);
          deps.log(`claude sign-in done in ${ms} ms (signed in ${status.loggedIn})`);
          if (status.loggedIn) setRejected(false);
          if (active === signIn) deps.signInDone(pick(status));
        },
        (error: Error) => {
          deps.log(`claude sign-in failed: ${error.message}`);
          if (active === signIn) deps.signInDone({ error: error.message });
        },
      );
      void exited.then(() => {
        if (active === signIn) active = null;
      });
      let url: string;
      try {
        url = await signIn.url;
        if (!url.startsWith("https://")) {
          throw new Error("Claude Code gave a sign-in link that isn't https.");
        }
      } catch (error) {
        // The start request carries the error; no second report through signInDone.
        if (active === signIn) active = null;
        signIn.cancel();
        throw error;
      }
      if (!deps.openUrl(url)) deps.log("claude sign-in: default browser did not open");
      return { url };
    },
    async signInCode(code) {
      if (!active) throw new Error("No Claude sign-in is in progress.");
      await active.submitCode(code);
    },
    signInCancel() {
      if (starting) cancelRequested = true;
      active?.cancel();
    },
    async signOut() {
      if (starting || active) throw new Error("Cancel the Claude sign-in in progress first.");
      // Drops a status read already under way, which would report the login being removed.
      changes += 1;
      const claude = await deps.claude();
      await claude.signOut();
      setRejected(false);
      deps.log("claude signed out");
      // No status read: it could fail or outlast the window's request limit after the login is gone.
      return { loggedIn: false, subscriptionType: null };
    },
    signInUsed(accepted) {
      if (rejected === !accepted) return;
      setRejected(!accepted);
      deps.log(accepted ? "claude sign-in works again" : "claude sign-in rejected by a run");
      const change = changes;
      (async () => {
        const status = await (await deps.claude()).status();
        if (change === changes) deps.statusChanged(pick(status));
      })().catch((error: unknown) => deps.log(`claude status update failed: ${errorText(error)}`));
    },
  };
}

type ShellDeps = {
  sampleVideo: () => SampleVideo;
  onReady: (ready: ViewReady) => void;
  onViewError: (error: string) => void;
  account: ClaudeAccount;
  projects: ProjectStore;
  mediaImported: (event: MediaImportEvent) => void;
  runs: RunManager;
  keys: ProviderKeys;
  log: (line: string) => void;
};

type Requests = ShellRPC["bun"]["requests"];
type Messages = ShellRPC["bun"]["messages"];

const projectId = z.uuid();
const revision = z.int().nonnegative();
const provider = z.enum(KEY_PROVIDERS);
// Whatever arrives is dropped.
const noParams = z.unknown().transform(() => undefined);

// The view is a separate process, so everything it sends is checked here before a handler runs.
// Rules on what a user types (sign-in code, key) belong to the dep, which words them for the user.
const requestParams: { [K in keyof Requests]: z.ZodType<Requests[K]["params"]> } = {
  sampleVideo: noParams,
  claudeStatus: noParams,
  claudeSignInStart: noParams,
  claudeSignInCode: z.object({ code: z.string() }),
  claudeSignInCancel: noParams,
  claudeSignOut: noParams,
  projectCreate: z.object({ name: z.string().max(200).optional() }).optional(),
  projectOpen: z.object({ projectId }),
  projectList: noParams,
  projectRename: z.object({
    projectId,
    name: z.string().trim().min(1).max(200),
    baseRevision: revision,
  }),
  mediaImport: z.object({
    projectId,
    paths: z.array(z.string().min(1)).min(1).max(500),
    baseRevision: revision.optional(),
  }),
  startRun: z.object({ projectId, brief: z.string().trim().min(1).max(20_000) }),
  cancelRun: z.object({ runId: z.uuid() }),
  restoreBeforeRun: z.object({ projectId, runId: z.uuid(), baseRevision: revision }),
  setBudget: z.object({ projectId, limitMicroUsd: z.int().nonnegative() }),
  setKey: z.object({ provider, value: z.string() }),
  checkKey: z.object({ provider }),
  removeKey: z.object({ provider }),
};
const messagePayloads: { [K in keyof Messages]: z.ZodType<Messages[K]> } = {
  viewReady: z.object({ ms: z.number(), videoOk: z.boolean(), error: z.string().optional() }),
  viewError: z.object({ error: z.string() }),
};

type RequestHandlers = {
  [K in keyof Requests]: (
    params: Requests[K]["params"],
  ) => Requests[K]["response"] | Promise<Requests[K]["response"]>;
};
type MessageHandlers = { [K in keyof Messages]: (payload: Messages[K]) => void };

// Their errors could repeat what the user typed: a sign-in code or a key.
const SECRET_REQUESTS = new Set(["claudeSignInCode", "setKey"]);

// Checks params first. The window shows a failed request; this also leaves a trace in the log.
function checkedRequests(handlers: RequestHandlers, log: (line: string) => void): RequestHandlers {
  const wrapped = Object.entries(handlers).map(([name, handle]) => [
    name,
    async (raw: unknown) => {
      try {
        const parsed = requestParams[name as keyof Requests].safeParse(raw);
        if (!parsed.success) throw new Error(`Bad request: ${z.prettifyError(parsed.error)}`);
        return await (handle as (params: unknown) => unknown)(parsed.data);
      } catch (error) {
        log(`request ${name} failed${SECRET_REQUESTS.has(name) ? "" : `: ${errorText(error)}`}`);
        throw error;
      }
    },
  ]);
  return Object.fromEntries(wrapped) as RequestHandlers;
}

// A message has no caller to reject to, so a malformed one is logged and dropped.
function checkedMessages(handlers: MessageHandlers, log: (line: string) => void): MessageHandlers {
  const wrapped = Object.entries(handlers).map(([name, handle]) => [
    name,
    (raw: unknown) => {
      const parsed = messagePayloads[name as keyof Messages].safeParse(raw);
      if (parsed.success) (handle as (payload: unknown) => void)(parsed.data);
      else log(`${name} dropped: malformed message`);
    },
  ]);
  return Object.fromEntries(wrapped) as MessageHandlers;
}

export function shellBunRPCConfig(deps: ShellDeps): ElectrobunRPCConfig<ShellRPC, "bun"> {
  return {
    handlers: {
      requests: checkedRequests(
        {
          sampleVideo: () => deps.sampleVideo(),
          claudeStatus: () => deps.account.status(),
          claudeSignInStart: () => deps.account.signInStart(),
          claudeSignInCode: async ({ code }) => {
            await deps.account.signInCode(code);
            return undefined;
          },
          claudeSignInCancel: () => {
            deps.account.signInCancel();
            return undefined;
          },
          claudeSignOut: () => deps.account.signOut(),
          projectCreate: (p) => deps.projects.create(p?.name),
          projectOpen: (p) => deps.projects.open(p.projectId),
          projectList: () => deps.projects.listRecent(),
          projectRename: ({ projectId, name, baseRevision }) => {
            deps.projects.rename(projectId, name, baseRevision);
            return deps.projects.open(projectId);
          },
          mediaImport: (p) =>
            deps.projects.startImport(p.projectId, p.paths, p.baseRevision, deps.mediaImported),
          startRun: (p) => deps.runs.start(p.projectId, p.brief),
          cancelRun: (p) => {
            deps.runs.cancel(p.runId);
            return undefined;
          },
          restoreBeforeRun: (p) => deps.runs.restoreBeforeRun(p.projectId, p.runId, p.baseRevision),
          setBudget: (p) => deps.runs.setBudget(p.projectId, p.limitMicroUsd),
          setKey: (p) => deps.keys.set(p.provider, p.value),
          checkKey: (p) => deps.keys.check(p.provider),
          removeKey: (p) => deps.keys.remove(p.provider),
        },
        deps.log,
      ),
      messages: checkedMessages(
        {
          viewReady: (ready) => deps.onReady(ready),
          viewError: (failure) => {
            const error = failure.error.slice(0, 500);
            deps.log(`window failed to draw: ${error}`);
            deps.onViewError(error);
          },
        },
        deps.log,
      ),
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
