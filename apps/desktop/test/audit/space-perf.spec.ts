// Time the workspace and search that desktop users actually see. All data comes through stdio.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { panelPage } from "../e2e/native-ui";
import { makeSandbox } from "../e2e/seed";
import { seedBig } from "./big-seed";
import { KEPLER_JS, launch, type Running } from "./harness";

let run: Running | undefined;
test.afterEach(async () => {
  await run?.close();
  run?.box.remove();
  run = undefined;
});

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => Number((sorted[Math.ceil(p * sorted.length) - 1] ?? 0).toFixed(2));
  return { samples: values.length, median: at(0.5), p95: at(0.95), max: at(1) };
}

test("draw and search 5,000 memories in 30 projects", async () => {
  const box = makeSandbox();
  const seedStart = performance.now();
  let seedMs: number;
  let started: number;
  try {
    await seedBig(KEPLER_JS, box.env);
    seedMs = Math.round(performance.now() - seedStart);
    started = performance.now();
    run = await launch({ box, size: { width: 820, height: 560 } });
  } catch (error) {
    box.remove();
    throw error;
  }
  const r = run;
  const { page, app } = r;
  const sidebar = page.getByRole("navigation", { name: "Main" });
  const items = sidebar.locator('[aria-label^="Show views for "]');
  await expect(items).toHaveCount(30, { timeout: 60_000 });
  const projects = page.getByRole("region", { name: "Projects", exact: true });
  await expect(projects.getByTitle("Project 30", { exact: true }).first()).toBeAttached();
  const startupToProjectsMs = Math.round(performance.now() - started);
  const metrics = async () =>
    app.evaluate(({ app }) => {
      const all = app.getAppMetrics();
      return {
        processes: all.length,
        workingSetMiB: Math.round(all.reduce((sum, p) => sum + p.memory.workingSetSize, 0) / 1024),
        cpuPercent: Number(all.reduce((sum, p) => sum + p.cpu.percentCPUUsage, 0).toFixed(2)),
      };
    });
  const initial = await metrics();
  const frames = Number(process.env.KEPLER_PERF_FRAMES ?? 600);
  expect(Number.isInteger(frames) && frames >= 60 && frames <= 5000).toBe(true);
  const samples = await projects.evaluate(async (el, n) => {
    let scroll = el.parentElement;
    while (
      scroll &&
      (!/(auto|scroll)/.test(getComputedStyle(scroll).overflowY) ||
        scroll.scrollHeight <= scroll.clientHeight)
    )
      scroll = scroll.parentElement;
    if (!scroll) throw new Error("No scrollable project list");
    const range = scroll.scrollHeight - scroll.clientHeight;
    const intervals: number[] = [];
    const scrollWork: number[] = [];
    let last = 0;
    for (let i = 0; i <= n; i++) {
      const now = await new Promise<number>((done) => requestAnimationFrame(done));
      if (i > 0) intervals.push(now - last);
      last = now;
      const begin = performance.now();
      scroll.scrollTop = (range * (1 - Math.cos((4 * Math.PI * i) / n))) / 2;
      scroll.getBoundingClientRect();
      scrollWork.push(performance.now() - begin);
    }
    return { intervals, scrollWork, range };
  }, frames);
  const afterScroll = await metrics();
  await r.shot("large-library");
  const search = await panelPage(app, page, "memento-search");
  const boxSearch = search.getByRole("combobox", { name: "Search everything" });
  const latencies: number[] = [];
  const batches = [];
  for (let i = 0; i < 30; i++) {
    const title = `Seeded memory ${1001 + i * 113}`;
    await page.keyboard.press("Control+K");
    await expect(boxSearch).toBeFocused();
    const begin = performance.now();
    await boxSearch.fill(title);
    await expect(search.getByRole("option").filter({ hasText: title }).first()).toBeVisible();
    latencies.push(performance.now() - begin);
    await boxSearch.press("Escape");
    await expect(search.getByRole("dialog", { name: "Search everything" })).toHaveCount(0);
    if (i % 10 === 9)
      batches.push({
        ...(await metrics()),
        nodes: await page.evaluate(() => document.querySelectorAll("*").length),
        windows: app.windows().length,
      });
  }
  const report = {
    platform: process.platform,
    arch: process.arch,
    seedMs,
    startupToProjectsMs,
    initial,
    afterScroll,
    scrollFrameMs: stats(samples.intervals),
    scrollCallbackMs: stats(samples.scrollWork),
    searchToVisibleMs: stats(latencies),
    afterTenSearches: batches,
  };
  const dir = resolve("benchmark-results");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "desktop.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
  expect(report.scrollFrameMs.samples).toBe(frames);
  expect(samples.range).toBeGreaterThan(0);
  expect(report.scrollFrameMs.p95).toBeLessThan(250);
  expect(report.searchToVisibleMs.p95).toBeLessThan(3000);
  expect(report.startupToProjectsMs).toBeLessThan(60000);
  expect(batches.map((row) => row.windows)).toEqual([
    batches[0]?.windows,
    batches[0]?.windows,
    batches[0]?.windows,
  ]);
  expect(batches.at(-1)?.nodes ?? Infinity).toBeLessThanOrEqual((batches[0]?.nodes ?? 0) + 10);
  expect(r.errors).toEqual([]);
});
