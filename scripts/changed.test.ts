import { expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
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

test("a change pulls in the workspaces that depend on it", () => {
  const ws = ["apps/desktop", "packages/agent", "packages/core"];
  expect(selectWorkspaces(["packages/agent/src/cost.ts"], ws, false)).toEqual([
    "apps/desktop",
    "packages/agent",
  ]);
  expect(
    selectWorkspaces(["apps/desktop/src/bun/toolchain.ts"], [...ws, "scripts"], false),
  ).toEqual(["apps/desktop", "scripts"]);
});

test("the dependents map covers every real workspace edge", () => {
  const root = join(import.meta.dir, "..");
  const dirs = ["apps", "packages"].flatMap((top) =>
    readdirSync(join(root, top))
      .map((name) => `${top}/${name}`)
      .filter((dir) => existsSync(join(root, dir, "package.json"))),
  );
  const pkg = (dir: string) => JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
  const byName = new Map(dirs.map((dir) => [pkg(dir).name as string, dir]));
  const edges: [from: string, to: string][] = [];
  for (const dir of dirs) {
    const p = pkg(dir);
    for (const deps of [p.dependencies, p.devDependencies, p.peerDependencies]) {
      for (const name of Object.keys(deps ?? {})) {
        const from = byName.get(name);
        if (from) edges.push([from, dir]);
      }
    }
  }
  // Test files hold made-up example paths, not imports.
  const sources = readdirSync(join(root, "scripts")).filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
  );
  for (const file of sources) {
    const text = readFileSync(join(root, "scripts", file), "utf8");
    // Static `from "../apps/..."` imports and runtime `load("packages/...")` paths.
    for (const m of text.matchAll(/"(?:\.\.\/)?(apps|packages)\/([^/"]+)\//g)) {
      const from = `${m[1]}/${m[2]}`;
      if (dirs.includes(from)) edges.push([from, "scripts"]);
    }
  }
  const all = [...dirs, "scripts"];
  const checked = edges.filter(([from]) => from !== "packages/core");
  expect(checked).toContainEqual(["packages/agent", "apps/desktop"]);
  expect(checked).toContainEqual(["apps/desktop", "scripts"]);
  expect(checked).toContainEqual(["packages/agent", "scripts"]);
  for (const [from, to] of checked) {
    expect(
      selectWorkspaces([`${from}/src/x.ts`], all, false),
      `${to} depends on ${from}: add it to dependents in scripts/changed.ts`,
    ).toContain(to);
  }
});
