import { describe, expect, it } from "bun:test";
import { Glob } from "bun";
import { dirname, join, resolve, sep } from "node:path";

// The engine reaches Claude only through the injected `query`, so shipped source must not touch
// the Agent SDK, the network, the app or the environment.
const srcDir = import.meta.dir;
const shipped: [string, string][] = [];
for await (const rel of new Glob("**/*.ts").scan(srcDir)) {
  if (rel.endsWith(".test.ts")) continue;
  shipped.push([rel, await Bun.file(join(srcDir, rel)).text()]);
}

// Drops block comments and whole-line `//` comments so prose about a ban is not a hit.
const stripComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const BANNED: [string, RegExp][] = [
  ["Agent SDK or Anthropic SDK", /@anthropic-ai/],
  ["network fetch", /\bfetch\s*\(/],
  ["@ummea package", /["']@ummea\//],
  ["electrobun", /["']electrobun/],
  ["node: module", /["']node:/],
  ["bun module", /["']bun(:[a-z]+)?["']/],
  ["process global", /\bprocess\s*(\?\.|\.|\[)/],
];

const importPattern = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;

describe("dependency ban", () => {
  it("finds the package source", () => {
    expect(shipped.map(([rel]) => rel.replaceAll("\\", "/")).sort()).toEqual(
      expect.arrayContaining([
        "run.ts",
        "tool-server.ts",
        "tool.ts",
        "testing/fake-claude-code.ts",
      ]),
    );
  });

  for (const [name, pattern] of BANNED) {
    it(`shipped source has no ${name}`, () => {
      const hits = shipped.filter(([, code]) => pattern.test(stripComments(code)));
      expect(hits.map(([rel]) => rel)).toEqual([]);
    });
  }

  it("imports only zod and files inside the package", () => {
    const hits: string[] = [];
    for (const [rel, code] of shipped) {
      for (const match of stripComments(code).matchAll(importPattern)) {
        const spec = match[1] ?? "";
        const inside =
          spec.startsWith(".") &&
          (resolve(dirname(join(srcDir, rel)), spec) + sep).startsWith(srcDir + sep);
        if (!inside && spec !== "zod") hits.push(`${rel}: ${spec}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("depends on zod only at runtime", async () => {
    const manifest = await Bun.file(join(srcDir, "../package.json")).json();
    expect(Object.keys(manifest.dependencies)).toEqual(["zod"]);
    expect(manifest).not.toHaveProperty("peerDependencies");
    expect(manifest).not.toHaveProperty("optionalDependencies");
  });

  it("the patterns catch what they ban", () => {
    const samples = [
      `import { query } from "@anthropic-ai/claude-agent-sdk";`,
      `await fetch("https://api.anthropic.com")`,
      `import { x } from "@ummea/core";`,
      `import { Utils } from "electrobun/bun";`,
      `import { readFileSync } from "node:fs";`,
      `const key = process.env.KEY;`,
    ];
    for (const sample of samples) {
      expect(
        BANNED.some(([, pattern]) => pattern.test(sample)),
        sample,
      ).toBe(true);
    }
  });
});
