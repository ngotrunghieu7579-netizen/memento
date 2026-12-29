// The real filesystem error complements SQLITE_FULL from max_page_count. Only
// allocate space on our small, separately mounted image, never on a host volume.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openStore } from "../src/db/open.js";
import { storage } from "../src/handoffs/attachments.js";
import { saveMemory } from "../src/ops/memory.js";
import {
  backupNow,
  backupsDir,
  listBackups,
  restoreBackup,
  setBackupSettings,
} from "../src/ops-app-only/backup.js";
import { freshDataDir } from "./helpers.js";

const MiB = 1024 * 1024;
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const disk = (...args: string[]) =>
  execFileSync("/usr/bin/hdiutil", args, { timeout: 30_000, stdio: "pipe" });

it.runIf(process.platform === "darwin")(
  "preserves the last good workspace when the filesystem fills during backup and restore",
  async () => {
    const base = realpathSync.native(freshDataDir());
    const image = join(base, "temporary.dmg");
    const volume = join(base, "volume");
    mkdirSync(volume);
    disk(
      "create",
      "-size",
      "40m",
      "-fs",
      "HFS+",
      "-volname",
      "Memento test",
      "-nospotlight",
      image,
    );
    disk("attach", "-nobrowse", "-noautoopen", "-mountpoint", volume, image);
    try {
      expect(statSync(volume).dev).not.toBe(statSync(base).dev);
      const { blocks, bsize } = statfsSync(volume);
      expect(blocks * bsize).toBeLessThanOrEqual(40 * MiB);
      const dataDir = join(volume, "isolated");
      const store = openStore({ dataDir });
      try {
        setBackupSettings(store, { keep: 1 });
        const bytes = Buffer.alloc(5 * MiB, 0x71);
        const id = randomUUID();
        const file = join(storage(dataDir), id);
        writeFileSync(file, bytes, { flag: "wx", flush: true });
        store.db
          .prepare(
            "insert into attachment(id,kind,filename,mime,size,sha256,created_at,locator) values(?,'managed','notes.txt','text/plain',?,?,'now',?)",
          )
          .run(id, bytes.length, hash(bytes), id);
        await saveMemory(store, "user", { title: "First", body: "archive" });
        store.db
          .prepare("insert into link select id,?,'attachment','supports','user','now' from memory")
          .run(id);
        const good = await backupNow(store);
        expect(hash(readFileSync(file))).toBe(hash(bytes));
        const digest = hash(readFileSync(good.path));
        await saveMemory(store, "user", { title: "Second", body: "live change" });
        store.db.pragma("wal_checkpoint(truncate)");
        const filler = join(volume, "temporary-reservation");
        const room = statfsSync(volume);
        const size = room.bavail * room.bsize - 2 * MiB;
        expect(size).toBeGreaterThan(MiB);
        expect(size).toBeLessThan(40 * MiB);
        writeFileSync(filler, Buffer.alloc(size, 0x62), { flag: "wx", flush: true });
        try {
          const full = statfsSync(volume);
          expect(full.bfree * full.bsize).toBeLessThan(3 * MiB);
          await expect(backupNow(store)).rejects.toMatchObject({ code: "ENOSPC" });
          await expect(restoreBackup(store, good)).rejects.toMatchObject({ code: "ENOSPC" });
          expect(listBackups(dataDir).map((b) => b.path)).toEqual([good.path]);
          expect(readdirSync(backupsDir(dataDir)).filter((n) => n.includes(".partial"))).toEqual(
            [],
          );
          expect(hash(readFileSync(good.path))).toBe(digest);
          expect(hash(readFileSync(file))).toBe(hash(bytes));
          expect(store.db.prepare("select title from memory order by title").pluck().all()).toEqual(
            ["First", "Second"],
          );
          expect(store.db.pragma("integrity_check", { simple: true })).toBe("ok");
        } finally {
          rmSync(filler);
        }
        rmSync(file);
        await restoreBackup(store, good);
        expect(hash(readFileSync(file))).toBe(hash(bytes));
        expect(store.db.prepare("select title from memory").pluck().all()).toEqual(["First"]);
        await expect(backupNow(store)).resolves.toHaveProperty("path");
        expect(listBackups(dataDir)).toHaveLength(1);
      } finally {
        store.close();
      }
    } finally {
      disk("detach", volume);
    }
  },
  120_000,
);
