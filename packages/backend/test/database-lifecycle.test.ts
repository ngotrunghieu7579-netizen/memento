import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openConnection } from "../src/db/connection.js";
import { SCHEMA_VERSION, schemaVersion } from "../src/db/migrate.js";
import { openStore, writeTx } from "../src/db/open.js";
import {
  backupNow,
  backupsDir,
  listBackups,
  restoreUnreadable,
} from "../src/ops-app-only/backup.js";
import { freshDataDir, freshStore } from "./helpers.js";

const dir = new URL("../src/db/migrations/", import.meta.url);
const migrations = readdirSync(dir)
  .filter((n) => n.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, dir), "utf8"));
// Verified against git show of each historical revision. Protect the migration
// fixtures from silently following an edit to already deployed SQL.
it.each([
  [
    "Kepler beta.2.1 to beta.2.3",
    7,
    "4796ce0dd784b6bdfe60b04035da6ca538f78b93b78a4fdccc6cd9561e5e6096",
  ],
  [
    "Kepler beta.3 (1e31627)",
    9,
    "54e3fbf9374acec81b136d6acdbcb79ba5fd2b400ce32dbd84f28fc72bba83f4",
  ],
  [
    "Kepler beta.3.1.1 (521ed02)",
    11,
    "be9a27014c8578b53c15b1aae46d94fe99a3e54ecec2c6a7509d796016b9bbca",
  ],
  [
    "Kepler beta.3.2.3 (a007990)",
    13,
    "93279a0e4a068d4319b8231b9e4685d8f66546b8cf75efb976c404f61491469d",
  ],
  [
    "Kepler beta.3.2.4 and beta.3.2.5 and Memento beta 1",
    20,
    "d1021bf8097e61a3deeab7a9cc28d5f61da59bbfbd87d92669f777e2cf2cad04",
  ],
  ["Memento beta 2", 22, "6369d5e8f61941a22e0a2389e168aed0b18101a782512a77c8a3a7ee0ce2b297"],
  [
    "Memento betas 3, 4 and 4.1",
    31,
    "fc639e293bb83cedb18e6444686ce67f4a8767d5cffa90f5baeb328cf2807ae4",
  ],
] as const)("keeps the original SQL through %s", (_release, version, expected) => {
  const digest = createHash("sha256");
  for (const sql of migrations.slice(0, version)) digest.update(sql).update("\0");
  expect(digest.digest("hex")).toBe(expected);
});
const sentinel = `insert into memory(rowid,id,title,body,kind,scope,source,created_at,updated_at)
  values(71,'legacy','Legacy','Saffron release record','fact','general','user','2020','2020');
  insert into memory_version(memory_id,version,title,body,kind,scope,pinned,archived,changed_by,created_at)
  values('legacy',1,'Legacy','Saffron release record','fact','general',0,0,'user','2020');`;

function previous(version: number) {
  const dataDir = freshDataDir();
  const raw = openConnection(join(dataDir, "kepler.db"));
  try {
    raw.transaction(() => {
      for (const [index, sql] of migrations.slice(0, version).entries()) {
        raw.exec(sql);
        if (!index) raw.exec(sentinel);
      }
      raw.pragma(`user_version = ${version}`);
    })();
  } finally {
    raw.close();
  }
  return dataDir;
}

it.each(migrations.map((_, i) => i + 1))(
  "upgrades raw SQL prefix %i, preserving rowids, history and search across reopen",
  (version) => {
    expect(migrations.length).toBe(SCHEMA_VERSION);
    const dataDir = previous(version);
    for (let n = 0; n < 2; n++) {
      const store = openStore({ dataDir });
      try {
        const { db } = store;
        expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
        expect(db.prepare("select rowid from memory where id='legacy'").pluck().get()).toBe(71);
        expect(
          db.prepare("select body from memory_version where memory_id='legacy'").pluck().all(),
        ).toEqual(["Saffron release record"]);
        expect(
          db.prepare("select rowid from memory_fts where memory_fts match 'saffron'").pluck().all(),
        ).toEqual([71]);
        expect(db.prepare("select id,display_title from session_display").all()).toEqual([]);
        expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(db.pragma("foreign_key_check")).toEqual([]);
      } finally {
        store.close();
      }
    }
  },
);

it("finishes a preview schema with title_origin present but the display view missing", () => {
  const dataDir = previous(31);
  const db = openConnection(join(dataDir, "kepler.db"));
  db.exec("alter table session add column title_origin text");
  db.close();
  const upgraded = openStore({ dataDir });
  try {
    expect(upgraded.db.prepare("select display_title from session_display").all()).toEqual([]);
  } finally {
    upgraded.close();
  }
});

it("rolls back a killed writer in the middle of a migration before reopening", async () => {
  const dataDir = previous(31);
  const file = join(dataDir, "kepler.db");
  const child = spawn(
    process.execPath,
    [
      "-e",
      `
    const db=new (require("better-sqlite3"))(process.argv[1]);
    db.exec("begin exclusive");
    db.exec(process.argv[2]);
    db.exec("update memory set body='uncommitted';pragma user_version=32");
    process.stdout.write("ready");
    setInterval(()=>{},1000);
  `,
      file,
      migrations[31] as string,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const exit = once(child, "exit");
  try {
    const [ready] = await once(child.stdout, "data", { signal: AbortSignal.timeout(10000) });
    expect(String(ready)).toBe("ready");
    expect(() => openStore({ dataDir, busyTimeoutMs: 10 })).toThrow(/locked/);
  } finally {
    child.kill("SIGKILL");
    await exit;
  }
  const orphan = openConnection(file);
  expect(schemaVersion(orphan)).toBe(31);
  expect(
    orphan.prepare("select name from sqlite_master where name='session_display'").get(),
  ).toBeUndefined();
  orphan.close();
  const store = openStore({ dataDir });
  try {
    expect(schemaVersion(store.db)).toBe(SCHEMA_VERSION);
    expect(store.db.prepare("select body from memory").pluck().get()).toBe(
      "Saffron release record",
    );
    expect(store.db.pragma("integrity_check", { simple: true })).toBe("ok");
  } finally {
    store.close();
  }
});

it("rolls back every statement on SQLITE_FULL and writes again when capacity returns", () => {
  const store = freshStore();
  const pages = store.db.pragma("page_count", { simple: true });
  store.db.pragma(`max_page_count=${pages}`);
  expect(() =>
    writeTx(store, () => {
      store.db.exec(sentinel);
      store.db.exec("update memory set body=zeroblob(8388608)");
    }),
  ).toThrow(/full/);
  expect(store.db.prepare("select count(*) from memory").pluck().get()).toBe(0);
  expect(store.db.prepare("select count(*) from memory_version").pluck().get()).toBe(0);
  store.db.pragma("max_page_count=1000000");
  writeTx(store, () => store.db.exec(sentinel));
  expect(store.db.pragma("integrity_check", { simple: true })).toBe("ok");
});

it("opening a newer database leaves the journal mode and file contents alone", () => {
  const dataDir = previous(31);
  const file = join(dataDir, "kepler.db");
  const newer = openConnection(file);
  newer.pragma("journal_mode=delete");
  newer.pragma(`user_version=${SCHEMA_VERSION + 1}`);
  newer.close();
  const before = readFileSync(file);
  const store = openStore({ dataDir });
  try {
    expect(store.readOnly).toBe(true);
    expect(store.db.pragma("journal_mode", { simple: true })).toBe("delete");
    expect(() => writeTx(store, () => store.db.exec("delete from memory"))).toThrow(/updated/);
  } finally {
    store.close();
  }
  expect(readFileSync(file).equals(before)).toBe(true);
});

it.each(["", "-shm", "-wal", "-journal"])(
  "does not open a linked database file or companion %s",
  (suffix) => {
    const dataDir = freshDataDir();
    const outside = join(freshDataDir(), "unrelated");
    writeFileSync(outside, "");
    linkSync(outside, join(dataDir, `kepler.db${suffix}`));
    expect(() => openStore({ dataDir })).toThrow(/link/i);
    expect(readFileSync(outside, "utf8")).toBe("");
  },
);

it.runIf(process.platform !== "win32")(
  "starts a private library including its journal and shared memory",
  () => {
    const dataDir = join(freshDataDir(), "private");
    const store = openStore({ dataDir });
    try {
      writeTx(store, () => store.db.exec(sentinel));
      for (const part of ["", "kepler.db", "kepler.db-wal", "kepler.db-shm"])
        expect(statSync(join(dataDir, part)).mode & 0o077).toBe(0);
    } finally {
      store.close();
    }
  },
);
// Populate the deployed table shapes before the current application has ever
// seen the DB. Include both history rows and the files older backups left out.
it.each([13, 20, 22, 31])(
  "preserves a populated version %i library through upgrade and a move to an empty folder",
  async (version) => {
    const dataDir = previous(version);
    const old = openConnection(join(dataDir, "kepler.db"));
    const fileId = "f212f489-7191-450d-b4a2-e45a8d134680";
    const files = [
      ["transcripts", "record.jsonl", Buffer.from('{"message":"Bonsoir"}\n')],
      ["projects/old", "Résumé.md", Buffer.from("# Décision\n日本語")],
      ["attachments", fileId, Buffer.from([0, 24, 128, 255])],
    ] as const;
    const digest = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
    const document = files[1][2],
      evidence = files[2][2];
    const text = "Inspect all references.";
    const snapshot = JSON.stringify({
      id: "case",
      revision: 1,
      attachment_ids: [fileId],
      title: "Study",
    });
    try {
      for (const [folder, name, bytes] of files) {
        mkdirSync(join(dataDir, folder), { recursive: true });
        writeFileSync(join(dataDir, folder, name), bytes);
      }
      old.exec(`
      insert into project(id,slug,name,color,created_by,created_at,updated_at)
      values('archive','old','Archive','#225588','user','2020','2020');
      insert into session(id,client,project_id,title,started_at,transcript_path,created_at,updated_at)
      values('record','codex','archive','Old title','2020','transcripts/record.jsonl','2020','2020');
      insert into document(id,project_id,path,title,hash,created_at,updated_at)
      values('doc','archive','Résumé.md','Décision','${digest(document)}','2020','2020');
      insert into handoff(id,project_id,title,status,origin,created_at,updated_at,revision,done,total,attachment_count,search_text)
      values('case','archive','Study','open','{}','2020','2020',1,0,1,1,'Study');
      insert into attachment(id,kind,filename,mime,size,sha256,created_at,locator)
      values('${fileId}','managed','study.bin','application/octet-stream',4,'${digest(evidence)}','2020','${fileId}');
      insert into handoff_attachment values('case','${fileId}',1,null);
    `);
      old
        .prepare("insert into handoff_revision values('case',1,'2020','{}','created',?)")
        .run(snapshot);
      old
        .prepare(
          "insert into doc_version(doc_id,version,content,hash,changed_by,created_at) values('doc',1,?,?,'user','2020')",
        )
        .run(document.toString(), digest(document));
      old
        .prepare(
          "insert into skill(id,name,body,content_hash,body_hash,first_seen_at,updated_at) values('audit','check',?,?,?,'2020','2020')",
        )
        .run(text, digest(text), digest(text));
      old
        .prepare("insert into skill_version values('audit',1,'check',?,?,'2020')")
        .run(text, digest(text));
    } finally {
      old.close();
    }
    const verify = (dir: string) => {
      const current = openStore({ dataDir: dir });
      try {
        const { db } = current;
        expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
        expect(
          db
            .prepare("select id,display_title from session_display where project_id='archive'")
            .get(),
        ).toEqual({ id: "record", display_title: "Old title" });
        expect(
          db
            .prepare(
              "select content from doc_version join document on id=doc_id where path='Résumé.md' and project_id='archive'",
            )
            .pluck()
            .get(),
        ).toBe(document.toString());
        expect(
          db
            .prepare(
              "select skill_version.body from skill_version join skill on id=skill_id where id='audit'",
            )
            .pluck()
            .get(),
        ).toBe(text);
        expect(
          db.prepare("select snapshot from handoff_revision where handoff_id='case'").pluck().get(),
        ).toBe(snapshot);
        expect(
          db
            .prepare(
              "select sha256 from attachment join handoff_attachment on id=attachment_id where handoff_id='case'",
            )
            .pluck()
            .get(),
        ).toBe(digest(evidence));
        expect(
          db.prepare("select rowid from memory_fts where memory_fts match 'saffron'").pluck().get(),
        ).toBe(71);
        expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(db.pragma("foreign_key_check")).toEqual([]);
        for (const [folder, name, bytes] of files)
          expect(readFileSync(join(dir, folder, name))).toEqual(bytes);
        return current;
      } catch (error) {
        current.close();
        throw error;
      }
    };
    const migrated = verify(dataDir);
    try {
      await backupNow(migrated);
    } finally {
      migrated.close();
    }
    const moved = freshDataDir();
    cpSync(backupsDir(dataDir), backupsDir(moved), { recursive: true });
    const [backup] = listBackups(moved);
    if (!backup) throw Error("Missing upgrade snapshot");
    restoreUnreadable(moved, backup);
    verify(moved).close();
  },
);
