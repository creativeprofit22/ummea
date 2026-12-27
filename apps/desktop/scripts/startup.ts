// Times launcher.exe start → the main view reporting ready (video loaded). Build first:
// `bunx electrobun build --env=dev` in apps/desktop. Prints `BENCH startupMs=<n>` for /bench.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readyTime } from "../src/bun/rpc";

const launcher = join(import.meta.dir, "../build/dev-win-x64/ummea-dev/bin/launcher.exe");
if (!existsSync(launcher)) throw new Error(`no build at ${launcher}; run electrobun build first`);
const readyFile = join(tmpdir(), `ummea-ready-${process.pid}.txt`);
rmSync(readyFile, { force: true });

const started = Date.now();
const app = Bun.spawn([launcher], {
  // Repo tools folder, so the bench never downloads FFmpeg into userData.
  env: {
    ...process.env,
    UMMEA_READY_FILE: readyFile,
    UMMEA_TOOLS_DIR: join(import.meta.dir, "../../../.gg/tools"),
  },
  stdio: ["ignore", "ignore", "ignore"],
});
// app.kill() stops only launcher.exe; the app's own bun process would keep running.
const killTree = () => Bun.spawnSync(["taskkill", "/PID", String(app.pid), "/T", "/F"]);
let readyAt: number;
try {
  while (!existsSync(readyFile) || readFileSync(readyFile, "utf8") === "") {
    if (app.exitCode !== null)
      throw new Error(`launcher exited with code ${app.exitCode} before ready`);
    if (Date.now() - started > 60_000) throw new Error("app never reported ready within 60 s");
    await Bun.sleep(10);
  }
  const marker = readFileSync(readyFile, "utf8");
  // The app quits itself on ready; wait so the next run starts with no app process left.
  let hung = false;
  const stuck = setTimeout(() => {
    hung = true;
    killTree();
  }, 15_000);
  const code = await app.exited;
  clearTimeout(stuck);
  if (hung) throw new Error("app did not quit within 15 s after ready");
  // Before the exit code: a failed marker names the cause, exit code 1 does not.
  readyAt = readyTime(marker);
  if (code !== 0) throw new Error(`launcher exited with code ${code} after ready`);
} finally {
  // Also on timeout or error, so the next bench run starts with no stray app or ready file.
  if (app.exitCode === null) killTree();
  rmSync(readyFile, { force: true });
}
console.log(`BENCH startupMs=${readyAt - started}`);
