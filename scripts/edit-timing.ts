// Times the edit loop: append a comment to a source file, run each step, restore the file.
// Prints BENCH <name>=<ms> lines for /bench. Usage: bun scripts/edit-timing.ts [file]
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

type Step = { name: string; cmd: string[] };

// Renames only, so a hard kill (bench's time limit) leaves the original or the edit, never a half file.
export async function timeEdit(file: string, steps: Step[]): Promise<string[]> {
  const backup = `${file}.edit-timing.bak`;
  if (existsSync(backup)) {
    renameSync(backup, file);
    console.error(`edit-timing: restored ${file} from a killed run`);
  }
  copyFileSync(file, `${backup}.tmp`);
  renameSync(`${backup}.tmp`, backup);
  const restore = () => existsSync(backup) && renameSync(backup, file);
  const onSigint = () => {
    restore();
    process.exit(130);
  };
  process.on("SIGINT", onSigint);
  try {
    const edited = Buffer.concat([
      readFileSync(backup),
      Buffer.from(`\n// edit-timing ${Date.now()}\n`),
    ]);
    writeFileSync(`${file}.edit-timing.tmp`, edited);
    renameSync(`${file}.edit-timing.tmp`, file);
    const lines: string[] = [];
    const loopStart = performance.now();
    for (const step of steps) {
      const start = performance.now();
      const proc = Bun.spawn(step.cmd, { stdout: "ignore", stderr: "pipe" });
      // Drain stderr while waiting so a chatty step can't fill the pipe and hang.
      const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
      if (code !== 0) {
        const tail = stderr
          .split(/\r?\n/)
          .filter((l) => l.trim())
          .slice(-5)
          .join("\n")
          .slice(-500);
        throw new Error(
          `edit-timing: step "${step.name}" failed with exit code ${code}${tail ? `\n${tail}` : ""}`,
        );
      }
      lines.push(`BENCH ${step.name}Ms=${Math.round(performance.now() - start)}`);
    }
    lines.push(`BENCH editLoopMs=${Math.round(performance.now() - loopStart)}`);
    return lines;
  } finally {
    restore();
    process.off("SIGINT", onSigint);
  }
}

if (import.meta.main) {
  const file = process.argv[2] ?? "packages/core/src/index.ts";
  try {
    const lines = await timeEdit(file, [
      { name: "typecheck", cmd: ["bun", "run", "typecheck"] },
      { name: "test", cmd: ["bun", "test"] },
    ]);
    for (const line of lines) console.log(line);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
