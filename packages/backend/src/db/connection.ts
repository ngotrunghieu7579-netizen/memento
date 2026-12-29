import { lstatSync, writeFileSync } from "node:fs";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";

export type Db = Database.Database;

export interface ConnectionOptions {
  readonly?: boolean;
  /** Do not change a newer library's persistent journal mode on the way to a read-only open. */
  walThroughVersion?: number;
  /** How long to wait on a locked database. Default 5000. Hooks pass less: Claude Code kills them early. */
  busyTimeoutMs?: number;
}

/** Opening SQLite with an orphaned journal can discard the only surviving bytes. */
export class MissingDatabaseError extends Error {
  constructor() {
    super("The database is missing but its journal files are still present.");
    this.name = "MissingDatabaseError";
  }
}

/** SQLite can create, resize and remove companion files even during recovery. */
export function checkDatabaseFiles(file: string): boolean {
  let present = false;
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const entry = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (!entry) continue;
    if (!entry.isFile() || entry.nlink !== 1)
      throw new Error("The database and its journal files must be regular files without links.");
    if (!suffix) present = true;
  }
  return present;
}

/**
 * Opens a SQLite file (or ":memory:") with Kepler's pragmas and sqlite-vec loaded.
 * No migrations here: see db/open.ts.
 */
export function openConnection(file: string, options: ConnectionOptions = {}): Db {
  if (file !== ":memory:" && !checkDatabaseFiles(file) && !options.readonly) {
    if (
      ["-wal", "-shm", "-journal"].some(
        (suffix) => (lstatSync(file + suffix, { throwIfNoEntry: false })?.size ?? 0) > 0,
      ) &&
      !checkDatabaseFiles(file)
    )
      throw new MissingDatabaseError();
    // SQLite inherits the main file's permissions for the WAL and shared memory.
    // Leave existing files and their permissions alone, including a concurrent first open.
    try {
      writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !checkDatabaseFiles(file))
        throw error;
    }
  }
  const db = new Database(file, { readonly: options.readonly ?? false });
  try {
    // Many readers, one writer at a time across processes; writes are short.
    db.pragma(`busy_timeout = ${Math.trunc(options.busyTimeoutMs ?? 5000)}`);
    if (
      !options.readonly &&
      (options.walThroughVersion === undefined ||
        Number(db.pragma("user_version", { simple: true })) <= options.walThroughVersion)
    )
      db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    sqliteVec.load(db);
  } catch (error) {
    // A file that isn't a database fails here. Let it go now, not at garbage collection: on
    // Windows an open handle keeps the recovery screen's Restore from moving the file aside.
    db.close();
    throw error;
  }
  return db;
}
