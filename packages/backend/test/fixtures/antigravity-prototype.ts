// Synthetic protocol experiment only. No app entry point imports this file.
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { aiRunDir } from "../../src/ai/run-dir.js";
import { DEFAULT_TIMEOUT_MS, notReadyAt } from "../../src/ai/shared.js";
import { type CliResult, runCli } from "../../src/ai/subscriptions/runner.js";
import type { AskProvider, AskResult, Usage } from "../../src/ai/types.js";

interface AntigravityOptions {
  /** Internal test seam for a synthetic Node fixture. */
  command?: string;
  env?: NodeJS.ProcessEnv;
}

const conflictingCredential =
  /^(?:GOOGLE_(?:API_KEY|APPLICATION_CREDENTIALS|CLOUD_.*|GENAI_.*)|GEMINI_API_KEY|AGY_ADC_AUTH|CLOUDSDK_.*|GCLOUD_.*)$/i;
const probe = z.object({
  auth: z.string(),
  model: z.string(),
  tools: z.literal(false),
  hooks: z.literal(false),
  extensions: z.literal(false),
  persistence: z.literal(false),
});
const event = z.object({
  event: z.string(),
  conversation_id: z.string().optional(),
  init: z.unknown().optional(),
  step_update: z.unknown().optional(),
  result: z.unknown().optional(),
});
const configuration = z.object({
  model: z.string(),
  tools: z.tuple([]),
  json_schema: z.unknown(),
});
const step = z.object({
  conversation_id: z.string(),
  step_index: z.int().nonnegative(),
  step_type: z.enum(["user_input", "agent_response", "checkpoint"]),
  state: z.enum(["ACTIVE", "DONE"]),
  tool_info: z.never().optional(),
  tool_name: z.never().optional(),
  subagent_info: z.never().optional(),
});
const final = z.object({
  conversation_id: z.string(),
  status: z.literal("SUCCESS"),
  num_turns: z.literal(1),
  error: z.never().optional(),
  structured_output: z.unknown(),
  json_schema: z.unknown(),
  usage: z.object({ input_tokens: z.int().nonnegative(), output_tokens: z.int().nonnegative() }),
});

const failed = (detail = "Antigravity could not complete an isolated run."): AskResult => ({
  kind: "failed",
  detail,
});
const invalid = (usage: Usage = { input: 0, output: 0 }): AskResult => ({
  kind: "invalid",
  detail: "Antigravity did not return valid structured output.",
  usage,
});
const paused = (why: "not_installed" | "signed_out"): AskResult =>
  notReadyAt(why, new Date(Date.now() + 60_000));

type Request = Parameters<AskProvider>[0];

function parseResult(run: CliResult, input: Request, schema: z.ZodType): AskResult {
  // Headless can report a denied action to stderr even when the process exits successfully.
  if (run.kind !== "closed" || run.exitCode !== 0 || run.stderr.trim()) return failed();
  if (!run.stdout.endsWith("\n")) return failed();
  let events: z.infer<typeof event>[];
  try {
    events = run.stdout
      .trim()
      .split("\n")
      .map((line) => event.parse(JSON.parse(line)));
  } catch {
    return invalid();
  }

  const start = events[0];
  const end = events.at(-1);
  if (start?.event !== "init" || !start.conversation_id || end?.event !== "result") return failed();
  const effective = configuration.safeParse(start.init);
  if (
    !effective.success ||
    effective.data.model !== input.model ||
    !isDeepStrictEqual(effective.data.json_schema, input.schema)
  ) {
    return failed();
  }

  const active = new Set<number>();
  let completedResponse = false;
  for (const update of events.slice(1, -1)) {
    if (update.event !== "step_update") return failed();
    const parsed = step.safeParse(update.step_update);
    if (!parsed.success || parsed.data.conversation_id !== start.conversation_id) return failed();
    const { state, step_index, step_type } = parsed.data;
    if (state === "ACTIVE") active.add(step_index);
    else {
      active.delete(step_index);
      completedResponse ||= step_type === "agent_response";
    }
  }
  if (active.size || !completedResponse) return failed();

  const reply = final.safeParse(end.result);
  if (!reply.success || reply.data.conversation_id !== start.conversation_id) return failed();
  const { usage, structured_output, json_schema } = reply.data;
  const counts = { input: usage.input_tokens, output: usage.output_tokens };
  if (counts.output > input.maxOutput) {
    return { kind: "cut_off", detail: "Antigravity exceeded the output budget.", usage: counts };
  }
  if (
    !isDeepStrictEqual(json_schema, input.schema) ||
    !schema.safeParse(structured_output).success
  ) {
    return invalid(counts);
  }
  return { kind: "ok", reply: structured_output, usage: counts };
}

export function antigravityProvider(options: AntigravityOptions = {}): AskProvider {
  return async (input) => {
    const { command } = options;
    // The official CLI has no verified pre-launch billing and isolation attestation.
    // Only the synthetic fixture can pass this gate.
    if (
      process.env.VITEST !== "true" ||
      !command ||
      !isAbsolute(command) ||
      extname(command) !== ".mjs"
    ) {
      return failed("Antigravity subscription and isolation controls are unverified.");
    }
    const source = options.env ?? process.env;
    if (
      input.key !== undefined ||
      Object.keys(source).some((key) => conflictingCredential.test(key) && source[key])
    ) {
      return paused("signed_out");
    }

    let cwd: string | undefined;
    try {
      if (!lstatSync(command, { throwIfNoEntry: false })?.isFile()) return paused("not_installed");
      const schema = z.fromJSONSchema(input.schema);
      const dir = aiRunDir(input.dataDir);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!lstatSync(dir).isDirectory()) return failed();
      cwd = mkdtempSync(join(dir, "agy-"));
      const env: NodeJS.ProcessEnv = {
        ...(process.platform === "win32"
          ? { SystemRoot: process.env.SystemRoot, USERPROFILE: cwd }
          : {}),
        HOME: cwd,
        TMPDIR: cwd,
        TEMP: cwd,
        TMP: cwd,
        FAKE_AGY_MODE: source.FAKE_AGY_MODE,
        FAKE_AGY_LOG: source.FAKE_AGY_LOG,
      };
      const run = {
        command: process.execPath,
        cwd,
        env,
        timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      };
      const status = await runCli({
        ...run,
        args: [command, "memento-test-capabilities"],
        stdin: "",
        timeoutMs: DEFAULT_TIMEOUT_MS,
      });
      if (status.kind !== "closed" || status.exitCode !== 0 || status.stderr.trim())
        return paused("signed_out");
      const statusData = z
        .object({ auth: z.literal("subscription") })
        .safeParse(JSON.parse(status.stdout));
      if (!statusData.success) return paused("signed_out");
      const capabilities = probe.safeParse(JSON.parse(status.stdout));
      if (!capabilities.success || capabilities.data.model !== input.model) return failed();

      const path = join(cwd, "schema.json");
      writeFileSync(path, JSON.stringify(input.schema), { flag: "wx", mode: 0o600 });
      const result = await runCli({
        ...run,
        args: [
          command,
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--json-schema",
          path,
          "--model",
          input.model,
        ],
        stdin: `${JSON.stringify({
          event: "user",
          message: { content: `${input.system}\n\n${input.prompt}` },
        })}\n`,
      });
      return parseResult(result, input, schema);
    } catch {
      return failed();
    } finally {
      if (cwd) {
        try {
          rmSync(cwd, { force: true, recursive: true });
        } catch {
          // A locked fixture file must not replace the request outcome.
        }
      }
    }
  };
}

export const antigravity: AskProvider = antigravityProvider();
