import type { Project } from "@ummea/core";
import type { RPCSchema } from "electrobun/rpc";

export type SampleVideo = { url: string };

/** error: the exact MediaError code and message when the video failed. */
export type ViewReady = { ms: number; videoOk: boolean; error?: string };

/** ummea's own Claude Code sign-in; never carries the token. */
export type ClaudeStatus = { loggedIn: boolean; subscriptionType: string | null };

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

export type ShellRPC = {
  bun: RPCSchema<{
    requests: {
      sampleVideo: { params: undefined; response: SampleVideo };
      claudeStatus: { params: undefined; response: ClaudeStatus };
      claudeSignInStart: { params: undefined; response: { url: string } };
      claudeSignInCode: { params: { code: string }; response: undefined };
      claudeSignInCancel: { params: undefined; response: undefined };
      claudeSignOut: { params: undefined; response: ClaudeStatus };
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
    };
    messages: {
      viewReady: ViewReady;
    };
  }>;
  webview: RPCSchema<{
    requests: Record<never, never>;
    messages: {
      claudeSignInDone: ClaudeSignInResult;
    };
  }>;
};
