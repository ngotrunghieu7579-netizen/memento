import { type ChildProcess, spawn } from "node:child_process";

/** Terminates the child. On Windows, taskkill also terminates its descendants. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    try {
      const k = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      k.on("error", () => child.kill());
      return;
    } catch {
      // fall through
    }
  }
  child.kill("SIGKILL");
}
