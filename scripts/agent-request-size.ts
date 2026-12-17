// Agent request size: the system prompt plus the tool server's `tools/list` reply, in
// JSON.stringify characters, the same measure as video-tools.test.ts. Prints BENCH lines.
// Optional argument: another checkout's root, to measure that tree (the bench's base).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// Loaded by path so a base checkout can be measured; scripts/ doesn't typecheck desktop code.
type Transport = { onmessage?: (message: unknown) => void; send(message: unknown): Promise<void> };
type Journal = { close(): void };

const root = resolve(process.argv[2] ?? join(import.meta.dir, ".."));
const load = <T>(path: string) => import(join(root, path)) as Promise<T>;
const { VIDEO_AGENT_PROMPT } = await load<{ VIDEO_AGENT_PROMPT: string }>(
  "packages/agent/src/index.ts",
);
const { createToolServer } = await load<{
  createToolServer(options: { name: string; version: string; tools: unknown[] }): {
    connect(transport: Transport): Promise<void>;
  };
}>("packages/agent/src/testing/index.ts");
const { openJournal } = await load<{ openJournal(path: string): Journal }>(
  "apps/desktop/src/bun/journal.ts",
);
const { createVideoTools } = await load<{
  createVideoTools(ctx: Record<string, unknown>): unknown[];
}>("apps/desktop/src/bun/video-tools.ts");

const work = mkdtempSync(join(tmpdir(), "ummea-request-size-"));
const journal = openJournal(":memory:");
try {
  const tools = createVideoTools({
    journal,
    projectId: crypto.randomUUID(),
    runId: "bench",
    appDataDir: work,
    toolsDir: join(work, "tools"),
    cacheDir: join(work, "cache"),
    getKey: async () => null,
    log: () => {},
  });
  const server = createToolServer({ name: "ummea", version: "0.0.0", tools });
  let reply: unknown;
  const transport: Transport = {
    async send(message) {
      reply = message;
    },
  };
  await server.connect(transport);
  transport.onmessage?.({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  await Bun.sleep(0);
  const listed = (reply as { result: { tools: unknown[] } }).result.tools;
  const toolChars = JSON.stringify(listed).length;
  console.log(`BENCH tools=${listed.length}`);
  console.log(`BENCH promptChars=${VIDEO_AGENT_PROMPT.length}`);
  console.log(`BENCH toolListChars=${toolChars}`);
  console.log(`BENCH agentRequestChars=${VIDEO_AGENT_PROMPT.length + toolChars}`);
} finally {
  journal.close();
  rmSync(work, { recursive: true, force: true });
}
