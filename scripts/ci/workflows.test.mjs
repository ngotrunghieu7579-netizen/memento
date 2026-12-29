import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";

const read = (path) => readFileSync(new URL(`../../.github/${path}`, import.meta.url), "utf8");
const workflow = (name) => load(read(`workflows/${name}.yml`));
const ci = workflow("ci");
const nightly = workflow("nightly");
const release = workflow("release");

test("the ruleset waits for both target architectures and dependency checks even in a merge queue", () => {
  const config = JSON.parse(read("rulesets/merge-gate.json"));
  const rules = config.rules.find((r) => r.type === "required_status_checks").parameters;
  assert.equal(config.enforcement, "active");
  assert.deepEqual(config.conditions.ref_name.include, ["~DEFAULT_BRANCH"]);
  assert.equal(rules.strict_required_status_checks_policy, true);
  assert.deepEqual(rules.required_status_checks, [
    { context: ci.jobs.gate.name, integration_id: 15368 },
  ]);
  assert.match(ci.jobs.gate.if, /always\(\)/);
  assert.deepEqual(ci.jobs.gate.needs, ["desktop", "dependencies"]);
  for (const event of ["pull_request", "merge_group"]) assert.ok(Object.hasOwn(ci.on, event));
  for (const job of [ci.jobs.desktop, nightly.jobs.regression, release.jobs.package]) {
    const targets = job.strategy.matrix.include
      .map(({ platform, arch }) => `${platform}-${arch}`)
      .sort();
    assert.deepEqual(targets, ["mac-arm64", "windows-x64"]);
    assert.ok(job.steps.some((s) => s.uses === "./.github/actions/verify"));
  }
});

test("only the release job receives write access and only on a pushed tag after package verification", () => {
  for (const entry of [ci, nightly, release]) {
    assert.equal(entry.permissions.contents, "read");
    for (const job of Object.values(entry.jobs)) {
      if (job !== release.jobs.release) assert.notEqual(job.permissions?.contents, "write");
      for (const { uses } of job.steps)
        if (uses && !uses.startsWith("./")) assert.match(uses, /@[a-f0-9]{40}$/);
    }
  }
  assert.equal(release.jobs.release.permissions.contents, "write");
  assert.equal(
    release.jobs.release.if,
    "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/')",
  );
  assert.equal(release.jobs.release.needs, "verify");
  assert.equal(release.jobs.verify.needs, "package");
  assert.equal(release.jobs.package.needs, "preflight");
  const validation = load(read("actions/verify/action.yml"));
  for (const action of [validation, load(read("actions/setup/action.yml"))])
    for (const { uses } of action.runs.steps)
      if (uses && !uses.startsWith("./")) assert.match(uses, /@[a-f0-9]{40}$/);
  const ordered = validation.runs.steps.map((step) => step.run).filter(Boolean);
  assert.deepEqual(ordered.slice(0, 4), ["pnpm lint", "pnpm typecheck", "pnpm test", "pnpm build"]);
  assert.match(ordered[4], /unset SHOW_TEST_WINDOWS/);
  assert.match(ordered[4], /test:essential/);
  assert.match(ordered[4], /test:e2e/);
  assert.match(ordered[5], /coverage.mjs/);
});

test("coverage summaries contain both packages, validate counts and reject empty reports", async () => {
  const { coverageTable } = await import("./coverage.mjs");
  const report = (covered = 2, total = 3) => ({
    total: Object.fromEntries(
      ["lines", "statements", "functions", "branches"].map((key) => [key, { covered, total }]),
    ),
  });
  const result = coverageTable(report(), report(4, 5));
  assert.match(result, /Backend.*66.67%.*2.*3/);
  assert.match(result, /Desktop.*80.00%.*4.*5/);
  for (const broken of [undefined, {}, report(0, 0), report(4), report(-1), report(1.5)]) {
    assert.throws(() => coverageTable(report(), broken));
  }
});
test("nightly verifies the pinned model and measures full-sized libraries on each platform", () => {
  const { steps } = nightly.jobs.regression;
  const model = steps.find((s) => s.run?.includes("scripts/ci/retrieval-model.mjs"));
  const validation = steps.find((s) => s.uses === "./.github/actions/verify");
  const stress = steps.find((s) => s.run === "pnpm test:stress");
  const audit = steps.find((s) => s.run === "pnpm test:audit");
  for (const step of [model, validation, stress, audit]) assert.ok(step);
  assert(steps.indexOf(model) < steps.indexOf(validation));
  assert(steps.indexOf(validation) < steps.indexOf(stress));
  assert(steps.indexOf(stress) < steps.indexOf(audit));
  assert.equal(validation.with.suite, "full");
  assert.ok(model.env.MODELS);
  assert.equal(validation.env.KEPLER_PASSAGE_TEST_MODELS, model.env.MODELS);
  assert.equal(stress.env.KEPLER_PASSAGE_TEST_MODELS, model.env.MODELS);
  assert.equal(stress.env.MEMENTO_BENCHMARK_NOTES, "5000");
  assert.ok(steps.some((s) => s.if === "always()" && s.with?.path?.includes("benchmark-results/")));
});
