import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPolicy, type AgentTool } from "@ummea/agent";
import { createFakeClaudeCode, type FakeTurn } from "@ummea/agent/testing";
import type { Command, Sequence } from "@ummea/core";
import { createAgentTransport } from "./agent-transport";
import { openJournal } from "./journal";
import { pickFrames, runSelfCheck, type SelfCheckOptions } from "./self-check";
import { createVideoTools } from "./video-tools";

const dir = mkdtempSync(join(tmpdir(), "ummea-check-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const PROJECT = id(1);
const SEQ = id(2);
const TRACK = id(3);
const BUILD = id(4);
const CHECK = id(5);
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });

type Span = [from: number, to: number];
const track = (kind: string, spans: Span[], extra: object = {}) => ({
  kind,
  items: spans.map(([from, to]) => ({ range: { in: t(from), out: t(to) } })),
  ...extra,
});
const sequence = (...tracks: object[]) => ({ tracks }) as unknown as Sequence;

describe("pickFrames", () => {
  test("looks just after scene changes, then just before, busiest first", () => {
    // Two items change at 40-42 (one change), one at 100; the hidden and audio tracks don't count.
    const seq = sequence(
      track("graphics", [
        [0, 40],
        [42, 200],
      ]),
      track("graphics", [[100, 200]]),
      track("graphics", [[70, 80]], { hidden: true }),
      track("audio", [[150, 160]]),
    );
    expect(pickFrames(seq, [], 3)).toEqual([0, 44, 199]);
    expect(pickFrames(seq, [], 4)).toEqual([0, 44, 102, 199]);
    expect(pickFrames(seq, [], 6)).toEqual([0, 38, 44, 98, 102, 199]);
    // The rest fills the widest gaps.
    expect(pickFrames(seq, [], 7)).toEqual([0, 38, 44, 98, 102, 150, 199]);
  });

  test("takes the middle of up to four noted ranges, longest first", () => {
    const seq = sequence(track("graphics", [[0, 1000]]));
    const notes = [
      "Frames 100-120, 500: the outline shows corners, up to 9 px off a smooth curve. Fine if meant.",
      "Frames 300-400: item a reaches outside item b while that one changes size 1-2.",
      "Also at frames 600-610, 700-705.",
      "Something else at 800-900.",
    ];
    expect(pickFrames(seq, notes, 6)).toEqual([0, 110, 350, 605, 702, 999]);
    // A fifth range is left out: the next place goes to the widest gap instead.
    expect(pickFrames(seq, notes, 7)).toEqual([0, 110, 350, 605, 702, 850, 999]);
  });

  test("spends at most eight frames on scene changes and never repeats one", () => {
    const cuts = Array.from({ length: 30 }, (_, i): Span => [i * 20, i * 20 + 20]);
    const frames = pickFrames(sequence(track("video", cuts)), []);
    expect(frames).toHaveLength(16);
    expect(new Set(frames).size).toBe(16);
    expect(frames.slice(0, 9)).toEqual([0, 22, 42, 62, 82, 102, 122, 142, 162]);
  });

  test("returns every frame of a short video and none of an empty one", () => {
    expect(pickFrames(sequence(track("graphics", [[0, 3]])), ["Frames 0-9: x"])).toEqual([0, 1, 2]);
    expect(pickFrames(sequence(track("graphics", [[0, 1]])), [])).toEqual([0]);
    expect(pickFrames(sequence(), [])).toEqual([]);
  });
});

const caption = (n: number): Command =>
  ({
    type: "addItem",
    sequenceId: SEQ,
    trackId: TRACK,
    index: 0,
    item: { id: id(n), kind: "caption", range: { in: t(n), out: t(n + 1) }, text: `c${n}` },
  }) as Command;
const call = (name: string, input: Record<string, unknown> = {}, usage?: FakeTurn): FakeTurn => ({
  tool: { name: `mcp__ummea__${name}`, input },
  ...usage,
});
const edit = (n: number) => call("edit_timeline", { commands: [caption(n)] });

function setup(script: readonly FakeTurn[], over: Partial<SelfCheckOptions> = {}) {
  const journal = openJournal(":memory:");
  journal.createProject({
    id: PROJECT,
    name: "Demo",
    assets: [],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        rate: { numerator: 30, denominator: 1 },
        width: 160,
        height: 90,
        audioSampleRate: 48_000,
        tracks: [{ id: TRACK, kind: "caption", items: [] }],
      },
    ],
    activeSequenceId: SEQ,
  });
  const apply = (n: number, actor: "user" | "agent", runId?: string) =>
    journal.apply(PROJECT, {
      baseRevision: journal.load(PROJECT).revision,
      commands: [caption(n)],
      actor,
      label: "edit",
      ...(runId ? { runId } : {}),
    });
  apply(100, "agent", BUILD);
  const built = journal.load(PROJECT).project;

  const context = {
    journal,
    projectId: PROJECT,
    runId: CHECK,
    appDataDir: dir,
    toolsDir: join(dir, "tools"),
    cacheDir: join(dir, "cache"),
    getKey: async () => null,
    log: () => {},
  };
  // The draft render is faked: it fails while `broken.draft` says so.
  const broken = { draft: null as string | null };
  const sheet = { data: "c2hlZXQ=", mimeType: "image/jpeg" as const };
  const fakeDraft = (tool: AgentTool): AgentTool => ({
    ...tool,
    execute: async () =>
      broken.draft
        ? { content: broken.draft, isError: true }
        : { content: "Draft r1. Notes: code notes.", images: [sheet] },
  });
  const tools = createVideoTools({ ...context, fullSizeFrames: true }).map((tool) =>
    tool.name === "render_draft" ? fakeDraft(tool) : tool,
  );
  const fake = createFakeClaudeCode(script);
  const transport = createAgentTransport({
    claudeCode: { executable: "claude", env: {}, cwd: dir },
    log: () => {},
    query: fake.query,
  });
  const cancel = new AbortController();
  const options: SelfCheckOptions = {
    journal,
    projectId: PROJECT,
    sessionId: BUILD,
    checkRunId: CHECK,
    tools,
    policy: createPolicy({ tools, projectId: PROJECT, roots: [dir] }),
    run: transport.run,
    picture: async (_project, frame) => ({ data: `f${frame}`, mimeType: "image/jpeg" }),
    signal: cancel.signal,
    log: () => {},
    ...over,
  };
  const now = () => journal.load(PROJECT).project;
  return { journal, fake, options, built, now, apply, broken, cancel, sheet };
}

describe("runSelfCheck", () => {
  test("carries on the conversation with notes, sheet and numbered frames, and keeps its fixes", async () => {
    const { fake, options, built, now, sheet, journal } = setup([
      edit(10),
      call("export_video"),
      call("generate_image", { prompt: "x" }),
      { text: "Fixed frame 10." },
    ]);
    expect(await runSelfCheck(options)).toMatchObject({
      stop: "done",
      text: "Fixed frame 10.",
      error: null,
      edits: "kept",
      turns: 4,
    });
    expect(now()).not.toEqual(built);

    expect(fake.runs).toHaveLength(1);
    const run = fake.runs[0]!;
    expect(run.options).toMatchObject({ resume: BUILD, maxTurns: 15 });
    expect(run.prompt).toContain("Draft r1. Notes: code notes.");
    expect(run.prompt).toContain("render_draft with blur: true");
    expect(run.prompt).toContain("raise the project style's motion.blurSamples");
    const named = [...run.prompt.matchAll(/^Frame (\d+), full size:$/gm)].map((m) => m[1]);
    expect(named).toHaveLength(16);
    expect(named).toContain("98");
    expect(run.promptImages).toEqual([
      sheet,
      ...named.map((n) => ({ data: `f${n}`, mimeType: "image/jpeg" as const })),
    ]);
    // Refused by name, but still listed: the list must match the build's for the cache.
    expect(run.denied).toEqual(["mcp__ummea__export_video", "mcp__ummea__generate_image"]);
    expect(run.toolResults[1]!.text).toStartWith("export_video is off in this check. Use: ");
    expect(run.tools.map((tool) => tool.name)).toContain("mcp__ummea__export_video");
    // Undone apart from the build.
    const undone = journal.restoreBeforeRun(PROJECT, CHECK, journal.load(PROJECT).revision);
    expect(undone.project).toEqual(built);
  });

  test("a check that finds nothing leaves no edits", async () => {
    const { options, built, now } = setup([{ text: "Nothing broken." }]);
    expect(await runSelfCheck(options)).toMatchObject({ stop: "done", edits: "none" });
    expect(now()).toEqual(built);
  });

  const dear = { usage: { input_tokens: 0, output_tokens: 250_000 } };
  const endings: [string, FakeTurn[], object, Partial<SelfCheckOptions>?][] = [
    ["max_turns", [edit(10), ...Array.from({ length: 15 }, () => call("read_project"))], {}],
    ["max_cost", [edit(10), { text: "Costly.", ...dear }], {}],
    ["max_time", [edit(10), { hang: true }], {}, { maxMs: 300 }],
    ["error", [edit(10), { fail: "Server error" }], { error: "Server error" }],
  ];
  for (const [stop, script, more, over] of endings)
    test(`${stop} puts the finished build back, and one redo returns the edits`, async () => {
      const { journal, options, built, now } = setup(script, over);
      const result = await runSelfCheck(options);
      expect(result).toMatchObject({ stop, edits: "undone", ...more });
      expect(result.error).toBeString();
      expect(now()).toEqual(built);
      const redone = journal.redo(PROJECT, journal.load(PROJECT).revision).project;
      expect(redone.sequences[0]!.tracks[0]!.items.map((item) => item.id)).toEqual([
        id(10),
        id(100),
      ]);
    });

  test("a cancel puts the finished build back", async () => {
    const { options, built, now, cancel } = setup([edit(10), edit(11), { hang: true }]);
    let edits = 0;
    const onTool = () => ++edits === 2 && cancel.abort();
    expect(await runSelfCheck({ ...options, watch: { onTool } })).toMatchObject({
      stop: "aborted",
      error: "Check cancelled.",
      edits: "undone",
    });
    expect(now()).toEqual(built);
  });

  test("a cancel after the agent finished keeps its fixes", async () => {
    const { options, built, now, cancel } = setup([edit(10), { text: "Fixed." }]);
    const run: SelfCheckOptions["run"] = async (request) => {
      const result = await options.run(request);
      cancel.abort();
      return result;
    };
    expect(await runSelfCheck({ ...options, run })).toMatchObject({
      stop: "done",
      error: null,
      edits: "kept",
    });
    expect(now()).not.toEqual(built);
  });

  test("edits that can't be undone are reported after the first error", async () => {
    const { journal, options, built, now } = setup([edit(10), { fail: "Server error" }]);
    const lines: string[] = [];
    const result = await runSelfCheck({
      ...options,
      log: (line) => void lines.push(line),
      journal: {
        ...journal,
        restoreBeforeRun: () => {
          throw new Error("disk full");
        },
      },
    });
    const error = "Server error The check's edits could not be undone: disk full";
    expect(result).toMatchObject({ stop: "error", error, edits: "left" });
    expect(lines.at(-1)).toEndWith(`edits left: ${error}`);
    expect(now()).not.toEqual(built);
  });

  test("fixes that leave a draft that won't render are undone", async () => {
    const { options, built, now, broken } = setup([edit(10), { text: "Fixed." }]);
    const onTool = () => void (broken.draft = "ffmpeg exited 1");
    expect(await runSelfCheck({ ...options, watch: { onTool } })).toMatchObject({
      stop: "error",
      error: "The draft doesn't render: ffmpeg exited 1",
      edits: "undone",
      turns: 2,
    });
    expect(now()).toEqual(built);
  });

  test("nothing is undone when the user edited meanwhile", async () => {
    const { options, now, apply } = setup([edit(10), { fail: "Server error" }]);
    const onTool = () => void apply(20, "user");
    const result = await runSelfCheck({ ...options, watch: { onTool } });
    expect(result).toMatchObject({ stop: "error", edits: "left" });
    expect(now().sequences[0]!.tracks[0]!.items.map((item) => item.id)).toEqual([
      id(20),
      id(10),
      id(100),
    ]);
  });

  test("a user undo counts as an edit", async () => {
    const { journal, options, now } = setup([edit(10), edit(11), { fail: "Server error" }]);
    let first = true;
    const onTool = () => {
      if (!first) return;
      first = false;
      // The check's edit, then the build's own.
      for (let i = 0; i < 2; i++) journal.undo(PROJECT, journal.load(PROJECT).revision);
    };
    const result = await runSelfCheck({ ...options, watch: { onTool } });
    expect(result).toMatchObject({ stop: "error", edits: "left" });
    expect(now().sequences[0]!.tracks[0]!.items.map((item) => item.id)).toEqual([id(11)]);
  });

  test("a draft or picture that fails before the conversation ends the check, not the build", async () => {
    const draft = setup([{ text: "x" }]);
    draft.broken.draft = "ffmpeg exited 1";
    const picture = setup([{ text: "x" }], {
      picture: async () => {
        throw new Error("no frame");
      },
    });
    for (const [{ options, fake, now, built }, error] of [
      [draft, "The draft doesn't render: ffmpeg exited 1"],
      [picture, "no frame"],
    ] as const) {
      expect(await runSelfCheck(options)).toMatchObject({
        stop: "error",
        error,
        edits: "none",
        turns: 0,
      });
      expect(fake.runs).toHaveLength(0);
      expect(now()).toEqual(built);
    }
  });
});
