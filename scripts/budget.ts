// Runs a command and fails when it passes but takes longer than its time budget.
// Usage: bun scripts/budget.ts <ms> <command> [args...]
export function verdict(exitCode: number, ms: number, budgetMs: number): string | null {
  if (exitCode !== 0) return null;
  return ms > budgetMs
    ? `budget: took ${Math.round(ms)} ms, budget is ${budgetMs} ms. A slow test is a bug: fix or split it.`
    : null;
}

if (import.meta.main) {
  const [budgetArg, ...cmd] = process.argv.slice(2);
  const budgetMs = Number(budgetArg);
  if (!Number.isFinite(budgetMs) || budgetMs <= 0 || cmd.length === 0) {
    console.error("usage: bun scripts/budget.ts <ms> <command> [args...]");
    process.exit(2);
  }
  const start = performance.now();
  const proc = Bun.spawn(cmd, { stdio: ["inherit", "inherit", "inherit"] });
  const exitCode = await proc.exited;
  const failure = verdict(exitCode, performance.now() - start, budgetMs);
  if (failure) console.error(failure);
  process.exit(exitCode !== 0 ? exitCode : failure ? 1 : 0);
}
