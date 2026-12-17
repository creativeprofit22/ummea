import { describe, expect, test } from "bun:test";
import { createPolicy, defineTool, runAgent, type AskRequest } from "@ummea/agent";
import { createFakeClaudeCode, type FakeTurn } from "@ummea/agent/testing";
import type { Project } from "@ummea/core";
import { z } from "zod";
import { journaledTool } from "./agent-tools";
import { openJournal } from "./journal";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const PROJECT = id(99);
const SEQ = id(10);
const APP_DATA = "C:/Users/me/AppData/ummea";
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });

const start: Project = {
  id: PROJECT,
  name: "Demo",
  assets: [],
  sequences: [
    {
      id: SEQ,
      name: "Main",
      rate: { numerator: 30, denominator: 1 },
      width: 1920,
      height: 1080,
      audioSampleRate: 48_000,
      tracks: [],
    },
  ],
  activeSequenceId: SEQ,
};

describe("journaled agent tools", () => {
  test("a scripted 20-step local editing session asks nothing and undoes in one step", async () => {
    const journal = openJournal(":memory:");
    journal.createProject(start);
    // Record the state after every journaled write to check each undo step against it.
    const states: Project[] = [start];
    const recording: typeof journal = {
      ...journal,
      apply: (projectId, edit) => {
        const done = journal.apply(projectId, edit);
        states.push(structuredClone(done.project));
        return done;
      },
    };
    const target = { journal: recording, projectId: PROJECT, runId: "run-1" };
    const uuid = z.uuid();
    const frame = z.int().nonnegative();
    const tools = [
      journaledTool(target, {
        name: "add_track",
        description: "Add a caption track.",
        parameters: z.object({ trackId: uuid }),
        toCommands: ({ trackId }) => [
          {
            type: "addTrack",
            sequenceId: SEQ,
            index: 0,
            track: { id: trackId, kind: "caption", items: [] },
          },
        ],
      }),
      journaledTool(target, {
        name: "add_caption",
        description: "Add a caption.",
        parameters: z.object({ trackId: uuid, itemId: uuid, at: frame, text: z.string() }),
        toCommands: ({ trackId, itemId, at, text }, project) => [
          {
            type: "addItem",
            sequenceId: SEQ,
            trackId,
            index:
              project.sequences[0]!.tracks.find((track) => track.id === trackId)?.items.length ?? 0,
            item: { id: itemId, kind: "caption", range: { in: t(at), out: t(at + 30) }, text },
          },
        ],
      }),
      journaledTool(target, {
        name: "move_item",
        description: "Move an item.",
        parameters: z.object({ itemId: uuid, toTrackId: uuid, start: frame }),
        toCommands: ({ itemId, toTrackId, start: at }) => [
          { type: "moveItem", sequenceId: SEQ, itemId, toTrackId, toIndex: 0, start: at },
        ],
      }),
      journaledTool(target, {
        name: "trim_item",
        description: "Trim an item.",
        parameters: z.object({ itemId: uuid, from: frame, to: frame }),
        toCommands: ({ itemId, from, to }) => [
          { type: "trimItem", sequenceId: SEQ, itemId, range: { in: t(from), out: t(to) } },
        ],
      }),
      journaledTool(target, {
        name: "set_property",
        description: "Set a property.",
        parameters: z.object({
          target: z.enum(["project", "sequence", "track", "item"]),
          id: uuid,
          key: z.string(),
          value: z.unknown(),
        }),
        toCommands: (args) => [{ type: "setProperty", ...args }],
      }),
      defineTool({
        name: "draft_render",
        description: "Render a draft.",
        parameters: z.object({ out: z.string() }),
        effect: "read",
        tier: "auto",
        paths: ({ out }) => [out],
        execute: async ({ out }) => `Draft at ${out}.`,
      }),
      defineTool({
        name: "plan",
        description: "Share a plan.",
        parameters: z.object({ steps: z.array(z.string()) }),
        effect: "read",
        tier: "auto",
        execute: async () => "Noted.",
      }),
    ];
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: ["E:/Projects/film", APP_DATA],
      budget: { get: journal.budget, charge: journal.charge },
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });

    const [A, B] = [id(20), id(21)];
    const call = (name: string, input: Record<string, unknown>): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const caption = (n: number, at: number) =>
      call("add_caption", { trackId: A, itemId: id(30 + n), at, text: `Line ${n}` });
    const script: FakeTurn[] = [
      call("plan", { steps: ["add captions", "tidy", "draft"] }),
      call("add_track", { trackId: A }),
      call("add_track", { trackId: B }),
      caption(1, 0),
      caption(2, 30),
      caption(3, 60),
      caption(4, 90),
      caption(5, 120),
      caption(6, 150),
      call("move_item", { itemId: id(31), toTrackId: B, start: 0 }),
      call("move_item", { itemId: id(32), toTrackId: B, start: 300 }),
      call("trim_item", { itemId: id(33), from: 60, to: 80 }),
      call("trim_item", { itemId: id(34), from: 90, to: 100 }),
      call("set_property", { target: "track", id: A, key: "label", value: "Subtitles" }),
      call("set_property", { target: "item", id: id(35), key: "text", value: "Bold line" }),
      call("set_property", { target: "project", id: PROJECT, key: "name", value: "Cut 2" }),
      call("set_property", { target: "sequence", id: SEQ, key: "name", value: "Edit" }),
      call("draft_render", { out: `${APP_DATA}/drafts/run-1.mp4` }),
      caption(7, 200),
      {
        text: "Captions added and a draft is ready.",
        ...call("set_property", { target: "track", id: B, key: "label", value: "Notes" }),
      },
    ];
    expect(script).toHaveLength(20);
    const fake = createFakeClaudeCode(script);

    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: "C:/fake/project",
      system: "You edit videos.",
      prompt: "Add captions.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });

    expect(result.ok).toBe(true);
    expect(asked).toHaveLength(0);
    expect(fake.runs[0]!.denied).toEqual([]);
    expect(fake.runs[0]!.toolResults.filter((r) => r.isError)).toEqual([]);
    const history = journal.history(PROJECT);
    expect(history).toHaveLength(18);
    expect(history.every((entry) => entry.actor === "agent" && entry.runId === "run-1")).toBe(true);
    const end = journal.load(PROJECT);
    expect(end.project.name).toBe("Cut 2");
    expect(states).toHaveLength(19);
    expect(end.project).toEqual(states[18]!);
    // Each tool call is exactly one undo step back to the exact previous state, and redo returns.
    let revision = end.revision;
    for (let k = 17; k >= 0; k--) {
      const undone = journal.undo(PROJECT, revision);
      expect(undone.project).toEqual(states[k]!);
      revision = undone.revision;
    }
    expect(() => journal.undo(PROJECT, revision)).toThrow("Nothing to undo");
    for (let k = 1; k <= 18; k++) {
      const redone = journal.redo(PROJECT, revision);
      expect(redone.project).toEqual(states[k]!);
      revision = redone.revision;
    }
    expect(journal.restoreBeforeRun(PROJECT, "run-1", revision).project).toEqual(start);
    journal.close();
  });

  test("a stale baseRevision fails loudly and keeps the user's edit", async () => {
    const journal = openJournal(":memory:");
    journal.createProject(start);
    const rename = journaledTool(
      { journal, projectId: PROJECT, runId: "run-1" },
      {
        name: "rename",
        description: "Rename the project.",
        parameters: z.object({ name: z.string() }),
        toCommands: ({ name }) => [
          { type: "setProperty", target: "project", id: PROJECT, key: "name", value: name },
        ],
      },
    );
    const ctx = { signal: new AbortController().signal };
    const read = journal.load(PROJECT).revision;
    journal.apply(PROJECT, {
      baseRevision: read,
      commands: [
        { type: "setProperty", target: "project", id: PROJECT, key: "name", value: "Mine" },
      ],
      actor: "user",
      label: "rename",
    });
    const stale = await rename.execute({ name: "Agent", baseRevision: read }, ctx);
    expect(stale).toEqual({
      content: `Project changed: expected revision ${read}, found ${read + 1}. Reload and retry.`,
      isError: true,
    });
    expect(journal.load(PROJECT).project.name).toBe("Mine");
    expect(await rename.execute({ name: "Agent", baseRevision: read + 1 }, ctx)).toBe(
      "Done. Revision 2.",
    );
    expect(await rename.execute({ name: "Latest" }, ctx)).toBe("Done. Revision 3.");
    journal.close();
  });
});
