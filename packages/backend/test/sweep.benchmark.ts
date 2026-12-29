import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { captureSession } from "../src/capture/capture.js";
import { sweep } from "../src/capture/sweep.js";
import { freshDataDir, freshStore } from "./helpers.js";

it("measures repeated background sweeps over 120 captured rollouts, then detects a new turn", () => {
  const store = freshStore();
  const opts = { projectsDir: freshDataDir(), codexSessionsDir: freshDataDir() };
  const day = join(opts.codexSessionsDir, "2026", "12", "01");
  mkdirSync(day, { recursive: true });
  const fixture = readFileSync(
    join(import.meta.dirname, "fixtures", "transcripts", "codex-rollout.jsonl"),
    "utf8",
  );
  const tool = `${JSON.stringify({
    type: "response_item",
    payload: {
      type: "function_call_output",
      call_id: "fixture",
      output: "status ok ".repeat(110),
    },
  })}\n`;
  const sessions = 120;
  let bytes = 0;
  let file = "";
  let id = "";
  const start = performance.now();
  for (let n = 0; n < sessions; n++) {
    id = `01b00000-0000-7000-8000-${String(n + 1).padStart(12, "0")}`;
    file = join(day, `rollout-2026-12-01T10-00-00-${id}.jsonl`);
    const contents =
      fixture.replaceAll("01b00000-0000-7000-8000-000000000001", id) + tool.repeat(320);
    bytes += Buffer.byteLength(contents);
    writeFileSync(file, contents);
    captureSession(store, { sessionId: id, client: "codex" }, opts);
  }
  expect(
    store.db
      .prepare("select count(*) from session where client='codex' and transcript_bytes>0")
      .pluck()
      .get(),
  ).toBe(sessions);
  const seedMs = performance.now() - start;
  const samples: number[] = [];
  const before = process.cpuUsage();
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    const result = sweep(store, opts);
    samples.push(performance.now() - t);
    expect(result.queued).toBe(0);
  }
  const cpu = process.cpuUsage(before);
  appendFileSync(file, tool);
  expect(sweep(store, opts).queued).toBe(1);
  const jobs = store.db
    .prepare(
      "select json_extract(payload,'$.sessionId') as id from job where kind='capture_session'",
    )
    .all();
  expect(jobs).toEqual([{ id }]);
  const report = {
    platform: process.platform,
    arch: process.arch,
    sessions,
    bytes,
    seedMs,
    medianMs: [...samples].sort((a, b) => a - b)[2],
    cpuMs: (cpu.user + cpu.system) / 1000,
    samples,
  };
  const dir = resolve("benchmark-results");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sweep.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
});
