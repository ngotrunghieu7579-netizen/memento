import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";

export function coverageTable(backend, desktop) {
  const result = [
    "### Unit and integration test coverage",
    "",
    "| Package | Lines | Branches | Functions | Statements |",
    "| --- | ---: | ---: | ---: | ---: |",
  ];
  for (const [name, report] of [
    ["Backend", backend],
    ["Desktop", desktop],
  ]) {
    const values = ["lines", "branches", "functions", "statements"].map((key) => {
      const { covered, total } = report?.total?.[key] ?? {};
      assert(
        Number.isSafeInteger(total) &&
          total > 0 &&
          Number.isSafeInteger(covered) &&
          covered >= 0 &&
          covered <= total,
        `Invalid ${name} ${key} coverage`,
      );
      return `${((covered * 100) / total).toFixed(2)}% (${covered}/${total})`;
    });
    result.push(`| ${name} | ${values.join(" | ")} |`);
  }
  return result.concat("").join("\n");
}

if (import.meta.main) {
  const load = (pkg) => JSON.parse(readFileSync(`${pkg}/coverage/coverage-summary.json`, "utf8"));
  const report = coverageTable(load("packages/backend"), load("apps/desktop"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  console.log(report);
}
