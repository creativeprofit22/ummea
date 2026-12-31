// Runs a command and fails when it passes but takes longer than its time budget.
// Usage: bun scripts/budget.ts <ms|none> [--save=typecheck|test] <command> [args...]
// --save remembers a passing full run for the pre-push hook (see passes.ts), over budget or not.
import { readFileSync } from "node:fs";
import { isCheck, savePass, treeHash } from "./passes";

export function verdict(exitCode: number, ms: number, budgetMs: number): string | null {
  if (exitCode !== 0) return null;
  return ms > budgetMs
    ? `budget: took ${Math.round(ms)} ms, budget is ${budgetMs} ms. A slow test is a bug: fix or split it.`
    : null;
}

// Extra arguments (a file, -t, --shard) make the command differ from its package.json script.
function isFullRun(name: string, args: string[]): boolean {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  return scripts?.[name] === `bun scripts/budget.ts ${args.join(" ")}`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const [budgetArg, ...cmd] = args;
  const budgetMs = budgetArg === "none" ? Infinity : Number(budgetArg);
  const name = cmd[0]?.startsWith("--save=") ? cmd.shift()?.slice("--save=".length) : undefined;
  if (!(budgetMs > 0) || cmd.length === 0 || (name !== undefined && !isCheck(name))) {
    console.error(
      "usage: bun scripts/budget.ts <ms|none> [--save=typecheck|test] <command> [args...]",
    );
    process.exit(2);
  }
  const before = name && isFullRun(name, args) ? treeHash() : null;
  const start = performance.now();
  const proc = Bun.spawn(cmd, { stdio: ["inherit", "inherit", "inherit"] });
  const exitCode = await proc.exited;
  const failure = verdict(exitCode, performance.now() - start, budgetMs);
  if (name && before && exitCode === 0) {
    const after = treeHash();
    if (after === before) savePass([name], before);
    else if (after === null)
      console.error(
        `budget: the code's fingerprint could not be read, so this ${name} pass is not saved.`,
      );
    else console.error(`budget: files changed during the run, so this ${name} pass is not saved.`);
  }
  if (failure) console.error(failure);
  process.exit(exitCode !== 0 ? exitCode : failure ? 1 : 0);
}
