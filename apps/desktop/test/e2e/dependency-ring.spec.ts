import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { BASE, DEPENDENT, openMemory, seedEnhanced } from "./enhanced";
import { call, connect, makeSandbox } from "./seed";

const APP_DIR = resolve(__dirname, "..", "..");
const KEPLER_JS = join(APP_DIR, "..", "..", "packages", "backend", "dist", "kepler.js");

test("the reader marks an evolved dependency with a hollow ring until reconfirmed", async () => {
  const box = makeSandbox();
  try {
    const { base, dependent } = await seedEnhanced(KEPLER_JS, box.env, box.root);
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [APP_DIR],
      env: box.env,
    });
    try {
      const page = await app.firstWindow();
      // Everything still, so the ring and the moon are compared on the same frame.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
      // The dependency indicator moved from the retired space into the reader.
      const panel = await openMemory(app, page, DEPENDENT);
      const connections = panel.getByRole("list", { name: "Memories" });
      const row = connections.getByRole("listitem").filter({ hasText: BASE });
      const ring = connections.locator('[data-state] > span[aria-hidden="true"]');
      await expect(row).toContainText("Now version 3");
      await expect(ring).toHaveCount(1);
      const state = row.locator('[data-state="changed"]');
      await expect(state.locator('span[aria-hidden="true"]')).toHaveCount(1);
      await ring.scrollIntoViewIfNeeded();
      await expect(ring).toBeInViewport();
      await expect(ring).toHaveCSS("border-radius", "50%");
      await expect(ring).toHaveCSS("box-shadow", /inset/);
      const box2 = await ring.boundingBox();
      const bounds = await state.boundingBox();
      if (!bounds || !box2) throw new Error("Missing dependency indicator");
      expect(box2.width).toBe(9);
      expect(box2.height).toBe(9);
      expect(Math.abs(box2.y + box2.height / 2 - bounds.y - bounds.height / 2)).toBeLessThan(1.5);
      if (process.env.KEPLER_SHOTS)
        await page.screenshot({ path: join(process.env.KEPLER_SHOTS, "dependency-ring.png") });

      // A separate MCP client confirms the dependency without editing either memory.
      const client = await connect(KEPLER_JS, box.env, "claude-code");
      try {
        await call(client, "memory_link", { from: dependent, to: base, kind: "depends_on" });
        await expect(row).toContainText("Version 3, when recorded");
        await expect(ring).toHaveCount(0);
      } finally {
        await client.close();
      }
    } finally {
      await app.close();
    }
  } finally {
    box.remove();
  }
});
