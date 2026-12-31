# Antigravity subscription verification

The [Antigravity adapter](../../packages/backend/src/ai/subscriptions/antigravity.ts) requires a trusted session verifier before launching the program. Only tests supply one. It has no provider registration. The synthetic fixture exercises a candidate request and response path with no Google account, network call, or installed profile.

## Official interface

- Google's FAQ permits bounded use of the unmodified Antigravity harness through supported headless interfaces. It prohibits using Antigravity as a raw inference proxy, reusing its credentials outside the runtime, and sharing or pooling individual entitlements. Memento's proposed scope is its own bounded jobs under an individual's sign-in. [Google Antigravity FAQ](https://antigravity.google/docs/faq/)
- Antigravity CLI can sign in through Google OAuth, a Gemini API key, or a Google Cloud project. The documented `agy login --status` only distinguishes signed in from signed out. A successful status probe cannot show that the request will use an eligible subscription. Rejecting credential environment variables alone cannot rule out a cached API or cloud login or guarantee that pay-as-you-go is disabled. [Authentication](https://antigravity.google/docs/install/?tab=cli) · [CLI reference](https://antigravity.google/docs/cli/reference/)
- The headless guide documents user messages on stdin with `--input-format stream-json --output-format stream-json`, schema enforcement with `--json-schema`, and terminal usage in the `result` event. Its example model list includes `gemini-helium-low`. This is the fixture's model slug. The combined stdin, schema, and model invocation still needs live verification against an installed build. [Headless mode](https://antigravity.google/docs/cli/headless/)
- Headless permissions can allow tools to execute and can log a denied action to stderr while the process exits successfully. Sandboxing applies to terminal commands. The documented CLI interface did not establish a pre-launch guarantee that tools, hooks, global extensions, and persistence are disabled for the same run. Headless output includes a conversation ID and the CLI documents resuming a headless conversation by ID. [Headless mode](https://antigravity.google/docs/cli/headless/) · [Terminal sandbox](https://antigravity.google/docs/sandbox/?tab=cli)

## Local verification

| Platform | Official executable and version | Live result |
| --- | --- | --- |
| macOS ARM64 host | The official 1.6.7 macOS ARM64 archive was verified against its manifest SHA-512 and extracted in a temporary directory. | In a clean home, `login --status` returned exit 1 and reported no sign-in. |
| Windows x64 | Guest agent timed out before the executable could be verified. | No verified result. |

No eligible account or live model ID was verified. The fixture attestation is an internal test contract. It checks subscription selection, a pinned model, and the absence of tools, hooks, extensions, and saved sessions. It does not represent a Google command. The fixture launches through the shared CLI runner with a fresh working folder and a narrow child environment, sends one synthetic NDJSON user message, and validates final status, structured output, and cumulative usage. The output-budget check runs after the fixture's response. A verified pre-request output cap and quota behavior are still required for live use.

Before registration, verify supported billing and isolation controls for the same request on both platforms. Then verify the instance with synthetic canaries for file reads and MCP calls, verify that hooks and other extensions cannot run, and check that prompts leave neither persistent Antigravity sessions nor captured Memento sessions. Quota, cleanup, termination and output caps also need live verification.

The verified macOS binary lists `--disable-slash-commands`, `--no-server`, `--settings` and `--sandbox`. Its help describes terminal restrictions and disabling skill expansion. No blanket prohibition of tool use or session persistence was established. No installation in the user profile was required.
