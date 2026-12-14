import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command, Project } from "@ummea/core";
import { JournalError, StaleRevisionError, openJournal, type Journal } from "./journal";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const PROJECT = id(99);
const SEQ = id(10);
const TRACK = id(20);

function project(): Project {
  return {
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
        tracks: [{ id: TRACK, kind: "video", items: [] }],
      },
    ],
    activeSequenceId: SEQ,
  };
}

const rename = (name: string): Command[] => [
  { type: "setProperty", target: "project", id: PROJECT, key: "name", value: name },
];
const addTrack = (n: number): Command[] => [
  { type: "addTrack", sequenceId: SEQ, index: 0, track: { id: id(n), kind: "caption", items: [] } },
];

const open: Journal[] = [];
const temps: string[] = [];
function journal(path = ":memory:"): Journal {
  const j = openJournal(path);
  open.push(j);
  return j;
}
afterEach(() => {
  for (const j of open.splice(0)) j.close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fresh(): Journal {
  const j = journal();
  j.createProject(project());
  return j;
}

describe("journal", () => {
  test("apply persists the edit and bumps the revision", () => {
    const j = fresh();
    const result = j.apply(PROJECT, {
      baseRevision: 0,
      commands: rename("Cut 1"),
      actor: "user",
      label: "Rename",
    });
    expect(result.revision).toBe(1);
    expect(j.load(PROJECT)).toEqual({ project: { ...project(), name: "Cut 1" }, revision: 1 });
    expect(j.history(PROJECT)).toMatchObject([
      { seq: result.seq, actor: "user", runId: null, label: "Rename", undone: false },
    ]);
  });

  test("undo and redo round-trip", () => {
    const j = fresh();
    j.apply(PROJECT, { baseRevision: 0, commands: rename("A"), actor: "user", label: "A" });
    j.apply(PROJECT, { baseRevision: 1, commands: addTrack(30), actor: "user", label: "B" });
    const afterB = j.load(PROJECT).project;

    expect(j.undo(PROJECT, 2)).toEqual({ project: { ...project(), name: "A" }, revision: 3 });
    expect(j.undo(PROJECT, 3)).toEqual({ project: project(), revision: 4 });
    expect(() => j.undo(PROJECT, 4)).toThrow(JournalError);
    expect(j.redo(PROJECT, 4).project).toEqual({ ...project(), name: "A" });
    expect(j.redo(PROJECT, 5)).toEqual({ project: afterB, revision: 6 });
    expect(() => j.redo(PROJECT, 6)).toThrow(JournalError);
  });

  test("a new apply clears redo", () => {
    const j = fresh();
    j.apply(PROJECT, { baseRevision: 0, commands: rename("A"), actor: "user", label: "A" });
    j.undo(PROJECT, 1);
    j.apply(PROJECT, { baseRevision: 2, commands: rename("B"), actor: "user", label: "B" });
    expect(() => j.redo(PROJECT, 3)).toThrow(JournalError);
    expect(j.history(PROJECT).map((e) => e.label)).toEqual(["B"]);
  });

  test("a stale baseRevision throws and changes nothing", () => {
    const j = fresh();
    j.apply(PROJECT, { baseRevision: 0, commands: rename("A"), actor: "user", label: "A" });
    const before = j.load(PROJECT);
    const stale = () =>
      j.apply(PROJECT, { baseRevision: 0, commands: rename("B"), actor: "agent", label: "B" });
    expect(stale).toThrow(StaleRevisionError);
    try {
      stale();
    } catch (error) {
      expect(error).toMatchObject({ expected: 0, actual: 1 });
    }
    expect(() => j.undo(PROJECT, 0)).toThrow(StaleRevisionError);
    expect(() => j.redo(PROJECT, 5)).toThrow(StaleRevisionError);
    expect(() => j.restoreBeforeRun(PROJECT, "run", 0)).toThrow(StaleRevisionError);
    expect(j.load(PROJECT)).toEqual(before);
    expect(j.history(PROJECT)).toHaveLength(1);
  });

  test("an invalid edit changes nothing", () => {
    const j = fresh();
    const bad: Command[] = [
      ...rename("A"),
      { type: "removeTrack", sequenceId: SEQ, trackId: id(77) },
    ];
    expect(() =>
      j.apply(PROJECT, { baseRevision: 0, commands: bad, actor: "agent", label: "x" }),
    ).toThrow();
    expect(j.load(PROJECT)).toEqual({ project: project(), revision: 0 });
    expect(j.history(PROJECT)).toEqual([]);
  });

  test("restoreBeforeRun returns the exact pre-run project and is redoable", () => {
    const j = fresh();
    j.apply(PROJECT, { baseRevision: 0, commands: rename("Before"), actor: "user", label: "u1" });
    const beforeRun = j.load(PROJECT).project;
    j.apply(PROJECT, {
      baseRevision: 1,
      commands: addTrack(30),
      actor: "agent",
      runId: "r1",
      label: "a1",
    });
    j.apply(PROJECT, { baseRevision: 2, commands: rename("Mid"), actor: "user", label: "u2" });
    j.apply(PROJECT, {
      baseRevision: 3,
      commands: addTrack(31),
      actor: "agent",
      runId: "r1",
      label: "a2",
    });
    const afterRun = j.load(PROJECT).project;

    expect(j.restoreBeforeRun(PROJECT, "r1", 4)).toEqual({ project: beforeRun, revision: 5 });
    expect(j.history(PROJECT).map((e) => e.undone)).toEqual([false, true, true, true]);
    expect(() => j.restoreBeforeRun(PROJECT, "r1", 5)).toThrow(JournalError);

    let revision = 5;
    for (let i = 0; i < 3; i++) revision = j.redo(PROJECT, revision).revision;
    expect(j.load(PROJECT)).toEqual({ project: afterRun, revision: 8 });
  });

  test("restoreBeforeRun also undoes user edits made after the run started", () => {
    const j = fresh();
    j.apply(PROJECT, {
      baseRevision: 0,
      commands: addTrack(30),
      actor: "agent",
      runId: "r1",
      label: "a1",
    });
    j.apply(PROJECT, { baseRevision: 1, commands: rename("Mine"), actor: "user", label: "u1" });
    const withUserEdit = j.load(PROJECT).project;

    expect(j.restoreBeforeRun(PROJECT, "r1", 2)).toEqual({ project: project(), revision: 3 });
    expect(j.history(PROJECT).map((e) => [e.actor, e.undone])).toEqual([
      ["agent", true],
      ["user", true],
    ]);
    j.redo(PROJECT, 3);
    expect(j.redo(PROJECT, 4).project).toEqual(withUserEdit);
  });

  test("an unknown run errors", () => {
    const j = fresh();
    let error: unknown;
    try {
      j.restoreBeforeRun(PROJECT, "nope", 0);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(JournalError);
    expect((error as JournalError).code).toBe("unknown_run");
  });

  test("reopening a file keeps the state and does not re-run migrations", () => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-journal-"));
    temps.push(dir);
    const path = join(dir, "ummea.db");
    const first = openJournal(path);
    expect(first.applied).toEqual([1, 2]);
    first.createProject(project());
    first.apply(PROJECT, { baseRevision: 0, commands: rename("Saved"), actor: "user", label: "A" });
    first.close();

    const second = journal(path);
    expect(second.applied).toEqual([]);
    expect(second.load(PROJECT)).toEqual({ project: { ...project(), name: "Saved" }, revision: 1 });
    expect(second.undo(PROJECT, 1).project).toEqual(project());
  });

  test("a journal from a newer app version throws", () => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-journal-"));
    temps.push(dir);
    const path = join(dir, "ummea.db");
    const db = new Database(path, { create: true });
    db.run("PRAGMA user_version = 99");
    db.close();
    expect(() => openJournal(path)).toThrow(/version 99/);
  });

  test("a budget is set once per project and keeps its spending across reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-journal-"));
    temps.push(dir);
    const path = join(dir, "ummea.db");
    const first = openJournal(path);
    first.createProject(project());
    expect(first.budget(PROJECT)).toBeNull();
    first.setBudget(PROJECT, 2_000_000);
    first.charge(PROJECT, 300_000);
    first.close();

    const second = journal(path);
    expect(second.budget(PROJECT)).toEqual({ limitMicroUsd: 2_000_000, spentMicroUsd: 300_000 });
    expect(second.charge(PROJECT, 0.4)).toEqual({
      limitMicroUsd: 2_000_000,
      spentMicroUsd: 300_001,
    });
    expect(second.setBudget(PROJECT, 5_000_000).spentMicroUsd).toBe(300_001);
    expect(() => second.charge(PROJECT, -1)).toThrow("0 or more");
    expect(() => second.setBudget(id(1), 1)).toThrow(JournalError);
  });
});
