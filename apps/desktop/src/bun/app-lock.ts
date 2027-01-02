// Shows other open copies of the app that this one is running. A saved pid can't: Windows gives a
// closed app's pid to another program. The system drops the lock however the app ends.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export interface AppLock {
  readonly id: string;
  close(): void;
}

// A database nothing refers to is closed by garbage collection, which would drop its lock.
const open = new Set<Database>();

const lockPath = (dir: string, id: string) => join(dir, `${id}.lock`);

export function appLockHeld(dir: string, id: string): boolean {
  const path = lockPath(dir, id);
  if (!existsSync(path)) return false;
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true });
    // Not query(): its cached statement would keep the file open after close().
    db.run("SELECT 1 FROM sqlite_master");
    return false;
  } catch {
    // Busy, or unclear: then its jobs are safer left alone.
    return true;
  } finally {
    db?.close();
  }
}

export function holdAppLock(dir: string): AppLock {
  mkdirSync(dir, { recursive: true });
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".lock") || appLockHeld(dir, file.slice(0, -5))) continue;
    try {
      rmSync(join(dir, file), { force: true });
    } catch {
      // Another app is looking at it; the next start removes it.
    }
  }
  const id = crypto.randomUUID();
  const db = new Database(lockPath(dir, id), { create: true });
  try {
    db.run("PRAGMA journal_mode = MEMORY");
    db.run("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    throw error;
  }
  open.add(db);
  return {
    id,
    close: () => {
      open.delete(db);
      db.close();
    },
  };
}
