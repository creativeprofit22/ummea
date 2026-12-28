import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

function userVersion(path: string): number {
  const db = new Database(path, { readonly: true });
  try {
    return db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
  } finally {
    db.close();
  }
}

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

  test("a camera move is set, changed, undone and redone in single steps", () => {
    const j = fresh();
    const glide = (value: number) => ({
      keyframes: [
        { property: "xPermille", frame: 0, value: 0, easing: "easeInOut" },
        { property: "xPermille", frame: 90, value },
      ],
    });
    const film = (baseRevision: number, value: unknown) =>
      j.apply(PROJECT, {
        baseRevision,
        commands: [{ type: "setProperty", target: "sequence", id: SEQ, key: "camera", value }],
        actor: "agent",
        label: "Camera",
      });
    const camera = () => j.load(PROJECT).project.sequences[0]!.camera as unknown;
    film(0, glide(200));
    film(1, glide(-300));
    expect(camera()).toEqual(glide(-300));
    j.undo(PROJECT, 2);
    expect(camera()).toEqual(glide(200));
    j.undo(PROJECT, 3);
    expect(j.load(PROJECT).project).toEqual(project());
    j.redo(PROJECT, 4);
    expect(camera()).toEqual(glide(200));
    j.redo(PROJECT, 5);
    expect(camera()).toEqual(glide(-300));
  });

  test("a focus change is one step, undone exactly", () => {
    const j = fresh();
    const film = (baseRevision: number, value: object) =>
      j.apply(PROJECT, {
        baseRevision,
        commands: [{ type: "setProperty", target: "sequence", id: SEQ, key: "camera", value }],
        actor: "agent",
        label: "Focus",
      });
    const camera = () => j.load(PROJECT).project.sequences[0]!.camera as unknown;
    const pull = {
      zPermille: 100,
      blurPermille: 15,
      keyframes: [
        { property: "focusPermille", frame: 0, value: -300, easing: "easeInOut" },
        { property: "focusPermille", frame: 40, value: 800 },
      ],
    };
    film(0, { zPermille: 100 });
    film(1, pull);
    expect(camera()).toEqual(pull);
    j.undo(PROJECT, 2);
    expect(camera()).toEqual({ zPermille: 100 });
    j.redo(PROJECT, 3);
    expect(camera()).toEqual(pull);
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

    expect(j.redo(PROJECT, 5)).toEqual({ project: afterRun, revision: 6 });
    expect(j.history(PROJECT).map((e) => e.undone)).toEqual([false, false, false, false]);
    expect(() => j.redo(PROJECT, 6)).toThrow(JournalError);
  });

  test("one redo reverses a restore of a three-edit run, and plain undos stay single steps", () => {
    const j = fresh();
    j.apply(PROJECT, { baseRevision: 0, commands: rename("Before"), actor: "user", label: "u1" });
    const beforeRun = j.load(PROJECT).project;
    for (let i = 0; i < 3; i++) {
      const commands = [...addTrack(40 + i), ...rename(`Run ${i}`)];
      j.apply(PROJECT, {
        baseRevision: 1 + i,
        commands,
        actor: "agent",
        runId: "r1",
        label: `a${i}`,
      });
    }
    const afterRun = j.load(PROJECT).project;

    expect(j.restoreBeforeRun(PROJECT, "r1", 4).project).toEqual(beforeRun);
    // An undo after the restore is its own step, redone first.
    expect(j.undo(PROJECT, 5).project).toEqual(project());
    expect(j.redo(PROJECT, 6).project).toEqual(beforeRun);
    expect(j.redo(PROJECT, 7)).toEqual({ project: afterRun, revision: 8 });

    expect(j.undo(PROJECT, 8).revision).toBe(9);
    expect(j.undo(PROJECT, 9).revision).toBe(10);
    expect(j.redo(PROJECT, 10).project.name).toBe("Run 1");
    expect(j.redo(PROJECT, 11).project).toEqual(afterRun);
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
    expect(j.redo(PROJECT, 3).project).toEqual(withUserEdit);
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
    first.createProject(project());
    first.apply(PROJECT, { baseRevision: 0, commands: rename("Saved"), actor: "user", label: "A" });
    first.close();
    expect(userVersion(path)).toBe(4);

    // Re-running migration 1 would fail on the existing tables, so a clean open proves none ran.
    const second = openJournal(path);
    expect(second.load(PROJECT)).toEqual({ project: { ...project(), name: "Saved" }, revision: 1 });
    expect(second.undo(PROJECT, 1).project).toEqual(project());
    second.close();
    expect(userVersion(path)).toBe(4);
  });

  test("undo of a corrupt entry names the entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-journal-"));
    temps.push(dir);
    const path = join(dir, "ummea.db");
    const j = journal(path);
    j.createProject(project());
    const { seq } = j.apply(PROJECT, {
      baseRevision: 0,
      commands: rename("A"),
      actor: "user",
      label: "A",
    });
    const db = new Database(path);
    db.run("UPDATE entries SET inverse = '{}' WHERE seq = ?", [seq]);
    db.close();

    let error: unknown;
    try {
      j.undo(PROJECT, 1);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(JournalError);
    expect((error as JournalError).code).toBe("corrupt_entry");
    expect((error as JournalError).message).toContain(`Journal entry ${seq} is unreadable`);
  });

  test("listProjects returns the most recently opened first, with folder and name", async () => {
    const j = journal();
    j.createProject(project(), "C:/p/demo");
    await Bun.sleep(2);
    j.createProject({ ...project(), id: id(98), name: "Second" });
    expect(j.listProjects(10).map((p) => p.name)).toEqual(["Second", "Demo"]);
    await Bun.sleep(2);
    j.markOpened(PROJECT);
    const [top] = j.listProjects(1);
    expect(top).toMatchObject({ id: PROJECT, name: "Demo", folder: "C:/p/demo" });
    expect(top!.openedAt).toMatch(/^\d{4}-/);
    expect(() => j.markOpened(id(1))).toThrow(JournalError);
  });

  test("a version 2 file upgrades in place and its projects sort last", () => {
    const dir = mkdtempSync(join(tmpdir(), "ummea-journal-"));
    temps.push(dir);
    const path = join(dir, "ummea.db");
    const first = openJournal(path);
    first.createProject({ ...project(), id: id(97) });
    first.close();
    // Turn it back into a version 2 file, as an older app left it.
    const db = new Database(path);
    db.run("DROP INDEX projects_opened");
    for (const column of ["folder", "created_at", "opened_at"]) {
      db.run(`ALTER TABLE projects DROP COLUMN ${column}`);
    }
    db.run("ALTER TABLE entries DROP COLUMN undo_group");
    db.run("PRAGMA user_version = 2");
    db.close();
    // Re-running migrations 1 or 2 would fail on the existing tables, so only 3 and 4 ran.
    const j = openJournal(path);
    j.createProject(project());
    expect(j.listProjects(10)).toEqual([
      expect.objectContaining({ id: PROJECT }),
      { id: id(97), name: "Demo", folder: null, openedAt: null },
    ]);
    j.close();
    expect(userVersion(path)).toBe(4);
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

describe("journal with split and ripple delete", () => {
  const ASSET = id(1);
  const AUDIO = id(21);
  const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
  const range = (a: number, b: number) => ({ in: t(a), out: t(b) });
  const media = { source: { kind: "asset" as const, assetId: ASSET }, gainMilliDecibels: 0 };
  const transform = {
    positionXPermille: 0,
    positionYPermille: 0,
    scaleXPermille: 1_000,
    scaleYPermille: 1_000,
    rotationMilliDegrees: 0,
    opacityPermille: 1_000,
  };
  const cutProject = (): Project => {
    const p = project();
    p.assets.push({ id: ASSET, name: "clip", path: "clip.mp4", media: "video" });
    const video = (n: number, a: number, b: number, sourceIn: number) => ({
      ...media,
      id: id(n),
      kind: "video" as const,
      range: range(a, b),
      sourceIn: t(sourceIn),
      transform,
    });
    p.sequences[0]!.tracks = [
      {
        id: TRACK,
        kind: "video",
        items: [video(30, 0, 90, 0), video(31, 90, 150, 30)],
        transitions: [
          {
            id: id(40),
            fromItemId: id(30),
            toItemId: id(31),
            kind: "dissolve",
            durationFrames: 10,
          },
        ],
      },
      {
        id: AUDIO,
        kind: "audio",
        items: [{ ...media, id: id(32), kind: "audio", range: range(0, 150), sourceIn: t(0) }],
      },
    ];
    return p;
  };
  const cut: Command[] = [
    { type: "splitItem", sequenceId: SEQ, itemId: id(30), frame: 30 },
    {
      type: "rippleDelete",
      sequenceId: SEQ,
      trackIds: [TRACK, AUDIO],
      startFrame: 60,
      endFrame: 100,
    },
  ];

  test("a split and ripple list is one undo step that restores the exact project", () => {
    const j = journal();
    const original = j.createProject(cutProject()).project;
    const applied = j.apply(PROJECT, {
      baseRevision: 0,
      commands: cut,
      actor: "agent",
      label: "Cut",
    });
    const ends = (p: Project) =>
      p.sequences[0]!.tracks.map((track) => track.items.map((item) => item.range.out.value));
    expect(ends(applied.project)).toEqual([
      [30, 60, 110],
      [60, 110],
    ]);
    expect(j.history(PROJECT)).toHaveLength(1);

    expect(() => j.undo(PROJECT, 0)).toThrow(StaleRevisionError);
    expect(() =>
      j.apply(PROJECT, { baseRevision: 0, commands: cut, actor: "agent", label: "Again" }),
    ).toThrow(StaleRevisionError);

    expect(j.undo(PROJECT, 1)).toEqual({ project: original, revision: 2 });
    expect(j.redo(PROJECT, 2)).toEqual({ project: applied.project, revision: 3 });
    expect(j.history(PROJECT)).toHaveLength(1);
  });

  test("splitting a leader with its followers is one undo step", () => {
    const j = journal();
    const rate = { rateNumerator: 30, rateDenominator: 1 };
    const graphic = (n: number, follow?: { itemId: string }) => ({
      id: id(n),
      kind: "graphics" as const,
      range: { in: { value: 0, ...rate }, out: { value: 60, ...rate } },
      transform,
      layers: [],
      ...(follow && { follow }),
    });
    const start = project();
    start.sequences[0]!.tracks = [
      {
        id: TRACK,
        kind: "graphics",
        items: [graphic(60), graphic(61, { itemId: id(60) }), graphic(62, { itemId: id(61) })],
      },
    ];
    const original = j.createProject(start).project;
    const applied = j.apply(PROJECT, {
      baseRevision: 0,
      commands: [{ type: "splitItem", sequenceId: SEQ, itemId: id(60), frame: 30 }],
      actor: "user",
      label: "Split",
    });
    expect(applied.project.sequences[0]!.tracks[0]!.items).toHaveLength(6);
    expect(j.history(PROJECT)).toHaveLength(1);
    expect(j.undo(PROJECT, 1)).toEqual({ project: original, revision: 2 });
    expect(j.redo(PROJECT, 2)).toEqual({ project: applied.project, revision: 3 });
  });
});

// A frozen save from an earlier build: a core schema change that breaks it needs a migration.
describe("journal saved before the current schemas", () => {
  const fixture = (): {
    project: Project;
    revision: number;
    entries: {
      actor: string;
      run_id: string | null;
      label: string;
      forward: unknown;
      inverse: unknown;
      undone: number;
      at: string;
    }[];
  } => JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "journal-v1.json"), "utf8"));

  function seeded(): { j: Journal; saved: ReturnType<typeof fixture> } {
    const saved = fixture();
    const dir = mkdtempSync(join(tmpdir(), "ummea-journal-"));
    temps.push(dir);
    const path = join(dir, "journal.db");
    openJournal(path).close();
    const db = new Database(path, { strict: true });
    db.run("INSERT INTO projects (id, state, revision) VALUES (?, ?, ?)", [
      saved.project.id,
      JSON.stringify(saved.project),
      saved.revision,
    ]);
    for (const e of saved.entries)
      db.run(
        "INSERT INTO entries (project_id, actor, run_id, label, forward, inverse, undone, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [
          saved.project.id,
          e.actor,
          e.run_id,
          e.label,
          JSON.stringify(e.forward),
          JSON.stringify(e.inverse),
          e.undone,
          e.at,
        ],
      );
    db.close();
    return { j: journal(path), saved };
  }

  test("still loads, undoes every step and redoes back", () => {
    const { j, saved } = seeded();
    const id = saved.project.id;
    expect(j.load(id)).toEqual({ project: saved.project, revision: saved.revision });
    expect(j.history(id)).toHaveLength(saved.entries.length);

    let revision = saved.revision;
    const active = saved.entries.filter((e) => e.undone === 0).length;
    for (let i = 0; i < active; i++) revision = j.undo(id, revision).revision;
    expect(() => j.undo(id, revision)).toThrow(JournalError);
    for (let i = 0; i < saved.entries.length; i++) revision = j.redo(id, revision).revision;
    expect(() => j.redo(id, revision)).toThrow(JournalError);
    for (let i = saved.entries.length; i > active; i--) revision = j.undo(id, revision).revision;
    expect(j.load(id).project).toEqual(saved.project);
  });
});
