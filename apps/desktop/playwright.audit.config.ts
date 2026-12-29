import { defineConfig } from "@playwright/test";
import "./test/quiet-windows";

// The beta audit's runs of the built app, kept out of `test:e2e`:
//   pnpm --filter @kepler/desktop exec playwright test -c playwright.audit.config.ts <spec>
// One window at a time: a window behind another gives stale screenshots.
export default defineConfig({
  testDir: "test/audit",
  globalSetup: "./test/quiet-package.ts",
  testMatch: "**/*.spec.ts",
  timeout: 600_000,
  expect: { timeout: 15_000 },
  workers: 1,
  use: { screenshot: "only-on-failure", actionTimeout: 12_000 },
  reporter: "list",
  outputDir: "test-results/audit",
});
