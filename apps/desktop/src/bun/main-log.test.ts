import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCrashReporter, createLog, type CrashBox } from "./main-log";

const dir = mkdtempSync(join(tmpdir(), "ummea-main-log-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("log lines are appended with a time, and the folder is made when missing", () => {
  const file = join(dir, "logs", "main.log");
  const log = createLog(file);
  log("one");
  log("two");
  expect(readFileSync(file, "utf8")).toMatch(/^\d{4}-\S+Z one\n\d{4}-\S+Z two\n$/);
});

test("a log file that can't be written never fails the caller", () => {
  const logged = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const file = join(dir, "taken.log");
    mkdirSync(file);
    expect(() => createLog(file)("lost line")).not.toThrow();
    expect(logged.mock.calls[0]?.[0]).toMatch(/^log write failed \(.+\): lost line$/);
  } finally {
    logged.mockRestore();
  }
});

function reporter(running: boolean, show?: () => unknown) {
  const lines: string[] = [];
  const boxes: CrashBox[] = [];
  const crash = createCrashReporter({
    log: (line) => lines.push(line),
    logFile: "main.log",
    running: () => running,
    show: show ?? ((box) => boxes.push(box)),
  });
  return { crash, lines, boxes };
}

test("a crash is logged and shown once, saying whether the app had started", () => {
  const { crash, lines, boxes } = reporter(false);
  crash(new Error("database disk image is malformed"));
  crash("second");
  expect(lines[0]).toStartWith("crashed: Error: database disk image is malformed");
  expect(lines[1]).toBe("crashed: second");
  expect(boxes).toHaveLength(1);
  expect(boxes[0]!.message).toBe("ummea couldn't start.");
  expect(boxes[0]!.detail).toContain("database disk image is malformed");
  expect(boxes[0]!.detail).toContain("main.log");

  const later = reporter(true);
  later.crash(new Error("x"));
  expect(later.boxes[0]!.message).toBe("ummea stopped working and has to close.");
});

test("a crash message that can't be shown is logged, not thrown", () => {
  const { crash, lines } = reporter(true, () => {
    throw new Error("no display");
  });
  crash(new Error("x"));
  expect(lines.at(-1)).toBe("crash message could not be shown: no display");
});

test("a crash message that fails in a promise is logged before the crash handler returns", () => {
  const { crash, lines } = reporter(true, async () => {
    throw new Error("no display");
  });
  crash(new Error("x"));
  expect(lines.at(-1)).toBe("crash message could not be shown: no display");
});
