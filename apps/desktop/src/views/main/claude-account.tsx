import { useEffect, useState, type FormEvent } from "react";
import type { ClaudeSignInResult, ClaudeStatus, ShellRPC } from "../../shared/rpc-schema";
import { afterSignIn, planLabel, type AccountState } from "./handlers";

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
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function ClaudeAccount(props: {
  rpc: Rpc;
  onSignInDone: (handler: (result: ClaudeSignInResult) => void) => void;
}) {
  const { rpc } = props;
  const [state, setState] = useState<AccountState>({ phase: "checking" });
  const [code, setCode] = useState("");

  const check = () => {
    setState({ phase: "checking" });
    rpc.request
      .claudeStatus()
      .then((status) =>
        setState(status.loggedIn ? { phase: "signed-in", status } : { phase: "signed-out" }),
      )
      .catch((error: unknown) => setState({ phase: "check-failed", error: message(error) }));
  };

  useEffect(() => {
    props.onSignInDone((result) => setState((current) => afterSignIn(current, result)));
    check();
  }, []);

  const signIn = () => {
    setCode("");
    setState({ phase: "opening" });
    rpc.request
      .claudeSignInStart()
      .then(({ url }) =>
        setState((current) =>
          current.phase === "opening" ? { phase: "waiting", url, submitting: false } : current,
        ),
      )
      .catch((error: unknown) =>
        setState((current) =>
          current.phase === "opening" ? { phase: "signed-out", error: message(error) } : current,
        ),
      );
  };

  const cancel = () => {
    setState({ phase: "signed-out" });
    void rpc.request.claudeSignInCancel();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (state.phase !== "waiting") return;
    setState({ ...state, submitting: true, error: undefined });
    rpc.request
      .claudeSignInCode({ code })
      .catch((error: unknown) =>
        setState((current) =>
          current.phase === "waiting"
            ? { ...current, submitting: false, error: message(error) }
            : current,
        ),
      );
  };

  const signOut = (status: ClaudeStatus) => {
    setState({ phase: "signing-out", status });
    rpc.request
      .claudeSignOut()
      .then((after) =>
        setState(after.loggedIn ? { phase: "signed-in", status: after } : { phase: "signed-out" }),
      )
      .catch((error: unknown) =>
        setState({ phase: "sign-out-failed", status, error: message(error) }),
      );
  };

  const busy =
    state.phase === "checking" ||
    state.phase === "opening" ||
    state.phase === "signing-out" ||
    (state.phase === "waiting" && state.submitting);

  return (
    <section aria-labelledby="claude-account-title" aria-busy={busy}>
      <h2 id="claude-account-title">Claude account</h2>
      {state.phase === "checking" && <p>Checking your Claude sign-in…</p>}

      {state.phase === "check-failed" && (
        <>
          <p role="alert">Couldn't check your Claude sign-in: {state.error}</p>
          <button type="button" onClick={check}>
            Check sign-in again
          </button>
        </>
      )}

      {state.phase === "signed-out" && (
        <>
          {state.error && <p role="alert">Sign-in didn't finish: {state.error}</p>}
          <p>Not signed in. Sign in with your Claude plan so the agent can edit.</p>
          <button type="button" onClick={signIn}>
            Sign in to Claude
          </button>
        </>
      )}

      {state.phase === "opening" && (
        <>
          <p>Opening the Claude sign-in page in your browser…</p>
          <button type="button" onClick={cancel}>
            Cancel sign-in
          </button>
        </>
      )}

      {state.phase === "waiting" && (
        <form onSubmit={submit}>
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
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? "claude-code-error" : undefined}
            disabled={state.submitting}
          />{" "}
          <button type="submit" disabled={state.submitting || code.trim() === ""}>
            {state.submitting ? "Checking code…" : "Submit code"}
          </button>{" "}
          <button type="button" onClick={cancel}>
            Cancel sign-in
          </button>
          {state.error && (
            <p id="claude-code-error" role="alert">
              {state.error}
            </p>
          )}
        </form>
      )}

      {(state.phase === "signed-in" ||
        state.phase === "signing-out" ||
        state.phase === "sign-out-failed") && (
        <>
          <p>Signed in · {planLabel(state.status)}</p>
          {state.phase === "sign-out-failed" && (
            <p role="alert">Couldn't sign out: {state.error}</p>
          )}
          <button
            type="button"
            disabled={state.phase === "signing-out"}
            onClick={() => signOut(state.status)}
          >
            {state.phase === "signing-out" ? "Signing out…" : "Sign out of Claude"}
          </button>
        </>
      )}
    </section>
  );
}
