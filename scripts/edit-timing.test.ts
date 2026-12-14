import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { timeEdit } from "./edit-timing";

const dir = mkdtempSync(join(tmpdir(), "edit-timing-"));
const file = join(dir, "x.ts");
const original = "export const x = 1;\r\nno trailing newline";
const ok = (name: string) => ({ name, cmd: ["bun", "-e", "0"] });

afterEach(() => rmSync(file, { force: true }));

test("prints BENCH lines and restores the file", async () => {
  writeFileSync(file, original);
  const lines = await timeEdit(file, [ok("typecheck"), ok("test")]);
  expect(lines.map((l) => l.match(/^BENCH (\w+)=\d+$/)?.[1])).toEqual([
    "typecheckMs",
    "testMs",
    "editLoopMs",
  ]);
  expect(readFileSync(file, "utf8")).toBe(original);
});

test("a failing step throws its name and still restores the file", async () => {
  writeFileSync(file, original);
  const fail = { name: "test", cmd: ["bun", "-e", "process.exit(3)"] };
  await expect(timeEdit(file, [ok("typecheck"), fail])).rejects.toThrow(
    'step "test" failed with exit code 3',
  );
  expect(readFileSync(file, "utf8")).toBe(original);
});

test("a backup left by a killed run is restored before timing", async () => {
  writeFileSync(file, "edited by a killed run");
  writeFileSync(`${file}.edit-timing.bak`, original);
  await timeEdit(file, [ok("test")]);
  expect(readFileSync(file, "utf8")).toBe(original);
  expect(existsSync(`${file}.edit-timing.bak`)).toBe(false);
});

test("a failing step's error includes the end of its stderr", async () => {
  writeFileSync(file, original);
  const fail = { name: "test", cmd: ["bun", "-e", "console.error('boom'); process.exit(3)"] };
  await expect(timeEdit(file, [fail])).rejects.toThrow("boom");
  expect(readFileSync(file, "utf8")).toBe(original);
});
