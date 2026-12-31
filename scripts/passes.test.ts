import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dir, "..");
const top = mkdtempSync(join(tmpdir(), "ummea-passes-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

// Inside a git hook, GIT_DIR and friends would point these commands at the real repo.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);
let repo = "";
let count = 0;

function run(...cmd: string[]) {
  const out = Bun.spawnSync(cmd, { cwd: repo, env, stdin: "ignore", stderr: "pipe" });
  return { code: out.exitCode, text: out.stdout.toString() + out.stderr.toString() };
}
function git(...args: string[]): string {
  const { code, text } = run("git", ...args);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${text}`);
  return text.trim();
}
const write = (file: string, text: string) => writeFileSync(join(repo, file), text);
const writePackage = (budget: string) =>
  write(
    "package.json",
    JSON.stringify({
      scripts: {
        typecheck: "bun scripts/budget.ts none --save=typecheck bun stub.ts typecheck",
        test: `bun scripts/budget.ts ${budget} --save=test bun stub.ts test`,
      },
    }),
  );
function commit() {
  git("add", "-A");
  git("commit", "-qm", "change");
}
function passes(): { typecheck: string[]; test: string[] } | null {
  const file = join(repo, ".gg/passes.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}
const pushLine = (tip: string) =>
  `refs/heads/x ${git("rev-parse", tip)} refs/heads/x ${"0".repeat(40)}\n`;
/** The checks a push of these commits would skip, without the slower hook around it. */
function skipped(...tips: string[]): string {
  const stdin = Buffer.from(tips.map(pushLine).join(""));
  const out = Bun.spawnSync(["bun", "scripts/passes.ts", "passed"], { cwd: repo, env, stdin });
  expect(out.exitCode).toBe(0);
  return out.stdout.toString().trim();
}
/** Runs the real hook for a push of HEAD and lists the stub checks it ran. */
function push() {
  const log = join(repo, ".gg/log");
  rmSync(log, { force: true });
  write(".gg/stdin", pushLine("HEAD"));
  const { code, text } = run("git", "hook", "run", "--to-stdin=.gg/stdin", "pre-push");
  const ran = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { code, text, ran };
}

beforeEach(() => {
  repo = join(top, String(count++));
  for (const dir of [".gg", "scripts", ".githooks", "packages/core"]) {
    mkdirSync(join(repo, dir), { recursive: true });
  }
  for (const file of [
    "scripts/budget.ts",
    "scripts/changed.ts",
    "scripts/passes.ts",
    ".githooks/pre-push",
  ]) {
    cpSync(join(root, file), join(repo, file));
  }
  write(".gitignore", ".gg/\n");
  write(".gitattributes", ".githooks/* text eol=lf\n");
  writePackage("60000");
  const stub = `import { appendFileSync, existsSync } from "node:fs";
export function check(name) {
  const gg = import.meta.dir + "/.gg/";
  appendFileSync(gg + "log", name + "\\n");
  if (existsSync(gg + "fail")) throw new Error("stub failure");
}
if (import.meta.main) check(process.argv[2]);
`;
  write("stub.ts", stub);
  write("packages/core/package.json", `{"scripts":{"typecheck":"bun ../../stub.ts typecheck"}}`);
  write(
    "packages/core/x.test.ts",
    `import { test } from "bun:test";\nimport { check } from "../../stub";\ntest("x", () => check("test"));\n`,
  );
  git("init", "-q");
  const config =
    "[user]\nname = t\nemail = t@example.com\n[core]\nhooksPath = .githooks\n[commit]\ngpgsign = false\n";
  appendFileSync(join(repo, ".git/config"), config);
  commit();
  // No origin/main: changed.ts can't diff, so the hook covers every workspace.
});

test("code that passed before it was committed is skipped, each check on its own", () => {
  write("new.ts", "export {};\n");
  const status = git("status", "--porcelain");
  expect(run("bun", "run", "test").code).toBe(0);
  expect(git("status", "--porcelain")).toBe(status);
  commit();
  expect(passes()).toEqual({ typecheck: [], test: [git("rev-parse", "HEAD^{tree}")] });
  const half = push();
  expect(half.ran).toEqual(["typecheck"]);
  expect(half.text).toContain("pre-push: test already passed on this exact code, skipped.");
  run("bun", "run", "typecheck");
  expect(skipped("HEAD")).toBe("typecheck test");
}, 30_000);

test("a changed file, a new file or an unchecked second tip runs the checks", () => {
  run("bun", "run", "test");
  run("bun", "run", "typecheck");
  expect(skipped("HEAD")).toBe("typecheck test");
  write("stub.ts", `${readFileSync(join(repo, "stub.ts"), "utf8")}// edited\n`);
  commit();
  expect(skipped("HEAD")).toBe("");
  expect(skipped("HEAD~1", "HEAD")).toBe("");
  git("reset", "-q", "--hard", "HEAD~1");
  write("new.ts", "export {};\n");
  commit();
  expect(skipped("HEAD")).toBe("");
}, 30_000);

test("failed, filtered and mid-edit runs save nothing", () => {
  write(".gg/fail", "");
  expect(run("bun", "run", "test").code).toBe(1);
  rmSync(join(repo, ".gg/fail"));
  expect(run("bun", "run", "test", "some-file").code).toBe(0);
  expect(run("bun", "run", "typecheck", "--extra").code).toBe(0);
  write("stub.ts", `await Bun.write("made-by-run.ts", "");\n`);
  expect(run("bun", "run", "test").text).toContain("files changed during the run");
  expect(passes()).toBeNull();
}, 30_000);

test("without git the command still runs and nothing is saved", () => {
  const PATH = dirname(process.execPath);
  expect(Bun.which("git", { PATH })).toBeNull();
  // Windows may spell it "Path"; two spellings would clash.
  const rest = Object.entries(env).filter(([key]) => key.toUpperCase() !== "PATH");
  const { scripts } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  const [, ...args] = scripts.test.split(" ");
  const out = Bun.spawnSync([process.execPath, ...args], {
    cwd: repo,
    env: { ...Object.fromEntries(rest), PATH },
    stdin: "ignore",
    stderr: "pipe",
  });
  expect(out.stderr.toString()).toContain("could not fingerprint the code");
  expect(out.exitCode).toBe(0);
  expect(readFileSync(join(repo, ".gg/log"), "utf8")).toBe("test\n");
  expect(passes()).toBeNull();
}, 30_000);

test("a pass over the budget still fails the command but counts as passed", () => {
  writePackage("1");
  commit();
  const over = run("bun", "run", "test");
  expect(over.code).toBe(1);
  expect(over.text).toContain("budget is 1 ms");
  expect(skipped("HEAD")).toBe("test");
}, 30_000);

test("a corrupt file runs the checks", () => {
  for (const text of ["{ not json", "null", `{"typecheck":"x","test":5}`]) {
    write(".gg/passes.json", text);
    expect(skipped("HEAD")).toBe("");
  }
  expect(push()).toMatchObject({ code: 0, ran: ["typecheck", "test"] });
}, 30_000);

test("a full hook run is saved only when it passes on the pushed files", () => {
  write(".gg/fail", "");
  expect(push().code).not.toBe(0);
  rmSync(join(repo, ".gg/fail"));
  write("dirty.ts", "export {};\n");
  expect(push().code).toBe(0);
  expect(passes()).toBeNull();
  rmSync(join(repo, "dirty.ts"));
  expect(push()).toMatchObject({ code: 0, ran: ["typecheck", "test"] });
  expect(push()).toMatchObject({ code: 0, ran: [] });
}, 30_000);
