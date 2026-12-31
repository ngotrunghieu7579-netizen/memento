import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const mode = process.env.FAKE_AGY_MODE;
const stdin = readFileSync(0, "utf8");
const probe = args[0] === "memento-test-capabilities";
const model = "gemini-helium-low";

appendFileSync(
  process.env.FAKE_AGY_LOG,
  `${JSON.stringify({
    probe,
    args,
    stdin,
    cwd: process.cwd(),
    credentialEnv: Object.keys(process.env).some((key) =>
      /^(GOOGLE|GEMINI|CLOUDSDK|GCLOUD|AGY|NODE_OPTIONS)/i.test(key),
    ),
  })}\n`,
);

if (probe) {
  console.log(
    JSON.stringify({
      auth:
        {
          "signed-out": "none",
          "api-login": "api",
          "cloud-login": "cloud",
          "unknown-auth": "unknown",
        }[mode] ?? "subscription",
      model,
      tools: mode === "unsafe-tools",
      hooks: mode === "unsafe-hooks",
      extensions: mode === "unsafe-extensions",
      persistence: mode === "unsafe-persistence",
    }),
  );
} else if (mode === "timeout") {
  setInterval(() => {}, 1_000);
} else {
  const schema = JSON.parse(readFileSync(args[args.indexOf("--json-schema") + 1], "utf8"));
  const usage = { input_tokens: 100, output_tokens: mode === "over-budget" ? 11 : 10 };
  const emit = (event) => console.log(JSON.stringify(event));
  const conversation_id = "synthetic-conversation";
  emit({
    event: "init",
    conversation_id,
    init: { cwd: process.cwd(), model, tools: [], json_schema: schema },
  });
  emit({
    event: "step_update",
    step_update: {
      conversation_id,
      step_index: 0,
      step_type: "user_input",
      state: "DONE",
    },
  });
  emit({
    event: "step_update",
    step_update: {
      conversation_id,
      step_index: 1,
      step_type: mode === "tool-event" ? "tool" : "agent_response",
      state: mode === "partial" ? "ACTIVE" : "DONE",
      usage,
    },
  });
  if (mode === "soft-denial-exit-zero") console.error("Tool requires approval and was skipped.");
  if (mode === "malformed") console.log("{");
  const reply = mode === "invalid-schema" ? { ok: "wrong type" } : { ok: true };
  const terminal = {
    event: "result",
    result: {
      conversation_id,
      status: mode === "terminal-error" ? "ERROR" : "SUCCESS",
      num_turns: 1,
      usage,
      structured_output: reply,
      json_schema: schema,
    },
  };
  if (mode !== "missing-final") emit(terminal);
  if (mode === "duplicate-final") emit(terminal);
}
