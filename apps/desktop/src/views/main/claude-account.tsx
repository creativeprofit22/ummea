import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ClaudeSignInResult, ClaudeStatus, ShellRPC } from "../../shared/rpc-schema";
import {
  afterSignIn,
  cancelFailed,
  checkDone,
  codeFailed,
  isBusy,
  message,
  planLabel,
  signInCancelled,
  signInFailed,
  signInOpened,
  signInStarted,
  statusChanged,
  statusState,
  type AccountState,
} from "./handlers";

type Requests = ShellRPC["bun"]["requests"];
type Used =
  | "claudeStatus"
  | "claudeSignInStart"
  | "claudeSignInCode"
  | "claudeSignInCancel"
  | "claudeSignOut";
// Derived from the schema so caller and bridge can't drift; arrow properties keep params strict.
type Rpc = {
  request: {
    [K in Used]: Requests[K]["params"] extends undefined
      ? () => Promise<Requests[K]["response"]>
      : (params: Requests[K]["params"]) => Promise<Requests[K]["response"]>;
  };
};

export type AccountActions = {
  code: string;
  setCode: (code: string) => void;
  check: () => void;
  signIn: () => void;
  cancel: () => void;
  submit: (event: FormEvent) => void;
  signOut: (status: ClaudeStatus) => void;
};

export function ClaudeAccount(props: {
  rpc: Rpc;
  onSignInDone: (handler: (result: ClaudeSignInResult) => void) => void;
  onStatusChanged: (handler: (status: ClaudeStatus) => void) => void;
}) {
  const { rpc } = props;
  const [state, setState] = useState<AccountState>({ phase: "checking" });
  const [code, setCode] = useState("");
  // Bumped by every sign-in and cancel, so a late reply can't touch a newer attempt.
  const attempt = useRef(0);
  const whileCurrent = () => {
    const mine = attempt.current;
    return (update: (current: AccountState) => AccountState) => {
      if (attempt.current === mine) setState(update);
    };
  };

  const check = () => {
    setState({ phase: "checking" });
    rpc.request
      .claudeStatus()
      .then((status) => setState(checkDone(statusState(status))))
      .catch((error: unknown) =>
        setState(checkDone({ phase: "check-failed", error: message(error) })),
      );
  };

  useEffect(() => {
    props.onSignInDone((result) => setState((current) => afterSignIn(current, result)));
    props.onStatusChanged((status) => setState(statusChanged(status)));
    // oxlint-disable-next-line react/set-state-in-effect -- the state is already "checking" on mount
    check();
    // oxlint-disable-next-line react/exhaustive-deps -- register handlers and check once, on mount
  }, []);

  const signIn = () => {
    setCode("");
    setState(signInStarted);
    attempt.current += 1;
    const update = whileCurrent();
    rpc.request
      .claudeSignInStart()
      .then(({ url }) => update(signInOpened(url)))
      .catch((error: unknown) => update(signInFailed(message(error))));
  };

  const cancel = () => {
    setState(signInCancelled);
    attempt.current += 1;
    const update = whileCurrent();
    rpc.request
      .claudeSignInCancel()
      .catch((error: unknown) => update(cancelFailed(message(error))));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (state.phase !== "waiting") return;
    setState({ ...state, submitting: true, error: undefined });
    const update = whileCurrent();
    rpc.request
      .claudeSignInCode({ code })
      .catch((error: unknown) => update(codeFailed(message(error))));
  };

  const signOut = (status: ClaudeStatus) => {
    setState({ phase: "signing-out", status });
    rpc.request
      .claudeSignOut()
      .then((after) => setState(statusState(after)))
      .catch((error: unknown) =>
        setState({ phase: "sign-out-failed", status, error: message(error) }),
      );
  };

  const actions = { code, setCode, check, signIn, cancel, submit, signOut };
  return <AccountPanel state={state} actions={actions} />;
}

export function AccountPanel({ state, actions }: { state: AccountState; actions: AccountActions }) {
  // Signed-in phases share one view type, so the sign-out button keeps focus across them.
  const View = VIEWS[state.phase] as PhaseView<Phase>;
  return (
    <section aria-labelledby="claude-account-title" aria-busy={isBusy(state)}>
      <h2 id="claude-account-title">Claude account</h2>
      <View state={state} actions={actions} />
    </section>
  );
}

type Phase = AccountState["phase"];
type PhaseView<P extends Phase> = (props: {
  state: Extract<AccountState, { phase: P }>;
  actions: AccountActions;
}) => ReactNode;

const VIEWS: { [P in Phase]: PhaseView<P> } = {
  checking: () => <p>Checking your Claude sign-in…</p>,
  "check-failed": CheckFailed,
  "signed-out": SignedOut,
  opening: Opening,
  waiting: Waiting,
  "signed-in": SignedIn,
  "signing-out": SignedIn,
  "sign-out-failed": SignedIn,
};

function CheckFailed({ state, actions }: Parameters<PhaseView<"check-failed">>[0]) {
  return (
    <>
      <p role="alert">Couldn't check your Claude sign-in: {state.error}</p>
      <button type="button" onClick={actions.check}>
        Check sign-in again
      </button>
    </>
  );
}

function SignedOut({ state, actions }: Parameters<PhaseView<"signed-out">>[0]) {
  return (
    <>
      {state.error && <p role="alert">Sign-in didn't finish: {state.error}</p>}
      {state.expired ? (
        <p role="alert">Your Claude sign-in has expired. Sign in again so the agent can edit.</p>
      ) : (
        <p>Not signed in. Sign in with your Claude plan so the agent can edit.</p>
      )}
      <button type="button" onClick={actions.signIn}>
        Sign in to Claude
      </button>
    </>
  );
}

function Opening({ actions }: Parameters<PhaseView<"opening">>[0]) {
  return (
    <>
      <p>Opening the Claude sign-in page in your browser…</p>
      <button type="button" onClick={actions.cancel}>
        Cancel sign-in
      </button>
    </>
  );
}

function Waiting({ state, actions }: Parameters<PhaseView<"waiting">>[0]) {
  const { code, setCode } = actions;
  const errorId = state.error ? "claude-code-error" : undefined;
  return (
    <form onSubmit={actions.submit}>
      <p>Finish signing in on the page in your browser. If it shows a code, paste it here.</p>
      <p>
        <label htmlFor="claude-link">Page didn't open? Copy this link into your browser:</label>{" "}
        <input
          id="claude-link"
          readOnly
          value={state.url}
          onFocus={(event) => event.currentTarget.select()}
        />
      </p>
      <label htmlFor="claude-code">Sign-in code</label>{" "}
      <input
        id="claude-code"
        value={code}
        onChange={(event) => setCode(event.currentTarget.value)}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        disabled={state.submitting}
      />{" "}
      <button type="submit" disabled={state.submitting || code.trim() === ""}>
        {state.submitting ? "Checking code…" : "Submit code"}
      </button>{" "}
      <button type="button" onClick={actions.cancel}>
        Cancel sign-in
      </button>
      {state.error && (
        <p id={errorId} role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

function SignedIn({
  state,
  actions,
}: Parameters<PhaseView<"signed-in" | "signing-out" | "sign-out-failed">>[0]) {
  const signingOut = state.phase === "signing-out";
  return (
    <>
      <p>Signed in · {planLabel(state.status)}</p>
      {state.phase === "sign-out-failed" && <p role="alert">Couldn't sign out: {state.error}</p>}
      <button type="button" disabled={signingOut} onClick={() => actions.signOut(state.status)}>
        {signingOut ? "Signing out…" : "Sign out of Claude"}
      </button>
    </>
  );
}
