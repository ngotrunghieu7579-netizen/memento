// The immutable database copy names the files, never an arbitrary path supplied
// by an agent. The adjacent directory can be moved with the database as a pair.
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import type { Db } from "../db/connection.js";
import { isValidSessionId } from "../db/safe-ids.js";
import { docRelPath, documentPath, RESERVED } from "../docs/paths.js";
import { KeplerError } from "../errors.js";
import { canonicalFile, macSystemPath } from "../references/canonical.js";

function invalid(): never {
  throw new KeplerError(
    "invalid",
    "A workspace file is missing, damaged or linked elsewhere. Check the files and keep the original backup.",
  );
}

// An APFS volume can preserve different spelling after a case-only rename.
// Walk its components directly in that case, without relaxing reference grants.
function direct(path: string) {
  if (canonicalFile(path)) return true;
  if (process.platform !== "darwin") return false;
  for (
    let current = macSystemPath(path);
    current !== dirname(current);
    current = dirname(current)
  ) {
    if (lstatSync(current).isSymbolicLink()) return false;
  }
  return true;
}

export function plainFolder(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return !!info?.isDirectory() && direct(path);
}
export function plainFile(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return !!info?.isFile() && info.nlink === 1 && direct(path);
}

function hashFile(path: string, flush = false) {
  if (!plainFile(path)) invalid();
  const fd = openSync(path, flush ? "r+" : "r");
  try {
    const before = fstatSync(fd, { bigint: true });
    const live = lstatSync(path, { bigint: true });
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      before.ino !== live.ino ||
      before.dev !== live.dev
    )
      invalid();
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(256 * 1024);
    for (let n = readSync(fd, buffer); n > 0; n = readSync(fd, buffer))
      hash.update(buffer.subarray(0, n));
    if (flush) fsyncSync(fd);
    if (before.mtimeNs !== fstatSync(fd, { bigint: true }).mtimeNs) invalid();
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

function duplicate(source: string, target: string, expected: string) {
  copyFileSync(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  chmodSync(target, 0o600);
  if (hashFile(target, true) !== expected) invalid();
}

/** `label` names the file for the user. */
type Asset = { name: string; label: string; expected?: string | null; managed?: boolean };
const leaf = (name: string) => createHash("sha256").update(name).digest("hex");

// Keep an allowlist derived from the snapshot itself. Never follow source_path,
// external file references, project checkout paths, credentials or grants.
function* workspaceFiles(db: Db): Generator<Asset> {
  for (const row of db
    .prepare("select id,filename,sha256 from attachment where kind='managed'")
    .all() as Array<{ id: string; filename: string; sha256: string | null }>) {
    if (!z.uuid().safeParse(row.id).success) invalid();
    yield {
      name: `attachments/${row.id}`,
      label: row.filename,
      expected: row.sha256,
      managed: true,
    };
  }
  for (const row of db
    .prepare("select id,title,transcript_path from session where transcript_path is not null")
    .all() as Array<{ id: string; title: string; transcript_path: string }>) {
    const name = `transcripts/${row.id}.jsonl`;
    if (
      !isValidSessionId(row.id) ||
      RESERVED.test(row.id) ||
      row.transcript_path.replaceAll("\\", "/") !== name
    )
      invalid();
    yield { name, label: `Transcript of ${row.title}` };
  }
  for (const row of db
    .prepare(`select p.slug,p.name,case when d.recycled then d.recycled_path else d.path end as path
    from document d join project p on p.id=d.project_id`)
    .all() as Array<{ slug: string; name: string; path: string | null }>) {
    if (!row.path) continue;
    if (!row.slug || /[\\/]/.test(row.slug) || docRelPath(row.slug, { folder: true }) !== row.slug)
      invalid();
    const rel = row.path.replace(/^\.recycle\//, "");
    if (docRelPath(rel) !== rel) invalid();
    yield { name: `projects/${row.slug}/${row.path}`, label: `${row.name}/${rel}` };
  }
}

// The file itself is gone, damaged, linked or not readable. A full disk, a busy
// file or a bad database row is something else, and still stops the backup.
function unusable(error: unknown) {
  return (
    error instanceof KeplerError ||
    ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(String((error as NodeJS.ErrnoException).code))
  );
}

/**
 * Copies the workspace files beside the snapshot. A file that can't be used is recorded and left
 * out: one deleted document must never stop every backup. `safety`: the snapshot before a restore,
 * which doesn't count as the daily backup when files are missing from it.
 */
export async function snapshotFiles(
  db: Db,
  dataDir: string,
  backup: string,
  safety: boolean,
): Promise<{ unavailable: string[]; checkPurges?: () => void }> {
  const root = `${backup}.assets`;
  db.exec(
    "create table memento_backup_asset(name text primary key, state text not null, sha256 text)",
  );
  const add = db.prepare("insert into memento_backup_asset values(?,?,?)");
  const managed: string[] = [];
  const unavailable: string[] = [];
  // Let the host reply to reads and the worker renew its lease between files.
  // The inventory belongs to the private snapshot. Keep SQL transactions synchronous.
  const inventory: [string, "missing" | "unavailable" | "saved" | "purged", string | null][] = [];
  for (const asset of workspaceFiles(db)) {
    if (inventory.length) await setImmediate();
    let path: string;
    let digest: string;
    try {
      path = documentPath(dataDir, asset.name);
      if (asset.managed && purged(path)) {
        inventory.push([asset.name, "purged", null]);
        continue;
      }
      digest = hashFile(path);
      if (asset.expected && asset.expected !== digest) invalid();
    } catch (error) {
      if (!unusable(error)) throw error;
      inventory.push([asset.name, safety ? "missing" : "unavailable", null]);
      unavailable.push(asset.label);
      continue;
    }
    if (!existsSync(root)) mkdirSync(root, { mode: 0o700 });
    if (!plainFolder(root)) invalid();
    duplicate(path, join(root, leaf(asset.name)), digest);
    inventory.push([asset.name, "saved", digest]);
    if (asset.managed) managed.push(path);
  }
  db.transaction(() => {
    for (const row of inventory) add.run(...row);
  })();
  if (!managed.length) return { unavailable };
  return {
    unavailable,
    checkPurges: () => {
      for (const path of managed) if (existsSync(`${path}.purged`)) invalid();
    },
  };
}

/** `attachments/<id>.damaged-<uuid>`: what a restore replaced. A purge removes it too. */
export const DAMAGED = ".damaged-";
const purgeDigest = leaf("purged");
function purged(path: string) {
  const marker = `${path}.purged`;
  if (!lstatSync(marker, { throwIfNoEntry: false })) return false;
  if (hashFile(marker) !== purgeDigest) invalid();
  return true;
}

// Called under the same write lock as the purge marker. A copied backup must
// continue to know that explicit deletion was intentional.
export function purgeBackupAsset(root: string, id: string) {
  if (!existsSync(root)) return;
  if (!plainFolder(root)) invalid();
  const path = join(root, leaf(`attachments/${id}`));
  if (!existsSync(path)) return;
  if (!purged(path))
    writeFileSync(`${path}.purged`, "purged", { flag: "wx", flush: true, mode: 0o600 });
  rmSync(path);
}

/** Whether a backup holds every file its library had, so none was left out as unavailable. */
export function isWhole(db: Db, backup: string): boolean {
  return (
    !db.prepare("select 1 from memento_backup_asset where state='unavailable'").get() &&
    hasAssetInventory(db, backup)
  );
}

// Workers check on each lease. Compare the inventory with a single directory
// listing here. Publication and restore are the points that hash all file bytes.
export function hasAssetInventory(db: Db, backup: string): boolean {
  const rows = db.prepare("select name,state from memento_backup_asset").iterate() as Iterable<{
    name: string;
    state: string;
  }>;
  const root = `${backup}.assets`;
  let names: Set<string> | undefined;
  for (const { name, state } of rows) {
    // A file that was already unavailable is no reason to back up again within the day.
    if (state === "purged" || state === "unavailable") continue;
    if (state !== "saved") return false;
    if (!names) {
      if (!plainFolder(root)) return false;
      names = new Set(
        readdirSync(root, { withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => e.name),
      );
    }
    const filename = leaf(name);
    if (
      !names.has(filename) &&
      !(
        name.startsWith("attachments/") &&
        names.has(`${filename}.purged`) &&
        purged(join(root, filename))
      )
    )
      return false;
  }
  return true;
}

export function prepareAssets(db: Db, backup: string, dataDir: string) {
  if (
    !db
      .prepare("select 1 from sqlite_master where type='table' and name='memento_backup_asset'")
      .get()
  )
    return () => () => {};
  const rows = db.prepare("select name,state,sha256 from memento_backup_asset").all() as {
    name: string;
    state: string;
    sha256: string | null;
  }[];
  const manifest = new Map(rows.map((row) => [row.name, row]));
  if (manifest.size !== rows.length) invalid();
  const files: {
    source: string | null;
    name: string;
    digest: string;
    managed: boolean;
    damaged?: true;
  }[] = [];
  for (const asset of workspaceFiles(db)) {
    const record = manifest.get(asset.name);
    if (!record) invalid();
    manifest.delete(asset.name);
    const target = documentPath(dataDir, asset.name);
    if (asset.managed && purged(target)) continue;
    // It was already gone when the backup was made.
    if ((record.state === "missing" || record.state === "unavailable") && record.sha256 === null)
      continue;
    const source = join(`${backup}.assets`, leaf(asset.name));
    if (record.state === "saved") {
      if (!plainFolder(dirname(source))) invalid();
    } else if (record.state !== "purged" || !asset.managed || record.sha256 !== null) invalid();
    if (asset.managed && (record.state === "purged" || purged(source))) {
      // Preserve explicit deletion when moving a backup to another computer.
      // Never use a marker from a backup to hide a live attachment.
      if (!existsSync(target))
        files.push({
          source: null,
          name: `${asset.name}.purged`,
          digest: purgeDigest,
          managed: false,
        });
      continue;
    }
    const digest = record.sha256;
    if (!digest || hashFile(source) !== digest || (asset.expected && asset.expected !== digest))
      invalid();
    if (lstatSync(target, { throwIfNoEntry: false })) {
      if (!plainFile(target)) invalid();
      // A newer document or session copy stays intact. The original remains in the backup.
      if (!asset.managed || hashFile(target) === digest) continue;
      // An attachment never changes once stored, so these bytes are damage: replace them.
      files.push({ source, name: asset.name, digest, managed: true, damaged: true });
      continue;
    }
    files.push({ source, name: asset.name, digest, managed: !!asset.managed });
  }
  if (manifest.size) invalid();
  db.exec("drop table memento_backup_asset");
  return () => {
    const created: { path: string; digest: string }[] = [];
    const aside: { path: string; kept: string }[] = [];
    const undo = () => {
      for (const { path, digest } of created) {
        try {
          if (hashFile(path) === digest) rmSync(path);
        } catch {
          /* Never remove another writer's change. */
        }
      }
      for (const { path, kept } of aside) {
        try {
          if (!lstatSync(path, { throwIfNoEntry: false })) renameSync(kept, path);
        } catch {
          /* The damaged copy stays beside it. */
        }
      }
    };
    try {
      for (const { source, name, digest, managed, damaged } of files) {
        const target = documentPath(dataDir, name);
        if (source && !plainFile(source)) invalid();
        if (managed && purged(target)) continue;
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        const tmp = join(dirname(target), `.${randomUUID()}.restoring`);
        try {
          if (source) duplicate(source, tmp, digest);
          else writeFileSync(tmp, "purged", { flag: "wx", flush: true, mode: 0o600 });
          if (damaged) {
            // Kept, not deleted: it may be all that is left of something the user wants.
            const kept = `${target}${DAMAGED}${randomUUID()}`;
            renameSync(target, kept);
            aside.push({ path: target, kept });
          }
          // Atomic no-overwrite publication, even for an edit racing the restore.
          linkSync(tmp, target);
          created.push({ path: target, digest });
        } finally {
          rmSync(tmp, { force: true });
        }
      }
      return undo;
    } catch (error) {
      undo();
      throw error;
    }
  };
}
