import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { aiRunDir } from "../run-dir.js";
import { DEFAULT_TIMEOUT_MS, notReadyAt, parseReply } from "../shared.js";
import type { AskProvider, AskResult } from "../types.js";
import { runCli } from "./runner.js";

interface CodexOptions {
  /** Only explicitly verified CLI builds can receive prompts. */
  verifiedVersion?: string;
  command?: string;
  env?: NodeJS.ProcessEnv;
}

const PROBE_TIMEOUT_MS = 5_000;
const NOT_READY_WAIT_MS = 6 * 60 * 60 * 1_000;
const API_CREDENTIAL = /^(OPENAI_API_KEY|CODEX_API_KEY)$/i;
const authConfig = ['forced_login_method="chatgpt"', 'model_provider="openai"'];

function failed(detail = "Codex could not complete the run."): AskResult {
  return { kind: "failed", detail };
}

const itemEvent = z.object({
  type: z.enum(["item.started", "item.updated", "item.completed"]),
  item: z.object({ id: z.string().min(1), type: z.string(), text: z.string().optional() }),
});
const completedEvent = z.object({
  type: z.literal("turn.completed"),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
  }),
});

function readTurn(stdout: string, maxOutput: number): AskResult {
  const events = stdout
    .trim()
    .split(/\r?\n/)
    .map((line): unknown => JSON.parse(line));
  const [thread, turn, ...items] = events;
  if (
    !z.object({ type: z.literal("thread.started"), thread_id: z.string().min(1) }).safeParse(thread)
      .success
  )
    return failed();
  if (!z.object({ type: z.literal("turn.started") }).safeParse(turn).success) return failed();
  const completed = completedEvent.safeParse(items.pop());
  if (!completed.success) return failed();

  let reply: string | undefined;
  for (const event of items) {
    const parsed = itemEvent.safeParse(event);
    if (!parsed.success) return failed();
    const { type, item } = parsed.data;
    if (item.type === "reasoning") continue;
    if (item.type !== "agent_message") return failed();
    if (type !== "item.completed") return failed();
    if (reply !== undefined || !item.text?.trim()) return failed();
    reply = item.text;
  }

  if (reply === undefined) return failed();
  const { input_tokens, output_tokens } = completed.data.usage;
  const usage = { input: input_tokens, output: output_tokens };
  if (usage.output > maxOutput)
    return { kind: "cut_off", detail: "Codex exceeded the requested output budget.", usage };
  return parseReply("Codex", reply, usage);
}

export function codexProvider({
  command,
  verifiedVersion,
  env = process.env,
}: CodexOptions = {}): AskProvider {
  return async (input) => {
    // Official binaries stay paused until their account, tool and persistence controls are verified.
    if (!verifiedVersion || !command || !isAbsolute(command))
      return failed("Codex subscription isolation has not been verified.");
    const retryAt = new Date(Date.now() + NOT_READY_WAIT_MS);
    if (input.key !== undefined || Object.keys(env).some((name) => API_CREDENTIAL.test(name)))
      return notReadyAt("signed_out", retryAt);

    let runDir: string | undefined;
    try {
      const base = aiRunDir(input.dataDir);
      mkdirSync(base, { recursive: true, mode: 0o700 });
      if (!lstatSync(base).isDirectory()) return failed();
      runDir = mkdtempSync(join(base, "codex-"));
      const cwd = join(runDir, "work");
      const home = join(runDir, "home");
      mkdirSync(cwd, { mode: 0o700 });
      mkdirSync(home, { mode: 0o700 });
      const systemRoot = Object.entries(env).find(([name]) => /^systemroot$/i.test(name))?.[1];
      const childEnv: NodeJS.ProcessEnv = {
        ...(process.platform === "win32" && systemRoot ? { SystemRoot: systemRoot } : {}),
        HOME: home,
        USERPROFILE: home,
        CODEX_HOME: home,
        APPDATA: home,
        LOCALAPPDATA: home,
        XDG_CONFIG_HOME: home,
        XDG_CACHE_HOME: home,
        XDG_DATA_HOME: home,
        XDG_STATE_HOME: home,
        TEMP: home,
        TMP: home,
        TMPDIR: home,
      };
      const job = { command, cwd, env: childEnv };
      const probe = { ...job, stdin: "", timeoutMs: PROBE_TIMEOUT_MS };
      const version = await runCli({ ...probe, args: ["--version"] });
      if (version.kind === "spawn_error" && version.code === "ENOENT")
        return notReadyAt("not_installed", retryAt);
      if (
        version.kind !== "closed" ||
        version.exitCode !== 0 ||
        version.stdout.trim() !== verifiedVersion ||
        version.stderr.trim()
      ) {
        return failed("Codex subscription isolation has not been verified.");
      }

      const authArgs = authConfig.flatMap((entry) => ["--config", entry]);
      const status = await runCli({ ...probe, args: ["login", "status", ...authArgs] });
      if (status.kind !== "closed") return failed();
      if (
        status.exitCode !== 0 ||
        [status.stdout.trim(), status.stderr.trim()].filter(Boolean).join("\n") !==
          "Logged in using ChatGPT"
      ) {
        return notReadyAt("signed_out", retryAt);
      }

      const schema = join(runDir, "schema.json");
      writeFileSync(schema, JSON.stringify(input.schema), { flag: "wx", mode: 0o600 });
      if (!input.beforeSend) return failed();
      const blocked = input.beforeSend();
      if (blocked) return blocked;
      const run = await runCli({
        ...job,
        args: [
          "exec",
          ...authArgs,
          "--strict-config",
          "--ignore-user-config",
          "--ignore-rules",
          "--ephemeral",
          "--skip-git-repo-check",
          "--sandbox",
          "read-only",
          "--web-search",
          "disabled",
          "--no-subagents",
          "--no-read-memories",
          "--disable",
          "hooks",
          "--disable",
          "shell_tool",
          "--disable",
          "view_image",
          "--disable",
          "apps",
          "--config",
          "mcp_servers={}",
          "--config",
          'approval_policy="never"',
          "--config",
          'history.persistence="none"',
          "--model",
          input.model,
          "--output-schema",
          schema,
          "--json",
          "--",
          "-",
        ],
        stdin: `${input.system}\n\n${input.prompt}`,
        timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
      if (run.kind === "timeout") return failed("Codex took too long and was stopped.");
      if (run.kind !== "closed" || run.exitCode !== 0) return failed();
      return readTurn(run.stdout, input.maxOutput);
    } catch {
      return failed();
    } finally {
      if (runDir) {
        try {
          rmSync(runDir, { recursive: true, force: true });
        } catch {
          // A locked file must not replace the outcome.
        }
      }
    }
  };
}

export const codex: AskProvider = codexProvider();
