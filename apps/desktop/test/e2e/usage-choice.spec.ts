import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { panelPage } from "./native-ui";
import { makeSandbox } from "./seed";

for (const upgrade of [false, true]) {
  test(`explicit reporting choice on ${upgrade ? "upgrade" : "first run"}`, async () => {
    const box = makeSandbox();
    const config = join(box.dataDir, "config.json");
    writeFileSync(config, JSON.stringify(upgrade ? { firstRunDone: true, usagePing: true } : {}));
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [resolve(__dirname, "../..")],
      env: box.env,
    });
    try {
      const main = await app.firstWindow();
      await (await app.browserWindow(main)).evaluate((w) => w.setSize(820, 560));
      const page = upgrade ? await panelPage(app, main, "memento-update") : main;
      const choice = page.getByRole("region", { name: "Optional usage reporting" });
      await expect(choice).toBeVisible();
      expect(await main.evaluate(() => window.kepler.getUsagePing?.())).toBe(false);
      const button = choice.getByRole("button", {
        name: upgrade ? "No thanks" : "Allow usage reporting",
      });
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport();
      if (process.env.KEPLER_SHOTS)
        await page.screenshot({
          path: join(process.env.KEPLER_SHOTS, upgrade ? "upgrade.png" : "setup.png"),
        });
      await button.press("Enter");
      await expect.poll(() => JSON.parse(readFileSync(config, "utf8")).usageCount?.version).toBe(2);
      expect(await main.evaluate(() => window.kepler.getUsagePing?.())).toBe(!upgrade);
      expect(await main.evaluate(() => window.kepler.usageChoice?.())).toBeNull();
    } finally {
      await app.close();
      box.remove();
    }
  });
}
