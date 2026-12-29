// Exercise a shipped build and the exact files intended for distribution. No installer is
// allowed on a developer's Windows machine. On macOS all bundles live under a fresh temp root.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { load } from "js-yaml";

const win = process.platform === "win32";
assert(win || (process.platform === "darwin" && process.arch === "arm64"));
const utm = win && process.argv.includes("--disposable-utm");
if (win) {
  assert.equal(process.arch, "x64");
  if (utm) {
    // Local automation uses the guest agent in a fresh UTM disposable boot. The
    // marker is created at boot, outside the copied source tree. Refuse normal PCs.
    assert.equal(process.cwd().toLowerCase(), String.raw`c:\mementoverify\src`);
    assert.equal(
      readFileSync("../.disposable", "utf8").trim(),
      "Memento temporary UTM test session",
    );
    const platform = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-CimInstance Win32_ComputerSystem).Manufacturer",
      ],
      { encoding: "utf8", windowsHide: true },
    ).trim();
    assert.equal(platform, "QEMU");
    assert.equal(resolve(tmpdir()).toLowerCase(), String.raw`c:\mementoverify\tmp`);
  } else {
    assert(
      process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted",
      "Use only a disposable GitHub-hosted Windows runner or isolated UTM guest",
    );
  }
}
const published = process.argv.includes("--beta-4") ? "0.1.0-beta-4" : "0.1.0-beta-4.1";
const baseline = {
  "0.1.0-beta-4": win
    ? "92d4b1ff14fc9e840c82f2b44ef768747d96375057f35abac3646990fdabc22d"
    : "54bb4d4ecceb5f71b228e2f9f605266cfed18fd862447528cef3fd13b8e8c46b",
  "0.1.0-beta-4.1": win
    ? "13fbacff59652d15ec4e7c509a8903bd5daec010e8fa2ce335711fb4d77f5725"
    : "3cc8c4267c2ef0834e87e5ae92af111c5727f7ae8ac7de8c94ae547e80bb98b0",
};
const { version } = JSON.parse(readFileSync("apps/desktop/package.json", "utf8"));
const installer = (v) => (win ? `Memento-Setup-${v}.exe` : `Memento-${v}-mac-arm64.zip`);
const previous = resolve(process.argv[2], installer(published));
const current = resolve(process.argv[3], installer(version));
const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
assert.equal(
  hash(previous),
  baseline[published],
  "The previous installer must match the pinned published build",
);
assert.equal(
  readFileSync(`${current}.sha256`, "utf8"),
  `${hash(current)}  ${installer(version)}\n`,
);
const dir = mkdtempSync(join(tmpdir(), "Memento upgrade "));
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(path|systemroot|windir|comspec|temp|tmp|tmpdir|localappdata|appdata|programfiles(\(x86\))?|programdata|pathext|processor_architecture|userprofile|lang)$/i.test(
        key,
      ),
    ),
  ),
  HOME: dir,
  KEPLER_AUTO_MODELS: "0",
  KEPLER_NO_KEYRING: "1",
  KEPLER_WORKER_LINGER_MS: "0",
  KEPLER_DATA_DIR: join(dir, "Kepler"),
  KEPLER_CODEX_HOME: join(dir, ".codex"),
  KEPLER_CLAUDE_HOME: join(dir, ".claude"),
  KEPLER_CLAUDE_DATA_DIR: join(dir, "Claude-Data"),
  KEPLER_AGENTS_HOME: dir,
  KEPLER_CLAUDE_BIN: join(dir, "missing-claude"),
  KEPLER_DESKTOP_CONFIG: join(dir, "Desktop", "claude_desktop_config.json"),
};
const run = (binary, ...args) =>
  execFileSync(binary, args, { env, timeout: 300_000, windowsHide: true });
function windowsInstalls() {
  const roots = [process.env.LOCALAPPDATA];
  if (utm) {
    // NSIS can use the service account's known folder even with an isolated environment.
    for (const dir of ["System32", "SysWOW64"])
      roots.push(join(process.env.SystemRoot, dir, "config", "systemprofile", "AppData", "Local"));
  }
  return roots.flatMap((root) => {
    const programs = join(root, "Programs");
    if (!existsSync(programs)) return [];
    return readdirSync(programs)
      .map((name) => join(programs, name))
      .filter(
        (folder) =>
          existsSync(join(folder, "Memento.exe")) || existsSync(join(folder, "Kepler.exe")),
      );
  });
}
function install(file, upgrade) {
  if (win) {
    if (!upgrade) assert.equal(windowsInstalls().length, 0, "Unexpected existing installation");
    run(file, "/S", "/currentuser", ...(upgrade ? ["--updated"] : []));
    const installed = windowsInstalls();
    assert.equal(installed.length, 1, "Expected a single per-user installation");
    return installed[0];
  }
  const folder = join(dir, upgrade ? "new" : "previous");
  run("ditto", "-x", "-k", file, folder);
  return join(folder, "Memento.app");
}
function verify(app, expected) {
  if (!win) {
    run("codesign", "--verify", "--deep", "--strict", app);
    assert.equal(
      run(
        "/usr/libexec/PlistBuddy",
        "-c",
        "Print :CFBundleShortVersionString",
        join(app, "Contents", "Info.plist"),
      )
        .toString()
        .trim(),
      expected,
    );
  }
  const resources = win ? join(app, "resources") : join(app, "Contents", "Resources");
  const config = load(readFileSync(join(resources, "app-update.yml"), "utf8"));
  assert.deepEqual(
    [config.provider, config.owner, config.repo],
    ["github", "ngotrunghieu7579-netizen", "memento"],
  );
  return join(resources, "kepler", "kepler.js");
}
async function connect(app, cli, { legacy = false, dataDir = env.KEPLER_DATA_DIR } = {}) {
  const command = win
    ? join(app, legacy ? "Kepler.exe" : "Memento.exe")
    : join(app, "Contents", "MacOS", "Memento");
  const transport = new StdioClientTransport({
    command,
    args: [cli, "mcp"],
    env: { ...env, KEPLER_DATA_DIR: dataDir, ELECTRON_RUN_AS_NODE: "1" },
    stderr: "pipe",
  });
  const client = new Client({ name: "codex-mcp-client", version: "1.0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    for (const name of ["memory_get", "memory_save", "handoff_list", "doc_read"])
      assert(
        tools.some((t) => t.name === name),
        name,
      );
    return client;
  } catch (e) {
    await client.close();
    throw e;
  }
}
async function call(client, name, args) {
  const reply = await client.callTool({ name, arguments: args });
  assert(!reply.isError, `Failed ${name}`);
  return JSON.parse(reply.content[0].text);
}
const project = "Package verification";
const evidence = Buffer.from([0, 1, 2, 13, 10, 128, 254, 255]);
const document = {
  project,
  path: "decisions/compatibility.md",
  content: "# Upgrade\nKeep the original file. 日本語",
};
async function readAfterUpgrade(app, workspace, { legacy = false, releaseClaim = false } = {}) {
  const { memory, handoff, claim } = workspace;
  if (win) {
    assert.equal(
      hash(join(app, "resources", "app.asar")),
      hash("apps/desktop/release/win-unpacked/resources/app.asar"),
      "Wrong renderer in installed package",
    );
    assert.equal(
      hash(join(app, "Memento.exe")),
      hash(join(app, "Kepler.exe")),
      "Kepler command points at an old binary",
    );
  }
  const cli = verify(app, version);
  assert.equal(hash(cli), hash("apps/desktop/stage/kepler/kepler.js"), "Stale packaged CLI");
  const client = await connect(app, cli, { legacy });
  try {
    const { memory: found } = await call(client, "memory_get", { id: memory.id });
    for (const field of ["id", "title", "body", "kind", "createdAt", "source"])
      assert.equal(found[field], memory[field], field);
    const doc = await call(client, "doc_read", { project, path: document.path });
    assert.equal(doc.content, document.content);
    const task = await call(client, "handoff_get", { id: handoff.id });
    assert.equal(task.title, "Verify the archive");
    assert.equal(task.revision, handoff.revision);
    assert.equal(task.status, "in_progress");
    const file = await call(client, "handoff_attachment_get", {
      id: handoff.id,
      attachment_id: handoff.attachment_id,
      length: evidence.length,
    });
    assert.equal(file.state, "available");
    assert.equal(file.data, evidence.toString("base64"));
    if (releaseClaim) {
      // The old connection must retain its live claim through an upgrade.
      // Restoring a backup deliberately follows a different rule.
      const released = await call(client, "handoff_release", {
        id: handoff.id,
        expected_version: handoff.revision,
        claim_token: claim,
      });
      assert.equal(released.status, "open");
      assert.equal(released.revision, handoff.revision + 1);
    }
    const history = await call(client, "session_list", { project });
    assert(history.sessions.some((row) => row.title === "Previous release"));
    const saved = await call(client, "memory_save", {
      title: "Upgrade completed",
      kind: "note",
      body: "Written after upgrade.",
      force: true,
    });
    assert.equal(saved.status, "saved");
  } finally {
    await client.close();
  }
}
async function upgrade() {
  const old = install(previous, false);
  const first = await connect(old, verify(old, published));
  let closed = false;
  first.onclose = () => {
    closed = true;
  };
  let workspace;
  let app;
  let independent;
  try {
    await call(first, "project_create", { name: project });
    const saved = await call(first, "memory_save", {
      project,
      title: "Preserve café 日本語",
      kind: "fact",
      body: "An older client wrote this workspace.",
    });
    assert.equal(saved.status, "saved");
    const memory = saved.memory;
    assert(memory.id);
    assert.equal(memory.title, "Preserve café 日本語");
    await call(first, "doc_write", document);
    await call(first, "session_save_summary", {
      project,
      title: "Previous release",
      summary: "Check the recovered project.",
    });
    const created = await call(first, "handoff_create", {
      project,
      title: "Verify the archive",
      objective: "Confirm the original data survived.",
      memories: [memory.id],
    });
    assert(created.id && created.revision);
    const claimed = await call(first, "handoff_claim", {
      id: created.id,
      expected_version: created.revision,
    });
    assert(claimed.claim_token);
    const handoff = await call(first, "handoff_attachment_add", {
      id: created.id,
      expected_version: claimed.revision,
      claim_token: claimed.claim_token,
      kind: "managed",
      data: evidence.toString("base64"),
      filename: "sample.bin",
      sha256: createHash("sha256").update(evidence).digest("hex"),
    });
    assert(handoff.attachment_id && handoff.revision === claimed.revision + 1);
    workspace = { memory, handoff, claim: claimed.claim_token };
    // Both Windows processes have the same executable name. Only the server
    // holding this installation open should be stopped during the update.
    if (win) {
      const unpacked = resolve("apps/desktop/release/win-unpacked");
      independent = await connect(unpacked, verify(unpacked, version), {
        dataDir: join(dir, "Other library"),
      });
    } else await first.close();
    app = install(current, true);
    if (win) {
      assert.equal(app, old);
      for (let i = 0; i < 100 && !closed; i++) await wait(100);
      assert(closed, "The installer left an old MCP process running");
      const { tools } = await independent.listTools();
      assert(
        tools.some((t) => t.name === "memory_get"),
        "An unrelated server stopped responding",
      );
    }
  } finally {
    await Promise.all([first.close(), independent?.close()]);
  }
  await readAfterUpgrade(app, workspace);
  if (win) {
    await readAfterUpgrade(app, workspace, { legacy: true, releaseClaim: true });
    run(join(app, "Uninstall Memento.exe"), "/S", "/currentuser");
    for (let i = 0; i < 300 && existsSync(join(app, "Memento.exe")); i++) await wait(100);
    assert.equal(windowsInstalls().length, 0);
    assert(
      existsSync(join(env.KEPLER_DATA_DIR, "kepler.db")),
      "Silent uninstall deleted the workspace",
    );
    assert.deepEqual(
      readFileSync(join(env.KEPLER_DATA_DIR, "attachments", workspace.handoff.attachment_id)),
      evidence,
    );
  } else {
    const dmg = current.replace(/\.zip$/, ".dmg");
    run("hdiutil", "verify", dmg);
    const volume = join(dir, "volume");
    mkdirSync(volume);
    // Older supported Macs use hdiutil. Detect the newer read-only mount
    // interface before attaching, never retry a failed mount on another tool.
    const help = spawnSync("/usr/sbin/diskutil", ["image", "attach", "--help"], {
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
    const modern =
      help.status === 0 &&
      ["--readOnly", "--nobrowse", "--mountPoint"].every((flag) => help.stdout.includes(flag));
    if (modern)
      run(
        "/usr/sbin/diskutil",
        "image",
        "attach",
        "--readOnly",
        "--nobrowse",
        "--mountPoint",
        volume,
        dmg,
      );
    else run("hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", volume, dmg);
    try {
      await readAfterUpgrade(join(volume, "Memento.app"), workspace, { releaseClaim: true });
    } finally {
      if (modern) run("/usr/sbin/diskutil", "eject", volume);
      else run("hdiutil", "detach", volume);
    }
  }
}
try {
  await upgrade();
  console.log(
    `Verified Memento data from ${published} to ${version} with the packaged MCP server on ${process.platform}.`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
