// A regular checkout has one home. Codex scans both .agents and .codex there.
// Optionally ask the installed Codex app-server to enumerate this fixture without a model call.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { _electron, expect, test } from "@playwright/test";
import { makeSandbox } from "./seed";

const skill = "memento-test";
const desktop = resolve(__dirname, "../..");
const cli = resolve(desktop, "../../packages/backend/dist/kepler.js");

async function checkCodex(executable: string, home: string, data: string) {
  expect(isAbsolute(executable)).toBe(true);
  const project = join(home, "project");
  mkdirSync(project, { recursive: true });
  const codexHome = join(home, ".codex");
  writeFileSync(
    join(codexHome, "config.toml"),
    [
      "[mcp_servers.kepler]",
      `command = ${JSON.stringify(process.execPath)}`,
      `args = [${JSON.stringify(cli)}, "mcp"]`,
      "[mcp_servers.kepler.env]",
      `KEPLER_DATA_DIR = ${JSON.stringify(data)}`,
      'KEPLER_NO_KEYRING = "1"',
      'KEPLER_AUTO_MODELS = "0"',
      'KEPLER_WORKER_LINGER_MS = "0"',
    ].join("\n"),
  );
  // The real client only sees the disposable home. Never inherit provider credentials.
  const client = spawn(executable, ["app-server"], {
    cwd: project,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: home,
      TMP: home,
      TMPDIR: home,
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: codexHome,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
    },
  });
  const lines = createInterface({ input: client.stdout });
  const responses = lines[Symbol.asyncIterator]();
  let seq = 0;
  const stop = setTimeout(() => client.kill(), 40000);
  const send = (method: string, params: object, id?: number) =>
    client.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params, id })}\n`);
  const request = async <T>(method: string, params: object): Promise<T> => {
    const id = ++seq;
    send(method, params, id);
    while (true) {
      const line = await responses.next();
      if (line.done) throw new Error(`Codex closed before ${method} completed`);
      const msg = JSON.parse(line.value);
      if (msg.id !== id) continue;
      if (msg.error) throw new Error(`Codex rejected ${method} (${msg.error.code})`);
      return msg.result;
    }
  };
  try {
    await request("initialize", {
      clientInfo: { name: "memento-test", version: "1.0", title: "Memento Test" },
      capabilities: { experimentalApi: true },
    });
    send("initialized", {});
    const skills = await request<{
      data: { skills: { name: string; path: string; enabled: boolean }[] }[];
    }>("skills/list", { cwds: [project], forceReload: true });
    const hits = skills.data.flatMap((d) => d.skills).filter((s) => s.name === skill);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.enabled).toBe(true);
    expect(realpathSync(hits[0]?.path ?? "")).toBe(
      realpathSync(join(home, ".agents", "skills", skill, "SKILL.md")),
    );
    const mcp = await request<{ data: { name: string; tools: Record<string, unknown> }[] }>(
      "mcpServerStatus/list",
      { serverName: "kepler" },
    );
    const tools = Object.keys(mcp.data.find((x) => x.name === "kepler")?.tools ?? {});
    expect(tools).toEqual(
      expect.arrayContaining(["memory_save", "doc_read", "handoff_get", "session_list"]),
    );
    // No model turn is started. The real client executes the synthetic calls
    // over stdio and must be identified by the server, without a caller override.
    const { thread } = await request<{ thread: { id: string } }>("thread/start", {
      ephemeral: true,
      cwd: project,
      approvalPolicy: "never",
      sandbox: "read-only",
      config: { "analytics.enabled": false },
    });
    const call = async (tool: string, args: object) => {
      const result = await request<{ isError?: boolean; content: Array<{ text: string }> }>(
        "mcpServer/tool/call",
        {
          threadId: thread.id,
          server: "kepler",
          tool,
          arguments: args,
        },
      );
      expect(result.isError).not.toBe(true);
      return JSON.parse(result.content[0]?.text ?? "null");
    };
    const fixture = {
      title: "Client sentinel",
      body: "An isolated record for tool verification.",
      kind: "note",
    };
    const saved = await call("memory_save", fixture);
    expect(saved.status).toBe("saved");
    const { memory } = await call("memory_get", { id: saved.memory.id });
    expect(memory).toMatchObject({ ...fixture, id: saved.memory.id, source: "codex" });
    console.log(
      "Codex discovered one enabled skill and",
      tools.length,
      "MCP tools and saved and read a synthetic record",
    );
  } finally {
    clearTimeout(stop);
    lines.close();
    client.stdin.end();
    if (client.exitCode === null && client.signalCode === null) {
      const timer = setTimeout(() => client.kill(), 3000);
      await new Promise<void>((finish) => client.once("close", () => finish()));
      clearTimeout(timer);
    }
  }
}

// A disposable pretrusted, empty project lets Claude Code perform stdio
// health checks without a sign-in or changes to the user's Claude settings.
function checkClaude(executable: string, home: string, data: string) {
  expect(isAbsolute(executable)).toBe(true);
  const project = join(home, "empty-project");
  const config = join(home, ".claude");
  mkdirSync(project, { recursive: true });
  mkdirSync(config, { recursive: true });
  // Claude Code keys projects with forward slashes even on Windows. Limit
  // trust to the empty, newly created project in this test's temporary home.
  const projectKey = realpathSync(project).split(sep).join("/");
  writeFileSync(
    join(config, ".claude.json"),
    JSON.stringify({
      projects: { [projectKey]: { hasTrustDialogAccepted: true, allowedTools: [] } },
    }),
    { flag: "wx", mode: 0o600 },
  );
  const mcp = (...args: string[]) =>
    execFileSync(executable, ["mcp", ...args], {
      cwd: project,
      windowsHide: true,
      timeout: 30000,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: home,
        TMP: home,
        TMPDIR: home,
        HOME: home,
        USERPROFILE: home,
        APPDATA: join(home, "AppData", "Roaming"),
        LOCALAPPDATA: join(home, "AppData", "Local"),
        CLAUDE_CONFIG_DIR: config,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
        KEPLER_CLAUDE_HOME: config,
        KEPLER_AGENTS_HOME: home,
        KEPLER_CODEX_HOME: join(home, ".codex"),
        KEPLER_DESKTOP_CONFIG: join(home, "desktop.json"),
        KEPLER_DATA_DIR: data,
        KEPLER_NO_KEYRING: "1",
        KEPLER_WORKER_LINGER_MS: "0",
        KEPLER_AUTO_MODELS: "0",
      },
    });
  const register = () =>
    mcp("add", "--scope", "user", "kepler", "--", process.execPath, cli, "mcp");
  register();
  expect(mcp("list")).toMatch(/kepler:.*Connected/);
  mcp("remove", "kepler", "-s", "user");
  expect(mcp("list")).not.toContain("kepler:");
  register();
  expect(mcp("list")).toMatch(/kepler:.*Connected/);
  console.log("Claude Code connected, removed its server entry and reconnected.");
}

test("Skill sync publishes one discoverable copy to Codex's two personal locations", async () => {
  const box = makeSandbox();
  try {
    const home = join(box.root, "home");
    const shared = join(home, ".agents", "skills", skill);
    const codex = join(home, ".codex", "skills", skill);
    const claude = join(home, ".claude", "skills", skill);
    mkdirSync(shared, { recursive: true });
    const source =
      "---\nname: memento-test\ndescription: Check a temporary fixture\n---\nUse the fixture.\n";
    writeFileSync(join(shared, "SKILL.md"), source);
    const app = await _electron.launch({
      executablePath: createRequire(__filename)("electron") as string,
      args: [desktop],
      env: {
        ...box.env,
        KEPLER_AGENTS_HOME: home,
        KEPLER_CODEX_HOME: join(home, ".codex"),
        KEPLER_CLAUDE_HOME: join(home, ".claude"),
      },
    });
    try {
      const page = await app.firstWindow();
      await page
        .getByRole("navigation", { name: "Main" })
        .getByRole("button", { name: /^Skills\b/ })
        .click();
      await page.getByRole("button", { name: "Skill sync · off" }).click();
      await page.getByRole("button", { name: "Turn on", exact: true }).click();
      expect(existsSync(codex)).toBe(false);
      await page.getByRole("button", { name: "Sync now" }).click();
      await expect.poll(() => existsSync(join(codex, "SKILL.md"))).toBe(true);
      expect(realpathSync(codex)).toBe(realpathSync(shared));
      expect(readFileSync(join(claude, "SKILL.md"), "utf8")).toBe(source);
      expect(readFileSync(join(shared, "SKILL.md"), "utf8")).toBe(source);
    } finally {
      await app.close();
    }
    if (process.env.KEPLER_TEST_CODEX_BIN)
      await checkCodex(process.env.KEPLER_TEST_CODEX_BIN, home, box.dataDir);
    if (process.env.KEPLER_TEST_CLAUDE_BIN)
      checkClaude(process.env.KEPLER_TEST_CLAUDE_BIN, join(box.root, "claude-client"), box.dataDir);
  } finally {
    box.remove();
  }
});
