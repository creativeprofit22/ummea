import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";

const coreDir = resolve(import.meta.dir, "..");
const appsDir = resolve(coreDir, "../../apps");

const forbiddenPackages = [
  /^electrobun(\/|$)/,
  /^(node:)?child_process$/,
  /^bun:(sqlite|ffi)$/,
  /^(react|react-dom|preact|solid-js|svelte|vue)(\/|$)/,
  /^(styled-components|lit|framer-motion|motion|shadcn)(\/|$)/,
  /^(react|preact|solid)-/,
  /^lucide-/,
  /^@(radix-ui|mui|headlessui|emotion|chakra-ui|mantine|base-ui)\//,
  /^@(vue|sveltejs|solidjs)\//,
  /^@tanstack\/react-/,
];

// Workspace names of every app, so `@ummea/<app>` imports can't bypass the apps/* rule.
const appPackageNames: string[] = [];
if (existsSync(appsDir)) {
  for await (const rel of new Glob("*/package.json").scan(appsDir)) {
    const name = (await Bun.file(join(appsDir, rel)).json()).name;
    if (typeof name === "string" && name) appPackageNames.push(name);
  }
}

function isForbiddenPackage(spec: string): boolean {
  return (
    forbiddenPackages.some((re) => re.test(spec)) ||
    appPackageNames.some((name) => spec === name || spec.startsWith(`${name}/`))
  );
}

const importPattern = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

function forbiddenImports(source: string, fileDir: string): string[] {
  const hits: string[] = [];
  for (const match of source.matchAll(importPattern)) {
    const spec = match[1] ?? "";
    const reachesApps =
      spec.startsWith(".") && (resolve(fileDir, spec) + sep).startsWith(appsDir + sep);
    if (reachesApps || spec.startsWith("apps/") || isForbiddenPackage(spec)) {
      hits.push(spec);
    }
  }
  return hits;
}

describe("packages/core import boundary", () => {
  test("app workspace package names are discovered", () => {
    expect(appPackageNames).toContain("@ummea/desktop");
    for (const name of appPackageNames) expect(name).toStartWith("@ummea/");
  });

  test("the matcher flags forbidden samples", () => {
    const sample = [
      `import { BrowserWindow } from "electrobun/bun";`,
      `import { spawn } from "node:child_process";`,
      `const cp = require("child_process");`,
      `import { Database } from "bun:sqlite";`,
      `import React from "react";`,
      `export * from "../../../apps/desktop/src/index";`,
      `const ui = await import("lucide-react");`,
      `import { Link } from "react-router";`,
      `import { useQuery } from "@tanstack/react-query";`,
      `import { ok } from "./fine";`,
      `import { join } from "node:path";`,
    ].join("\n");
    expect(forbiddenImports(sample, join(coreDir, "src"))).toEqual([
      "electrobun/bun",
      "node:child_process",
      "child_process",
      "bun:sqlite",
      "react",
      "../../../apps/desktop/src/index",
      "lucide-react",
      "react-router",
      "@tanstack/react-query",
    ]);
  });

  test("no core source file imports apps, Electrobun, child_process, bun:sqlite or UI libraries", async () => {
    const violations: string[] = [];
    for await (const rel of new Glob("src/**/*.{ts,tsx}").scan(coreDir)) {
      if (rel.endsWith("boundary.test.ts")) continue;
      const file = join(coreDir, rel);
      const hits = forbiddenImports(await Bun.file(file).text(), resolve(file, ".."));
      violations.push(...hits.map((spec) => `${rel}: ${spec}`));
    }
    expect(violations).toEqual([]);
  });

  test("core package.json declares no forbidden dependencies", async () => {
    const pkg = await Bun.file(join(coreDir, "package.json")).json();
    const deps = Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.peerDependencies,
    });
    expect(deps.filter(isForbiddenPackage)).toEqual([]);
  });
});
