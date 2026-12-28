import { once } from "node:events";
import type { ElectronApplication } from "@playwright/test";

// A disconnected Playwright session can leave the app writing to its disposable
// profile. Only remove that profile after the child has actually exited.
export async function closeAuditApp(
  app: Pick<ElectronApplication, "close" | "process">,
  deadlineMs = 10_000,
) {
  const child = app.process();
  const running = () => child.exitCode === null && child.signalCode === null;
  if (!running()) return;
  const exit = once(child, "exit");
  let deadline: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.all([app.close(), exit]),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error("Audit app did not exit")), deadlineMs);
      }),
    ]);
  } catch (error) {
    if (running()) {
      child.kill();
      const force = setTimeout(() => child.kill("SIGKILL"), 2_000);
      try {
        await exit;
      } finally {
        clearTimeout(force);
      }
    }
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}
