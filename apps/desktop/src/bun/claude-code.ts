// ummea's own Claude Code: the binary pinned with the Agent SDK, its own login folder under app
// data, run with argument arrays only. ummea never reads, logs or returns the sign-in token.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { errorText } from "@ummea/agent";

export const CLAUDE_AGENT_SDK_VERSION = "0.3.329";
const SDK = "@anthropic-ai/claude-agent-sdk";
export const COMMAND_TIMEOUT_MS = 30_000;
export const MAX_CODE_LENGTH = 2048;
export const BAD_CODE_MESSAGE =
  "That sign-in code doesn't look right. Copy the whole code from the page.";

// Credentials and endpoints that would override ummea's own sign-in, Node flags, and settings
// that would cut off or background long tool calls.
const STRIPPED_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "NODE_OPTIONS",
  "MCP_TOOL_TIMEOUT",
  "CLAUDE_AUTO_BACKGROUND_TASKS",
];

export type Env = Record<string, string | undefined>;

export interface ClaudeCodeStatus {
  readonly loggedIn: boolean;
  readonly subscriptionType: string | null;
}

export interface SignIn {
  // The page the user opens to sign in.
  readonly url: Promise<string>;
  // Resolves when Claude Code exits (read `done` for the result); rejects with its first stderr line
  // after the code, or unsent if the code is malformed, one is still checking, or sign-in ended.
  submitCode(code: string): Promise<void>;
  cancel(): void;
  readonly done: Promise<ClaudeCodeStatus>;
}

export interface ClaudeCode {
  readonly executable: string;
  readonly configDir: string;
  readonly cwd: string;
  readonly env: Record<string, string>;
  status(): Promise<ClaudeCodeStatus>;
  signIn(): SignIn;
  signOut(): Promise<void>;
}

export interface ClaudeCodeOptions {
  readonly userDataDir: string;
  // Launch prefix; defaults to the pinned binary. Tests point it at a fake CLI.
  readonly command?: readonly string[];
  readonly baseEnv?: Env;
  // How long any one Claude Code step may take; tests shorten it.
  readonly waitMs?: number;
}

export function claudeCodeEnv(base: Env, configDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (STRIPPED_ENV.includes(upper) || upper.startsWith("CLAUDE_CODE_USE_")) continue;
    if (upper === "CLAUDE_CONFIG_DIR" || upper === "DISABLE_AUTOUPDATER") continue;
    env[key] = value;
  }
  env.CLAUDE_CONFIG_DIR = configDir;
  env.DISABLE_AUTOUPDATER = "1";
  return env;
}

async function readPackageJson(path: string): Promise<Record<string, unknown>> {
  return (await Bun.file(path).json()) as Record<string, unknown>;
}

const PLATFORM_PACKAGE = `${SDK}-${process.platform}-${process.arch}`;
const BINARY = process.platform === "win32" ? "claude.exe" : "claude";
// Where build.copy puts the binary and its package.json, beside the bundled main process.
export const SHIPPED_DIR = "claude";

// The installed platform package folder, at the pinned versions; the build copies it from here.
export async function claudeCodePackageDir(fromDir: string): Promise<string> {
  const sdkDir = dirname(Bun.resolveSync(SDK, fromDir));
  const sdkVersion = (await readPackageJson(join(sdkDir, "package.json"))).version;
  if (sdkVersion !== CLAUDE_AGENT_SDK_VERSION) {
    throw new Error(`${SDK} is ${String(sdkVersion)}, expected ${CLAUDE_AGENT_SDK_VERSION}.`);
  }
  let manifest: string;
  try {
    manifest = Bun.resolveSync(`${PLATFORM_PACKAGE}/package.json`, sdkDir);
  } catch {
    throw new Error(`Claude Code binary package ${PLATFORM_PACKAGE} is not installed.`);
  }
  return dirname(manifest);
}

async function binaryIn(dir: string): Promise<string> {
  const { name, version } = await readPackageJson(join(dir, "package.json"));
  if (name !== PLATFORM_PACKAGE || version !== CLAUDE_AGENT_SDK_VERSION) {
    throw new Error(
      `${dir} holds ${String(name)} ${String(version)}, expected ${PLATFORM_PACKAGE} ${CLAUDE_AGENT_SDK_VERSION}.`,
    );
  }
  const binary = join(dir, BINARY);
  if (!existsSync(binary)) throw new Error(`Claude Code binary is missing: ${binary}`);
  return binary;
}

// The pinned binary shipped with the app, else the installed SDK's (dev and tests); anything
// else fails loudly.
export async function resolveClaudeCodeBinary(fromDir = import.meta.dir): Promise<string> {
  const shipped = join(fromDir, SHIPPED_DIR);
  if (existsSync(join(shipped, "package.json"))) return binaryIn(shipped);
  try {
    return await binaryIn(await claudeCodePackageDir(fromDir));
  } catch (error) {
    throw new Error(
      `${errorText(error)} The app ships Claude Code in ${shipped}; rebuild it if that folder is missing.`,
    );
  }
}

function textLines(text: string): string[] {
  return Bun.stripANSI(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

// The last line of output, for a failure message; never logged.
function lastLine(text: string): string {
  return (textLines(text).at(-1) ?? "").slice(0, 200);
}

// The first line already ended by a newline, or "" while none has text; never logged.
function firstLine(text: string): string {
  return (textLines(text.slice(0, text.lastIndexOf("\n") + 1))[0] ?? "").slice(0, 200);
}

function exitError(action: string, code: number | null, stderr: string, stdout: string): Error {
  const detail = lastLine(stderr) || lastLine(stdout);
  return new Error(`Claude ${action} failed (exit ${code})${detail ? `: ${detail}` : "."}`);
}

export function parseStatus(stdout: string): ClaudeCodeStatus {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("Claude Code sign-in status was not readable.");
  }
  const record = typeof parsed === "object" && parsed !== null ? parsed : {};
  const { loggedIn, subscriptionType } = record as Record<string, unknown>;
  if (typeof loggedIn !== "boolean")
    throw new Error("Claude Code sign-in status was not readable.");
  return {
    loggedIn,
    subscriptionType: typeof subscriptionType === "string" ? subscriptionType : null,
  };
}

// Collects both streams, reports the first sign-in link and each stderr chunk.
function watchOutput(
  child: { stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array> },
  onUrl: (url: string) => void,
  onStderr: (stderr: string) => void,
) {
  const out = { stdout: "", stderr: "" };
  const watch = async (stream: ReadableStream<Uint8Array>, isError: boolean) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      if (isError) out.stderr += text;
      else out.stdout += text;
      if (isError) onStderr(out.stderr);
      const match = Bun.stripANSI(out.stdout + out.stderr).match(/https:\/\/\S+/);
      if (match) onUrl(match[0]);
    }
  };
  const closed = Promise.all([watch(child.stdout, false), watch(child.stderr, true)]);
  return { out, closed };
}

// One code check at a time; a stalled check frees the slot so the user can retry or cancel.
function createCodeSlot(waitMs: number, noAnswer: () => Error) {
  let current = null as { from: number; resolve: () => void; reject: (e: Error) => void } | null;
  return {
    from: () => current?.from ?? null,
    begin(from: number): { reply: Promise<void>; fail: (error: Error) => void } {
      let fail: (error: Error) => void = () => {};
      const reply = new Promise<void>((resolve, reject) => {
        const entry = { from, resolve, reject };
        current = entry;
        const timer = setTimeout(() => {
          if (current !== entry) return;
          current = null;
          reject(noAnswer());
        }, waitMs);
        entry.resolve = () => (clearTimeout(timer), resolve());
        entry.reject = (error) => (clearTimeout(timer), reject(error));
        fail = (error) => {
          if (current !== entry) return;
          current = null;
          entry.reject(error);
        };
      });
      return { reply, fail };
    },
    settle() {
      current?.resolve();
      current = null;
    },
    fail(error: Error) {
      current?.reject(error);
      current = null;
    },
  };
}

export async function createClaudeCode(options: ClaudeCodeOptions): Promise<ClaudeCode> {
  const command = options.command ?? [await resolveClaudeCodeBinary()];
  const cwd = join(options.userDataDir, "claude-code");
  const configDir = join(cwd, "config");
  mkdirSync(configDir, { recursive: true });
  const env = claudeCodeEnv(options.baseEnv ?? process.env, configDir);
  const waitMs = options.waitMs ?? COMMAND_TIMEOUT_MS;
  const noAnswer = () => new Error(`Claude Code didn't answer within ${waitMs / 1000} s.`);

  async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const child = Bun.spawn([...command, ...args], {
      cwd,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      signal: AbortSignal.timeout(waitMs),
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (child.signalCode) throw new Error(`Claude Code "${args.join(" ")}" timed out.`);
    return { code, stdout, stderr };
  }

  async function status(): Promise<ClaudeCodeStatus> {
    // Exits 1 when signed out but still prints the JSON.
    const { code, stdout, stderr } = await run(["auth", "status", "--json"]);
    try {
      return parseStatus(stdout);
    } catch (error) {
      const detail = lastLine(stderr);
      throw new Error(`${errorText(error)} (exit ${code})${detail ? `: ${detail}` : ""}`);
    }
  }

  function signIn(): SignIn {
    const child = Bun.spawn([...command, "auth", "login", "--claudeai"], {
      cwd,
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    let cancelled = false;
    const codeSlot = createCodeSlot(waitMs, noAnswer);
    let foundUrl: (url: string) => void = () => {};
    let noUrl: (error: Error) => void = () => {};
    const url = new Promise<string>((resolve, reject) => {
      foundUrl = resolve;
      noUrl = reject;
    });
    url.catch(() => undefined);
    const linkTimer = setTimeout(() => noUrl(noAnswer()), waitMs);
    void url.then(
      () => clearTimeout(linkTimer),
      () => clearTimeout(linkTimer),
    );
    const { out, closed } = watchOutput(
      child,
      (found) => foundUrl(found),
      (stderr) => {
        // Claude Code re-prompts on stderr and keeps waiting when a code is wrong.
        const from = codeSlot.from();
        const reply = from === null ? "" : firstLine(stderr.slice(from));
        if (reply) codeSlot.fail(new Error(reply));
      },
    );
    const done = (async () => {
      await Promise.all([closed, child.exited]);
      codeSlot.settle();
      noUrl(new Error("Claude Code ended before giving a sign-in link."));
      if (cancelled) throw new Error("Sign-in cancelled.");
      if (child.exitCode !== 0) throw exitError("sign-in", child.exitCode, out.stderr, out.stdout);
      return status();
    })();
    done.catch(() => undefined);
    return {
      url,
      done,
      submitCode(code) {
        const trimmed = code.trim();
        if (!trimmed || trimmed.length > MAX_CODE_LENGTH || /[\s\p{Cc}]/u.test(trimmed)) {
          return Promise.reject(new Error(BAD_CODE_MESSAGE));
        }
        if (codeSlot.from() !== null)
          return Promise.reject(new Error("Still checking the last code."));
        if (child.exitCode !== null) return Promise.reject(new Error("Sign-in already ended."));
        const { reply, fail: sendFailed } = codeSlot.begin(out.stderr.length);
        // A sign-in process that already died fails the write, not just the flush.
        (async () => {
          await child.stdin.write(`${trimmed}\n`);
          await child.stdin.flush();
        })().catch((error: Error) =>
          sendFailed(new Error(`Couldn't send the code to Claude Code: ${error.message}`)),
        );
        return reply;
      },
      cancel() {
        cancelled = true;
        child.kill();
      },
    };
  }

  async function signOut(): Promise<void> {
    const { code, stdout, stderr } = await run(["auth", "logout"]);
    if (code !== 0) throw exitError("sign-out", code, stderr, stdout);
  }

  return { executable: command[0] ?? "", configDir, cwd, env, status, signIn, signOut };
}
