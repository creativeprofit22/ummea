import { afterEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClaudeSignInResult, ClaudeStatus } from "../../shared/rpc-schema";
import { AccountPanel, ClaudeAccount, type AccountActions } from "./claude-account";
import { mount } from "./fake-mount";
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

let mounted: ReturnType<typeof mount> | undefined;
afterEach(() => mounted?.restore());

const signedOut: ClaudeStatus = { loggedIn: false, subscriptionType: null };

function mountAccount(first: Promise<ClaudeStatus>) {
  const request = {
    claudeStatus: mock(() => first),
    claudeSignInStart: mock(async () => ({ url: "https://claude.test/link" })),
    claudeSignInCode: mock<(params: { code: string }) => Promise<undefined>>(async () => undefined),
    claudeSignInCancel: mock(async () => undefined),
    claudeSignOut: mock(async () => signedOut),
  };
  const push: {
    done: (result: ClaudeSignInResult) => void;
    status: (status: ClaudeStatus) => void;
  } = { done: noop, status: noop };
  const app = mount(() =>
    ClaudeAccount({
      rpc: { request },
      onSignInDone: (handler) => (push.done = handler),
      onStatusChanged: (handler) => (push.status = handler),
    }),
  );
  mounted = app;
  return { app, request, push };
}

test("signing in opens the link, sends the typed code and ends signed in", async () => {
  const { app, request, push } = mountAccount(Promise.resolve(signedOut));
  expect(app.html()).toContain("Checking your Claude sign-in…");
  await app.settle();
  app.click("Sign in to Claude");
  expect(app.html()).toContain("Opening the Claude sign-in page");
  await app.settle();
  expect(app.html()).toContain('value="https://claude.test/link"');
  app.type("claude-code", "abc");
  app.submit("Submit code");
  expect(request.claudeSignInCode.mock.calls).toEqual([[{ code: "abc" }]]);
  expect(app.html()).toContain("Checking code…");
  push.done(status);
  expect(app.html()).toContain("Signed in · Claude Max plan");
});

test("a refused code can be corrected, and a new sign-in starts with an empty one", async () => {
  const { app, request } = mountAccount(Promise.resolve(signedOut));
  await app.settle();
  app.click("Sign in to Claude");
  await app.settle();
  request.claudeSignInCode.mockRejectedValueOnce(new Error("bad code"));
  app.type("claude-code", "abc");
  app.submit("Submit code");
  await app.settle();
  expect(app.html()).toContain('role="alert">bad code<');
  expect(app.html()).toContain('value="abc"');
  app.click("Cancel sign-in");
  app.click("Sign in to Claude");
  await app.settle();
  expect(app.html()).not.toContain('value="abc"');
});

test("cancelling before the link arrives stays cancelled", async () => {
  const { app, request, push } = mountAccount(Promise.resolve(signedOut));
  await app.settle();
  app.click("Sign in to Claude");
  app.click("Cancel sign-in");
  await app.settle();
  push.done({ error: "Sign-in cancelled." });
  expect(request.claudeSignInCancel).toHaveBeenCalledTimes(1);
  expect(app.html()).toContain("Not signed in.");
  expect(app.html()).not.toContain('role="alert"');
});

test("a sign-in finished after a reload shows, even if the first check answers late", async () => {
  const check = Promise.withResolvers<ClaudeStatus>();
  const { app, push } = mountAccount(check.promise);
  push.done(status);
  expect(app.html()).toContain("Signed in · Claude Max plan");
  check.resolve(signedOut);
  await app.settle();
  expect(app.html()).toContain("Signed in · Claude Max plan");
});

test("late replies from a cancelled sign-in never touch the next one", async () => {
  const { app, request, push } = mountAccount(Promise.resolve(signedOut));
  await app.settle();
  const first = Promise.withResolvers<{ url: string }>();
  const second = Promise.withResolvers<{ url: string }>();
  request.claudeSignInStart.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  app.click("Sign in to Claude");
  app.click("Cancel sign-in");
  app.click("Sign in to Claude");
  first.reject(new Error("Sign-in cancelled."));
  await app.settle();
  expect(app.html()).toContain("Opening the Claude sign-in page");
  push.done({ error: "Sign-in cancelled." });
  expect(app.html()).toContain("Opening the Claude sign-in page");
  second.resolve({ url: "https://claude.test/second" });
  await app.settle();
  expect(app.html()).toContain('value="https://claude.test/second"');
  push.done(status);
  expect(app.html()).toContain("Signed in · Claude Max plan");
});

test("a late code error from a cancelled sign-in stays off the next one", async () => {
  const { app, request } = mountAccount(Promise.resolve(signedOut));
  await app.settle();
  const reply = Promise.withResolvers<undefined>();
  request.claudeSignInCode.mockReturnValueOnce(reply.promise);
  app.click("Sign in to Claude");
  await app.settle();
  app.type("claude-code", "abc");
  app.submit("Submit code");
  app.click("Cancel sign-in");
  app.click("Sign in to Claude");
  await app.settle();
  reply.reject(new Error("old code"));
  await app.settle();
  expect(app.html()).toContain("Submit code");
  expect(app.html()).not.toContain("old code");
});

test("a sign-in that can't start or cancel says why", async () => {
  const { app, request } = mountAccount(Promise.resolve(signedOut));
  await app.settle();
  request.claudeSignInStart.mockRejectedValueOnce(new Error("no browser"));
  app.click("Sign in to Claude");
  await app.settle();
  expect(app.html()).toContain("finish: no browser");
  request.claudeSignInCancel.mockRejectedValueOnce(new Error("no answer"));
  app.click("Sign in to Claude");
  app.click("Cancel sign-in");
  await app.settle();
  expect(app.html()).toContain("finish: no answer");
});

test("sign out keeps the account on failure and works on the next try", async () => {
  const { app, request } = mountAccount(Promise.resolve(status));
  await app.settle();
  request.claudeSignOut.mockRejectedValueOnce(new Error("busy"));
  app.click("Sign out of Claude");
  expect(app.html()).toContain("Signing out…");
  await app.settle();
  expect(app.html()).toContain("sign out: busy");
  expect(app.html()).toContain("Signed in · Claude Max plan");
  app.click("Sign out of Claude");
  await app.settle();
  expect(app.html()).toContain("Not signed in.");
});

test("a failed first check can be retried, and a pushed status reaches the screen", async () => {
  const { app, request, push } = mountAccount(Promise.reject(new Error("offline")));
  await app.settle();
  expect(app.html()).toContain("sign-in: offline");
  request.claudeStatus.mockResolvedValueOnce(status);
  app.click("Check sign-in again");
  await app.settle();
  expect(app.html()).toContain("Signed in · Claude Max plan");
  push.status({ ...status, needsSignIn: true });
  expect(app.html()).toContain("Your Claude sign-in has expired.");
});
