// Real keyboard interactions with no optional steps or swallowed failures.
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { choose, closeSettings, panelPage } from "../e2e/native-ui";
import { makeSandbox, seed } from "../e2e/seed";
import { KEPLER_JS, launch, type Running, SHOTS } from "./harness";

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

async function start(): Promise<Running> {
  const box = makeSandbox();
  try {
    await seed(KEPLER_JS, box.env);
  } catch (error) {
    box.remove();
    throw error;
  }
  run = await launch({ box, scale: 1, size: { width: 1180, height: 760 } });
  await expect(run.page.getByRole("navigation", { name: "Main" })).toBeVisible();
  return run;
}

for (const forced of [false, true]) {
  const tag = forced ? "forced" : "normal";
  test(`current keyboard states in ${tag} colours`, async () => {
    const r = await start();
    const { app, page } = r;
    const mode = forced ? "active" : "none";
    const shot = async (view: Page, name: string) => {
      expect(await view.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(forced);
      // Playwright's animation option does not settle the selection spring
      // driven by requestAnimationFrame. Capture the selected row at rest.
      await expect(view.locator("[data-selection-glide]:not([hidden])")).toHaveCount(0);
      await view.screenshot({
        path: join(SHOTS, `${tag}-${name}.png`),
        animations: "disabled",
      });
    };
    await page.emulateMedia({ forcedColors: mode });
    const side = page.getByRole("navigation", { name: "Main" });
    const project = side.getByTitle("Kepler", { exact: true }).and(page.locator("button"));
    await project.focus();
    await project.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(project).toBeFocused();
    await shot(page, "01-sidebar");
    await project.press("Enter");
    const tabs = page.getByRole("tablist", { name: "Project" });
    await tabs.getByRole("tab", { name: "Knowledge" }).press("Enter");
    await page.getByRole("tabpanel").getByRole("button", { name: "More", exact: true }).click();
    await choose(app, page, "All memories");
    const field = page.getByRole("searchbox", { name: "Search records" });
    await field.fill("SQLite");
    await expect(field).toBeFocused();
    const option = page.getByRole("option", { name: /Backups use the SQLite backup API/ });
    await expect(option).toBeVisible();
    await shot(page, "02-memories");
    await option.dblclick();
    const reader = page.locator("[data-reading-panel]");
    await expect(reader).toContainText("Never VACUUM INTO");
    const close = reader.getByRole("button", { name: "Close", exact: true });
    await close.focus();
    await expect(close).toBeFocused();
    await shot(page, "03-memory");
    await close.press("Enter");
    await expect(reader).toHaveCount(0);
    await tabs.getByRole("tab", { name: "Docs" }).press("Enter");
    await expect(page.getByRole("button", { name: "New document" })).toBeVisible();
    await shot(page, "04-documents");
    const search = await panelPage(app, page, "memento-search");
    await search.emulateMedia({ forcedColors: mode });
    await page.keyboard.press("Control+K");
    const box = search.getByRole("combobox", { name: "Search everything" });
    await expect(box).toBeFocused();
    await box.fill("SQLite");
    await expect(search.getByRole("option", { selected: true }).first()).toBeVisible();
    await shot(search, "05-search");
    await box.press("Escape");
    await side.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = await panelPage(app, page, "memento-settings");
    await settings.emulateMedia({ forcedColors: mode });
    const nav = settings.getByRole("navigation", { name: "Settings sections" });
    for (const name of ["Appearance", "Connected agents"]) {
      await nav.getByRole("button", { name, exact: true }).click();
      await expect(nav.locator('[aria-current="page"]')).toContainText(name);
      await shot(settings, `06-${name.replace(" ", "-")}`);
    }
    await closeSettings(settings);
    expect(r.errors).toEqual([]);
  });
}
