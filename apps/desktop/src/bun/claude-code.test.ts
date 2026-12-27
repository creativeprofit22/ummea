import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import desktopPackage from "../../package.json";
import {
  CLAUDE_AGENT_SDK_VERSION,
  claudeCodeEnv,
  createClaudeCode,
  parseStatus,
  resolveClaudeCodeBinary,
  type ClaudeCodeOptions,
} from "./claude-code";

// `expect(p).rejects` stalls on a promise that already has a catch handler.
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: Error) => error.message,
  );

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const fakeCli = [process.execPath, join(import.meta.dir, "fake-claude-cli.ts")];
const strayEnv = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  ANTHROPIC_API_KEY: "stray-key",
  ANTHROPIC_AUTH_TOKEN: "stray",
  ANTHROPIC_BASE_URL: "https://proxy.example",
  CLAUDE_CODE_OAUTH_TOKEN: "stray",
  CLAUDE_CODE_USE_BEDROCK: "1",
  NODE_OPTIONS: "--require evil.js",
  MCP_TOOL_TIMEOUT: "60000",
  CLAUDE_AUTO_BACKGROUND_TASKS: "1",
  CLAUDE_CONFIG_DIR: "C:/Users/someone/.claude",
  UMMEA_KEEP: "kept",
};

function fake(extra: Partial<ClaudeCodeOptions> = {}) {
  const userDataDir = mkdtempSync(join(tmpdir(), "ummea-cc-"));
  roots.push(userDataDir);
  return createClaudeCode({ userDataDir, command: fakeCli, baseEnv: strayEnv, ...extra });
}

describe("claude code env", () => {
  test("strips stray credentials, sets its own login folder and turns auto-update off", () => {
    const env = claudeCodeEnv(strayEnv, "D:/data/claude-code/config");
    expect(env).toEqual({
      PATH: process.env.PATH ?? expect.anything(),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      CLAUDE_CONFIG_DIR: "D:/data/claude-code/config",
      DISABLE_AUTOUPDATER: "1",
      UMMEA_KEEP: "kept",
    });
  });

  test("the spawned CLI sees only the cleaned env", async () => {
    const claude = await fake();
    await claude.status();
    const seen = JSON.parse(readFileSync(join(claude.configDir, "env-seen.json"), "utf8"));
    expect(seen).toEqual({
      CLAUDE_CONFIG_DIR: claude.configDir,
      DISABLE_AUTOUPDATER: "1",
      ANTHROPIC_API_KEY: null,
      ANTHROPIC_AUTH_TOKEN: null,
      ANTHROPIC_BASE_URL: null,
      CLAUDE_CODE_OAUTH_TOKEN: null,
      CLAUDE_CODE_USE_BEDROCK: null,
      NODE_OPTIONS: null,
      UMMEA_KEEP: "kept",
    });
    expect(claude.configDir).toEndWith(join("claude-code", "config"));
  });
});

describe("claude code sign-in", () => {
  test("status returns only signed-in state and plan, never the token", async () => {
    expect(parseStatus('{"loggedIn":true,"subscriptionType":"pro","accessToken":"x"}')).toEqual({
      loggedIn: true,
      subscriptionType: "pro",
    });
    expect(() => parseStatus("nope")).toThrow("not readable");
    const garbage = await fake({ baseEnv: { ...strayEnv, FAKE_STATUS: "garbage" } });
    await expect(garbage.status()).rejects.toThrow(
      "Claude Code sign-in status was not readable. (exit 1)",
    );
  });

  test("hands over the URL, accepts a pasted code, then signs out", async () => {
    const claude = await fake();
    expect(await claude.status()).toEqual({ loggedIn: false, subscriptionType: null });
    const signIn = claude.signIn();
    expect(await signIn.url).toBe("https://claude.com/cai/oauth/authorize?code=true&state=s1");
    expect(await failure(signIn.submitCode("two words"))).toContain("doesn't look right");
    expect(await failure(signIn.submitCode("half-code"))).toBe(
      "That doesn't look like the full code. Copy all of it, including the # in the middle.",
    );
    await signIn.submitCode("  good-code \n");
    const status = await signIn.done;
    expect(status).toEqual({ loggedIn: true, subscriptionType: "max" });
    expect(JSON.stringify(status)).not.toContain("fake-token");
    await claude.signOut();
    expect((await claude.status()).loggedIn).toBe(false);
  });

  test("a wrong code fails loudly and cancel stops the login", async () => {
    const claude = await fake();
    const wrong = claude.signIn();
    await wrong.url;
    expect(await failure(wrong.submitCode("bad#code"))).toBe("OAuth error: Invalid code");
    expect(await failure(wrong.done)).toBe(
      "Claude sign-in failed (exit 1): OAuth error: Invalid code",
    );

    const cancelled = claude.signIn();
    await cancelled.url;
    cancelled.cancel();
    expect(await failure(cancelled.done)).toBe("Sign-in cancelled.");
  });
});

test("the pinned Claude Code binary resolves at the SDK's exact version", async () => {
  expect(desktopPackage.dependencies["@anthropic-ai/claude-agent-sdk"]).toBe(
    CLAUDE_AGENT_SDK_VERSION,
  );
  const binary = await resolveClaudeCodeBinary();
  expect(binary).toMatch(/claude-agent-sdk-[a-z0-9]+-[a-z0-9]+[\\/]claude(\.exe)?$/);
});

describe("shipped Claude Code binary", () => {
  const platform = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  const binaryName = process.platform === "win32" ? "claude.exe" : "claude";
  // A built app's bun folder, outside the repo so no node_modules can be found.
  function appDir(version: string, withBinary = true): string {
    const root = mkdtempSync(join(tmpdir(), "ummea-app-"));
    roots.push(root);
    mkdirSync(join(root, "claude"));
    writeFileSync(
      join(root, "claude", "package.json"),
      JSON.stringify({ name: platform, version }),
    );
    if (withBinary) writeFileSync(join(root, "claude", binaryName), "");
    return root;
  }

  test("a built app uses the binary shipped beside it", async () => {
    const dir = appDir(CLAUDE_AGENT_SDK_VERSION);
    expect(await resolveClaudeCodeBinary(dir)).toBe(join(dir, "claude", binaryName));
  });

  test("a shipped binary at another version fails loudly", async () => {
    expect(await failure(resolveClaudeCodeBinary(appDir("0.0.1")))).toContain(
      `expected ${platform} ${CLAUDE_AGENT_SDK_VERSION}`,
    );
  });

  test("a shipped folder without the binary names the missing file", async () => {
    expect(
      await failure(resolveClaudeCodeBinary(appDir(CLAUDE_AGENT_SDK_VERSION, false))),
    ).toStartWith("Claude Code binary is missing:");
  });

  test("no shipped binary and no SDK says where the app expects it", async () => {
    const root = mkdtempSync(join(tmpdir(), "ummea-app-"));
    roots.push(root);
    expect(await failure(resolveClaudeCodeBinary(root))).toContain(
      `The app ships Claude Code in ${join(root, "claude")}`,
    );
  });
});

describe("claude code failure detail", () => {
  test("unreadable status keeps Claude Code's own error line", async () => {
    const garbage = await fake({ baseEnv: { ...strayEnv, FAKE_STATUS: "garbage" } });
    expect(await failure(garbage.status())).toBe(
      "Claude Code sign-in status was not readable. (exit 1): Config file is corrupt.",
    );
  });

  test("a rejected code shows the error line, not the prompt after it", async () => {
    const claude = await fake({ baseEnv: { ...strayEnv, FAKE_LOGIN: "reprompt" } });
    const signIn = claude.signIn();
    await signIn.url;
    expect(await failure(signIn.submitCode("bad-code"))).toBe("Invalid code. Try again.");
    signIn.cancel();
    expect(await failure(signIn.done)).toBe("Sign-in cancelled.");
  });

  test("a code sent to a sign-in that already died rejects instead of hanging", async () => {
    const claude = await fake({ baseEnv: { ...strayEnv, FAKE_LOGIN: "die" } });
    const signIn = claude.signIn();
    await signIn.url;
    // Block the event loop so the exit isn't noticed before the code is written.
    Bun.sleepSync(500);
    expect(await failure(signIn.submitCode("good-code"))).toStartWith(
      "Couldn't send the code to Claude Code:",
    );
    expect(await failure(signIn.done)).toStartWith("Claude sign-in failed (exit 1)");
  });
});
