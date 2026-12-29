// Time the full snapshot path with managed files. A separate interruption test
// checks that host work runs during copying, independently of machine speed.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { openStore } from "../src/db/open.js";
import { storage } from "../src/handoffs/attachments.js";
import { writeDoc } from "../src/ops/docs.js";
import { saveMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import {
  backupNow,
  backupsDir,
  listBackups,
  restoreUnreadable,
} from "../src/ops-app-only/backup.js";
import { freshDataDir, freshStore, saved } from "./helpers.js";

const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

it("round-trips 5,000 searchable memories and verifies 312 individual workspace files", async () => {
  const store = freshStore();
  const { dataDir, db } = store;
  const project = createProject(store, "user", { name: "Archive" });
  const files = new Map<string, string>();
  const started = performance.now();
  for (let i = 0; i < 5000; i++) {
    saved(
      await saveMemory(
        store,
        "user",
        {
          title: `Synthetic release log ${i}`,
          body: `Lot ${i} lime and mango stock report for new distributor ${i % 180}.`,
          project: project.id,
          force: true,
        },
        { vectorCheck: false },
      ),
    );
  }
  for (let i = 0; i < 40; i++) {
    const path = `minutes/decision-${i}.md`;
    const line = `Material for file ${i} prepared for the customer.\n`;
    const content = `# Chapter ${i}\n\n${line.repeat(480)}`;
    writeDoc(store, "user", { project: project.id, path, content });
    files.set(join("projects", project.slug, path), hash(content));
  }
  mkdirSync(join(dataDir, "transcripts"));
  const attachments = storage(dataDir);
  const addSession = db.prepare(
    "insert into session (id,client,title,started_at,created_at,updated_at,transcript_path,transcript_bytes) values(?,'codex','Demo','now','now','now',?,?)",
  );
  const addAsset = db.prepare(
    "insert into attachment(id,kind,filename,mime,size,sha256,created_at,locator) values(?,'managed','notes.bin','application/octet-stream',?,?,'now',?)",
  );
  const link = db.prepare("insert into link values(?,?,'attachment','supports','user','now')");
  for (let i = 0; i < 256; i++) {
    const id = `batch-${i}`;
    const path = join("transcripts", `${id}.jsonl`);
    const turn = { sessionId: id, type: "user", text: `Turn one 🗂️ ${i} ${"fixture ".repeat(185)}` };
    const data = `${JSON.stringify(turn)}\n`.repeat(255);
    writeFileSync(join(dataDir, path), data);
    files.set(path, hash(data));
    addSession.run(id, path, Buffer.byteLength(data));
  }
  for (let i = 0; i < 16; i++) {
    const id = `79fc197d-c35d-470e-b41b-808d425e4ff${i.toString(16)}`;
    const asset = Buffer.alloc(1024 * 1024, i + 1);
    writeFileSync(join(attachments, id), asset);
    const digest = hash(asset);
    files.set(join("attachments", id), digest);
    db.transaction(() => {
      addAsset.run(id, asset.length, digest, id);
      link.run(`ref-${i}`, id);
    })();
  }
  const seedMs = Math.round(performance.now() - started);
  const bytes = [...files.keys()].reduce((s, name) => s + statSync(join(dataDir, name)).size, 0);
  const before = process.cpuUsage();
  let last = performance.now(),
    gap = 0;
  const observe = () => {
    const now = performance.now();
    gap = Math.max(gap, now - last);
    last = now;
  };
  const timer = setInterval(observe, 10);
  const start = performance.now();
  let path: string;
  try {
    ({ path } = await backupNow(store));
  } finally {
    clearInterval(timer);
    observe();
  }
  const saveMs = Math.round(performance.now() - start);
  const cpu = process.cpuUsage(before);
  const assets = `${path}.assets`;
  const names = readdirSync(assets);
  expect(names).toHaveLength(312);
  expect(names.reduce((s, f) => s + statSync(join(assets, f)).size, 0)).toBe(bytes);
  store.close();
  const target = freshDataDir();
  cpSync(backupsDir(dataDir), backupsDir(target), { recursive: true });
  const [backup] = listBackups(target);
  if (!backup) throw Error("Expected a complete snapshot");
  const restoring = performance.now();
  restoreUnreadable(target, backup);
  const restoreMs = Math.round(performance.now() - restoring);
  const restored = openStore({ dataDir: target });
  try {
    const { db } = restored;
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(
      db.prepare("select count(*) from memory_fts where memory_fts match 'mango'").pluck().get(),
    ).toBe(5000);
    for (const [table, n] of Object.entries({
      memory: 5000,
      memory_version: 5000,
      document: 40,
      session: 256,
      attachment: 16,
    }))
      expect(db.prepare(`select count(*) from ${table}`).pluck().get()).toBe(n);
    for (const [name, digest] of files)
      expect(hash(readFileSync(join(target, name))), name).toBe(digest);
  } finally {
    restored.close();
  }
  const report = {
    platform: process.platform,
    arch: process.arch,
    memories: 5000,
    files: files.size,
    bytes,
    dbBytes: statSync(path).size,
    seedMs,
    saveMs,
    restoreMs,
    hashesVerified: files.size,
    backupCPUMs: Math.round((cpu.system + cpu.user) / 1000),
    maxEventLoopGapMs: Math.round(gap),
  };
  const dir = resolve("benchmark-results");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "capacity.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
});
