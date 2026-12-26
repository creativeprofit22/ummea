import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountPanel, type AccountActions } from "./claude-account";
import {
  afterSignIn,
  signInCancelled,
  signInFailed,
  signInOpened,
  signInStarted,
  statusChanged,
  statusState,
  type AccountState,
} from "./handlers";

const noop = () => {};
const actions: AccountActions = {
  code: "",
  setCode: noop,
  check: noop,
  signIn: noop,
  cancel: noop,
  submit: noop,
  signOut: noop,
};
const html = (state: AccountState, code = "") =>
  renderToStaticMarkup(<AccountPanel state={state} actions={{ ...actions, code }} />);
const status = { loggedIn: true, subscriptionType: "max" };

test("each phase shows its own view and busy flag", () => {
  expect(html({ phase: "checking" })).toContain('aria-busy="true"');
  expect(html({ phase: "checking" })).toContain("Checking your Claude sign-in…");
  expect(html({ phase: "check-failed", error: "boom" })).toContain("sign-in: boom");
  expect(html({ phase: "signed-out" })).not.toContain('role="alert"');
  expect(html({ phase: "signed-out", error: "nope" })).toContain("didn&#x27;t finish: nope");
  expect(html({ phase: "opening" })).toContain("Cancel sign-in");
  expect(html({ phase: "signed-in", status })).toContain("Signed in · Claude Max plan");
  expect(html({ phase: "signing-out", status })).toContain("Signing out…");
  expect(html({ phase: "sign-out-failed", status, error: "x" })).toContain("sign out: x");
});

test("an expired sign-in shows the message and the sign-in button, not Signed in", () => {
  const expired = html(statusState({ ...status, needsSignIn: true }));
  expect(expired).toContain(
    "Your Claude sign-in has expired. Sign in again so the agent can edit.",
  );
  expect(expired).toContain('<button type="button">Sign in to Claude</button>');
  expect(expired).not.toContain("Signed in");
  expect(expired).not.toContain("Not signed in");
});

test("a pushed status updates the screen but never interrupts a sign-in or sign-out", () => {
  const push = statusChanged({ ...status, needsSignIn: true });
  const expired: AccountState = { phase: "signed-out", expired: true };
  expect(push({ phase: "signed-in", status })).toEqual(expired);
  expect(statusChanged(status)(expired)).toEqual({ phase: "signed-in", status });
  const busy: AccountState[] = [
    { phase: "opening" },
    { phase: "waiting", url: "https://x", submitting: true },
    { phase: "signing-out", status },
  ];
  for (const state of busy) expect(push(state)).toBe(state);
});

test("a cancelled or failed new sign-in still says the old one expired", () => {
  const expired: AccountState = { phase: "signed-out", expired: true };
  const opening = signInStarted(expired);
  const waiting = signInOpened("https://x")(opening);
  expect(signInCancelled(opening)).toEqual(expired);
  expect(signInCancelled(waiting)).toEqual(expired);
  expect(signInFailed("x")(opening)).toEqual({ ...expired, error: "x" });
  expect(afterSignIn(waiting, { error: "x" })).toEqual({ ...expired, error: "x" });
  expect(afterSignIn(waiting, status)).toEqual({ phase: "signed-in", status });
});

test("code form: submit enabled only with a code, error linked to the field", () => {
  const waiting: AccountState = { phase: "waiting", url: "https://x", submitting: false };
  expect(html(waiting, "  ")).toContain('<button type="submit" disabled=""');
  expect(html(waiting, "abc")).toContain('<button type="submit">Submit code');
  expect(html({ ...waiting, submitting: true }, "abc")).toContain("Checking code…");
  const failed = html({ ...waiting, error: "bad" }, "abc");
  expect(failed).toContain('aria-describedby="claude-code-error"');
  expect(failed).toContain('<p id="claude-code-error" role="alert">bad</p>');
});
