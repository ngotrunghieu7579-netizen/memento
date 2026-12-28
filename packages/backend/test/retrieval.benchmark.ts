// The labels are fixed independently of the search and candidate lists. No provider requests.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { candidates } from "../src/contradictions/candidates.js";
import { buildRequest } from "../src/contradictions/judge.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { embed, MODEL_ID, verifyModel } from "../src/embed/model.js";
import { embedPassages, passageMode } from "../src/embed/passages.js";
import { drain } from "../src/jobs/worker.js";
import { linkMemories } from "../src/ops/links.js";
import { forgetMemory, saveMemory, updateMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { searchMemory } from "../src/ops/search.js";
import { heldOut } from "./fixtures/retrieval-held-out.js";
import { freshStore, saved } from "./helpers.js";

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => Number((sorted[Math.ceil(p * sorted.length) - 1] ?? 0).toFixed(2));
  return { samples: values.length, median: at(0.5), p95: at(0.95), max: at(1) };
}
const filler =
  "For the retrospective we printed the notes, catalogued the sketches and marked the remaining edits. ".repeat(
    18,
  );
const exact = new Set(["identifier", "source-file", "path", "name", "identity"]);
const project = "Field notes";
const models = process.env.KEPLER_PASSAGE_TEST_MODELS;
const background = Number(process.env.MEMENTO_BENCHMARK_NOTES ?? 1000);

it("measures retrieval on frozen queries and the newer-to-older candidate path", async () => {
  expect(Number.isInteger(background) && background >= 250 && background <= 10000).toBe(true);
  const store = freshStore();
  const projectId = createProject(store, "user", { name: project }).id;
  createProject(store, "user", { name: "Private branch" });
  const insert = async (title: string, body: string, scope = project) =>
    saved(
      await saveMemory(
        store,
        "user",
        { title, body, project: scope, kind: "fact", force: true },
        { vectorCheck: false },
      ),
    );
  const seed = performance.now();
  const records: {
    id: string;
    memory: Awaited<ReturnType<typeof insert>>;
    query: string;
    newer: string;
    relation: "conflict" | "compatible";
  }[] = [];
  for (const [index, [id, passage, query, newer, relation]] of heldOut.entries()) {
    const memory = await insert(`Minutes ${index}`, (index % 3 === 0 ? "" : filler) + passage);
    records.push({ id, memory, query, newer, relation });
  }
  const topics = [
    "review",
    "schedule",
    "entrance",
    "manual",
    "permission",
    "display",
    "draft",
    "import",
    "room",
    "report",
    "delivery",
    "instructions",
    "invoice",
    "research",
  ];
  for (let i = 0; i < background; i++) {
    const topic = topics[i % topics.length];
    await insert(
      `Workshop ${i} ${topic}`,
      `The ${topic} list for site ${(i * 11) % 79} should be reviewed before the next workshop, item ${i}.`,
    );
  }
  const target = heldOut[0][1];
  const outside = await insert("Outside scope", target, "Private branch");
  const archived = await insert("Archived", target);
  forgetMemory(store, "user", { id: archived.id });
  const replaced = await insert("Old", target);
  const replacement = await insert("Current", "A later revision.");
  linkMemories(store, "user", { from: replacement.id, to: replaced.id, kind: "supersedes" });
  const hidden = new Set([outside.id, archived.id, replaced.id]);
  const seedMs = Math.round(performance.now() - seed);
  const modelStart = performance.now();
  const run = async (mode: "keyword" | "whole" | "passages") => {
    const flag = mode === "passages" ? "1" : "0";
    vi.stubEnv("KEPLER_FACT_SEARCH", flag);
    vi.stubEnv("KEPLER_FACT_MAINTENANCE", flag);
    const misses: string[] = [],
      missedConflicts: string[] = [],
      compatibleRetrieved: string[] = [],
      saturated: string[] = [];
    const searchMs: number[] = [],
      candidateMs: number[] = [];
    let first = 0,
      reciprocal = 0,
      offTopicHits = 0,
      comparisons = 0,
      promptChars = 0,
      trimmed = 0,
      requestCount = 0;
    for (const { id, memory, query, newer, relation } of records) {
      const start = performance.now();
      const hits = await searchMemory(store, "codex", { query, project, limit: 5 });
      searchMs.push(performance.now() - start);
      const rank = hits.findIndex((h) => h.id === memory.id) + 1;
      if (!rank) misses.push(id);
      if (rank === 1) first++;
      if (rank) reciprocal += 1 / rank;
      offTopicHits += hits.length - Number(rank > 0);
      expect(hits.length).toBeLessThanOrEqual(5);
      expect(new Set(hits.map((h) => h.id)).size).toBe(hits.length);
      expect(hits.some((h) => hidden.has(h.id))).toBe(false);
      if (mode === "keyword") continue;
      const claim = {
        id: `incoming-${id}`,
        kind: "fact",
        body: newer,
        title: "Current note",
        projectId,
        project,
        createdAt: "2030-01-01T00:00:00.000Z",
      };
      const before = performance.now();
      const [v] = await embed(store.dataDir, [`${claim.title}\n${newer}`], "passage");
      if (!v) throw new Error("Missing query vector");
      const queries =
        mode === "passages"
          ? (await embedPassages(store.dataDir, newer)).map((p) => p.vector)
          : undefined;
      const neighbours = candidates(store.db, claim, v, false, { queries, dataDir: store.dataDir });
      candidateMs.push(performance.now() - before);
      expect(neighbours.length).toBeLessThanOrEqual(28);
      expect(neighbours.some((n) => hidden.has(n.id))).toBe(false);
      if (neighbours.length === 28) saturated.push(id);
      const match = neighbours.find((n) => n.id === memory.id);
      if (match) expect(match.body).toBe(memory.body);
      if (relation === "conflict" && !match) missedConflicts.push(id);
      if (relation === "compatible" && match) compatibleRetrieved.push(id);
      if (neighbours.length) {
        const request = buildRequest([{ claim, neighbours }]);
        requestCount++;
        comparisons += request.asked.size;
        if (request.trimmed) trimmed++;
        promptChars += request.prompt.length;
      }
    }
    return {
      mode,
      queries: records.length,
      top1: first,
      top5: records.length - misses.length,
      misses,
      exactMisses: misses.filter((id) => exact.has(id)),
      nonTargetResults: offTopicHits,
      meanReciprocalRankAt5: Number((reciprocal / records.length).toFixed(3)),
      searchMs: stats(searchMs),
      candidates:
        mode === "keyword"
          ? null
          : {
              conflicts: records.filter((c) => c.relation === "conflict").length,
              missedConflicts,
              compatibleRetrieved,
              saturated,
              comparisons,
              requestCount,
              trimmed,
              estimatedFirstPassPromptTokens: Math.ceil(promptChars / 4),
              candidateMs: stats(candidateMs),
            },
    };
  };
  try {
    vi.stubEnv("KEPLER_FACT_SEARCH", undefined);
    vi.stubEnv("KEPLER_FACT_MAINTENANCE", undefined);
    expect([passageMode("search"), passageMode("maintenance")]).toEqual(["off", "off"]);
    const keyword = await run("keyword");
    const results = [keyword];
    let indexing = null;
    if (models) {
      cpSync(join(models, MODEL_ID), join(store.dataDir, "models", MODEL_ID), { recursive: true });
      expect(verifyModel(store.dataDir)).toBe("ok");
      vi.stubEnv("KEPLER_FACT_SEARCH", "1");
      vi.stubEnv("KEPLER_FACT_MAINTENANCE", "1");
      const started = performance.now();
      const jobs = await drain({ store, handlers: embedHandlers });
      expect(jobs.failed).toBe(0);
      expect(jobs.done).toBeGreaterThan(background);
      indexing = { ...jobs, ms: Math.round(performance.now() - started) };
      const base = await run("whole"),
        next = await run("passages");
      results.push(base, next);
      // A passage can add candidates but cannot displace an existing whole-note comparison.
      expect(base.candidates?.missedConflicts).toEqual(
        expect.arrayContaining(next.candidates?.missedConflicts ?? []),
      );
      for (const row of [base, next]) {
        expect(row.exactMisses).toEqual([]);
        expect(row.candidates?.conflicts).toBe(12);
        expect(row.candidates?.trimmed).toBe(0);
        expect(row.top5).toBeGreaterThanOrEqual(16);
      }
      expect(next.top5).toBeGreaterThanOrEqual(base.top5);
      // A revision not yet re-indexed must never contribute the old passage.
      const stale = records[0]?.memory;
      if (!stale) throw new Error("Empty fixture");
      updateMemory(store, "user", { id: stale.id, body: "The advisory board meets at dawn." });
      const rows = await searchMemory(store, "codex", { project, query: target, limit: 5 });
      expect(
        rows.filter((h) => h.id === stale.id).some((h) => JSON.stringify(h).includes(target)),
      ).toBe(false);
    }
    const providerCalls = store.db.prepare("select count(*) from ai_run").pluck().get();
    expect(providerCalls).toBe(0);
    const report = {
      platform: process.platform,
      arch: process.arch,
      model: models ? MODEL_ID : null,
      background,
      seedMs,
      indexing,
      evaluationMs: Math.round(performance.now() - modelStart),
      providerCalls,
      results,
    };
    const dir = resolve("benchmark-results");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "retrieval.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report));
    expect(keyword.exactMisses).toEqual([]);
    expect(keyword.top5).toBeGreaterThanOrEqual(16);
  } finally {
    vi.unstubAllEnvs();
  }
}, 600_000);
