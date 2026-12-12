// Times launcher.exe start → the main view reporting ready (video loaded). Build first:
// `bunx electrobun build --env=dev` in apps/desktop. Prints `BENCH startupMs=<n>` for /bench.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const launcher = join(import.meta.dir, "../build/dev-win-x64/ummea-dev/bin/launcher.exe");
if (!existsSync(launcher)) throw new Error(`no build at ${launcher}; run electrobun build first`);
const readyFile = join(tmpdir(), `ummea-ready-${process.pid}.txt`);
rmSync(readyFile, { force: true });

const started = Date.now();
const app = Bun.spawn([launcher], {
  env: { ...process.env, UMMEA_READY_FILE: readyFile },
  stdio: ["ignore", "ignore", "ignore"],
});
while (!existsSync(readyFile) || readFileSync(readyFile, "utf8") === "") {
  if (Date.now() - started > 60_000) throw new Error("app never reported ready within 60 s");
  await Bun.sleep(10);
}
const readyAt = Number(readFileSync(readyFile, "utf8"));
// The app quits itself on ready; wait so the next run starts with no app process left.
const stuck = setTimeout(() => app.kill(), 15_000);
await app.exited;
clearTimeout(stuck);
rmSync(readyFile, { force: true });
console.log(`BENCH startupMs=${readyAt - started}`);
