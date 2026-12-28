import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { setUpkeep } from "../src/ai/upkeep.js";
import { readConfig } from "../src/config.js";
import { recordJudgements } from "../src/contradictions/candidates.js";
import { writeTx } from "../src/db/open.js";
import { type Source, synthesize } from "../src/knowledge/synthesis.js";
import {
  autoMaintain,
  captureMaintenance,
  maintenanceReport,
  undoMaintenance,
} from "../src/maintenance/library.js";
import { saveMemoryRow } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { knowledgeCases, maintenanceCases } from "./fixtures/maintenance-held-out.js";
import { freshStore } from "./helpers.js";

function report(name: string, values: Record<string, unknown>) {
  const dir = resolve("benchmark-results");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${name}.json`),
    `${JSON.stringify({ platform: process.platform, arch: process.arch, ...values }, null, 2)}\n`,
  );
}

it("replays fixed suggestions through eligibility, claim direction, grant and undo checks", () => {
  const s = freshStore();
  const { db } = s;
  const otherProject = createProject(s, "user", { name: "Unrelated" }).id;
  expect(readConfig(s.dataDir).ai.upkeep).toBeNull();
  const pairs = writeTx(s, () =>
    maintenanceCases.map((c) => {
      const add = (left: boolean) =>
        saveMemoryRow(db, left && c.protect === "user" ? "user" : "codex", {
          title: left && c.protect === "title" ? "Another topic" : c.label,
          body: left ? c.left : c.right,
          projectId: left && c.protect === "scope" ? otherProject : null,
          pinned: left && c.protect === "pinned",
          kind: left && c.protect === "decision" ? "decision" : "fact",
          failedWhy: left && c.protect === "failed" ? "Record was withdrawn" : null,
        }).id;
      const a = add(true),
        b = add(false);
      const [review] = recordJudgements(
        db,
        [
          {
            claim: a,
            other: b,
            verdict: c.verdict,
            newer: c.verdict === "replaced" ? (c.protect === "wrong-direction" ? a : b) : null,
            point: "Replay of labelled suggestion",
          },
        ],
        new Map([
          [a, 1],
          [b, 1],
        ]),
        () => 1,
      );
      if (!review) throw Error(`No review for ${c.label}`);
      return { a, b, review, expected: c.expected, label: c.label };
    }),
  );
  const ids = pairs.map((p) => p.review);
  const apply = (grant?: string) => writeTx(s, () => autoMaintain(s, ids, grant));
  const snapshot = () =>
    db.prepare("select id,title,body,archived,pinned from memory order by id").all();
  const before = snapshot();
  expect(captureMaintenance(s).total).toBe(pairs.length);
  apply();
  expect(maintenanceReport(s).history).toHaveLength(0);
  setUpkeep(s, true, true, false);
  apply("old-grant");
  expect(maintenanceReport(s).history).toHaveLength(0);
  const start = performance.now();
  apply(readConfig(s.dataDir).ai.consentId);
  const ms = performance.now() - start;
  const after = maintenanceReport(s);
  const actions = db
    .prepare("select review,keep_id,other_id,reason from maintenance_change where actor='system'")
    .all() as { review: string; keep_id: string; other_id: string; reason: string }[];
  const falsePositives: string[] = [],
    misses: string[] = [];
  for (const p of pairs) {
    const changed = actions.find((a) => a.review === p.review);
    if (!changed) {
      if (p.expected !== "review") misses.push(p.label);
      continue;
    }
    if (p.expected === "review") falsePositives.push(p.label);
    expect([changed.keep_id, changed.other_id].sort()).toEqual([p.a, p.b].sort());
    expect(changed.reason.length).toBeGreaterThan(10);
    if (p.expected === "update") expect(changed.keep_id).toBe(p.b);
  }
  expect(snapshot()).toEqual(before);
  for (const change of after.history) undoMaintenance(s, { id: change.id });
  const restored = maintenanceReport(s);
  expect(restored.remaining).toBe(pairs.length);
  expect(restored.history.every((change) => !!change.undone)).toBe(true);
  expect(db.prepare("select count(*) from link where kind='supersedes'").pluck().get()).toBe(0);
  expect(snapshot()).toEqual(before);
  expect(db.prepare("select count(*) from ai_run").pluck().get()).toBe(0);
  report("maintenance", {
    simulatedVerdicts: true,
    providerCalls: 0,
    pairs: pairs.length,
    applied: actions.length,
    remainingReviews: after.remaining,
    undoCount: restored.history.length,
    falsePositives,
    misses,
    ms,
  });
  expect(falsePositives).toEqual([]);
  expect(misses).toEqual([]);
  expect(after.remaining).toBe(pairs.filter((p) => p.expected === "review").length);
  expect(after.history).toHaveLength(actions.length);
});

it("checks independent knowledge statements for correct facets, revisions and stale evidence", () => {
  const source = (id: string, body: string): Source => ({
    id,
    title: `Index ${id}`,
    kind: "fact",
    body,
    pinned: 0,
    archived: 0,
    updatedAt: "2026-02-01",
    version: 3,
    revised: 2,
    revisedAt: "2026-01-03",
    home: id,
    also: [],
    status: "current",
    reason: null,
    failedWhy: null,
  });
  const active = knowledgeCases.map(([body], i) => source(String(i), body));
  const inactive = (["archived", "review", "conflicting", "superseded"] as const).map((status) => ({
    ...source(status, `Obsolete text ${status}.`),
    status,
    archived: status === "archived" ? 1 : 0,
  }));
  const failed = {
    ...source("failed", "Adopt the withdrawn design."),
    failedWhy: "It broke the seal.",
  };
  const repeated = source("another", knowledgeCases[0][0]);
  const start = performance.now();
  const facets = synthesize([...active, ...inactive, failed, repeated], []);
  const statements = facets.flatMap((f) => f.statements.map((s) => ({ ...s, facet: f.type })));
  const ms = performance.now() - start;
  const wrongFacets: string[] = [];
  for (const [i, [text, facet]] of knowledgeCases.entries()) {
    const item = statements.find((st) => st.text === text);
    if (item?.facet !== facet) wrongFacets.push(String(i));
    expect(item?.sources).toContainEqual({ id: String(i), title: `Index ${i}`, version: 3 });
    expect(item?.support).toBe(i === 0 ? 2 : 1);
  }
  expect(statements.find((st) => st.sources.some((c) => c.id === "failed"))).toMatchObject({
    facet: "limitations",
    text: "Ruled out: Index failed. Why it failed: It broke the seal.",
  });
  expect(JSON.stringify(statements)).not.toMatch(/Obsolete text|Adopt the withdrawn design/);
  expect(statements).toHaveLength(active.length + 1);
  report("synthesis", {
    statements: active.length,
    wrongFacets,
    excluded: inactive.length,
    merged: 1,
    ruledOut: 1,
    ms,
  });
  expect(wrongFacets).toEqual([]);
});
