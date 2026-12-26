import type { Project } from "@ummea/core";
import type { RPCSchema } from "electrobun/rpc";

export type SampleVideo = { url: string };

/** error: the exact MediaError code and message when the video failed. */
export type ViewReady = { ms: number; videoOk: boolean; error?: string };

/**
 * ummea's own Claude Code sign-in; never carries the token.
 * needsSignIn: a login is saved, but Claude rejected it in the last agent run.
 */
export type ClaudeStatus = {
  loggedIn: boolean;
  subscriptionType: string | null;
  needsSignIn?: boolean;
};

/** error: the message claude-code.ts built when sign-in failed or was cancelled. */
export type ClaudeSignInResult = ClaudeStatus | { error: string };

/** folder: null for projects made before folders were recorded. */
export type ProjectOpened = { project: Project; revision: number; folder: string | null };

/** openedAt: ISO time, null when never recorded (sorts last). */
export type ProjectSummary = {
  id: string;
  name: string;
  folder: string | null;
  openedAt: string | null;
};

export type Asset = Project["assets"][number];

/** width and height come from the probe; they are not stored on the asset. */
export type MediaImported = {
  revision: number;
  added: (Asset & { width?: number; height?: number })[];
  reused: Asset[];
  failed: { path: string; reason: string }[];
};

/** Every event names its run and project; costMicroUsd is an estimate at API list prices. */
export type RunEvent = { runId: string; projectId: string } & (
  | { type: "text"; delta: string }
  | { type: "tool"; name: string; ms: number; isError: boolean; summary: string }
  | { type: "turn"; turn: number; costMicroUsd: number }
  | { type: "done"; text: string; turns: number; costMicroUsd: number; durationMs: number }
  | {
      type: "failed";
      stop: "max_turns" | "aborted" | "error";
      error: string;
      costMicroUsd: number;
    }
);

/** Paid-job budget for one project, in micro-USD (1 USD = 1,000,000). */
export type ProjectBudget = { limitMicroUsd: number; spentMicroUsd: number };

export type KeyProvider = "assemblyai" | "kie" | "pexels" | "pixabay";

/** Never carries the key itself. */
export type KeyStatus = { provider: KeyProvider; status: "ok" | "rejected" | "missing" };

export type ShellRPC = {
  bun: RPCSchema<{
    requests: {
      sampleVideo: { params: undefined; response: SampleVideo };
      claudeStatus: { params: undefined; response: ClaudeStatus };
      claudeSignInStart: { params: undefined; response: { url: string } };
      claudeSignInCode: { params: { code: string }; response: undefined };
      claudeSignInCancel: { params: undefined; response: undefined };
      claudeSignOut: { params: undefined; response: ClaudeStatus };
      // Planned UI: projectCreate through setBudget, and the runEvent message below, have no
      // webview caller yet; the editor UI phases wire them (see Roadmap UX-3).
      projectCreate: { params: { name?: string } | undefined; response: ProjectOpened };
      projectOpen: { params: { projectId: string }; response: ProjectOpened };
      projectList: { params: undefined; response: ProjectSummary[] };
      projectRename: {
        params: { projectId: string; name: string; baseRevision: number };
        response: ProjectOpened;
      };
      mediaImport: {
        params: { projectId: string; paths: string[]; baseRevision?: number };
        response: MediaImported;
      };
      startRun: { params: { projectId: string; brief: string }; response: { runId: string } };
      cancelRun: { params: { runId: string }; response: undefined };
      restoreBeforeRun: {
        params: { projectId: string; runId: string; baseRevision: number };
        response: { project: Project; revision: number };
      };
      setBudget: {
        params: { projectId: string; limitMicroUsd: number };
        response: ProjectBudget;
      };
      setKey: { params: { provider: KeyProvider; value: string }; response: KeyStatus };
      checkKey: { params: { provider: KeyProvider }; response: KeyStatus };
      removeKey: { params: { provider: KeyProvider }; response: KeyStatus };
    };
    messages: {
      viewReady: ViewReady;
    };
  }>;
  webview: RPCSchema<{
    requests: Record<never, never>;
    messages: {
      claudeSignInDone: ClaudeSignInResult;
      claudeStatusChanged: ClaudeStatus;
      runEvent: RunEvent;
    };
  }>;
};
