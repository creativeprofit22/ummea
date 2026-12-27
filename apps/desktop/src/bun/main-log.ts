import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { errorText } from "@ummea/agent";
import type { Log } from "./ffmpeg";

// A full disk or a locked file must not fail the action being logged.
export function createLog(file: string): Log {
  return (line) => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
    } catch (error) {
      console.error(`log write failed (${errorText(error)}): ${line}`);
    }
  };
}

export type CrashBox = { type: "error"; title: string; message: string; detail: string };

// Logs a crash and tells the user once; a second error while the box is open is only logged.
export function createCrashReporter(deps: {
  log: Log;
  logFile: string;
  running: () => boolean;
  show: (box: CrashBox) => unknown;
}): (error: unknown) => void {
  let shown = false;
  const notShown = (failure: unknown) =>
    deps.log(`crash message could not be shown: ${errorText(failure)}`);
  return (error) => {
    deps.log(`crashed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    if (shown) return;
    shown = true;
    try {
      const result = deps.show({
        type: "error",
        title: "ummea",
        message: deps.running()
          ? "ummea stopped working and has to close."
          : "ummea couldn't start.",
        detail: `${errorText(error)}\n\nOpen ummea again. If this keeps happening, the details are in ${deps.logFile}`,
      });
      // Read now, not in .catch: Electrobun ends the process before promise callbacks run.
      if (result instanceof Promise && Bun.peek.status(result) === "rejected") {
        result.catch(() => undefined);
        notShown(Bun.peek(result));
      }
    } catch (failure) {
      notShown(failure);
    }
  };
}
