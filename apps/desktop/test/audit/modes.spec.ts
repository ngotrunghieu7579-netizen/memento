// Matrices C and G: the app without WebGL, with reduced motion, and at Windows' display scales, on
// the ordinary seed. Find-only: screenshots and each screen's overflow list go to <shots>/modes.txt;
// a test fails only on errors in the console, the main process or the host.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { closeSettings, panelPage } from "../e2e/native-ui";
import { makeSandbox, seed } from "../e2e/seed";
import { KEPLER_JS, type LaunchOptions, launch, overflow, type Running, SHOTS } from "./harness";

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

const CASES: { name: string; options: LaunchOptions }[] = [
  { name: "no-webgl", options: { webgl: false } },
  { name: "reduced-motion", options: { reducedMotion: true } },
  { name: "scale-100-820", options: { scale: 1, size: { width: 820, height: 560 } } },
  { name: "scale-150-820", options: { scale: 1.5, size: { width: 820, height: 560 } } },
  { name: "scale-200-820", options: { scale: 2, size: { width: 820, height: 560 } } },
  { name: "scale-200-1180", options: { scale: 2, size: { width: 1180, height: 760 } } },
];

for (const c of CASES) {
  test(`modes: ${c.name}`, async () => {
    const box = makeSandbox();
    try {
      await seed(KEPLER_JS, box.env);
    } catch (error) {
      box.remove();
      throw error;
    }
    run = await launch({ box, ...c.options });
    const r = run;
    const { page } = r;
    const dock = page.getByRole("navigation", { name: "Main" });
    await expect(dock).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "All projects" })).toBeVisible();
    const mainWindow = await r.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.fromId(1);
      if (!win) throw new Error("Missing main window");
      return {
        opacity: win.getOpacity(),
        focused: win.isFocused(),
        background: win.getBackgroundColor().toLowerCase(),
      };
    });
    if (!process.env.SHOW_TEST_WINDOWS) {
      expect(mainWindow.opacity).toBe(0);
      expect(mainWindow.focused).toBe(false);
    }
    if (process.platform === "win32") expect(mainWindow.background).toBe("#08090a");
    const webgl = await page.evaluate(
      () => document.createElement("canvas").getContext("webgl2") !== null,
    );
    const log: string[] = [`##### ${c.name} (WebGL ${webgl ? "works" : "is off"})`];
    const seen = new Set<string>();
    const note = async (name: string) => {
      await page.waitForTimeout(600);
      await r.shot(`modes-${c.name}-${name}`);
      const view = await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`);
      const out = (await overflow(page)).filter((line) => !seen.has(line));
      for (const line of out) seen.add(line);
      const heading = await page
        .getByRole("heading", { level: 1 })
        .first()
        .textContent({ timeout: 1_000 })
        .catch(() => "(no h1)");
      log.push(
        `=== ${name} (viewport ${view}, h1 "${heading}")\n${out.join("\n") || "(nothing outside the window)"}`,
      );
    };
    await note("1-start");
    for (const label of ["Sessions", "Handoffs", "Skills", "All projects"]) {
      await dock.getByRole("button", { name: new RegExp(`^${label}`) }).click();
      await expect(page.getByRole("heading", { level: 1, name: label })).toBeVisible();
      await note(`2-${label.toLowerCase()}`);
    }
    await dock.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = await panelPage(r.app, page, "memento-settings");
    await expect(settings.getByRole("main", { name: "Settings" })).toBeVisible();
    await expect(
      settings
        .getByRole("navigation", { name: "Settings sections" })
        .locator('[aria-current="page"]'),
    ).toBeInViewport();
    await settings.screenshot({ path: join(SHOTS, `modes-${c.name}-settings.png`) });
    await closeSettings(settings);
    await page.keyboard.press("Control+K");
    const palette = await panelPage(r.app, page, "memento-search");
    await palette
      .getByRole("dialog", { name: "Search everything" })
      .getByRole("combobox")
      .fill("cà phê");
    await expect(palette.getByRole("option", { name: /Cà phê/ }).first()).toBeVisible();
    await palette.screenshot({ path: join(SHOTS, `modes-${c.name}-palette.png`) });
    await palette.keyboard.press("Escape");
    await note("4-after-esc");
    log.push(`errors:\n${r.errors.join("\n") || "(none)"}`);
    appendFileSync(join(SHOTS, "modes.txt"), `${log.join("\n\n")}\n\n`);
    expect(log.join("\n")).not.toContain("page scrolls sideways");
    if (c.options.reducedMotion)
      expect(
        await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches),
      ).toBe(true);
    expect(r.errors).toEqual([]);
  });
}
