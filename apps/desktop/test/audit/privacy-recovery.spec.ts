// End-to-end checks against real Electron settings, the app's backup path
// and a separate MCP process. All data is synthetic. No API key is saved.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { panelPage } from "../e2e/native-ui";
import { call, connect, makeSandbox } from "../e2e/seed";
import { KEPLER_JS, launch, type Running } from "./harness";

async function openSection(run: Running, name: string) {
  await expect(run.page.getByRole("heading", { name: "All projects", level: 1 })).toBeVisible();
  const sidebar = run.page.getByRole("navigation", { name: "Main" });
  await sidebar.getByRole("button", { name: "Settings", exact: true }).click();
  const panel = await panelPage(run.app, run.page, "memento-settings");
  const section = panel.getByRole("dialog", { name: "Settings" });
  await section
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name, exact: true })
    .click();
  await expect(section.getByRole("heading", { name, level: 2, exact: true })).toBeVisible();
  return section;
}

test("cancelling a provider change keeps keys out of logs and preserves local mode and the daily limit on restart", async () => {
  const box = makeSandbox();
  const config = join(box.dataDir, "config.json");
  const saved = () => JSON.parse(readFileSync(config, "utf8")).ai;
  const marker = "dummy-credential-for-isolated-audit";
  let run: Running | undefined;
  try {
    run = await launch({ box });
    const section = await openSection(run, "AI");
    const provider = section.getByRole("combobox", { name: "Provider" });
    await expect(provider).toHaveValue("Anthropic");
    await expect(section.getByRole("switch", { name: "Automatic sorting" })).toBeDisabled();
    await provider.selectOption("OpenAI");
    await section.getByRole("combobox", { name: "Access" }).selectOption("api");
    const key = section.getByLabel("API key", { exact: true });
    await expect(key).toHaveAttribute("type", "password");
    await expect(key).toHaveAttribute("autocomplete", "off");
    await key.fill(marker);
    await expect(section.getByRole("button", { name: "Test the AI connection" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await section.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(provider).toHaveValue("Anthropic");
    await provider.selectOption("OpenAI");
    await section.getByRole("combobox", { name: "Access" }).selectOption("api");
    await expect(key).toHaveValue("");
    await section.getByRole("button", { name: "Cancel", exact: true }).click();
    const limit = section.getByRole("spinbutton", { name: "Daily limit" });
    await expect(limit).toHaveValue("200");
    await limit.fill("5001");
    await limit.press("Enter");
    await expect(limit).toHaveAttribute("aria-invalid", "true");
    expect(saved()?.callsPerDay).not.toBe(5001);
    await limit.fill("37");
    await limit.press("Enter");
    await expect.poll(() => saved()?.callsPerDay).toBe(37);
    expect(saved()).toMatchObject({ provider: "claude-code", upkeep: null });
    expect(readFileSync(config, "utf8")).not.toContain(marker);
    await run.close();
    expect(run.output.join("")).not.toContain(marker);
    const logs = join(box.dataDir, "logs");
    for (const name of existsSync(logs) ? readdirSync(logs) : []) {
      if (name.endsWith(".log"))
        expect(readFileSync(join(logs, name), "utf8")).not.toContain(marker);
    }
    run = await launch({ box });
    const reopened = await openSection(run, "AI");
    await expect(reopened.getByRole("spinbutton", { name: "Daily limit" })).toHaveValue("37");
    await expect(reopened.getByRole("combobox", { name: "Provider" })).toHaveValue("Anthropic");
    await expect(reopened.getByRole("switch", { name: "Automatic sorting" })).toBeDisabled();
  } finally {
    await run?.close();
    box.remove();
  }
});

test("Settings creates a recoverable workspace from MCP documents and keeps orphaned journal bytes", async () => {
  const box = makeSandbox();
  const config = join(box.dataDir, "config.json");
  const project = "Archive";
  const path = "folder/report.md";
  const content = "# Décisions\n\nReady for review.\n";
  const script = join(box.dataDir, "projects", "archive", path);
  const db = join(box.dataDir, "kepler.db");
  let run: Running | undefined;
  try {
    writeFileSync(
      config,
      JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), backups: { daily: false } }),
    );
    const agent = await connect(KEPLER_JS, box.env, "codex-mcp-client");
    try {
      await call(agent, "project_create", { name: project });
      await call(agent, "doc_write", { project, path, content });
    } finally {
      await agent.close();
    }
    expect(readFileSync(script, "utf8")).toBe(content);
    run = await launch({ box });
    const settings = await openSection(run, "Backup");
    await settings.getByRole("button", { name: "Back up now" }).click();
    await expect(settings.getByText("Backed up.", { exact: true })).toBeVisible();
    await expect(settings.getByRole("button", { name: /^Restore the backup from/ })).toHaveCount(1);
    await run.close();
    const journal = "orphaned journal fixture";
    rmSync(script);
    rmSync(db);
    writeFileSync(`${db}-wal`, journal);
    run = await launch({ box });
    await expect(run.page.getByRole("heading", { name: /kepler\.db, is missing/ })).toBeVisible();
    expect(existsSync(db)).toBe(false);
    expect(readFileSync(`${db}-wal`, "utf8")).toBe(journal);
    await run.page.getByRole("button", { name: "Restore a backup" }).click();
    await run.page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(run.page.getByRole("heading", { name: "All projects", level: 1 })).toBeVisible();
    expect(readFileSync(script, "utf8")).toBe(content);
    const preserved = readdirSync(box.dataDir).find((f) =>
      /^kepler-unreadable-.+\.db-wal$/.test(f),
    );
    expect(preserved).toBeDefined();
    expect(readFileSync(join(box.dataDir, preserved ?? ""), "utf8")).toBe(journal);
    const after = await connect(KEPLER_JS, box.env, "claude-code");
    try {
      expect(await call(after, "doc_read", { project, path })).toMatchObject({
        content,
        version: 1,
      });
    } finally {
      await after.close();
    }
  } finally {
    await run?.close();
    box.remove();
  }
});
