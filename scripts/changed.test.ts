import { expect, test } from "bun:test";
import { selectWorkspaces } from "./changed";

const all = ["apps/desktop", "packages/core", "packages/core-extra"];

test("root triggers select every workspace", () => {
  for (const f of [
    "packages/core/src/index.ts",
    "bun.lock",
    "package.json",
    "tsconfig.base.json",
    ".oxlintrc.json",
    ".oxfmtrc.json",
  ]) {
    expect(selectWorkspaces([f], all, false)).toEqual(all);
  }
});

test("a failed diff selects every workspace", () => {
  expect(selectWorkspaces([], all, true)).toEqual(all);
});

test("a single workspace change selects only that workspace", () => {
  expect(selectWorkspaces(["apps/desktop/src/main.ts"], all, false)).toEqual(["apps/desktop"]);
});

test("docs-only changes select nothing", () => {
  expect(selectWorkspaces(["README.md", "AGENTS.md"], all, false)).toEqual([]);
});

test("a sibling with a shared prefix is not core", () => {
  expect(selectWorkspaces(["packages/core-extra/src/x.ts"], all, false)).toEqual([
    "packages/core-extra",
  ]);
});

test("script or hook changes select scripts", () => {
  const withScripts = [...all, "scripts"];
  expect(selectWorkspaces(["scripts/changed.ts"], withScripts, false)).toEqual(["scripts"]);
  expect(selectWorkspaces([".githooks/pre-push"], withScripts, false)).toEqual(["scripts"]);
});
