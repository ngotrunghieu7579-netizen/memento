# AI provider layout

Proposed on 2026-12-31 for the existing Memento checkout. Read with [AI maintenance](2026-12-22-ai-maintenance-design.md) and [the December 22 decisions](../decisions.md). This is a source migration. Opening an existing profile must require no conversion.

## The boundary

A feature asks for structured data through `ask()`. The engine checks consent, chooses one connection, accounts for the call and returns one result. Each integration translates between this contract and one external service. API integrations use a saved key and a software library. Subscription integrations run an installed command and interpret its output. Either method can fail without authorizing the other.

Keep the engine directly in `packages/backend/src/ai/`. Put API integrations under `api/` and installed programs under `subscriptions/`. Keep separate files for each provider, including two distinct Anthropic connections. Share process handling where it is genuinely identical. Each program owns its own authentication safeguards, arguments and response format.

## Existing users

- Keep the persisted IDs, ordering, models, prices, defaults and keyring accounts. The default stays Claude Code on Haiku. Honor old `summarizer.model`, `summarizer.claudePath` and active custom models.
- Preserve the exact connection as the unit of consent. Switching between Claude Code and an Anthropic key still clears upkeep, sorting and autonomous mode. A model change on the same connection keeps consent. Unreadable or unrecognized settings block sends.
- Keep one active connection across summaries, memory comparisons, conflict checks, sorting, skill checks and the connection test. Preserve existing per-feature validation, waiting, limits and logging. Current code and tests count pre-save memory comparisons against the daily limit, despite older wording in the 2026-12-22 design. Only summaries and tests are exempt in this migration.
- Keep prompts and credentials out of logs. Preserve approved API origins, credential filtering, lazy library loading, disabled automatic retries and Claude's restrictions on tools, MCP, hooks and persistence.
- Keep Memento's own AI work under the same runtime directory. The capture system must still recognize earlier directories and ignore internal jobs without losing neighboring user sessions.
- No new dependencies, SQL migrations, profile writes on startup, UI behavior changes or network calls for discovery.

## Where the layout leads

The intended Settings flow is **Provider → Access → Model**. Provider will show OpenAI, Anthropic and Google once each. Access will offer **Subscription** or **API credits** when available. Model choices belong to the selected connection. Keep the existing connection active until the user completes the new choice. Never silently spend API credits if a subscription cannot run.

| Company | Subscription connection | API connection |
| --- | --- | --- |
| OpenAI | `codex` (future) | `openai` |
| Anthropic | `claude-code` | `anthropic` |
| Google | `antigravity` (future) | `google` |

The layout migration prepares the four working connections. Reserve the other two names in this document only. Activating them requires separate provider checks with synthetic data, including proof of subscription authentication, no extra tools or project context, no recapture, safe termination and valid structured replies. Do not select or advertise an unverified connection. The older design's statements about future subscription availability are historical.
