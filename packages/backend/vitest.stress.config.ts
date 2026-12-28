import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";

export default mergeConfig(
  base,
  defineConfig({
    test: {
      env: { MEMENTO_STRESS: "1" },
      maxWorkers: 1,
      testTimeout: 180_000,
      include: [
        "test/mcp-concurrency.test.ts",
        "test/database-lifecycle.test.ts",
        "test/workspace-backup.test.ts",
        "test/*.benchmark.ts",
      ],
    },
  }),
);
