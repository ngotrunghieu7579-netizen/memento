import { existsSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { aiRunDir } from "../src/ai/run-dir.js";
import { codex, codexProvider } from "../src/ai/subscriptions/codex.js";
import { type CliInput, runCli } from "../src/ai/subscriptions/runner.js";
import { freshDataDir } from "./helpers.js";

vi.mock(import("../src/ai/subscriptions/runner.js"), async (importOriginal) => {
  const { runCli } = await importOriginal();
  return { runCli: vi.fn(runCli) };
});

const fixture = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));

const query = {
  task: "test",
  system: "synthetic instructions",
  prompt: "synthetic transcript",
  schema: { type: "object" },
  maxOutput: 16,
  label: "test",
  model: "synthetic-model",
} as const;

async function runCase(mode: string, env: NodeJS.ProcessEnv = {}) {
  const dataDir = freshDataDir();
  const trace = join(dataDir, "trace.jsonl");
  const runner = await vi.importActual<typeof import("../src/ai/subscriptions/runner.js")>(
    "../src/ai/subscriptions/runner.js",
  );
  vi.mocked(runCli).mockImplementation((input: CliInput) =>
    input.command === fixture
      ? runner.runCli({
          ...input,
          command: process.execPath,
          args: [fixture, mode, trace, ...input.args],
        })
      : runner.runCli(input),
  );
  const result = await codexProvider({
    verifiedVersion: "memento-codex-fixture-v1",
    command: mode === "missing" ? join(dataDir, "missing.exe") : fixture,
    env,
  })({
    ...query,
    dataDir,
    beforeSend: () =>
      mode === "revoked" && readFileSync(trace, "utf8").includes('"login"')
        ? { kind: "not_ready" as const, why: "upkeep_off" as const, retryAt: new Date() }
        : undefined,
    ...(mode === "timeout" ? { timeoutMs: 2500 } : {}),
  });
  const calls = existsSync(trace)
    ? readFileSync(trace, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
  const inference = calls.filter((call) => call.argv[0] === "exec");
  return { result, sends: inference.length, call: inference[0], calls, dataDir };
}

it.each(["signed-out", "api-login", "unknown-auth"])("blocks %s", async (mode) => {
  const outcome = await runCase(mode);
  expect(outcome).toMatchObject({ sends: 0, result: { kind: "not_ready", why: "signed_out" } });
  expect(outcome.calls.some((call) => call.argv[0] === "login")).toBe(true);
});

it.each(["partial", "tool-event", "missing-final", "trailing-event", "timeout"])(
  "rejects %s",
  async (mode) => {
    expect(await runCase(mode)).toMatchObject({ sends: 1, result: { kind: "failed" } });
  },
);

it("uses the fixture's isolated contract and counts usage once", async () => {
  const { result, sends, call, dataDir } = await runCase("ok", {
    HOME: "/caller/profile",
    CODEX_HOME: "/caller/codex",
    OPENAI_BASE_URL: "https://example.invalid",
    HTTPS_PROXY: "https://proxy.invalid",
  });
  expect({ result, sends }).toEqual({
    sends: 1,
    result: { kind: "ok", reply: { ok: true }, usage: { input: 100, output: 10 } },
  });
  expect(call.stdin).toBe("synthetic instructions\n\nsynthetic transcript");
  expect(call.argv.join(" ")).not.toContain("synthetic transcript");
  expect(call.forbiddenEnv).toBe(false);
  expect(call.isolated).toBe(true);
  expect(call.schema).toEqual(query.schema);
  expect(call.argv).toEqual(
    expect.arrayContaining([
      "--ignore-user-config",
      "--ignore-rules",
      "--ephemeral",
      "--no-subagents",
      "--output-schema",
      "--json",
      'forced_login_method="chatgpt"',
    ]),
  );
  expect(readdirSync(aiRunDir(dataDir))).toEqual([]);
});

it("blocks a conflicting API credential before probing or sending", async () => {
  expect(await runCase("ok", { openai_api_key: "synthetic" })).toMatchObject({
    calls: [],
    sends: 0,
    result: { kind: "not_ready", why: "signed_out" },
  });
});

it("handles an absent executable", async () => {
  expect(await runCase("missing")).toMatchObject({
    sends: 0,
    result: { kind: "not_ready", why: "not_installed" },
  });
});

it("withholds unverified executables", async () => {
  expect(await runCase("unsupported")).toMatchObject({ sends: 0, result: { kind: "failed" } });
});

it("distinguishes invalid JSON and an over-budget response", async () => {
  expect(await runCase("invalid")).toMatchObject({ sends: 1, result: { kind: "invalid" } });
  expect(await runCase("budget")).toMatchObject({ sends: 1, result: { kind: "cut_off" } });
});

it("keeps the prototype paused before creating any files", async () => {
  const dataDir = freshDataDir();
  const result = await codex({ ...query, dataDir });
  expect(result.kind).toBe("failed");
  expect(readdirSync(dataDir)).toEqual([]);
});

it("leaves a linked run folder untouched", async () => {
  const dataDir = freshDataDir();
  const outside = freshDataDir();
  symlinkSync(outside, aiRunDir(dataDir), "junction");
  expect(
    (
      await codexProvider({
        command: fixture,
        env: {},
        verifiedVersion: "memento-codex-fixture-v1",
      })({ ...query, dataDir })
    ).kind,
  ).toBe("failed");
  expect(readdirSync(outside)).toEqual([]);
});

it("withholds the prompt when consent is revoked during authentication", async () => {
  const { calls, sends, result } = await runCase("revoked");
  expect(calls).toHaveLength(2);
  expect(sends).toBe(0);
  expect(result).toMatchObject({ kind: "not_ready", why: "upkeep_off" });
});
