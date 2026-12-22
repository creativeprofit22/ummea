// BENCH-6: one element compare of the planted project against its reference, no model, fresh caches
// (so compareMs covers draft render, both measures, notes and strips). Exit 1 when the text differs
// by a byte from the first run's saved text. Fixture: bun scripts/detail-fixture.ts
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseNotes, readTruth, requireFixture, RUN_DIR, score } from "./detail-score";

// Loaded by path, as agent-bench does: scripts/ doesn't typecheck desktop code.
type Tool = {
  name: string;
  parameters: { parse(input: unknown): unknown };
  execute(input: unknown, ctx: { signal: AbortSignal }): unknown;
};
const load = <T>(path: string) => import(resolve(import.meta.dir, "..", path)) as Promise<T>;
const { openJournal } = await load<{
  openJournal(path: string): {
    createProject(project: unknown, folder: string): unknown;
    close(): void;
  };
}>("apps/desktop/src/bun/journal.ts");
const { createVideoTools } = await load<{
  createVideoTools(ctx: Record<string, unknown>): Tool[];
}>("apps/desktop/src/bun/video-tools.ts");

requireFixture();
const project = JSON.parse(readFileSync(join(RUN_DIR, "planted.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "ummea-detail-notes-"));
const journal = openJournal(":memory:");
try {
  journal.createProject(project, work);
  const reference = join(work, "reference.mp4");
  copyFileSync(join(RUN_DIR, "reference.mp4"), reference);
  const tools = createVideoTools({
    journal,
    projectId: project.id,
    runId: "detail-notes",
    appDataDir: join(work, "app"),
    toolsDir: resolve(import.meta.dir, "../.gg/tools"),
    cacheDir: join(work, "cache"),
    getKey: async () => null,
    log: (line: string) => console.error(line),
    projectFolder: work,
    maxImagesPerRun: 10,
  });
  const tool = tools.find((t) => t.name === "compare_reference")!;
  const started = performance.now();
  const out = (await tool.execute(tool.parameters.parse({ reference, elements: true }), {
    signal: new AbortController().signal,
  })) as string | { content: string; isError?: boolean };
  const ms = Math.round(performance.now() - started);
  if (typeof out !== "string" && out.isError) throw new Error(out.content);
  const text = typeof out === "string" ? out : out.content;
  const saved = join(RUN_DIR, "notes.txt");
  if (!existsSync(saved)) writeFileSync(saved, text);
  const same = readFileSync(saved, "utf8") === text;
  const { found, falseNotes } = score(parseNotes(text), readTruth());
  console.log(text);
  console.log(`found: ${found.join(", ") || "none"}; false notes: ${falseNotes}`);
  console.log(`same bytes as the first run: ${same ? "yes" : "NO"}`);
  console.log(`BENCH compareMs=${ms}`);
  process.exitCode = same ? 0 : 1;
} finally {
  journal.close();
  rmSync(work, { recursive: true, force: true });
}
