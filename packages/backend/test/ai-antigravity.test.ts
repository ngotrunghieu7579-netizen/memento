import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { aiRunDir } from "../src/ai/run-dir.js";
import { antigravity, antigravityProvider } from "../src/ai/subscriptions/antigravity.js";
import { type CliInput, runCli } from "../src/ai/subscriptions/runner.js";
import { freshDataDir } from "./helpers.js";

const fixture = fileURLToPath(new URL("./fixtures/fake-agy.mjs", import.meta.url));
const input = {
  task: "sorting",
  system: "synthetic system",
  prompt: "synthetic transcript",
  schema: {
    type: "object",
    properties: { ok: { type: "boolean" } },
    required: ["ok"],
    additionalProperties: false,
  },
  maxOutput: 10,
  label: "synthetic case",
  model: "gemini-helium-low",
} as const;

interface Call {
  probe: boolean;
  args: string[];
  stdin: string;
  cwd: string;
  credentialEnv: boolean;
}

async function runCase(mode: string, extraEnv: NodeJS.ProcessEnv = {}) {
  const dataDir = freshDataDir();
  const log = join(dataDir, "calls.jsonl");
  const run = (job: CliInput) =>
    runCli({
      ...job,
      command: process.execPath,
      args: [job.command, ...job.args],
      env: { ...job.env, FAKE_AGY_MODE: mode, FAKE_AGY_LOG: log },
    });
  const provider = antigravityProvider({
    run,
    verifySession: async (job) => {
      const probe = await run({
        ...job,
        args: ["memento-test-capabilities"],
        stdin: "",
        timeoutMs: 10000,
      });
      if (probe.kind !== "closed" || probe.exitCode !== 0 || probe.stderr.trim()) return null;
      return JSON.parse(probe.stdout);
    },
    command: mode === "missing-binary" ? join(dataDir, "missing.mjs") : fixture,
    env: extraEnv,
  });
  const result = await provider({
    ...input,
    dataDir,
    beforeSend: () =>
      mode === "revoked" && readFileSync(log, "utf8").includes('"probe"')
        ? { kind: "not_ready" as const, why: "upkeep_off" as const, retryAt: new Date() }
        : undefined,
    ...(mode === "timeout" ? { timeoutMs: 2500 } : {}),
  });
  const calls: Call[] = existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
  return { result, sends: calls.filter((call) => !call.probe).length, calls, dataDir };
}

describe("the Antigravity provider", () => {
  it("blocks the default provider before creating a working folder", async () => {
    const dataDir = freshDataDir();
    expect((await antigravity({ ...input, dataDir })).kind).toBe("failed");
    expect(existsSync(aiRunDir(dataDir))).toBe(false);
  });

  it.each(["signed-out", "api-login", "cloud-login", "unknown-auth"])("blocks %s", async (mode) => {
    expect(await runCase(mode)).toMatchObject({
      sends: 0,
      result: { kind: "not_ready", why: "signed_out" },
    });
  });

  it("blocks conflicting credentials before running the probe", async () => {
    expect(
      await runCase("ok", { google_application_credentials: "synthetic-key-path" }),
    ).toMatchObject({
      sends: 0,
      calls: [],
      result: { kind: "not_ready", why: "signed_out" },
    });
  });

  it.each(["unsafe-tools", "unsafe-hooks", "unsafe-extensions", "unsafe-persistence"])(
    "requires an affirmative isolation check for %s",
    async (mode) => {
      expect(await runCase(mode)).toMatchObject({ sends: 0, result: { kind: "failed" } });
    },
  );

  it.each([
    "partial",
    "tool-event",
    "missing-final",
    "duplicate-final",
    "terminal-error",
    "timeout",
  ])("rejects %s", async (mode) => {
    expect(await runCase(mode)).toMatchObject({ sends: 1, result: { kind: "failed" } });
  });

  it("rejects a soft denial even at exit zero", async () => {
    expect((await runCase("soft-denial-exit-zero")).result.kind).toBe("failed");
  });

  it.each(["malformed", "invalid-schema"])("rejects %s as invalid", async (mode) => {
    expect(await runCase(mode)).toMatchObject({ sends: 1, result: { kind: "invalid" } });
  });

  it("reports a missing fixture binary", async () => {
    expect(await runCase("missing-binary")).toMatchObject({
      sends: 0,
      result: { kind: "not_ready", why: "not_installed" },
    });
  });

  it("rejects a reply over the fixture output budget", async () => {
    expect(await runCase("over-budget")).toMatchObject({ sends: 1, result: { kind: "cut_off" } });
  });

  it("uses isolated stdin and only the terminal usage", async () => {
    const { sends, result, calls, dataDir } = await runCase("ok", { NODE_OPTIONS: "--bad-option" });
    expect({ sends, result }).toEqual({
      sends: 1,
      result: { kind: "ok", reply: { ok: true }, usage: { input: 100, output: 10 } },
    });
    const [probe, inference] = calls;
    expect(probe?.stdin).toBe("");
    expect(inference?.credentialEnv).toBe(false);
    expect(inference?.args.join(" ")).not.toContain("synthetic transcript");
    expect(JSON.parse(inference?.stdin ?? "")).toEqual({
      event: "user",
      message: { content: "synthetic system\n\nsynthetic transcript" },
    });
    expect(dirname(inference?.cwd ?? "")).toBe(dirname(probe?.cwd ?? ""));
    expect(readdirSync(aiRunDir(dataDir))).toEqual([]);
  });
});

it("withholds the prompt when consent is revoked during authentication", async () => {
  const { calls, sends, result } = await runCase("revoked");
  expect(calls).toHaveLength(1);
  expect(sends).toBe(0);
  expect(result).toMatchObject({ kind: "not_ready", why: "upkeep_off" });
});
