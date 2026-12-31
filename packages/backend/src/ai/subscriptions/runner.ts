import { spawn } from "node:child_process";
import { killTree } from "../../kill-tree.js";

export interface CliInput {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin: string;
  timeoutMs: number;
}

export type CliResult =
  | { kind: "closed"; exitCode: number | null; stdout: string; stderr: string }
  | { kind: "timeout"; exitCode: number | null }
  | { kind: "spawn_error"; code?: string };

const MAX_OUTPUT_CHARS = 5_000_000;
const KILL_GRACE_MS = 5_000;

function spawnFailure(error: unknown): CliResult {
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code)
    ? { kind: "spawn_error", code }
    : { kind: "spawn_error" };
}

export function runCli(input: CliInput): Promise<CliResult> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(input.command, input.args, {
        cwd: input.cwd,
        env: input.env,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resolve(spawnFailure(error));
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    let graceTimer: NodeJS.Timeout | undefined;
    const settle = (result: CliResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      graceTimer = setTimeout(() => settle({ kind: "timeout", exitCode: null }), KILL_GRACE_MS);
      killTree(child);
    }, input.timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk.slice(0, MAX_OUTPUT_CHARS - stdout.length);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk.slice(0, MAX_OUTPUT_CHARS - stderr.length);
    });
    child.on("error", (error) => {
      if (!graceTimer) settle(spawnFailure(error));
    });
    child.on("close", (exitCode) => {
      settle(
        graceTimer ? { kind: "timeout", exitCode } : { kind: "closed", exitCode, stdout, stderr },
      );
    });
    child.stdin?.on("error", () => {
      // The process may close stdin before reading the prompt. Its exit determines the result.
    });
    child.stdin?.end(input.stdin);
  });
}
