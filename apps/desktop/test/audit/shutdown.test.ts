import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { closeAuditApp } from "./shutdown";

// Use a real child for the process boundary, with a stub for Playwright's transport.
async function fixture() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  await once(child, "spawn");
  return child;
}

it("reports a failed close and reaps the test process before the profile can be removed", async () => {
  const child = await fixture();
  try {
    const close = async () => {
      throw new Error("transport closed");
    };
    await expect(closeAuditApp({ process: () => child, close })).rejects.toThrow(
      "transport closed",
    );
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  } finally {
    child.kill();
  }
});

it("fails a stalled shutdown even when the transport has already acknowledged the close", async () => {
  const child = await fixture();
  try {
    const app = { process: () => child, close: async () => {} };
    await expect(closeAuditApp(app, 50)).rejects.toThrow("did not exit");
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  } finally {
    child.kill();
  }
});
