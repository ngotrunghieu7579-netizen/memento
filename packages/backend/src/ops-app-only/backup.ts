// Backups of the database, and restoring one. App-only (the MCP server never imports this
// folder): Claude does not restore the user's data.
//
// A backup is made with SQLite's backup API (better-sqlite3's `db.backup`), never VACUUM or
// VACUUM INTO: memory has a text primary key, so a VACUUM renumbers its rowids and orphans every
// vector in memory_vec, which is keyed by memory.rowid. The backup API copies pages, so the rowids
// and the vectors stay as they are.
//
// Restoring runs the same API the other way, into the live database file while this process (and
// the worker, and any MCP server) still has it open. SQLite takes the write lock for the copy,
// the other connections see the new file when it is done, and nobody has to close anything.
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { type BackupConfig, readConfig, writeBackupConfig } from "../config.js";
import { checkDatabaseFiles, openConnection } from "../db/connection.js";
import { migrate, SCHEMA_VERSION, schemaVersion } from "../db/migrate.js";
import { assertWritable, openStore, type Store, writeTx } from "../db/open.js";
import { DB_FILE } from "../db/paths.js";
import { KeplerError } from "../errors.js";
import { plainError } from "../plain-errors.js";
import {
  hasAssetInventory,
  isWhole,
  plainFile,
  plainFolder,
  prepareAssets,
  snapshotFiles,
} from "./backup-assets.js";
import { reclaim } from "./handoff-storage.js";

export interface BackupInfo {
  /** Absolute path of the backup file. */
  path: string;
  /** When it was made, ISO 8601. */
  time: string;
  size: number;
}

export const restoreBackupInput = z.object({ path: z.string().trim().min(1) });
export type RestoreBackupInput = z.input<typeof restoreBackupInput>;

export const backupSettingsInput = z.object({
  daily: z.boolean().optional(),
  keep: z.number().int().min(1).max(1000).optional(),
});
export type BackupSettingsInput = z.input<typeof backupSettingsInput>;

const DAY_MS = 86_400_000;
const NAME = /^kepler-(\d{8}-\d{6}-\d{3})(?:-(\d+))?\.db$/;

export function backupsDir(dataDir: string): string {
  return join(dataDir, "backups");
}

function stamp(at: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return (
    `${at.getUTCFullYear()}${p(at.getUTCMonth() + 1)}${p(at.getUTCDate())}-` +
    `${p(at.getUTCHours())}${p(at.getUTCMinutes())}${p(at.getUTCSeconds())}-${p(at.getUTCMilliseconds(), 3)}`
  );
}

/** A name nothing uses yet: backups made within the same millisecond get a counter. */
function freshPath(dir: string, at: Date): string {
  for (let n = 0; ; n++) {
    const path = join(dir, `kepler-${stamp(at)}${n === 0 ? "" : `-${n}`}.db`);
    if (
      lstatSync(path, { throwIfNoEntry: false }) ||
      lstatSync(`${path}.assets`, { throwIfNoEntry: false }) ||
      lstatSync(`${path}.partial.assets`, { throwIfNoEntry: false }) ||
      ["-wal", "-shm", "-journal"].some(
        (suffix) =>
          lstatSync(path + suffix, { throwIfNoEntry: false }) ||
          lstatSync(`${path}.partial${suffix}`, { throwIfNoEntry: false }),
      )
    )
      continue;
    try {
      writeFileSync(`${path}.partial`, "", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    if (!lstatSync(path, { throwIfNoEntry: false })) return path;
    removeFile(`${path}.partial`);
  }
}

function removeFile(path: string): void {
  for (const f of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) {
    try {
      rmSync(f, { force: true });
    } catch {
      // Best effort: a locked file (EBUSY on Windows) is not worth failing for.
    }
  }
}

/** The backups in <dataDir>\backups, newest first. */
export function listBackups(dataDir: string): BackupInfo[] {
  const dir = backupsDir(dataDir);
  let names: string[];
  try {
    if (!plainFolder(dir)) return [];
    names = readdirSync(dir).filter((n) => NAME.test(n));
  } catch {
    return [];
  }
  return names
    .flatMap((name) => {
      try {
        const path = join(dir, name);
        if (!plainFile(path)) return [];
        const s = statSync(path);
        const [, stamp = "", counter = "0"] = NAME.exec(name) ?? [];
        return [
          { path, time: s.mtime.toISOString(), size: s.size, stamp, counter: Number(counter) },
        ];
      } catch {
        return [];
      }
    })
    .sort((a, b) => {
      if (a.time !== b.time) return a.time < b.time ? 1 : -1;
      if (a.stamp !== b.stamp) return a.stamp < b.stamp ? 1 : -1;
      return b.counter - a.counter;
    })
    .map(({ path, time, size }) => ({ path, time, size }));
}

/** Also cover interrupted or orphaned asset copies when explicitly purging a file. */
export function backupAssetRoots(dataDir: string): string[] {
  const dir = backupsDir(dataDir);
  if (!plainFolder(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const base = name.replace(/(?:\.partial)?\.assets$/, "");
    return name !== base && NAME.test(base) ? [join(dir, name)] : [];
  });
}

// A database in use may have committed pages outside the main file. A file
// copy would lose those changes, even when the source passes quick_check.
function pendingJournal(file: string) {
  return ["-wal", "-journal"].some((suffix) => {
    const info = lstatSync(file + suffix, { throwIfNoEntry: false });
    return info !== undefined && (!info.isFile() || info.nlink !== 1 || info.size > 0);
  });
}

function snapshotRevision(file: string) {
  if (pendingJournal(file))
    throw new KeplerError(
      "conflict",
      "This backup is in use or has a pending journal. Close the other app and try again.",
    );
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n)
    throw new KeplerError("invalid", "Choose an original backup without links.");
  return `${stat.dev}/${stat.ino}/${stat.size}/${stat.mtimeNs}`;
}

function copySnapshot(
  file: string,
  staging: string,
  copy = (from: string, to: string) => copyFileSync(from, to, constants.COPYFILE_EXCL),
) {
  const before = snapshotRevision(file);
  copy(file, staging);
  if (before !== snapshotRevision(file))
    throw new KeplerError("conflict", "The backup changed during restore. Try again.");
}

function wholeBackup(path: string): boolean {
  try {
    const copy = openConnection(path, { readonly: true });
    try {
      return isWhole(copy, path);
    } finally {
      copy.close();
    }
  } catch {
    return false; // Database only, or unreadable.
  }
}

/**
 * Never let clock skew or equal timestamps discard the snapshot just verified. When that snapshot
 * had to leave files out (`whole` false), the newest backup that has them all stays as well.
 */
function pruneBackups(dataDir: string, keep: number, published: string, whole: boolean): void {
  const others = listBackups(dataDir).filter((b) => b.path !== published);
  const spared = whole ? undefined : others.find((b) => wholeBackup(b.path))?.path;
  for (const b of others.slice(Math.max(0, keep - 1))) {
    if (b.path === spared) continue;
    if (pendingJournal(b.path)) continue;
    removeFile(b.path);
    if (!existsSync(b.path)) removeAssets(b.path);
  }
}
function removeAssets(path: string) {
  const root = `${path}.assets`;
  try {
    if (!plainFolder(root)) return;
    for (const name of readdirSync(root)) {
      if (/^[0-9a-f]{64}(?:\.purged)?$/.test(name) && plainFile(join(root, name)))
        rmSync(join(root, name));
    }
    rmdirSync(root); // Only when empty. Leave unrelated user files alone.
  } catch {
    /* A locked file can be removed later. */
  }
}

export interface BackupOptions {
  /** Verification is now unconditional. Retained for older callers. */
  verify?: boolean;
  /** A restore can start with missing files. Never prune in that case. */
  safety?: boolean;
  now?: Date;
  /** Delete the backups beyond `config.backups.keep`. Default true. */
  prune?: boolean;
}

function expireClaims(db: Store["db"]) {
  if (db.prepare("select 1 from sqlite_master where name='handoff'").get())
    db.exec("update handoff set claim_digest=hex(randomblob(32)) where status='in_progress'");
}

/**
 * Copies the database into <dataDir>\backups\kepler-<stamp>.db with SQLite's backup API, then keeps
 * the newest `config.backups.keep` (default 7). The database is one file (no -wal), plus verified managed assets,
 * written under a temporary name first so a half-written file is never listed or restored.
 * The backup API copies between turns of the event loop, so this is async.
 * `unavailable` names the workspace files that were gone, damaged or unreadable, and so left out.
 */
export async function backupNow(
  store: Store,
  options: BackupOptions = {},
): Promise<{ path: string; unavailable: string[] }> {
  const now = options.now ?? new Date();
  const dir = backupsDir(store.dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!plainFolder(dir))
    throw new KeplerError("invalid", "Choose a local backups folder without links.");
  assertWritable(store);
  const path = freshPath(dir, now);
  const partial = `${path}.partial`;
  let unavailable: string[] = [];
  try {
    const done = await store.db.backup(partial);
    if (done.totalPages === 0 || done.remainingPages !== 0)
      throw new KeplerError("conflict", "Backup interrupted. Try again.");
    let checkPurges: (() => void) | undefined;
    // The copy keeps the source's WAL mode: make it one plain file that can be copied and opened read-only.
    const copy = openConnection(partial);
    try {
      copy.pragma("journal_mode = delete");
      if (schemaVersion(copy) !== SCHEMA_VERSION)
        throw new KeplerError("conflict", "The library changed. Restart Memento.");
      ({ checkPurges, unavailable } = await snapshotFiles(
        copy,
        store.dataDir,
        partial,
        !!options.safety,
      ));
      // A restored snapshot must never revive possession of an old claim.
      expireClaims(copy);
    } finally {
      copy.close();
    }
    checkBackupFile(partial);
    utimesSync(partial, now, now);
    const keep =
      !options.safety && options.prune !== false
        ? readConfig(store.dataDir).backups.keep
        : undefined;
    const publish = () => {
      checkPurges?.();
      const assets = `${path}.assets`;
      if (lstatSync(assets, { throwIfNoEntry: false }))
        throw new KeplerError("conflict", "Another backup appeared. Try again.");
      const hasAssets = existsSync(`${partial}.assets`);
      if (hasAssets) renameSync(`${partial}.assets`, assets);
      try {
        // Unlike rename, publishing a hard link cannot replace another writer's
        // file. The two-link interval is hidden by plainFile in listBackups.
        linkSync(partial, path);
      } catch (error) {
        if (hasAssets) removeAssets(path);
        throw error;
      }
      rmSync(partial);
      if (!plainFile(path)) throw new KeplerError("conflict", "Backup interrupted. Try again.");
      if (keep !== undefined) pruneBackups(store.dataDir, keep, path, !unavailable.length);
    };
    if (checkPurges || keep !== undefined) writeTx(store, publish);
    else publish();
  } catch (error) {
    removeFile(partial);
    removeAssets(partial);
    throw error;
  }
  if (!options.safety && options.prune !== false)
    try {
      reclaim(store);
    } catch {
      /* Incomplete retention information. Retry on the next backup. */
    }
  return { path, unavailable };
}

/**
 * The automatic backup: runs `backupNow` when daily backups are on and the newest backup is older
 * than 24 hours (or there is none). Returns the new backup's path, or null when it did nothing.
 */
export async function backupIfDue(
  store: Store,
  now: Date = new Date(),
): Promise<{ path: string; unavailable: string[] } | null> {
  if (!readConfig(store.dataDir).backups.daily) return null;
  const newest = listBackups(store.dataDir)[0];
  const age = newest ? now.getTime() - Date.parse(newest.time) : Infinity;
  if (newest && age >= 0 && age < DAY_MS) {
    // Older releases stored just the DB. A pre-restore safety snapshot may be
    // missing precisely the files the user recovered. Neither covers today.
    try {
      snapshotRevision(newest.path);
      const copy = openConnection(newest.path, { readonly: true });
      try {
        if (hasAssetInventory(copy, newest.path)) return null;
      } finally {
        copy.close();
      }
    } catch {
      /* Missing inventory or unreadable backup. Publish a verified one. */
    }
  }
  return await backupNow(store, { now });
}

export function backupSettings(store: Pick<Store, "dataDir">): BackupConfig {
  return readConfig(store.dataDir).backups;
}

export function setBackupSettings(store: Store, raw: BackupSettingsInput): BackupConfig {
  const change = backupSettingsInput.parse(raw);
  return writeBackupConfig(store.dataDir, {
    ...(change.daily !== undefined ? { daily: change.daily } : {}),
    ...(change.keep !== undefined ? { keep: change.keep } : {}),
  });
}

const memoryCount = (db: Store["db"]): number =>
  (db.prepare("select count(*) as n from memory").get() as { n: number }).n;

/** A backup that can't be read: a plain sentence, with SQLite's own text kept as `cause` for the log (A-I3). */
function unreadableBackup(error: unknown): KeplerError {
  const damaged = /^SQLITE_(CORRUPT|NOTADB|FORMAT)/.test(
    String((error as { code?: unknown })?.code ?? ""),
  );
  const plain = damaged
    ? new KeplerError(
        "invalid",
        "This backup can't be read: it may be damaged. Choose another one.",
      )
    : plainError(error);
  if (plain.code === "failed")
    return Object.assign(
      new KeplerError("invalid", "This backup can't be read. Choose another one."),
      {
        cause: error,
      },
    );
  plain.cause = error;
  return plain;
}

/** Throws a KeplerError unless `file` is a healthy Kepler database this code can read. Returns its memory count. */
function checkBackupFile(file: string): number {
  snapshotRevision(file);
  let db: ReturnType<typeof openConnection>;
  try {
    db = openConnection(file, { readonly: true });
  } catch (error) {
    throw unreadableBackup(error);
  }
  try {
    const version = schemaVersion(db);
    if (version > SCHEMA_VERSION) {
      throw new KeplerError(
        "invalid",
        "This backup was made by a newer Memento: update Memento first, then restore it.",
      );
    }
    const hasMemory = db
      .prepare("select 1 from sqlite_master where type = 'table' and name = 'memory'")
      .get();
    if (version < 1 || !hasMemory) {
      throw new KeplerError("invalid", "This file is not a Memento backup.");
    }
    const check = db.pragma("quick_check", { simple: true });
    if (check !== "ok") {
      throw Object.assign(
        new KeplerError("invalid", "This backup is damaged. Choose another one."),
        {
          cause: new Error(`quick_check: ${String(check)}`),
        },
      );
    }
    if (db.prepare("pragma foreign_key_check").get())
      throw new KeplerError(
        "invalid",
        "Backup verification found broken references. No cleanup was started.",
      );
    return memoryCount(db);
  } catch (error) {
    if (error instanceof KeplerError) throw error;
    throw unreadableBackup(error);
  } finally {
    db.close();
  }
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const COPY_TRIES = 10;
const COPY_WAIT_MS = 200;

/**
 * Copies the backup file over the live database with the backup API, in one step after the lock
 * is taken. When another process holds the write lock, better-sqlite3 gives up without an error
 * and without copying anything (it reports zero pages), so that is checked: try again a few
 * times, then answer `conflict`.
 */
async function copyOver(file: string, live: string, assertUnchanged: () => void): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const source = new Database(file, { readonly: true, fileMustExist: true });
    try {
      assertUnchanged();
      if (!checkDatabaseFiles(live))
        throw new KeplerError("conflict", "The library moved during restore. Reopen Memento.");
      const done = await source.backup(live, {
        progress: ({ totalPages }) => {
          // The zero-page first step acquires the destination write lock.
          // Recheck here too, including a writer that committed between retries.
          assertUnchanged();
          return totalPages;
        },
      });
      if (done.totalPages > 0 && done.remainingPages === 0) return;
    } finally {
      source.close();
    }
    if (attempt >= COPY_TRIES) {
      throw new KeplerError(
        "conflict",
        "Memento's data is in use by another process. Close Claude Desktop and Claude Code sessions, then try again. Nothing was changed.",
      );
    }
    await sleep(COPY_WAIT_MS);
  }
}

const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

/**
 * Replaces the database with a backup from <dataDir>\backups. The current state is backed up first
 * (and nothing is pruned, so the backup being restored stays). The copy goes into the live file
 * through SQLite's backup API, in one step, so connections that are open keep working; a database
 * that another process is writing to at that moment answers `conflict` and nothing changes.
 * An older schema is migrated on the private staging copy first. Returns the backup of the state it replaced.
 */
export async function restoreBackup(
  store: Store,
  raw: RestoreBackupInput,
): Promise<{ safetyBackup: string }> {
  const { path } = restoreBackupInput.parse(raw);
  assertWritable(store);
  const file = backupInFolder(store.dataDir, path);
  const expected = checkBackupFile(file);

  // Migrate and validate a private copy before writing a single live page.
  const staging = join(store.dataDir, `.restore-${randomUUID()}.db`);
  let safety: { path: string };
  try {
    copySnapshot(file, staging);
    const install = stageRestore(staging, file, store.dataDir);
    const revision = () =>
      `${store.db.pragma("data_version", { simple: true })}/${store.db.prepare("select total_changes()").pluck().get()}`;
    const before = revision();
    safety = await backupNow(store, { prune: false, safety: true });
    assertWritable(store);
    const assertUnchanged = () => {
      if (revision() !== before)
        throw new KeplerError("conflict", "The library changed during restore. Try again.");
    };
    assertUnchanged();
    const undo = install();
    try {
      await copyOver(staging, store.db.name, assertUnchanged);
    } catch (error) {
      undo();
      throw error;
    }
  } finally {
    removeFile(staging);
  }
  const copied = memoryCount(store.db);
  if (copied < expected) {
    throw Object.assign(
      new KeplerError(
        "conflict",
        "The restore didn't finish. Try again; the backup made just before it is in the list.",
      ),
      { cause: new Error(`restore copied ${copied} memories, expected ${expected}`) },
    );
  }
  return { safetyBackup: safety.path };
}

function stageRestore(staging: string, file: string, dataDir: string) {
  if (!checkDatabaseFiles(staging)) throw new KeplerError("invalid", "Missing restore copy.");
  if (process.platform !== "win32") chmodSync(staging, 0o600);
  const db = openConnection(staging);
  try {
    migrate(db);
    if (schemaVersion(db) !== SCHEMA_VERSION)
      throw new KeplerError("invalid", "Incompatible backup.");
    // Older backups may contain claims that still belong to an agent. Never
    // restore their authority or alter the original snapshot in the process.
    expireClaims(db);
    // Smoke-read the tables and derived view used on startup, including old imports.
    db.prepare("select id,display_title from session_display limit 1").get();
    db.prepare("select id,title,body from memory limit 1").get();
    const install = prepareAssets(db, file, dataDir);
    // Windows accepts slash separators. On macOS a backslash is part of the name.
    db.exec(`update session set transcript_path='transcripts/'||id||'.jsonl'
      where transcript_path='transcripts'||char(92)||id||'.jsonl'`);
    db.pragma("journal_mode = delete");
    if (
      db.pragma("quick_check", { simple: true }) !== "ok" ||
      db.prepare("pragma foreign_key_check").get()
    )
      throw new KeplerError("invalid", "Backup verification failed.");
    return install;
  } finally {
    db.close();
  }
}

/** A backup Kepler made, in <dataDir>\backups, or a KeplerError saying to choose one. */
function backupInFolder(dataDir: string, path: string): string {
  const file = isAbsolute(path) ? resolve(path) : null;
  if (
    !file ||
    !NAME.test(basename(file)) ||
    fold(dirname(file)) !== fold(resolve(backupsDir(dataDir)))
  ) {
    throw new KeplerError(
      "invalid",
      "Choose one of the backups Memento made, in its backups folder.",
    );
  }
  if (!existsSync(file)) throw new KeplerError("not_found", "That backup no longer exists.");
  if (!plainFolder(dirname(file)) || !plainFile(file))
    throw new KeplerError("invalid", "Choose an original backup without links.");
  return file;
}

const IN_USE =
  "Memento's data file is in use by another program. Close Claude Desktop and Claude Code, then try again. Nothing was changed.";

/** What a file-system error during a restore says to a person; the raw text is never shown. */
function restoreFailure(error: unknown): KeplerError {
  if (error instanceof KeplerError) return error;
  const code = String((error as { code?: unknown })?.code ?? "");
  if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
    return new KeplerError("conflict", IN_USE);
  }
  if (code === "ENOSPC" || code === "SQLITE_FULL") {
    return new KeplerError(
      "conflict",
      "The disk is full, so the backup couldn't be restored. Free some space, then try again. Nothing was changed.",
    );
  }
  return new KeplerError(
    "invalid",
    "The backup couldn't be restored. Nothing was changed; try another backup.",
  );
}

const recoverySuffixes = ["", "-wal", "-shm", "-journal"];

/** Recovery has no SQLite connection. Refuse a stale prompt or a concurrent
 * repair observed while preparing the replacement, before any file is moved. */
export function guardRecoveryFiles(dataDir: string) {
  const revision = () => {
    try {
      return recoverySuffixes
        .map((suffix) => {
          const info = lstatSync(join(dataDir, DB_FILE) + suffix, {
            bigint: true,
            throwIfNoEntry: false,
          });
          return info
            ? `${info.dev}/${info.ino}/${info.size}/${info.mtimeNs}/${info.ctimeNs}`
            : "-";
        })
        .join("|");
    } catch {
      return null;
    }
  };
  const before = revision();
  return () => {
    if (!before || revision() !== before)
      throw new KeplerError(
        "conflict",
        "Memento's data changed or couldn't be checked. Reopen Memento before restoring.",
      );
  };
}

export interface RestoreIo {
  /** Captured when the recovery screen opened. */
  assertUnchanged?: () => void;
  /** Override file operations to exercise rollback failures in tests. */
  copyFile?: (from: string, to: string) => void;
  rename?: (from: string, to: string) => void;
  /** Removes one file; no error when it isn't there. */
  remove?: (path: string) => void;
}

/**
 * A rollback that couldn't finish (N-1): never "Nothing was changed". Names the kept file, which
 * holds the original data, and how to put it back by hand.
 */
function rollbackFailed(names: string[], mainBack: boolean): KeplerError {
  const [first = ""] = names;
  if (!mainBack) {
    return new KeplerError(
      "failed",
      `Memento couldn't put the original data file back. It is kept as ${first}. Quit Memento and preserve the entire data folder. Do not delete kepler.db-wal, kepler.db-shm or kepler.db-journal. Move any replacement database and its companions to a separate folder. Only rename ${first} to kepler.db with its own matching companion files.`,
    );
  }
  return new KeplerError(
    "failed",
    `The backup couldn't be restored. Your data file is back as kepler.db, but Memento couldn't put back ${names.join(" and ")} beside it, which holds its latest changes. Quit Memento, then rename ${names.map((n) => `${n} to kepler.db${n.slice(n.lastIndexOf("-"))}`).join(" and ")}.`,
  );
}

/**
 * Restores a backup when the database can't be opened at all (the recovery screen). Nothing is
 * deleted: the backup is first copied in beside it as kepler.db.restoring; then kepler.db and its
 * -wal and -shm are moved aside as kepler-unreadable-<stamp>.db (a stale WAL beside the restored
 * file would damage it), the already migrated copy is renamed into place and reopened. If any step fails, the copy is taken out and the moved files are put back, so
 * kepler.db is never partly written (A-I2). If a put-back itself fails, the error names the kept
 * file that holds the original, and never says nothing changed (N-1). A backup from a newer Kepler
 * is refused.
 * Returns the file kept aside.
 */
export function restoreUnreadable(
  dataDir: string,
  raw: RestoreBackupInput,
  now: Date = new Date(),
  io: RestoreIo = {},
): { keptAs: string } {
  const { path } = restoreBackupInput.parse(raw);
  const assertUnchanged = io.assertUnchanged ?? guardRecoveryFiles(dataDir);
  assertUnchanged();
  const file = backupInFolder(dataDir, path);
  checkBackupFile(file);
  const rename = io.rename ?? ((from: string, to: string) => renameSync(from, to));
  const remove = io.remove ?? ((path: string) => rmSync(path, { force: true }));

  const live = join(dataDir, DB_FILE);
  const suffixes = recoverySuffixes;
  const usual = `${live}.restoring`;
  const staging = suffixes.some((s) => lstatSync(usual + s, { throwIfNoEntry: false }))
    ? `${live}.${randomUUID()}.restoring`
    : usual;
  const prefix = join(dataDir, `kepler-unreadable-${stamp(now)}`);
  let keptAs = `${prefix}.db`;
  for (
    let n = 1;
    suffixes.some((suffix) => lstatSync(keptAs + suffix, { throwIfNoEntry: false }));
    n++
  )
    keptAs = `${prefix}-${n}.db`;
  let install: ReturnType<typeof stageRestore>;
  try {
    copySnapshot(file, staging, io.copyFile);
    checkBackupFile(staging);
    install = stageRestore(staging, file, dataDir);
    assertUnchanged();
  } catch (error) {
    removeFile(staging);
    throw restoreFailure(error);
  }
  const moved: [string, string][] = [];
  let placed = false;
  let undo: (() => void) | undefined;
  try {
    for (const suffix of suffixes) {
      if (!existsSync(live + suffix)) continue;
      rename(live + suffix, keptAs + suffix);
      moved.push([live + suffix, keptAs + suffix]);
    }
    rename(staging, live);
    placed = true;
    // Keep the original and its side files until both the store and files are ready.

    undo = install();
    openStore({ dataDir }).close();
  } catch (error) {
    removeFile(staging);
    undo?.();
    throw rollBack(error);
  }
  return { keptAs };

  /**
   * Puts the folder back as it was (N-1): the copy's -wal, -shm and -journal go first, so they
   * never meet the original; then the original main file goes back, replacing the copy (a rename
   * replaces on Windows); only then its -wal and -shm. A step that fails stops the ones that
   * depend on it, and the error names what is kept where, never "Nothing was changed".
   */
  function rollBack(error: unknown): KeplerError {
    const attempt = (step: () => void): boolean => {
      try {
        step();
        return true;
      } catch {
        return false;
      }
    };
    const main = moved.find(([from]) => from === live);
    const sides = moved.filter(([from]) => from !== live);
    // The copy's own files: with any of them left, the original can't safely go back beside them.
    let clear = true;
    if (placed) {
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        if (!attempt(() => remove(live + suffix))) clear = false;
      }
    }
    if (!main) {
      // The originals may be orphaned journals. Never put them beside the
      // replacement, and never let a failed move look like a brand-new library.
      if (placed && !attempt(() => remove(live))) clear = false;
      const stuck = clear
        ? sides.filter(([from, kept]) => !attempt(() => rename(kept, from)))
        : sides;
      if (!clear || stuck.length) {
        const kept = stuck.map(([, path]) => basename(path));
        return new KeplerError(
          "failed",
          "Memento couldn't undo the restore. Quit Memento and preserve the entire data folder." +
            (kept.length ? ` The original journal files were kept as ${kept.join(", ")}.` : ""),
        );
      }
      return restoreFailure(error);
    }
    if (!clear || !attempt(() => rename(main[1], main[0]))) {
      return rollbackFailed(
        [main, ...sides].map(([, kept]) => basename(kept)),
        false,
      );
    }
    const stuck = sides.filter(([from, kept]) => !attempt(() => rename(kept, from)));
    if (stuck.length > 0) {
      return rollbackFailed(
        stuck.map(([, kept]) => basename(kept)),
        true,
      );
    }
    return restoreFailure(error);
  }
}
