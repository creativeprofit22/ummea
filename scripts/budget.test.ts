import { expect, test } from "bun:test";
import { verdict } from "./budget";

test("passes inside the budget and fails over it", () => {
  expect(verdict(0, 9_999, 10_000)).toBeNull();
  expect(verdict(0, 10_001, 10_000)).toContain("budget is 10000 ms");
});

test("a failing command keeps its own failure", () => {
  expect(verdict(1, 99_999, 10_000)).toBeNull();
});

test("the script exits non-zero when the command runs over budget", async () => {
  const run = (ms: string) =>
    Bun.spawn(["bun", "scripts/budget.ts", ms, "bun", "-e", "await Bun.sleep(30)"], {
      stdio: ["ignore", "ignore", "pipe"],
    }).exited;
  expect(await run("1")).toBe(1);
  expect(await run("60000")).toBe(0);
});
