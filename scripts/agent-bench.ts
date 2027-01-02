// Agent bench: one real video-agent run on a fixed fixture project and brief, through ummea's own
// Claude Code sign-in. Costs real tokens: run by hand only, never from tests or CI.
// Checks the resulting timeline and draft; prints BENCH token counts and costMicroUsd (an estimate
// at API list prices, from packages/agent/src/cost.ts). Exit 1 on a failed check, 2 on setup errors.
// `--check-sign-in` only reports whether Claude Code is signed in (free). Optional first argument:
// another checkout's root to load the agent from (the bench's base); if its exports differ from the
// shapes below, that candidate fails to start.
// `--detail=<name>` runs the BENCH-6 task instead: list the planted differences between a fixed
// project and its reference (.gg/runs/bench-6/), editing nothing; answers are kept under <name>.
import {
  copyFileSync,
  existsSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  detailName,
  parseAnswer,
  readTruth,
  requireFixture,
  RUN_DIR,
  score,
  succeeded,
} from "./detail-score";

// Loaded by path so a base checkout can be run; scripts/ doesn't typecheck desktop code.
type Usage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
};
type RunResult = {
  ok: boolean;
  stop: string;
  error?: string;
  text: string;
  turns: number;
  usage: Usage;
  costMicroUsd: number;
  durationMs: number;
};
type Item = {
  kind: string;
  range: { out: { value: number } };
  text?: string;
  layers?: { kind: string; text?: string }[];
};
type Sequence = {
  id: string;
  rate: { numerator: number; denominator: number };
  tracks: { kind: string; items: Item[] }[];
};
type Project = {
  id: string;
  look?: string;
  assets: { id: string; path: string }[];
  sequences: Sequence[];
  activeSequenceId?: string;
};
type Snapshot = { project: Project; revision: number };
type Journal = {
  load(projectId: string): Snapshot;
  createProject(project: unknown, folder: string): Snapshot;
  budget: unknown;
  charge: unknown;
  close(): void;
};
type ClaudeCode = {
  executable: string;
  env: Record<string, string>;
  cwd: string;
  status(): Promise<{ loggedIn: boolean; subscriptionType: string | null }>;
};

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const checkOnly = args.includes("--check-sign-in");
const detail = detailName(args);
// A mistyped flag must not fall through to the default task, which spends tokens.
if (detail === null) {
  console.error("usage: bun scripts/agent-bench.ts --detail=<name>");
  process.exit(2);
}
const root = resolve(args.find((a) => !a.startsWith("--")) ?? ROOT);
const load = <T>(path: string) => import(join(root, path)) as Promise<T>;
const log = (line: string) => console.error(line);

// The app identifier, which names the userData folder; one source of truth with the keychain.
const { SECRETS_SERVICE } = await load<{ SECRETS_SERVICE: string }>(
  "apps/desktop/src/bun/secrets.ts",
);

// Same folder as the dev app's sign-in (Electrobun userData: app data / identifier / channel).
function claudeDir(): string {
  if (process.env.UMMEA_CLAUDE_DIR) return process.env.UMMEA_CLAUDE_DIR;
  const home = homedir();
  const appData =
    process.platform === "win32"
      ? (process.env.LOCALAPPDATA ?? join(home, "AppData/Local"))
      : process.platform === "darwin"
        ? join(home, "Library/Application Support")
        : (process.env.XDG_DATA_HOME ?? join(home, ".local/share"));
  return join(appData, SECRETS_SERVICE, "dev");
}

const BRIEF =
  'Put clip-a then clip-b back to back on the timeline, lay music.wav under the whole edit, add the title "Bench Day" over the first 2 seconds, then render a draft.';

const detailBrief = (reference: string) =>
  `Compare the draft with the reference video at ${reference}, using compare_reference with elements: true. List every element-level difference you find. Do not edit the project. Answer with one line per difference, exactly: MISS: <seconds> | <x%>,<y%> | <missing|rotation|late|easing|travel|other> where x% and y% are the shape's position in the frame. If there are none, answer: MISS: none`;

const { createClaudeCode } = await load<{
  createClaudeCode(options: { userDataDir: string }): Promise<ClaudeCode>;
}>("apps/desktop/src/bun/claude-code.ts");

const { VIDEO_AGENT_PROMPT, formatUsd, errorText } = await load<{
  VIDEO_AGENT_PROMPT: string;
  formatUsd(micro: number): string;
  errorText(error: unknown): string;
}>("packages/agent/src/index.ts");

let claude: ClaudeCode;
try {
  claude = await createClaudeCode({ userDataDir: claudeDir() });
  const status = await claude.status();
  if (!status.loggedIn) {
    console.log("Claude Code is signed out: sign in from the ummea app first.");
    process.exit(checkOnly ? 1 : 2);
  }
  if (checkOnly) {
    console.log(`signed in (${status.subscriptionType ?? "unknown plan"})`);
    process.exit(0);
  }
} catch (error) {
  console.log(`Claude Code isn't usable: ${errorText(error)}`);
  process.exit(checkOnly ? 1 : 2);
}

const { DEFAULT_BUILD, sequenceEndFrame } = await load<{
  DEFAULT_BUILD: string;
  sequenceEndFrame(sequence: Sequence): number;
}>("packages/core/src/index.ts");
const { createAgentTransport } = await load<{
  createAgentTransport(options: { claudeCode: ClaudeCode; log: (line: string) => void }): {
    run(request: Record<string, unknown>): Promise<RunResult>;
  };
}>("apps/desktop/src/bun/agent-transport.ts");
const { openJournal } = await load<{ openJournal(path: string): Journal }>(
  "apps/desktop/src/bun/journal.ts",
);
const { createProjectStore } = await load<{
  createProjectStore(options: Record<string, unknown>): {
    create(name?: string): Snapshot & { folder: string };
    import(projectId: string, paths: string[]): Promise<{ failed: unknown[] }>;
  };
}>("apps/desktop/src/bun/projects.ts");
const { buildRunSetup } = await load<{
  buildRunSetup(options: Record<string, unknown>): { tools: unknown[]; policy: unknown };
}>("apps/desktop/src/bun/agent-runs.ts");
const { probeMedia, runFfmpeg, toolsFor } = await load<{
  probeMedia(ffprobe: string, path: string, options: { log: typeof log }): Promise<unknown>;
  runFfmpeg(
    exe: string,
    args: string[],
    options: { label: string; log: typeof log },
  ): Promise<void>;
  toolsFor(build: string, toolsDir: string): Promise<{ ffmpeg: string; ffprobe: string }>;
}>("apps/desktop/src/bun/ffmpeg.ts");

const toolsDir = join(ROOT, ".gg/tools");
// Missing in older checkouts.
const clipSound = await load<{ soundMeasurer(toolsDir: string, log_: typeof log): unknown }>(
  "apps/desktop/src/bun/clip-sound.ts",
).catch(() => null);
const fixtureDir = join(ROOT, ".gg/tmp/agent-bench");
const files = {
  a: join(fixtureDir, "clip-a.mp4"),
  b: join(fixtureDir, "clip-b.mp4"),
  music: join(fixtureDir, "music.wav"),
};

async function fixtures(ffmpeg: string) {
  mkdirSync(fixtureDir, { recursive: true });
  const video = (graph: string) => [
    "-f",
    "lavfi",
    "-i",
    graph,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
  ];
  const make = async (out: string, args: string[]) => {
    if (existsSync(out)) return;
    await runFfmpeg(ffmpeg, [...args, "-y", out], { label: `fixture ${out}`, log });
  };
  await make(files.a, video("testsrc2=s=1920x1080:r=30:d=6"));
  await make(files.b, video("smptehdbars=s=1920x1080:r=30:d=6"));
  // A 0.1 s tone every 0.5 s: 120 BPM, so analyse_music finds beats.
  await make(files.music, [
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=20",
    "-af",
    "volume='if(lt(mod(t,0.5),0.1),0.8,0)':eval=frame",
    "-ac",
    "2",
  ]);
}

function check(snapshot: Snapshot, appDataDir: string, projectId: string, result: RunResult) {
  const failures: string[] = [];
  if (!result.ok) failures.push(`run did not finish: ${result.stop} ${result.error ?? ""}`.trim());
  const { project, revision } = snapshot;
  const sequence =
    project.sequences.find((s) => s.id === project.activeSequenceId) ?? project.sequences[0];
  if (!sequence) return [...failures, "project has no sequence"];
  const assetOf = (path: string) => project.assets.find((a) => resolve(a.path) === path)?.id;
  const items = sequence.tracks.flatMap((t) => t.items);
  const uses = (kind: string, assetId: string | undefined) =>
    items.some(
      (i) =>
        i.kind === kind && (i as { source?: { assetId?: string } }).source?.assetId === assetId,
    );
  if (!uses("video", assetOf(files.a))) failures.push("no video item uses clip-a");
  if (!uses("video", assetOf(files.b))) failures.push("no video item uses clip-b");
  if (!uses("audio", assetOf(files.music))) failures.push("no audio item uses music.wav");
  const texts = items.flatMap((i) => [i.text ?? "", ...(i.layers ?? []).map((l) => l.text ?? "")]);
  if (!texts.some((t) => /bench day/i.test(t))) failures.push('no title says "Bench Day"');
  const seconds =
    sequenceEndFrame(sequence) / (sequence.rate.numerator / sequence.rate.denominator);
  if (seconds < 8 || seconds > 14) failures.push(`sequence is ${seconds.toFixed(2)} s, not 8-14 s`);
  // The hash says how it was drawn, which the bench can't know. Ranges, notes and part files don't count.
  const whole = new RegExp(`^r${revision}-${sequence.id}-[0-9a-f]{8}\\.mp4$`);
  const drafts = join(appDataDir, "drafts", projectId);
  if (!existsSync(drafts) || !readdirSync(drafts).some((file) => whole.test(file)))
    failures.push(`no draft for the final revision ${revision}`);
  return failures;
}

function checkDetail(snapshot: Snapshot, result: RunResult, compared: boolean, name: string) {
  const failures: string[] = [];
  if (!result.ok) failures.push(`run did not finish: ${result.stop} ${result.error ?? ""}`.trim());
  if (snapshot.revision !== 0) failures.push("the project was edited");
  if (!compared) failures.push("compare_reference with elements never succeeded");
  const answer = result.text ?? "";
  const dir = join(RUN_DIR, "answers", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.txt`), answer);
  const claims = parseAnswer(answer);
  if (claims === null) failures.push("no readable answer");
  const { found, falseNotes } = score(claims ?? [], readTruth());
  console.log(answer);
  console.log(`BENCH foundPlanted=${found.length}`);
  console.log(`BENCH falseNotes=${falseNotes}`);
  return failures;
}

try {
  if (detail) requireFixture();
} catch (error) {
  log(errorText(error));
  process.exit(2);
}

let ffmpeg: { ffmpeg: string; ffprobe: string };
try {
  ffmpeg = await toolsFor(DEFAULT_BUILD, toolsDir);
  if (!detail) await fixtures(ffmpeg.ffmpeg);
} catch (error) {
  log(`FFmpeg setup failed: ${errorText(error)} (run bun scripts/bootstrap-ffmpeg.ts)`);
  process.exit(2);
}

async function main(): Promise<number> {
  const work = mkdtempSync(join(tmpdir(), "ummea-agent-bench-"));
  const appDataDir = join(work, "app");
  mkdirSync(appDataDir, { recursive: true });
  const journal = openJournal(join(appDataDir, "ummea.db"));
  try {
    const projects = createProjectStore({
      journal,
      projectsDir: join(work, "projects"),
      probe: (path: string) => probeMedia(ffmpeg.ffprobe, path, { log }),
      measureSound: clipSound?.soundMeasurer(toolsDir, log),
      log,
    });
    let project: Project;
    let folder: string;
    if (detail) {
      folder = join(work, "projects", "detail");
      mkdirSync(folder, { recursive: true });
      copyFileSync(join(RUN_DIR, "reference.mp4"), join(folder, "reference.mp4"));
      const planted = JSON.parse(readFileSync(join(RUN_DIR, "planted.json"), "utf8"));
      project = journal.createProject(planted, folder).project;
    } else {
      ({ project, folder } = projects.create("Agent bench"));
      const imported = await projects.import(project.id, [files.a, files.b, files.music]);
      if (imported.failed.length > 0) {
        log(`fixture import failed: ${JSON.stringify(imported.failed)}`);
        return 2;
      }
    }
    // createRunManager.start's own setup; the bench runs the transport itself to keep token usage.
    const { tools, policy } = buildRunSetup({
      toolsContext: {
        appDataDir,
        toolsDir,
        cacheDir: join(work, "cache"),
        getKey: async () => null,
      },
      journal,
      projectId: project.id,
      runId: crypto.randomUUID(),
      folder,
      log,
    });
    let compared = false;
    type Tool = { name: string; execute(input: { elements?: boolean }, ctx: unknown): unknown };
    const watched = (tools as Tool[]).map((tool) =>
      detail && tool.name === "compare_reference"
        ? {
            ...tool,
            execute: async (input: { elements?: boolean }, ctx: unknown) => {
              const output = await tool.execute(input, ctx);
              if (input.elements && succeeded(output)) compared = true;
              return output;
            },
          }
        : tool,
    );
    const transport = createAgentTransport({ claudeCode: claude, log });
    const result = await transport.run({
      system: VIDEO_AGENT_PROMPT,
      prompt: detail ? detailBrief(join(folder, "reference.mp4")) : BRIEF,
      tools: watched,
      policy,
    });
    const failures = detail
      ? checkDetail(journal.load(project.id), result, compared, detail)
      : check(journal.load(project.id), appDataDir, project.id, result);
    for (const failure of failures) log(`check failed: ${failure}`);
    const { usage } = result;
    console.log(`BENCH inputTokens=${usage.input}`);
    console.log(`BENCH outputTokens=${usage.output}`);
    console.log(`BENCH cacheReadTokens=${usage.cacheRead}`);
    console.log(`BENCH cacheWriteTokens=${usage.cacheWrite5m + usage.cacheWrite1h}`);
    console.log(`BENCH costMicroUsd=${result.costMicroUsd}`);
    log(
      `agent bench done in ${result.durationMs} ms, ${result.turns} turns, ~${formatUsd(result.costMicroUsd)} USD (estimate), check ${failures.length ? "failed" : "passed"}`,
    );
    return failures.length ? 1 : 0;
  } catch (error) {
    log(`agent bench failed: ${errorText(error)}`);
    return 2;
  } finally {
    journal.close();
    rmSync(work, { recursive: true, force: true });
  }
}

process.exitCode = await main();
