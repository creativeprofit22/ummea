import { Database } from "bun:sqlite";
import type { ProjectSummary } from "../shared/rpc-schema";
import {
  applyCommands,
  commandSchema,
  projectSchema,
  type Command,
  type Project,
} from "@ummea/core";
import { z } from "zod";

export type Actor = "user" | "agent";

export interface HistoryEntry {
  seq: number;
  actor: Actor;
  runId: string | null;
  label: string;
  undone: boolean;
  at: string;
}

// Set once per project, never per run; spending survives restarts.
export interface Budget {
  limitMicroUsd: number;
  spentMicroUsd: number;
}

export interface Snapshot {
  project: Project;
  revision: number;
}

export class StaleRevisionError extends Error {
  readonly expected: number;
  readonly actual: number;

  constructor(expected: number, actual: number) {
    super(`Project changed: expected revision ${expected}, found ${actual}. Reload and retry.`);
    this.name = "StaleRevisionError";
    this.expected = expected;
    this.actual = actual;
  }
}

export class JournalError extends Error {
  readonly code:
    | "unknown_project"
    | "nothing_to_undo"
    | "nothing_to_redo"
    | "unknown_run"
    | "empty"
    | "corrupt_entry";

  constructor(code: JournalError["code"], message: string) {
    super(message);
    this.name = "JournalError";
    this.code = code;
  }
}

// Forward-only. Never edit an applied migration; add a new one instead.
const migrations: readonly { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (json_valid(state)),
  revision INTEGER NOT NULL CHECK (revision >= 0)
) STRICT;

CREATE TABLE entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  actor TEXT NOT NULL CHECK (actor IN ('user', 'agent')),
  run_id TEXT,
  label TEXT NOT NULL,
  forward TEXT NOT NULL CHECK (json_valid(forward)),
  inverse TEXT NOT NULL CHECK (json_valid(inverse)),
  undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
  at TEXT NOT NULL
) STRICT;
CREATE INDEX entries_project ON entries(project_id, seq);
CREATE INDEX entries_run ON entries(project_id, run_id);
`,
  },
  {
    version: 2,
    sql: `
CREATE TABLE budgets (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  limit_micro_usd INTEGER NOT NULL CHECK (limit_micro_usd >= 0),
  spent_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (spent_micro_usd >= 0)
) STRICT;
`,
  },
  {
    version: 3,
    sql: `
ALTER TABLE projects ADD COLUMN folder TEXT;
ALTER TABLE projects ADD COLUMN created_at TEXT;
ALTER TABLE projects ADD COLUMN opened_at TEXT;
CREATE INDEX projects_opened ON projects(opened_at);
`,
  },
  {
    version: 4,
    // Entries undone together (one restore) share a group so one redo brings them all back.
    sql: `ALTER TABLE entries ADD COLUMN undo_group INTEGER;`,
  },
];

function migrate(db: Database): void {
  const latest = migrations.at(-1)?.version ?? 0;
  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
  if (current > latest) {
    throw new Error(
      `Journal schema is version ${current}, but this app only knows up to ${latest}. Update the app.`,
    );
  }
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    db.transaction(() => {
      db.run(migration.sql);
      db.run(`PRAGMA user_version = ${migration.version}`);
    })();
  }
}

interface EntryRow {
  seq: number;
  forward: string;
  inverse: string;
}

export interface Journal {
  createProject(project: Project, folder?: string): Snapshot;
  load(projectId: string): Snapshot;
  /** Stamps the open time and returns the project's folder (null for older projects). */
  markOpened(projectId: string): string | null;
  /** The project's folder (null for older projects), without counting as an open. */
  folder(projectId: string): string | null;
  /** Most recently opened first. */
  listProjects(limit: number): ProjectSummary[];
  apply(
    projectId: string,
    edit: {
      baseRevision: number;
      commands: Command[];
      actor: Actor;
      runId?: string;
      label: string;
    },
  ): Snapshot & { seq: number };
  undo(projectId: string, baseRevision: number): Snapshot;
  /** Redoes the last undo step: one entry, or a whole restoreBeforeRun. */
  redo(projectId: string, baseRevision: number): Snapshot;
  /** Restores the whole project to before the run, user edits after it included; one redo reverses it. */
  restoreBeforeRun(projectId: string, runId: string, baseRevision: number): Snapshot;
  history(projectId: string): HistoryEntry[];
  setBudget(projectId: string, limitMicroUsd: number): Budget;
  /** Null when no budget was ever set; the agent policy then treats the limit as 0. */
  budget(projectId: string): Budget | null;
  charge(projectId: string, microUsd: number): Budget;
  close(): void;
}

export function openJournal(path: string): Journal {
  const db = new Database(path, { create: true, strict: true });
  try {
    db.run("PRAGMA journal_mode = WAL");
    // Edits are small and rare next to rendering, so durability wins.
    db.run("PRAGMA synchronous = FULL");
    db.run("PRAGMA busy_timeout = 5000");
    db.run("PRAGMA foreign_keys = ON");
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }

  const readState = db.query<{ state: string; revision: number }, [string]>(
    "SELECT state, revision FROM projects WHERE id = ?",
  );
  const writeState = db.query<unknown, [string, number, string]>(
    "UPDATE projects SET state = ?, revision = ? WHERE id = ?",
  );
  const projectExists = db.query<unknown, [string]>("SELECT 1 FROM projects WHERE id = ?");
  const markUndone = db.query<unknown, [number, number]>(
    "UPDATE entries SET undone = 1, undo_group = ? WHERE seq = ?",
  );
  const markRedone = db.query<unknown, [number]>(
    "UPDATE entries SET undone = 0, undo_group = NULL WHERE seq = ?",
  );

  // Strict parse, no JSON migrations yet: fixtures/journal-v1.json fails the tests on a breaking schema change; add migrations then.
  const unknownProject = (projectId: string) =>
    new JournalError("unknown_project", `Project ${projectId} does not exist`);
  const requireProject = (projectId: string): void => {
    if (!projectExists.get(projectId)) throw unknownProject(projectId);
  };
  const current = (projectId: string): Snapshot => {
    const row = readState.get(projectId);
    if (!row) throw unknownProject(projectId);
    return { project: projectSchema.parse(JSON.parse(row.state)), revision: row.revision };
  };

  const checked = (projectId: string, baseRevision: number): Snapshot => {
    const snapshot = current(projectId);
    if (snapshot.revision !== baseRevision) {
      throw new StaleRevisionError(baseRevision, snapshot.revision);
    }
    return snapshot;
  };

  const save = (projectId: string, project: Project, revision: number): Snapshot => {
    writeState.run(JSON.stringify(project), revision, projectId);
    return { project, revision };
  };

  const commands = (json: string, seq: number): Command[] => {
    const corrupt = (detail: string) =>
      new JournalError("corrupt_entry", `Journal entry ${seq} is unreadable: ${detail}`);
    let list: unknown;
    try {
      list = JSON.parse(json);
    } catch (error) {
      throw corrupt(error instanceof Error ? error.message : String(error));
    }
    if (!Array.isArray(list)) throw corrupt("not a command list");
    return list.map((command) => {
      const parsed = commandSchema.safeParse(command);
      if (!parsed.success) throw corrupt(z.prettifyError(parsed.error));
      return parsed.data;
    });
  };

  // Undoes active entries newest first, down to and including `fromSeq`, as one redo group.
  const undoFrom = (projectId: string, project: Project, fromSeq: number): Project => {
    const rows = db
      .query<EntryRow, [string, number]>(
        "SELECT seq, forward, inverse FROM entries WHERE project_id = ? AND undone = 0 AND seq >= ? ORDER BY seq DESC",
      )
      .all(projectId, fromSeq);
    for (const row of rows) {
      project = applyCommands(project, commands(row.inverse, row.seq), { replay: true }).project;
      markUndone.run(fromSeq, row.seq);
    }
    return project;
  };

  const newestActiveSeq = (projectId: string): number | null =>
    db
      .query<{ seq: number }, [string]>(
        "SELECT seq FROM entries WHERE project_id = ? AND undone = 0 ORDER BY seq DESC LIMIT 1",
      )
      .get(projectId)?.seq ?? null;

  const readBudget = db.query<{ limit_micro_usd: number; spent_micro_usd: number }, [string]>(
    "SELECT limit_micro_usd, spent_micro_usd FROM budgets WHERE project_id = ?",
  );
  const budget = (projectId: string): Budget | null => {
    const row = readBudget.get(projectId);
    return row ? { limitMicroUsd: row.limit_micro_usd, spentMicroUsd: row.spent_micro_usd } : null;
  };
  const microUsd = (value: number, what: string): number => {
    if (!Number.isFinite(value) || value < 0) throw new Error(`${what} must be 0 or more`);
    // Round up so many tiny charges never add up to less than was spent.
    return Math.ceil(value);
  };

  return {
    createProject: (project, folder) =>
      db
        .transaction(() => {
          const valid = projectSchema.parse(project);
          const now = new Date().toISOString();
          db.query(
            "INSERT INTO projects (id, state, revision, folder, created_at, opened_at) VALUES (?, ?, 0, ?, ?, ?)",
          ).run(valid.id, JSON.stringify(valid), folder ?? null, now, now);
          return { project: valid, revision: 0 };
        })
        .immediate(),

    load: (projectId) => current(projectId),

    markOpened: (projectId) => {
      const row = db
        .query<{ folder: string | null }, [string, string]>(
          "UPDATE projects SET opened_at = ? WHERE id = ? RETURNING folder",
        )
        .get(new Date().toISOString(), projectId);
      if (!row) throw unknownProject(projectId);
      return row.folder;
    },

    folder: (projectId) => {
      const row = db
        .query<{ folder: string | null }, [string]>("SELECT folder FROM projects WHERE id = ?")
        .get(projectId);
      if (!row) throw unknownProject(projectId);
      return row.folder;
    },

    listProjects: (limit) =>
      db
        .query<
          { id: string; name: string; folder: string | null; opened_at: string | null },
          [number]
        >(
          `SELECT id, json_extract(state, '$.name') AS name, folder, opened_at FROM projects
           ORDER BY opened_at DESC NULLS LAST, rowid DESC LIMIT ?`,
        )
        .all(limit)
        .map((row) => ({
          id: row.id,
          name: row.name,
          folder: row.folder,
          openedAt: row.opened_at,
        })),

    apply: (projectId, edit) =>
      db
        .transaction(() => {
          if (edit.commands.length === 0) throw new JournalError("empty", "No commands to apply");
          const base = checked(projectId, edit.baseRevision);
          const result = applyCommands(base.project, edit.commands);
          // A new edit drops the redo branch, as in every editor.
          db.query("DELETE FROM entries WHERE project_id = ? AND undone = 1").run(projectId);
          const row = db
            .query<{ seq: number }, [string, Actor, string | null, string, string, string, string]>(
              `INSERT INTO entries (project_id, actor, run_id, label, forward, inverse, at)
             VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
            )
            .get(
              projectId,
              edit.actor,
              edit.runId ?? null,
              edit.label,
              JSON.stringify(edit.commands),
              JSON.stringify(result.inverse),
              new Date().toISOString(),
            )!;
          return { ...save(projectId, result.project, base.revision + 1), seq: row.seq };
        })
        .immediate(),

    undo: (projectId, baseRevision) =>
      db
        .transaction(() => {
          const base = checked(projectId, baseRevision);
          const seq = newestActiveSeq(projectId);
          if (seq === null) throw new JournalError("nothing_to_undo", "Nothing to undo");
          return save(projectId, undoFrom(projectId, base.project, seq), base.revision + 1);
        })
        .immediate(),

    redo: (projectId, baseRevision) =>
      db
        .transaction(() => {
          const base = checked(projectId, baseRevision);
          // Undone entries are always a suffix; redo the oldest group whole. Pre-v4 rows have no group.
          const group = db
            .query<{ g: number }, [string]>(
              "SELECT COALESCE(undo_group, seq) AS g FROM entries WHERE project_id = ? AND undone = 1 ORDER BY seq ASC LIMIT 1",
            )
            .get(projectId)?.g;
          if (group == null) throw new JournalError("nothing_to_redo", "Nothing to redo");
          const rows = db
            .query<EntryRow, [string, number]>(
              "SELECT seq, forward, inverse FROM entries WHERE project_id = ? AND undone = 1 AND COALESCE(undo_group, seq) = ? ORDER BY seq ASC",
            )
            .all(projectId, group);
          let project = base.project;
          for (const row of rows) {
            project = applyCommands(project, commands(row.forward, row.seq), {
              replay: true,
            }).project;
            markRedone.run(row.seq);
          }
          return save(projectId, project, base.revision + 1);
        })
        .immediate(),

    restoreBeforeRun: (projectId, runId, baseRevision) =>
      db
        .transaction(() => {
          const base = checked(projectId, baseRevision);
          const first = db
            .query<{ seq: number | null }, [string, string]>(
              "SELECT MIN(seq) AS seq FROM entries WHERE project_id = ? AND run_id = ? AND undone = 0",
            )
            .get(projectId, runId)?.seq;
          if (first == null) {
            throw new JournalError("unknown_run", `Run ${runId} has no edits to undo`);
          }
          return save(projectId, undoFrom(projectId, base.project, first), base.revision + 1);
        })
        .immediate(),

    history: (projectId) =>
      db
        .query<
          {
            seq: number;
            actor: Actor;
            run_id: string | null;
            label: string;
            undone: number;
            at: string;
          },
          [string]
        >(
          "SELECT seq, actor, run_id, label, undone, at FROM entries WHERE project_id = ? ORDER BY seq",
        )
        .all(projectId)
        .map((row) => ({
          seq: row.seq,
          actor: row.actor,
          runId: row.run_id,
          label: row.label,
          undone: row.undone === 1,
          at: row.at,
        })),

    setBudget: (projectId, limitMicroUsd) =>
      db
        .transaction(() => {
          requireProject(projectId);
          db.query(
            `INSERT INTO budgets (project_id, limit_micro_usd) VALUES (?, ?)
             ON CONFLICT (project_id) DO UPDATE SET limit_micro_usd = excluded.limit_micro_usd`,
          ).run(projectId, microUsd(limitMicroUsd, "Budget"));
          return budget(projectId)!;
        })
        .immediate(),

    budget,

    charge: (projectId, amount) =>
      db
        .transaction(() => {
          requireProject(projectId);
          db.query(
            `INSERT INTO budgets (project_id, limit_micro_usd, spent_micro_usd) VALUES (?, 0, ?)
             ON CONFLICT (project_id) DO UPDATE SET spent_micro_usd = spent_micro_usd + excluded.spent_micro_usd`,
          ).run(projectId, microUsd(amount, "Charge"));
          return budget(projectId)!;
        })
        .immediate(),

    close: () => db.close(),
  };
}
