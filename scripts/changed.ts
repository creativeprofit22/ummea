// Prints the workspace dirs (and scripts) affected by a push. Reads git's pre-push stdin lines.
import { existsSync, readdirSync } from "node:fs";

const everything = (f: string) =>
  f.startsWith("packages/core/") ||
  f === "bun.lock" ||
  f === "package.json" ||
  f.startsWith("tsconfig") ||
  f === ".oxlintrc.json" ||
  f === ".oxfmtrc.json";

// desktop imports @ummea/agent; scripts import apps/desktop/src/bun and load packages/agent at runtime.
const dependents: Record<string, string[]> = {
  "packages/agent": ["apps/desktop", "scripts"],
  "apps/desktop": ["scripts"],
};

export function selectWorkspaces(
  changed: string[],
  workspaces: string[],
  diffFailed: boolean,
): string[] {
  if (diffFailed || changed.some(everything)) return workspaces;
  const hit = new Set(
    workspaces.filter((dir) =>
      changed.some(
        (f) => f.startsWith(`${dir}/`) || (dir === "scripts" && f.startsWith(".githooks/")),
      ),
    ),
  );
  // Dependents of a changed workspace can break too; follow the edges transitively.
  for (const dir of hit) for (const dep of dependents[dir] ?? []) hit.add(dep);
  return workspaces.filter((dir) => hit.has(dir));
}

export function listWorkspaces(): string[] {
  return (
    ["apps", "packages"]
      .filter((root) => existsSync(root))
      .flatMap((root) => readdirSync(root).map((name) => `${root}/${name}`))
      .filter((dir) => existsSync(`${dir}/package.json`))
      // scripts/ has no package.json but its tests decide what every push checks.
      .concat(
        existsSync("scripts") && readdirSync("scripts").some((f) => f.endsWith(".test.ts"))
          ? ["scripts"]
          : [],
      )
  );
}

/** Commits being pushed, from git's pre-push stdin lines; branch deletions are left out. */
export function parsePush(input: string): { local: string; remote: string | null }[] {
  const sha = (value?: string) => (value && !/^0+$/.test(value) ? value : null);
  return input.split("\n").flatMap((line) => {
    const [, localSha, , remoteSha] = line.trim().split(" ");
    const local = sha(localSha);
    return local ? [{ local, remote: sha(remoteSha) }] : [];
  });
}

if (import.meta.main) {
  const files = new Set<string>();
  let diffFailed = false;
  // Fail safe: an undiffable range (e.g. unfetched remote sha) means check everything.
  const diff = (range: string) => {
    const out = Bun.spawnSync(["git", "diff", "--name-only", range]);
    if (out.exitCode !== 0) {
      diffFailed = true;
      console.error(`changed.ts: could not diff ${range}; checking all workspaces`);
      return;
    }
    for (const f of out.stdout.toString().split("\n").filter(Boolean)) files.add(f);
  };

  const input = process.stdin.isTTY ? "" : await Bun.stdin.text();
  for (const { local, remote } of parsePush(input)) {
    diff(remote ? `${remote}..${local}` : `origin/main...${local}`);
  }
  if (!input.trim()) diff("origin/main...HEAD");

  console.log(selectWorkspaces([...files], listWorkspaces(), diffFailed).join("\n"));
}
