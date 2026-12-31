// Remembers which exact code (git tree hash) already passed the full checks, so pre-push can skip them.
// Used by budget.ts, and by .githooks/pre-push as: bun scripts/passes.ts passed|before|save
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listWorkspaces, parsePush } from "./changed";

const FILE = ".gg/passes.json";
const KEEP = 20;
const CHECKS = ["typecheck", "test"] as const;
export type Check = (typeof CHECKS)[number];

export const isCheck = (name: string): name is Check => CHECKS.some((check) => check === name);

function git(args: string[], env = process.env): string | null {
  const out = Bun.spawnSync(["git", ...args], { env, stderr: "ignore" });
  return out.exitCode === 0 ? out.stdout.toString().trim() : null;
}

/** Tree hash the working files would have if committed now, or null if it can't be read; never throws. */
export function treeHash(): string | null {
  let dir: string | undefined;
  try {
    dir = mkdtempSync(join(tmpdir(), "ummea-tree-"));
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
    // Start from HEAD, not a copy of the real index: its cached file times could hide a change.
    if (git(["read-tree", "HEAD"], env) === null || git(["add", "-A"], env) === null) return null;
    return git(["write-tree"], env);
  } catch (error) {
    console.error(`passes: could not fingerprint the code: ${error}`);
    return null;
  } finally {
    try {
      if (dir) rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      console.error(`passes: could not remove a temp folder: ${error}`);
    }
  }
}

function readPasses(): Record<Check, string[]> {
  let saved: Partial<Record<Check, unknown>> | null = null;
  try {
    saved = JSON.parse(readFileSync(FILE, "utf8"));
  } catch {
    // Missing or corrupt: nothing counts as passed.
  }
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter((tree) => typeof tree === "string") : [];
  return { typecheck: list(saved?.typecheck), test: list(saved?.test) };
}

export function savePass(checks: readonly Check[], tree: string): void {
  try {
    const passes = readPasses();
    for (const check of checks) {
      passes[check] = [tree, ...passes[check].filter((old) => old !== tree)].slice(0, KEEP);
    }
    mkdirSync(".gg", { recursive: true });
    const partial = `${FILE}.${process.pid}`;
    writeFileSync(partial, JSON.stringify(passes, null, 2));
    renameSync(partial, FILE);
  } catch (error) {
    console.error(`passes: could not save this pass: ${error}`);
  }
}

/** Trees of every pushed commit; null when there are none or one can't be read. */
function pushedTrees(input: string): string[] | null {
  const tips = input.trim() ? parsePush(input).map((ref) => ref.local) : ["HEAD"];
  const trees = tips.map((tip) => git(["rev-parse", "--verify", `${tip}^{tree}`]));
  return trees.length > 0 && trees.every((tree) => tree !== null) ? trees : null;
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "passed") {
    // Prints the checks that already passed on every pushed commit.
    const trees = pushedTrees(await Bun.stdin.text());
    const passes = readPasses();
    console.log(
      CHECKS.filter((check) => trees?.every((tree) => passes[check].includes(tree))).join(" "),
    );
  } else if (command === "before") {
    // Prints the current tree, but only when the given dirs are every workspace.
    if (listWorkspaces().every((dir) => args.includes(dir))) console.log(treeHash() ?? "");
  } else if (command === "save" && args[0]) {
    const [before] = args;
    const trees = pushedTrees(await Bun.stdin.text());
    if (trees?.every((tree) => tree === before) && treeHash() === before) savePass(CHECKS, before);
  } else {
    console.error("usage: bun scripts/passes.ts passed | before <dirs...> | save <tree>");
    process.exit(2);
  }
}
