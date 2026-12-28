import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it } from "vitest";
import { openConnection } from "../src/db/connection.js";
import { openStore } from "../src/db/open.js";
import { storage } from "../src/handoffs/attachments.js";
import { deleteDoc, writeDoc } from "../src/ops/docs.js";
import { saveMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import {
  backupIfDue,
  backupNow,
  backupsDir,
  listBackups,
  restoreBackup,
  restoreUnreadable,
  setBackupSettings,
} from "../src/ops-app-only/backup.js";
import { purge } from "../src/ops-app-only/handoff-storage.js";
import { freshDataDir, freshStore } from "./helpers.js";

function library() {
  const store = freshStore();
  const id = randomUUID();
  const file = join(storage(store.dataDir), id);
  writeFileSync(file, "evidence");
  store.db
    .prepare(
      "insert into attachment(id,kind,filename,mime,size,sha256,created_at,locator) values(?,'managed','notes.txt','text/plain',8,?,'now',?)",
    )
    .run(id, createHash("sha256").update("evidence").digest("hex"), id);
  store.db.prepare("insert into link values('ref',?,'attachment','supports','user','now')").run(id);
  const project = createProject(store, "user", { name: "Archive" });
  writeDoc(store, "user", { project: project.id, path: "plans/ship.md", content: "ready" });
  const doc = join("projects", project.slug, "plans", "ship.md");
  mkdirSync(join(store.dataDir, "transcripts"));
  const transcript = join("transcripts", "demo.jsonl");
  writeFileSync(join(store.dataDir, transcript), "session");
  store.db
    .prepare(
      "insert into session (id,client,title,started_at,created_at,updated_at,transcript_path) values('demo','codex','Demo','now','now','now',?)",
    )
    .run(transcript);
  return { store, file, id, doc, transcript };
}
it("recovers managed evidence, transcripts and documents on a clean machine without restoring provider consent", async () => {
  const { store, id, doc, transcript } = library();
  writeFileSync(join(store.dataDir, "config.json"), JSON.stringify({ ai: { enabled: true } }));
  await backupNow(store);
  const target = freshDataDir();
  cpSync(backupsDir(store.dataDir), backupsDir(target), { recursive: true });
  writeFileSync(join(target, "kepler.db"), "damaged");
  restoreUnreadable(target, { path: listBackups(target)[0]?.path ?? "" });
  const restored = openStore({ dataDir: target });
  try {
    expect(restored.db.prepare("select id from session").pluck().get()).toBe("demo");
    expect(readFileSync(join(target, "attachments", id), "utf8")).toBe("evidence");
    expect(readFileSync(join(target, transcript), "utf8")).toBe("session");
    expect(readFileSync(join(target, doc), "utf8")).toBe("ready");
    expect(existsSync(join(target, "config.json"))).toBe(false);
  } finally {
    restored.close();
  }
});
it("restores missing files without overwriting newer documents", async () => {
  const { store, file, doc } = library();
  const backup = await backupNow(store);
  rmSync(file);
  writeFileSync(join(store.dataDir, doc), "local edit");
  await restoreBackup(store, backup);
  expect(readFileSync(file, "utf8")).toBe("evidence");
  expect(readFileSync(join(store.dataDir, doc), "utf8")).toBe("local edit");
});
it("rejects damaged backup assets before touching the live library", async () => {
  const { store } = library();
  const { path } = await backupNow(store);
  await saveMemory(store, "user", { title: "new", body: "keep me" });
  const assets = `${path}.assets`;
  writeFileSync(join(assets, readdirSync(assets)[0] ?? "missing"), "damaged");
  await expect(restoreBackup(store, { path })).rejects.toMatchObject({ code: "invalid" });
  expect(store.db.prepare("select title from memory").pluck().get()).toBe("new");
});
it("keeps the last complete backup while a changed attachment can't be backed up", async () => {
  const { store, file } = library();
  setBackupSettings(store, { keep: 1 });
  await backupNow(store, { now: new Date("2026-01-01") });
  const good = await backupNow(store, { now: new Date("2026-01-02") });
  expect(good.unavailable).toEqual([]);
  writeFileSync(file, "tampered");
  const paths = () => listBackups(store.dataDir).map((b) => b.path);
  for (const day of ["2026-01-03", "2026-01-04"]) {
    const next = await backupNow(store, { now: new Date(day) });
    expect(next.unavailable).toEqual(["notes.txt"]);
    expect(paths()).toEqual([next.path, good.path]);
  }
  // Whole again: the usual limit applies.
  writeFileSync(file, "evidence");
  const whole = await backupNow(store, { now: new Date("2026-01-05") });
  expect(paths()).toEqual([whole.path]);
});
it("backs up everything else when files are gone, once a day, and restores that backup", async () => {
  const { store, doc, transcript, id } = library();
  rmSync(join(store.dataDir, doc));
  rmSync(join(store.dataDir, transcript));
  const now = new Date();
  const backup = await backupIfDue(store, now);
  expect(backup?.unavailable).toEqual(["Transcript of Demo", "Archive/plans/ship.md"]);
  // An incomplete backup still covers today: hourly checks must not push out the older ones.
  expect(await backupIfDue(store, new Date(now.getTime() + 3_600_000))).toBeNull();
  const target = await restoreElsewhere(store, backup as { path: string });
  expect(readFileSync(join(target.dataDir, "attachments", id), "utf8")).toBe("evidence");
  expect(existsSync(join(target.dataDir, doc))).toBe(false);
});
it("never follows a link in place of a workspace file", async () => {
  const { store, doc } = library();
  const outside = join(freshDataDir(), "private.md");
  writeFileSync(outside, "private");
  rmSync(join(store.dataDir, doc));
  linkSync(outside, join(store.dataDir, doc));
  const { path, unavailable } = await backupNow(store);
  expect(unavailable).toEqual(["Archive/plans/ship.md"]);
  for (const name of readdirSync(`${path}.assets`))
    expect(readFileSync(join(`${path}.assets`, name), "utf8")).not.toBe("private");
});
it("restores the good copy of a damaged attachment and keeps the damaged one until it is purged", async () => {
  const { store, file, id } = library();
  const good = await backupNow(store);
  writeFileSync(file, "tampered");
  await restoreBackup(store, good);
  expect(readFileSync(file, "utf8")).toBe("evidence");
  const kept = () => readdirSync(dirname(file)).filter((f) => f.startsWith(`${id}.damaged-`));
  expect(kept().map((f) => readFileSync(join(dirname(file), f), "utf8"))).toEqual(["tampered"]);
  store.db.prepare("delete from link where to_id=?").run(id);
  purge(store, id);
  expect(kept()).toEqual([]);
});
it("puts a damaged attachment back when the restore is cancelled", async () => {
  const { store, file, id } = library();
  const good = await backupNow(store);
  writeFileSync(file, "tampered");
  const holder = openStore({ dataDir: store.dataDir });
  try {
    holder.db.exec("begin immediate");
    // Refused at the final database copy, after the files are in place.
    await expect(restoreBackup(store, good)).rejects.toThrow(/in use by another process/);
  } finally {
    holder.db.exec("rollback");
    holder.close();
  }
  expect(readFileSync(file, "utf8")).toBe("tampered");
  expect(readdirSync(dirname(file)).filter((f) => f.includes(id))).toEqual([id]);
});
it.each(["document", "transcript", "attachment"])(
  "still backs up everything else, on schedule, when a %s is missing",
  async (kind) => {
    const { store, file, doc, transcript } = library();
    const gone =
      kind === "attachment" ? file : join(store.dataDir, kind === "document" ? doc : transcript);
    rmSync(gone);
    const now = new Date();
    const backup = await backupIfDue(store, now);
    expect(backup).not.toBeNull();
    // The file is still missing: that alone must not make another backup at every check.
    expect(await backupIfDue(store, new Date(now.getTime() + 1000))).toBeNull();
    const target = await restoreElsewhere(store, backup as { path: string });
    for (const path of [file, join(store.dataDir, doc), join(store.dataDir, transcript)])
      expect(existsSync(join(target.dataDir, relative(store.dataDir, path)))).toBe(path !== gone);
  },
);
it("verifies foreign keys even for daily backups and never prunes after a failed check", async () => {
  const store = freshStore();
  setBackupSettings(store, { keep: 1 });
  const good = await backupNow(store);
  store.db.pragma("foreign_keys = off");
  store.db.exec("insert into handoff_attachment values ('missing','missing',1,null)");
  store.db.pragma("foreign_keys = on");
  await expect(backupNow(store)).rejects.toMatchObject({ code: "invalid" });
  expect(readdirSync(backupsDir(store.dataDir))).toEqual([basename(good.path)]);
});
it("reserves different names for simultaneous backups", async () => {
  const store = freshStore();
  const now = new Date();
  const paths = await Promise.all(Array.from({ length: 4 }, () => backupNow(store, { now })));
  expect(new Set(paths.map((p) => p.path)).size).toBe(4);
  expect(listBackups(store.dataDir)).toHaveLength(4);
});
it("migrates a copy first so an invalid older schema cannot replace the live data", async () => {
  const store = freshStore();
  const backup = await backupNow(store);
  const old = openConnection(backup.path);
  old.pragma("user_version = 1");
  old.close();
  await saveMemory(store, "user", { title: "safe", body: "newer" });
  await expect(restoreBackup(store, backup)).rejects.toThrow();
  expect(store.db.prepare("select title from memory").pluck().get()).toBe("safe");
});
it("does not restore a link or let a redirected backup folder receive a snapshot", async () => {
  const store = freshStore();
  const backup = await backupNow(store);
  const other = join(freshDataDir(), "file.db");
  copyFileSync(backup.path, other);
  rmSync(backup.path);
  linkSync(other, backup.path);
  await expect(restoreBackup(store, backup)).rejects.toMatchObject({ code: "invalid" });
  const second = freshStore();
  const outside = freshDataDir();
  symlinkSync(outside, backupsDir(second.dataDir), "junction");
  await expect(backupNow(second)).rejects.toThrow();
  expect(readdirSync(outside)).toEqual([]);
});
async function restoreElsewhere(store: ReturnType<typeof freshStore>, backup: { path: string }) {
  const target = freshStore();
  cpSync(backupsDir(store.dataDir), backupsDir(target.dataDir), { recursive: true });
  await restoreBackup(target, { path: join(backupsDir(target.dataDir), basename(backup.path)) });
  return target;
}
it.each(["before", "after"])(
  "retains a purge across a clean-machine restore of a backup taken %s deletion",
  async (timing) => {
    const { store, id } = library();
    const early = await backupNow(store);
    store.db.prepare("delete from link where to_id=?").run(id);
    purge(store, id);
    const target = await restoreElsewhere(
      store,
      timing === "before" ? early : await backupNow(store),
    );
    const file = join(target.dataDir, "attachments", id);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(`${file}.purged`, "utf8")).toBe("purged");
    await expect(backupNow(target)).resolves.toHaveProperty("path");
  },
);
it("requires a complete inventory even when the remaining files match", async () => {
  const { store } = library();
  const backup = await backupNow(store);
  const db = openConnection(backup.path);
  db.exec("delete from memento_backup_asset where name like 'projects/%'");
  db.close();
  await expect(restoreBackup(store, backup)).rejects.toMatchObject({ code: "invalid" });
});
it("recovers both live and recycled documents, including a folder spelled with different case", async () => {
  const { store, doc } = library();
  const { recycledPath } = deleteDoc(store, "user", { project: "Archive", path: "plans/ship.md" });
  writeDoc(store, "user", { project: "Archive", path: "plans/start.md", content: "start" });
  writeDoc(store, "user", { project: "Archive", path: "Plans/end.md", content: "end" });
  const target = await restoreElsewhere(store, await backupNow(store));
  const folder = join(target.dataDir, doc, "..", "..");
  expect(readFileSync(join(folder, recycledPath), "utf8")).toBe("ready");
  expect(readFileSync(join(folder, "plans/start.md"), "utf8")).toBe("start");
  expect(readFileSync(join(folder, "Plans/end.md"), "utf8")).toBe("end");
});
it("keeps the verified copy after a backwards clock jump and when stamps are equal", async () => {
  const store = freshStore();
  setBackupSettings(store, { keep: 1 });
  await backupNow(store, { now: new Date("2031-02-01") });
  const now = new Date("2029-01-01");
  const fresh = await backupIfDue(store, now);
  expect(fresh).not.toBeNull();
  expect(existsSync(fresh?.path ?? "")).toBe(true);
  const second = await backupNow(store, { now });
  expect(existsSync(second.path)).toBe(true);
  expect(listBackups(store.dataDir).map((b) => b.path)).toEqual([second.path]);
});
it("prunes only its own assets, never another file stored next to them", async () => {
  const { store } = library();
  setBackupSettings(store, { keep: 1 });
  const prior = await backupNow(store, { now: new Date("2026-01-01") });
  const path = join(`${prior.path}.assets`, "readme.txt");
  writeFileSync(path, "keep");
  await backupNow(store, { now: new Date("2026-02-01") });
  expect(readFileSync(path, "utf8")).toBe("keep");
});
it("makes a complete daily backup after a safety snapshot with missing assets", async () => {
  const { store, file } = library();
  const original = await backupNow(store, { now: new Date("2020-01-01") });
  rmSync(file);
  await restoreBackup(store, original);
  expect(readFileSync(file, "utf8")).toBe("evidence");
  const now = new Date(Date.now() + 1000);
  const automatic = await backupIfDue(store, now);
  expect(automatic).not.toBeNull();
  expect(await backupIfDue(store, now)).toBeNull();
});

it("never replaces a file that appears while the SQLite copy is running", async () => {
  const { store } = library();
  const now = new Date("2026-01-01T00:00:00.000Z");
  const dir = backupsDir(store.dataDir);
  const collision = join(dir, "kepler-20260101-000000-000.db");
  const pending = backupNow(store, { now });
  writeFileSync(collision, "another writer", { flag: "wx" });
  await expect(pending).rejects.toThrow();
  expect(readFileSync(collision, "utf8")).toBe("another writer");
  expect(readdirSync(dir)).toEqual([basename(collision)]);
});

it("cancels a restore when another connection commits during the safety backup", async () => {
  const { store, file } = library();
  const earlier = await backupNow(store);
  rmSync(file);
  const other = openStore({ dataDir: store.dataDir });
  try {
    const restoring = restoreBackup(store, earlier);
    other.db.prepare("update session set title=? where id='demo'").run("Concurrent edit");
    await expect(restoring).rejects.toMatchObject({ code: "conflict" });
    expect(store.db.prepare("select title from session").pluck().get()).toBe("Concurrent edit");
    expect(existsSync(file)).toBe(false);
  } finally {
    other.close();
  }
});

it("preserves transcript access when a Windows backup is moved to another OS", async () => {
  const { store } = library();
  store.db
    .prepare("update session set transcript_path=? where id='demo'")
    .run("transcripts\\demo.jsonl");
  const target = await restoreElsewhere(store, await backupNow(store));
  const path = target.db
    .prepare("select transcript_path from session where id='demo'")
    .pluck()
    .get() as string;
  expect(readFileSync(join(target.dataDir, path), "utf8")).toBe("session");
});

it("services the host between file copies and refuses publication after a concurrent purge", async () => {
  const { store, id } = library();
  const prior = await backupNow(store);
  const dir = backupsDir(store.dataDir);
  const digest = createHash("sha256").update(`attachments/${id}`).digest("hex");
  let done = false;
  const saving = backupNow(store).finally(() => {
    done = true;
  });
  const result = Promise.allSettled([saving]);
  let interrupted = false;
  while (!done) {
    await setImmediate();
    const partial = readdirSync(dir).find((name) => name.endsWith(".partial.assets"));
    if (!partial || !existsSync(join(dir, partial, digest))) continue;
    // The host can read and write its live DB while the private copy is verified.
    expect(store.db.inTransaction).toBe(false);
    expect(listBackups(store.dataDir).map((b) => b.path)).toEqual([prior.path]);
    store.db.prepare("delete from link where to_id=?").run(id);
    purge(store, id);
    interrupted = true;
    break;
  }
  const [outcome] = await result;
  expect(interrupted).toBe(true);
  expect(outcome).toMatchObject({ status: "rejected", reason: { code: "invalid" } });
  expect(listBackups(store.dataDir).map((b) => b.path)).toEqual([prior.path]);
  expect(readdirSync(dir).some((name) => name.includes(".partial"))).toBe(false);
  expect(existsSync(join(`${prior.path}.assets`, digest))).toBe(false);
  expect(readFileSync(join(`${prior.path}.assets`, `${digest}.purged`), "utf8")).toBe("purged");
});

it("removes purged evidence from an interrupted backup sidecar too", async () => {
  const { store, id } = library();
  const { path } = await backupNow(store);
  const partial = `${path}.partial.assets`;
  cpSync(`${path}.assets`, partial, { recursive: true });
  const digest = createHash("sha256").update(`attachments/${id}`).digest("hex");
  expect(readFileSync(join(partial, digest), "utf8")).toBe("evidence");
  store.db.prepare("delete from link where to_id=?").run(id);
  purge(store, id);
  expect(existsSync(join(partial, digest))).toBe(false);
  expect(readFileSync(join(partial, `${digest}.purged`), "utf8")).toBe("purged");
});

it("never restores authority from an older database-only copy with live claim credentials", async () => {
  const store = freshStore();
  store.db.exec(`insert into handoff(id,title,status,origin,created_at,updated_at,revision,claim_digest,done,total,attachment_count,search_text)
    values('active','Review','in_progress','{}','now','now',1,'old-claim',0,1,0,'Review')`);
  mkdirSync(backupsDir(store.dataDir));
  const path = join(backupsDir(store.dataDir), "kepler-20260101-120000-000.db");
  await store.db.backup(path);
  store.db.exec("delete from handoff");
  await restoreBackup(store, { path });
  const digest = store.db
    .prepare("select claim_digest from handoff where id='active'")
    .pluck()
    .get();
  expect(digest).toBeTypeOf("string");
  expect(digest).not.toBe("old-claim");
  const old = openConnection(path, { readonly: true });
  try {
    expect(old.prepare("select claim_digest from handoff").pluck().get()).toBe("old-claim");
  } finally {
    old.close();
  }
});
it("replaces a recent but incomplete asset folder on the next daily check", async () => {
  const { store } = library();
  const now = new Date();
  const { path } = await backupNow(store, { now });
  const assets = `${path}.assets`;
  const transcript = createHash("sha256").update("transcripts/demo.jsonl").digest("hex");
  rmSync(join(assets, transcript));
  const next = await backupIfDue(store, now);
  expect(next).not.toBeNull();
  expect(readFileSync(join(`${next?.path}.assets`, transcript), "utf8")).toBe("session");
  expect(await backupIfDue(store, new Date(now.getTime() + 1000))).toBeNull();
});

it("refuses a backup being edited in WAL mode before moving either live database", async () => {
  const store = freshStore();
  await saveMemory(store, "user", { title: "Before", body: "a" });
  const backup = await backupNow(store);
  await saveMemory(store, "user", { title: "Keep", body: "b" });
  const other = openConnection(backup.path);
  try {
    other.exec("update memory set title='Only in WAL'");
    expect(readFileSync(`${backup.path}-wal`).length).toBeGreaterThan(32);
    await expect(restoreBackup(store, backup)).rejects.toMatchObject({ code: "conflict" });
    expect(store.db.prepare("select count(*) from memory").pluck().get()).toBe(2);
    expect(listBackups(store.dataDir)).toHaveLength(1);
    expect(() => restoreUnreadable(store.dataDir, backup)).toThrow(/journal|in use/i);
    expect(other.prepare("select title from memory").pluck().get()).toBe("Only in WAL");
  } finally {
    other.close();
  }
  await restoreBackup(store, backup);
  expect(store.db.prepare("select title from memory").pluck().get()).toBe("Only in WAL");
});

it("keeps backups with pending journals intact when retaining the newest good snapshot", async () => {
  const store = freshStore();
  setBackupSettings(store, { keep: 1 });
  const prior = await backupNow(store);
  writeFileSync(`${prior.path}-journal`, "unfinished");
  await expect(restoreBackup(store, prior)).rejects.toMatchObject({ code: "conflict" });
  await backupNow(store);
  expect(existsSync(prior.path)).toBe(true);
  expect(readFileSync(`${prior.path}-journal`, "utf8")).toBe("unfinished");
});
