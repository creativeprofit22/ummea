import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserView, BrowserWindow, PATHS, Utils } from "electrobun/main";
import type { GpuStatus, ShellRPC } from "../shared/rpc-schema";
import { startGpu } from "./gpu";
import { chooseEncoder, loadSettings } from "./ffmpeg";
import { openJournal } from "./journal";
import { readyMarker, shellBunRPCConfig } from "./rpc";

const logs = join(Utils.paths.userData, "logs");
mkdirSync(logs, { recursive: true });
const log = (line: string) =>
  appendFileSync(join(logs, "main.log"), `${new Date().toISOString()} ${line}\n`);
const sinceStart = () => Math.round(performance.now());

// Set by scripts/startup.ts: write the ready time there and quit, for the startup bench.
const readyFile = process.env.UMMEA_READY_FILE;

log(`start pid=${process.pid}`);
const journalStart = performance.now();
const journal = openJournal(join(Utils.paths.userData, "ummea.db"));
log(`journal ready in ${Math.round(performance.now() - journalStart)} ms`);
process.on("exit", () => journal.close());
let lastGpu: GpuStatus = { state: "starting", adapter: null, error: null };

const rpc = BrowserView.defineRPC<ShellRPC>(
  shellBunRPCConfig({
    sampleVideo: () => ({
      path: join(PATHS.VIEWS_FOLDER, "main", "sample.mp4"),
      url: "views://main/sample.mp4",
    }),
    gpuStatus: () => lastGpu,
    onReady: (ready) => {
      log(`window ready in ${sinceStart()} ms (view ${Math.round(ready.ms)} ms)`);
      log(ready.videoOk ? "video ok" : `video failed: ${ready.error ?? "unknown"}`);
      if (readyFile) {
        writeFileSync(readyFile, readyMarker(ready, Date.now()));
        Utils.quit(ready.videoOk ? 0 : 1);
      }
    },
  }),
);

new BrowserWindow({
  title: "ummea",
  url: "views://main/index.html",
  frame: { x: 120, y: 80, width: 900, height: 600 },
  rpc,
});
log(`window opened in ${sinceStart()} ms`);

void startGpu({
  log,
  report: (status) => {
    lastGpu = status;
    rpc.send.gpuStatus(status);
  },
});

// Encoder probe runs off the startup path; the pinned FFmpeg is fetched here on first launch.
const settings = loadSettings(join(Utils.paths.userData, "settings.json"), log);
const toolsDir = process.env.UMMEA_TOOLS_DIR ?? join(Utils.paths.userData, "tools");
chooseEncoder({ settings, toolsDir, log }).catch((error: Error) =>
  log(`encoder choice failed: ${error.message}`),
);
