// The current workspace uses a sidebar in place of the old space and its legend.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "@playwright/test";
import { closeMenu, MAC, menuRows } from "../e2e/native-ui";
import { makeSandbox, seed } from "../e2e/seed";
import { seedEdges } from "./edge-seed";
import { KEPLER_JS, launch, type Running, SIZES } from "./harness";

let run: Running | undefined;

test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

async function start(long = false) {
  const box = makeSandbox();
  try {
    await seed(KEPLER_JS, box.env);
    await seedEdges(box.env);
    if (long) await createProject(box.env, CJK_60);
    run = await launch({ box, size: { width: 820, height: 560 } });
    return run;
  } catch (error) {
    box.remove();
    throw error;
  }
}

test("all 30 projects stay reachable, with a separate scrolling region at every window size", async () => {
  const r = await start();
  const { page } = r;
  const sidebar = page.getByRole("navigation", { name: "Main" });
  const projects = sidebar.locator('[aria-label^="Show views for "]');
  await expect(projects).toHaveCount(30);
  const scroller = sidebar
    .locator(":scope > div")
    .filter({ has: page.locator('[aria-label^="Show views for "]') })
    .first();
  const foot = sidebar.getByRole("button", { name: "Settings", exact: true });
  for (const size of SIZES) {
    await r.resize(size.width, size.height);
    const win = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const box = await scroller.boundingBox(),
      button = await foot.boundingBox();
    if (!box || !button) throw new Error("Missing sidebar navigation");
    expect(box.y, size.name).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, size.name).toBeLessThanOrEqual(button.y + 1);
    expect(button.y + button.height, size.name).toBeLessThanOrEqual(win.height + 1);
    expect(box.x + box.width, size.name).toBeLessThan(win.width);
    await expect(foot).toBeInViewport();
    await r.shot(`sidebar-${size.name}`);
  }
  await r.resize(820, 560);
  const metrics = () =>
    scroller.evaluate((el) => ({
      top: el.scrollTop,
      height: el.scrollHeight,
      client: el.clientHeight,
    }));
  const before = await metrics();
  expect(before.height).toBeGreaterThan(before.client);
  const at = await scroller.boundingBox();
  if (!at) throw new Error("Sidebar did not render");
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await metrics()).top).toBeGreaterThan(before.top);
  const last = projects.last();
  await last.focus();
  await expect(last).toBeInViewport({ ratio: 0.99 });
  await expect(last).toBeFocused();
  await expect(foot).toBeInViewport();
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollTop,
      document.getElementById("root")?.scrollTop,
    ]),
  ).toEqual([0, 0]);
  await r.shot("sidebar-820x560-scrolled");
  expect(r.errors).toEqual([]);
});

/** A 60-character CJK project name (the back end allows 100). */
const CJK_60 = "東京の旅行計画と食べ物のリスト".repeat(4);

async function createProject(env: Record<string, string>, name: string): Promise<void> {
  const client = new Client({ name: "claude-code", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [KEPLER_JS, "mcp"],
      env,
      stderr: "pipe",
    }),
  );
  try {
    expect(
      (
        await client.callTool({
          name: "project_create",
          arguments: { name, description: "Long name." },
        })
      ).isError,
    ).not.toBe(true);
    expect(
      (
        await client.callTool({
          name: "memory_save",
          arguments: {
            title: "A memory on the long name",
            body: "So the sidebar displays a count.",
            kind: "note",
            project: name,
          },
        })
      ).isError,
    ).not.toBe(true);
  } finally {
    await client.close();
  }
}

test("60-character project names, nested views and menus remain usable by keyboard at the window edges", async () => {
  const r = await start(true);
  const { page, app } = r;
  const sidebar = page.getByRole("navigation", { name: "Main" });
  const entry = sidebar.getByTitle(CJK_60, { exact: true }).and(page.locator("button"));
  await entry.focus();
  await expect(entry).toBeInViewport({ ratio: 0.98 });
  await expect(entry).toContainText(CJK_60);
  await entry.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: CJK_60 })).toBeVisible();
  await r.shot("cjk-name-820x560");
  const disclose = sidebar.getByRole("button", { name: `Show views for ${CJK_60}` });
  if ((await disclose.getAttribute("aria-expanded")) !== "true") await disclose.press("Space");
  await expect(disclose).toHaveAttribute("aria-expanded", "true");
  const target = sidebar.getByRole("button", { name: `Go to Sessions in ${CJK_60}` });
  await target.press("Enter");
  await expect(page.getByRole("tab", { name: "Sessions", selected: true })).toBeVisible();
  await expect(target).toHaveAttribute("aria-current", "page");
  const buttons = sidebar.locator('button[title]:has(+ button[aria-label^="Actions for "])');
  await expect(buttons).toHaveCount(31);
  for (const [index, item] of [entry, buttons.first(), buttons.last()].entries()) {
    await item.focus();
    await expect(item).toBeInViewport();
    await item.press("Shift+F10");
    expect(await menuRows(app, page)).toContain("Project settings");
    if (!MAC) await expect(page.getByRole("menu")).toBeInViewport({ ratio: 0.99 });
    await r.shot(`project-menu-${index}`);
    await closeMenu(app, page);
    await expect(item.locator("+ button")).toHaveAttribute("aria-expanded", "false");
  }
  expect(r.errors).toEqual([]);
});
