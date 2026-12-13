import { expect, test } from "bun:test";
import { Glob } from "bun";

// Process launches go through Bun.spawn with an argument array; nothing reaches a shell.
const forbidden: [string, RegExp][] = [
  ["shell option", /\bshell\s*:/],
  ["exec()", /\bexec(Sync)?\s*\(/],
  ["cmd /c", /\bcmd(\.exe)?["',\s]+\/[ck]\b/i],
  ["sh -c", /\b(ba)?sh["',\s]+-c\b/],
  ["string-form spawn", /\bspawn(Sync)?\s*\(\s*["'`]/],
  ["child_process", /child_process/],
  ["Bun shell", /\bBun\.\$|\$`|import\s*\{[^}]*\$[^}]*\}\s*from\s*["']bun["']/],
];

test("bun/ sources never hand a command line to a shell", async () => {
  const hits: string[] = [];
  for await (const file of new Glob("*.ts").scan(import.meta.dir)) {
    if (file === "no-shell.test.ts") continue;
    const source = await Bun.file(`${import.meta.dir}/${file}`).text();
    for (const [name, pattern] of forbidden)
      if (pattern.test(source)) hits.push(`${file}: ${name}`);
  }
  expect(hits).toEqual([]);
});

test("the patterns catch shell use", () => {
  const samples = [
    `spawn("ffmpeg -i x", { shell: true })`,
    `execSync("dir")`,
    `Bun.spawn(["cmd", "/c", name])`,
    `Bun.spawn(["sh", "-c", line])`,
    "Bun.spawnSync(`ffmpeg ${args}`)",
    `import { spawn } from "node:child_process"`,
    "await Bun.$`ls`",
  ];
  for (const sample of samples)
    expect(
      forbidden.some(([, p]) => p.test(sample)),
      sample,
    ).toBe(true);
  expect(forbidden.some(([, p]) => p.test(`Bun.spawn([exe, ...args])`))).toBe(false);
});
