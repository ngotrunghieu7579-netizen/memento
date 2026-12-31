import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const [, , mode, trace, ...argv] = process.argv;
const schemaPath = argv[argv.indexOf("--output-schema") + 1];
const inference = argv[0] === "exec";
const stdin = readFileSync(0, "utf8");
const env = process.env;
appendFileSync(
  trace,
  `${JSON.stringify({
    argv,
    stdin,
    forbiddenEnv: Object.keys(env).some((name) =>
      /^(OPENAI_|CODEX_API_KEY|HTTPS?_PROXY)/i.test(name),
    ),
    isolated:
      realpathSync(env.CODEX_HOME) === realpathSync(join(dirname(process.cwd()), "home")) &&
      env.CODEX_HOME === env.HOME &&
      env.CODEX_HOME === env.USERPROFILE,
    schema: inference ? JSON.parse(readFileSync(schemaPath, "utf8")) : undefined,
  })}\n`,
);

if (argv[0] === "--version") {
  console.log(mode === "unsupported" ? "codex-cli 0.180.0" : "memento-codex-fixture-v1");
} else if (argv[0] === "login") {
  if (mode === "signed-out") {
    console.error("Not logged in");
    process.exitCode = 1;
  } else {
    console.log(
      {
        "api-login": "Logged in using an API key",
        "unknown-auth": "Logged in using an unknown account",
      }[mode] ?? "Logged in using ChatGPT",
    );
  }
} else if (inference) {
  function emit(type, payload = {}) {
    console.log(JSON.stringify({ type, ...payload }));
  }

  emit("thread.started", { thread_id: "synthetic" });
  emit("turn.started");
  if (mode === "tool-event") emit("item.started", { item: { id: "tool", type: "mcp_tool_call" } });
  if (mode !== "missing-final")
    emit("item.completed", {
      item: {
        id: "reply",
        type: "agent_message",
        text: mode === "invalid" ? "oops" : '{"ok":true}',
      },
    });
  if (mode !== "partial")
    emit("turn.completed", {
      usage: {
        input_tokens: 100,
        cached_input_tokens: 30,
        output_tokens: mode === "budget" ? 17 : 10,
        reasoning_output_tokens: 4,
      },
    });
  if (mode === "trailing-event") emit("error");
  if (mode === "timeout") setInterval(() => {}, 1_000);
} else {
  process.exitCode = 1;
}
