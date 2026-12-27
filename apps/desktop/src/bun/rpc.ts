import type { ElectrobunRPCConfig } from "electrobun/rpc";
import { errorText } from "@ummea/agent";
import { z } from "zod";
import type {
  ClaudeSignInResult,
  ClaudeStatus,
  SampleVideo,
  ShellRPC,
  ViewReady,
} from "../shared/rpc-schema";
import type { RunManager } from "./agent-runs";
import {
  BAD_CODE_MESSAGE,
  type ClaudeCode,
  type ClaudeCodeStatus,
  MAX_CODE_LENGTH,
  type SignIn,
} from "./claude-code";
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
      if (typeof code !== "string") throw new Error(BAD_CODE_MESSAGE);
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
  runs: RunManager;
  keys: ProviderKeys;
  log: (line: string) => void;
};

// The view is a separate process; its params are checked before they reach the journal.
const projectId = z.uuid();
const revision = z.int().nonnegative();
const provider = z.enum(KEY_PROVIDERS);
const projectName = z.string().trim().min(1).max(200);
const params = {
  create: z.object({ name: z.string().max(200).optional() }).optional(),
  open: z.object({ projectId }),
  signInCode: z.object({ code: z.string().trim().min(1) }),
  rename: z.object({ projectId, name: projectName, baseRevision: revision }),
  import: z.object({
    projectId,
    paths: z.array(z.string().min(1)).min(1).max(500),
    baseRevision: revision.optional(),
  }),
  startRun: z.object({ projectId, brief: z.string().trim().min(1).max(20_000) }),
  cancelRun: z.object({ runId: z.uuid() }),
  restoreBeforeRun: z.object({ projectId, runId: z.uuid(), baseRevision: revision }),
  setBudget: z.object({ projectId, limitMicroUsd: z.int().nonnegative() }),
  setKey: z.object({ provider, value: z.string().max(200) }),
  key: z.object({ provider }),
};

function checked<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`Bad request: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

type RequestHandlers = Exclude<
  NonNullable<ElectrobunRPCConfig<ShellRPC, "bun">["handlers"]["requests"]>,
  (...args: never[]) => unknown
>;

// Their errors could repeat what the user typed: a sign-in code or a key.
const SECRET_REQUESTS = new Set(["claudeSignInCode", "setKey"]);

// The window shows a failed request; this leaves a trace of it in the log too.
function logFailures(handlers: RequestHandlers, log: (line: string) => void): RequestHandlers {
  const logged = Object.entries(handlers).map(([name, handle]) => [
    name,
    async (params: never) => {
      try {
        return await (handle as (params: never) => unknown)(params);
      } catch (error) {
        log(`request ${name} failed${SECRET_REQUESTS.has(name) ? "" : `: ${errorText(error)}`}`);
        throw error;
      }
    },
  ]);
  return Object.fromEntries(logged) as RequestHandlers;
}

export function shellBunRPCConfig(deps: ShellDeps): ElectrobunRPCConfig<ShellRPC, "bun"> {
  return {
    handlers: {
      requests: logFailures(
        {
          sampleVideo: () => deps.sampleVideo(),
          claudeStatus: () => deps.account.status(),
          claudeSignInStart: () => deps.account.signInStart(),
          claudeSignInCode: async (p) => {
            const { code } = checked(params.signInCode, p);
            // Not in the schema: its "Bad request" text would reach the user.
            if (code.length > MAX_CODE_LENGTH) throw new Error(BAD_CODE_MESSAGE);
            await deps.account.signInCode(code);
            return undefined;
          },
          claudeSignInCancel: () => {
            deps.account.signInCancel();
            return undefined;
          },
          claudeSignOut: () => deps.account.signOut(),
          projectCreate: (p) => deps.projects.create(checked(params.create, p)?.name),
          projectOpen: (p) => deps.projects.open(checked(params.open, p).projectId),
          projectList: () => deps.projects.listRecent(),
          projectRename: (p) => {
            const { projectId, name, baseRevision } = checked(params.rename, p);
            deps.projects.rename(projectId, name, baseRevision);
            return deps.projects.open(projectId);
          },
          mediaImport: (p) => {
            const { projectId, paths, baseRevision } = checked(params.import, p);
            return deps.projects.import(projectId, paths, baseRevision);
          },
          startRun: (p) => {
            const { projectId, brief } = checked(params.startRun, p);
            return deps.runs.start(projectId, brief);
          },
          cancelRun: (p) => {
            deps.runs.cancel(checked(params.cancelRun, p).runId);
            return undefined;
          },
          restoreBeforeRun: (p) => {
            const { projectId, runId, baseRevision } = checked(params.restoreBeforeRun, p);
            return deps.runs.restoreBeforeRun(projectId, runId, baseRevision);
          },
          setBudget: (p) => {
            const { projectId, limitMicroUsd } = checked(params.setBudget, p);
            return deps.runs.setBudget(projectId, limitMicroUsd);
          },
          setKey: (p) => {
            const { provider, value } = checked(params.setKey, p);
            return deps.keys.set(provider, value);
          },
          checkKey: (p) => deps.keys.check(checked(params.key, p).provider),
          removeKey: (p) => deps.keys.remove(checked(params.key, p).provider),
        },
        deps.log,
      ),
      messages: {
        viewReady: (ready) => {
          if (typeof ready?.ms !== "number" || typeof ready.videoOk !== "boolean") {
            deps.log("viewReady dropped: malformed message");
            return;
          }
          deps.onReady(ready);
        },
        viewError: (failure) => {
          if (typeof failure?.error !== "string") {
            deps.log("viewError dropped: malformed message");
            return;
          }
          const error = failure.error.slice(0, 500);
          deps.log(`window failed to draw: ${error}`);
          deps.onViewError(error);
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
