// Walk current screens with long, multilingual and adversarial content at both supported sizes.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openMemory } from "../e2e/enhanced";
import { closeSettings, panelPage } from "../e2e/native-ui";
import { makeSandbox, seed } from "../e2e/seed";
import {
  CJK_PROJECT,
  CJK_TITLE,
  LONG_PROJECT,
  RTL_PROJECT,
  seedEdges,
  UNBROKEN,
} from "./edge-seed";
import { KEPLER_JS, launch, overflow, type Running, SHOTS } from "./harness";

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

test("edge data stays readable and inert at default and minimum size", async () => {
  const box = makeSandbox();
  try {
    await seed(KEPLER_JS, box.env);
    await seedEdges(box.env);
    run = await launch({ box });
  } catch (error) {
    box.remove();
    throw error;
  }
  const r = run;
  const { page, app } = r;
  const log: string[] = [];
  const violations: string[] = [];
  const side = page.getByRole("navigation", { name: "Main" });
  const note = async (name: string, view: Page = page) => {
    await view.screenshot({ path: join(SHOTS, `edge-${name}.png`), animations: "disabled" });
    const bad = await overflow(view);
    log.push(`${name} ${JSON.stringify(bad)}`);
    expect.soft(bad, name).toEqual([]);
  };
  page.on("dialog", async (d) => {
    violations.push("unexpected dialog");
    await d.dismiss();
  });
  page.on("request", (request) => {
    if (request.url().includes("example.com/")) violations.push("external content request");
  });
  for (const [width, height] of [
    [1180, 760],
    [820, 560],
  ] as const) {
    await r.resize(width, height);
    await side.getByRole("button", { name: "All projects", exact: true }).click();
    await expect(
      side.getByTitle(LONG_PROJECT, { exact: true }).and(page.locator("button")),
    ).toBeAttached();
    await note(`${width}-projects`);
    for (const name of [RTL_PROJECT, CJK_PROJECT]) {
      await side.getByTitle(name, { exact: true }).and(page.locator("button")).click();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await note(width + (name === CJK_PROJECT ? "-cjk" : "-rtl"));
    }
    await page.getByRole("tab", { name: "Sessions", exact: true }).click();
    await expect(
      page.getByRole("tabpanel").getByRole("button", { name: /^A session whose title goes on/ }),
    ).toBeVisible();
    await note(`${width}-sessions`);
    for (const [title, fragment, label] of [
      [UNBROKEN, "no place to break", "unbroken"],
      [CJK_TITLE, "東京で寿司", "cjk-memory"],
      ["مرحبا بالعالم: ملاحظة بالعربية", "من اليمين", "rtl-memory"],
      ["Về việc học tiếng Việt mỗi ngày, đều đặn", "Mỗi ngày", "vietnamese"],
      ["🎉🚀✨ Emoji only 👨‍👩‍👧‍👦 family", "skin tone", "emoji"],
      ["A very long body", "Lorem ipsum dolor", "long-body"],
      ["Markdown that tries things", "A heading", "markdown"],
    ] as const) {
      const reader = await openMemory(app, page, title);
      await expect(reader).toContainText(fragment);
      const close = reader.getByRole("button", { name: "Close", exact: true });
      await expect(close).toBeInViewport();
      if (label === "long-body") {
        expect(((await reader.textContent()) ?? "").match(/Lorem ipsum/g)?.length).toBe(700);
        await reader
          .getByText(/Lorem ipsum/)
          .first()
          .evaluate((el) => el.scrollIntoView({ block: "center" }));
        const dimensions = await reader.boundingBox();
        if (!dimensions) throw new Error("Missing reader");
        await page.mouse.move(
          dimensions.x + dimensions.width / 2,
          dimensions.y + dimensions.height / 2,
        );
        await page.mouse.wheel(0, 2000);
        await expect
          .poll(() =>
            reader.evaluate((el) =>
              Array.from(el.querySelectorAll("*")).some((n) => n.scrollTop > 0),
            ),
          )
          .toBe(true);
        await expect(close).toBeInViewport({ ratio: 0.99 });
        // Browser find and keyboard navigation can scroll ancestors programmatically.
        await reader
          .getByText(/Lorem ipsum/)
          .first()
          .hover();
        await expect(close).toBeInViewport({ ratio: 0.99 });
        expect(await reader.evaluate((el) => el.parentElement?.scrollTop)).toBe(0);
      }
      if (label === "markdown") {
        await expect(reader.locator("script,iframe,object,embed,img[src^='http']")).toHaveCount(0);
        expect(violations).toEqual([]);
      }
      await note(`${width}-${label}`);
      await close.click();
      await expect(reader).toHaveCount(0);
    }
    const search = await panelPage(app, page, "memento-search");
    await page.keyboard.press("Control+K");
    const field = search.getByRole("combobox", { name: "Search everything" });
    await field.fill(CJK_TITLE);
    await expect(search.getByRole("option").filter({ hasText: CJK_TITLE })).toBeVisible();
    await note(`${width}-palette-cjk`, search);
    await field.fill(UNBROKEN);
    await expect(search.getByRole("option").filter({ hasText: UNBROKEN })).toBeVisible();
    await note(`${width}-palette-long`, search);
    await field.fill("Archived on purpose");
    await expect(search.getByRole("option").filter({ hasText: UNBROKEN })).toHaveCount(0);
    await expect(search.getByRole("option").filter({ hasText: "Archived on purpose" })).toHaveCount(
      0,
    );
    await field.press("Escape");
    await side.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = await panelPage(app, page, "memento-settings");
    await expect(settings.getByRole("main", { name: "Settings" })).toBeVisible();
    await note(`${width}-settings`, settings);
    await closeSettings(settings);
  }
  writeFileSync(join(SHOTS, "edge.txt"), log.join("\n"));
  expect(violations).toEqual([]);
  expect(r.errors).toEqual([]);
});
