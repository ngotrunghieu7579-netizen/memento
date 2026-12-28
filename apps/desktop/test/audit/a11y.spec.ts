// Area 6: the keyboard walk and the forced-colours pass, in the built app on a sandbox.
// Run: pnpm --filter @kepler/desktop exec playwright test -c playwright.audit.config.ts a11y.spec.ts
// KEPLER_AUDIT_SHOTS=<dir> keeps the screenshots (normal and forced colours).
import { expect, type Page, test } from "@playwright/test";
import { openMemory } from "../e2e/enhanced";
import { choose, closeSettings, MAC, panelPage } from "../e2e/native-ui";
import { COFFEE_TITLE, makeSandbox, seed } from "../e2e/seed";
import { KEPLER_JS, launch, type Running } from "./harness";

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
  await expect(run.page.getByRole("heading", { level: 1, name: "All projects" })).toBeVisible();
  return run;
}

/** What has the keyboard focus and whether it shows the app's ring (a 2px outline, on it, on an
 *  ancestor that contains the focus, or on the selected row inside it). */
async function focusInfo(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const ring = (node: Element, pseudo?: string) => {
      const s = getComputedStyle(node, pseudo);
      return (
        s.outlineStyle !== "none" &&
        Number.parseFloat(s.outlineWidth) >= 2 &&
        !/rgba\(\d+, \d+, \d+, 0\)/.test(s.outlineColor)
      );
    };
    const chain: Element[] = [el];
    for (let p = el.parentElement, i = 0; p && i < 4; p = p.parentElement, i++)
      if (p.matches(":focus-within")) chain.push(p);
    const inside = el.querySelector('[aria-selected="true"]');
    // The separator's visible ring surrounds its grip, not its transparent hit area.
    // In normal mode text fields use the design system's inset focus line or AppKit.
    const field = el.matches("input,textarea") && !matchMedia("(forced-colors: active)").matches;
    const fieldRing =
      field &&
      (el.hasAttribute("data-native-search") ||
        chain.some((node) => getComputedStyle(node).boxShadow.includes("inset")));
    const ok =
      fieldRing ||
      chain.some((node) => ring(node) || ring(node, "::after") || ring(node, "::before")) ||
      (inside ? ring(inside) : false);
    const name =
      el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 30) || el.className;
    return {
      ok,
      role: el.getAttribute("role") ?? el.tagName.toLowerCase(),
      name,
      outline: `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth}`,
      key: `${el.tagName}|${el.getAttribute("role")}|${name}`,
    };
  });
}

/** Tab through a surface; every stop must show a ring. Returns the stops for the log. */
async function walk(page: Page, label: string, max = 30): Promise<string[]> {
  const stops: string[] = [];
  const bad: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
    const info = await focusInfo(page);
    if (!info) continue;
    if (seen.has(info.key)) break; // the loop closed
    seen.add(info.key);
    stops.push(`${info.role} "${info.name}" ${info.outline}`);
    if (!info.ok) bad.push(`${info.role} "${info.name}" ${info.outline}`);
  }
  expect(bad, `${label}: stops without a visible focus indicator`).toEqual([]);
  expect(stops.length, `${label}: the walk reached something`).toBeGreaterThan(0);
  return stops;
}

test("keyboard walk across the workspace, primary pages, Settings and Search", async () => {
  const r = await start();
  const { page, app } = r;
  const sidebar = page.getByRole("navigation", { name: "Main" });
  await walk(page, "All projects", 36);
  for (const name of ["Sessions", "Handoffs", "Skills"]) {
    await sidebar.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await walk(page, name, 40);
    await r.shot(`a11y-${name.toLowerCase()}`);
  }
  await sidebar.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = await panelPage(app, page, "memento-settings");
  await expect(settings.getByRole("main", { name: "Settings" })).toBeVisible();
  await walk(settings, "Settings", 32);
  await closeSettings(settings);
  await page.keyboard.press("Control+K");
  const search = await panelPage(app, page, "memento-search");
  const box = search.getByRole("dialog", { name: "Search everything" }).getByRole("combobox");
  await expect(box).toBeFocused();
  expect(await focusInfo(search)).toMatchObject({
    ok: true,
    role: "combobox",
    name: "Search everything",
  });
  await search.keyboard.press("Tab");
  await expect(box).toBeFocused();
  expect((await focusInfo(search))?.ok).toBe(true);
  expect(r.errors).toEqual([]);
});

test("keyboard walk across memory search, a selected dependency and the project tabs", async () => {
  const r = await start();
  const { page, app } = r;
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: /^Kepler/ })
    .click();
  const tabs = page.getByRole("tablist", { name: "Project" });
  const knowledge = tabs.getByRole("tab", { name: "Knowledge" });
  await knowledge.click();
  await knowledge.press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: "Handoffs" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(knowledge).toBeFocused();
  expect((await focusInfo(page))?.ok).toBe(true);
  await page.getByRole("tabpanel").getByRole("button", { name: "More", exact: true }).click();
  await choose(app, page, "All memories");
  const field = page.getByRole("searchbox", { name: "Search records" });
  await field.focus();
  await field.fill("SQLite");
  await expect(field).toBeFocused();
  expect((await focusInfo(page))?.ok).toBe(true);
  const option = page
    .getByRole("tabpanel")
    .getByRole("option")
    .filter({ hasText: "Backups use the SQLite backup API" })
    .first();
  await expect(option).toBeVisible();
  await option.dblclick();
  await expect(
    page
      .locator("[data-reading-panel]")
      .getByRole("heading", { name: "Backups use the SQLite backup API" }),
  ).toBeVisible();
  await walk(page, "Memory reader", 16);
  expect(r.errors).toEqual([]);
});

test("forced colours distinguish navigation, selection and keyboard focus", async () => {
  const r = await start();
  const { page, app } = r;
  await page.emulateMedia({ forcedColors: "active" });
  const sidebar = page.getByRole("navigation", { name: "Main" });
  await sidebar.getByRole("button", { name: "Sessions", exact: true }).click();
  const current = sidebar.locator('[aria-current="page"]').first();
  await expect(current).toHaveCSS("outline-style", "solid");
  await expect(current).toHaveCSS("outline-width", "2px");
  await current.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(current).toBeFocused();
  await expect(current).toHaveCSS("outline-style", "double");
  await r.shot("a11y-forced-sidebar");
  await sidebar.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = await panelPage(app, page, "memento-settings");
  await settings.emulateMedia({ forcedColors: "active" });
  const entry = settings
    .getByRole("navigation", { name: "Settings sections" })
    .locator('[aria-current="page"]');
  await expect(entry).toHaveCSS("outline-style", "solid");
  await expect(entry).toHaveCSS("outline-width", "2px");
  await closeSettings(settings);
  await page.keyboard.press("Control+K");
  const search = await panelPage(app, page, "memento-search");
  await search.emulateMedia({ forcedColors: "active" });
  const palette = search.getByRole("dialog", { name: "Search everything" });
  await expect(palette).toBeVisible();
  await expect(palette.locator(":scope > div").first()).toHaveCSS("outline-style", "solid");
  const field = palette.getByRole("combobox");
  await field.fill("SQLite");
  await expect(palette.getByRole("option", { selected: true }).first()).toHaveCSS(
    "outline-width",
    "2px",
  );
  await expect(field).toBeFocused();
  expect((await focusInfo(search))?.ok).toBe(true);
  expect(r.errors).toEqual([]);
});

test("one h1 in each workspace state, including the reader and Settings", async () => {
  const r = await start();
  const { page, app } = r;
  const heading = async (view: Page, name: string) => {
    const titles = view.getByRole("heading", { level: 1 });
    await expect(titles).toHaveCount(1);
    await expect(titles).toHaveAccessibleName(name);
  };
  await heading(page, "All projects");
  const sidebar = page.getByRole("navigation", { name: "Main" });
  for (const name of ["Sessions", "Handoffs", "Skills", "All projects"]) {
    await sidebar.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await heading(page, name);
  }
  await sidebar.getByRole("button", { name: /^Hanoi trip/ }).click();
  await heading(page, "Hanoi trip");
  for (const name of ["Sessions", "Knowledge", "Handoffs", "Overview"]) {
    await page
      .getByRole("tablist", { name: "Project" })
      .getByRole("tab", { name, exact: true })
      .click();
    await heading(page, "Hanoi trip");
  }
  const panel = await openMemory(app, page, COFFEE_TITLE);
  await expect(panel).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await sidebar.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = await panelPage(app, page, "memento-settings");
  await heading(settings, "Settings");
  if (MAC) await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await closeSettings(settings);
  expect(r.errors).toEqual([]);
});

for (const webgl of [true, false]) {
  test(`one focused h1 on every setup step, then focus on search, GPU enabled ${webgl}`, async () => {
    run = await launch({ firstRun: true, webgl, size: { width: 1180, height: 760 } });
    const { page } = run;
    const blocked: string[] = [];
    page.on("console", (m) => {
      if (/aria-hidden/i.test(m.text())) blocked.push(m.text());
    });
    const dialog = page.getByRole("dialog");
    for (const [title, action] of [
      ["One shared memory for your AI apps", "Get started"],
      ["Connect your AI apps", "Next"],
      ["Make it smarter", "Next"],
      ["You're all set", "I'll explore on my own"],
    ] as const) {
      const headings = page.getByRole("heading", { level: 1 });
      await expect(headings).toHaveCount(1);
      await expect(headings).toHaveText(title);
      await expect(headings).toBeFocused();
      await dialog.getByRole("button", { name: action, exact: true }).click();
    }
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Search everything" })).toBeFocused();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(["All projects"]);
    await expect(
      page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "All projects" }),
    ).toHaveAttribute("aria-current", "page");
    expect(run.errors).toEqual([]);
    expect(blocked).toEqual([]);
  });
}
