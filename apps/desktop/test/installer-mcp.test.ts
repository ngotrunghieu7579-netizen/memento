import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it.runIf(process.platform === "win32")(
  "manual install stops only local Memento and legacy Kepler MCP servers",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "Memento test O'Brien "));
    const children: ChildProcess[] = [];
    try {
      const backend = join(dir, "resources", "kepler");
      mkdirSync(backend, { recursive: true });
      const script = join(backend, "kepler.js");
      writeFileSync(script, "setInterval(() => {}, 1000)");
      for (const name of ["Memento", "Kepler", "Claude"]) {
        copyFileSync(process.execPath, join(dir, `${name}.exe`));
      }
      function launch(name: string, command: string) {
        const child = spawn(join(dir, `${name}.exe`), [script, command], { windowsHide: true });
        children.push(child);
        return child;
      }
      const servers = [launch("Memento", "mcp"), launch("Kepler", "mcp")];
      const others = [launch("Claude", "mcp"), launch("Memento", "worker")];
      await Promise.all(children.map((child) => once(child, "spawn")));
      // Run the two commands NSIS embeds, with the same environment and escaping.
      // An update closes Memento workers but must leave another application alone.
      const scriptText = readFileSync(resolve("build/installer.nsh"), "utf8");
      const commands = Array.from(scriptText.matchAll(/-Command "(.+)"/g), (match) =>
        match[1]?.replaceAll("$$", "$"),
      );
      expect(commands).toHaveLength(2);
      // Start PowerShell once. Each NSIS command still gets a fresh scope and
      // enumerates live processes. Cold starts under emulation can take seconds.
      const scoped = (index: number) => {
        const command = commands[index];
        if (!command || command.includes("$INSTDIR"))
          throw Error("The installer must pass the folder as data.");
        return `& { ${command} }`;
      };
      // Capture the state of all four children *before* the update can stop
      // any more processes. Leave paths out of the command, including the apostrophe.
      const manualState = children.map((child) => {
        if (!child.pid) throw Error("The installer fixture did not start");
        return `if (Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue) { 'alive' } else { 'closed' }`;
      });
      const scenario = [
        "& $env:KEPLER_STOP_SCRIPT -InstallDir $env:KEPLER_INSTALL_DIR",
        ...manualState,
        scoped(1), // manual check
        scoped(0), // update
        scoped(1), // recheck
      ].join("; ");
      const output = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", scenario],
        {
          env: {
            ...process.env,
            KEPLER_INSTALL_DIR: dir,
            KEPLER_STOP_SCRIPT: resolve("build/stop-mcp.ps1"),
          },
          encoding: "utf8",
          windowsHide: true,
        },
      );
      const lines = output.trim().split(/\r?\n/);
      expect(lines.slice(0, 4)).toEqual(["closed", "closed", "alive", "alive"]);
      expect(lines.slice(4)).toEqual(["background", "none", "none"]);
      await expect.poll(() => servers.every((child) => child.exitCode !== null)).toBe(true);
      await expect.poll(() => others[1]?.exitCode).not.toBeNull();
      expect(others[0]?.exitCode).toBeNull();
    } finally {
      await Promise.all(
        children.map(async (child) => {
          if (child.exitCode === null && child.kill()) await once(child, "exit");
        }),
      );
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  // The installer may wait 25 seconds for processes to close: 5 for each server, then 5 and 10.
  // Starting PowerShell and listing processes adds about 5, and far more on a busy PC.
  60_000,
);
