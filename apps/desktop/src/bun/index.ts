import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserView, BrowserWindow, Utils } from "electrobun/main";
import type { ShellRPC, ViewReady } from "../shared/rpc-schema";
import { createRunManager } from "./agent-runs";
import { createAgentTransport } from "./agent-transport";
import { soundMeasurer } from "./clip-sound";
import { createClaudeCode, type ClaudeCode } from "./claude-code";
import { errorText } from "@ummea/agent";
import { DEFAULT_BUILD } from "@ummea/core";
import { chooseEncoder, loadSettings, probeMedia, toolsFor } from "./ffmpeg";
import { openCard } from "./gpu";
import { openJournal } from "./journal";
import { createElevenLabs } from "./elevenlabs";
import { createKie } from "./kie";
import { createCrashReporter, createLog } from "./main-log";
import { createPaidBudget } from "./paid-budget";
import { createProviderNet } from "./provider-net";
import { createProjectStore } from "./projects";
import { claudeAccount, readyMarker, shellBunRPCConfig } from "./rpc";
import { ASSEMBLYAI_KEY, createProviderKeys, createSecrets } from "./secrets";
import { createSoundLibrary } from "./sound-library";
import { createSoundMaker } from "./sound-maker";
import { createStock } from "./stock";

const logFile = join(Utils.paths.userData, "logs", "main.log");
const log = createLog(logFile);
const sinceStart = () => Math.round(performance.now());

// Set by scripts/startup.ts: write the ready time there and quit, for the startup bench.
const readyFile = process.env.UMMEA_READY_FILE;

let windowOpened = false;
const crash = createCrashReporter({
  log,
  logFile,
  running: () => windowOpened,
  // Nobody is there to close the box during the startup bench.
  show: (box) => (readyFile ? undefined : Utils.showMessageBox(box)),
});
// First in line: Electrobun's own handler ends the process.
process.prependListener("uncaughtException", crash);
process.on("unhandledRejection", (reason) => log(`unhandled rejection: ${errorText(reason)}`));

log(`start pid=${process.pid}`);
const journalStart = performance.now();
const journal = openJournal(join(Utils.paths.userData, "ummea.db"));
log(`journal ready in ${Math.round(performance.now() - journalStart)} ms`);
process.on("exit", () => journal.close());

const toolsDir = process.env.UMMEA_TOOLS_DIR ?? join(Utils.paths.userData, "tools");
const projects = createProjectStore({
  journal,
  projectsDir: join(Utils.paths.documents, "ummea"),
  probe: async (path) =>
    probeMedia((await toolsFor(DEFAULT_BUILD, toolsDir)).ffprobe, path, { log }),
  measureSound: soundMeasurer(toolsDir, log),
  log,
});

// Created on first use; a missing pinned binary logs a line and is retried next time.
// UMMEA_CLAUDE_DIR: a separate login folder, for trying sign-in without touching the real one.
const claudeDir = process.env.UMMEA_CLAUDE_DIR ?? Utils.paths.userData;
let claudeCode: Promise<ClaudeCode> | null = null;
const claude = () =>
  (claudeCode ??= createClaudeCode({ userDataDir: claudeDir }).catch((error: Error) => {
    claudeCode = null;
    log(`claude code unavailable: ${error.message}`);
    throw error;
  }));

const secrets = createSecrets();
// One provider net for stock, kie.ai and ElevenLabs.
const net = createProviderNet({ log });
const account = claudeAccount({
  claude,
  // UMMEA_NO_BROWSER: test runs show the link without opening a browser tab.
  openUrl: (url) => (process.env.UMMEA_NO_BROWSER ? false : Utils.openExternal(url)),
  signInDone: (result) => rpc.send.claudeSignInDone(result),
  statusChanged: (status) => rpc.send.claudeStatusChanged(status),
  log,
});
const cacheDir = join(Utils.paths.userData, "cache");
const library = createSoundLibrary({
  dir: join(Utils.paths.userData, "sounds"),
  toolsDir,
  cacheDir,
  log,
});
process.on("exit", () => library.close());
// One budget guard and one kie.ai client, so pictures and sounds see each other's running jobs.
const paid = createPaidBudget(journal);
const kie = createKie({ net, secrets, budget: paid, log });
const sounds = createSoundMaker({
  dir: join(Utils.paths.userData, "sounds", "jobs"),
  kie,
  eleven: createElevenLabs({ net, secrets }),
  budget: paid,
  library,
  toolsDir,
  log,
});
const runs = createRunManager({
  journal,
  projects,
  transport: async () => createAgentTransport({ claudeCode: await claude(), log }),
  toolsContext: {
    appDataDir: Utils.paths.userData,
    toolsDir,
    cacheDir,
    getKey: () => secrets.get(ASSEMBLYAI_KEY),
    stock: createStock({ net, secrets, log }),
    kie,
    library,
    sounds,
    paid,
  },
  send: (event) => rpc.send.runEvent(event),
  signInUsed: account.signInUsed,
  log,
});

function finishStartupBench(ready: ViewReady): void {
  if (!readyFile) return;
  writeFileSync(readyFile, readyMarker(ready, Date.now()));
  Utils.quit(ready.videoOk ? 0 : 1);
}

const rpc = BrowserView.defineRPC<ShellRPC>(
  shellBunRPCConfig({
    sampleVideo: () => ({
      url: "views://main/sample.mp4",
    }),
    account,
    projects,
    mediaImported: (event) => rpc.send.mediaImported(event),
    runs,
    keys: createProviderKeys({ secrets, log }),
    log,
    onReady: (ready) => {
      log(`window ready in ${sinceStart()} ms (view ${Math.round(ready.ms)} ms)`);
      log(ready.videoOk ? "video ok" : `video failed: ${ready.error ?? "unknown"}`);
      // UMMEA_GPU_CHECK: proves the built app can use the graphics card; a failure logs itself.
      if (process.env.UMMEA_GPU_CHECK === "1") openCard({ log }).catch(() => {});
      finishStartupBench(ready);
    },
    onViewError: (error) => finishStartupBench({ ms: 0, videoOk: false, error }),
  }),
);

new BrowserWindow({
  title: "ummea",
  url: "views://main/index.html",
  frame: { x: 120, y: 80, width: 900, height: 600 },
  rpc,
});
windowOpened = true;
log(`window opened in ${sinceStart()} ms`);

// Paid sounds that were still being made when the app last closed.
if (!readyFile) sounds.resume();

// Encoder probe runs off the startup path; the pinned FFmpeg is fetched here on first launch.
const settings = loadSettings(join(Utils.paths.userData, "settings.json"), log);
chooseEncoder({ settings, toolsDir, log }).catch((error: Error) =>
  log(`encoder choice failed: ${error.message}`),
);
