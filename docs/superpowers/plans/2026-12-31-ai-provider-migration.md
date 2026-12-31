# AI Provider Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Organize the four working connections by access method, keeping the AI engine readable and existing installations unchanged.

**Architecture:** Keep `ask()` as the only dispatch point. Move the three key-based adapters into `api/` and the Claude Code adapter into `subscriptions/`. Separate lightweight provider information from executable code so reading configuration never starts loading providers.

**Tech Stack:** Node 24, pnpm 12, TypeScript ESM with `.js` import suffixes, Zod, Vitest, Electron and Playwright.

**Spec:** [AI provider layout](../../specs/2026-12-31-ai-provider-layout.md) · [AI maintenance](../../specs/2026-12-22-ai-maintenance-design.md) · [Repository instructions](../../../AGENTS.md)

## Global Constraints

- Use the existing checkout. Record `git status -sb` and `git rev-parse HEAD`. Verify the actual PR head before building if a PR exists. Keep work local. Preserve unrelated changes, including the observed deletion of `CLAUDE.md`.
- One connection and one model for every AI job. No cross-provider or cross-billing fallback. No real keys, profiles, subscriptions or private text in tests.
- No new dependencies, SQL migrations, profile writes on startup, UI behavior changes or network calls for discovery.
- Keep Memento's Kepler paths, app identity, CLI and `KEPLER_*` variables. Keep the existing API keyring service `Memento` and account IDs.
- Preserve the 120,000 ms default request timeout, actual usage accounting and opt-in checks. Only `summary` and `test` are exempt from the engine's daily limit.
- Test on macOS ARM64 and disposable UTM Windows with x64 Node 24 and pnpm 12. Leave `SHOW_TEST_WINDOWS` unset. Do not run backend tests concurrently with Electron.
- Run commands from the repository root. In file lists, `src/` and `test/` are relative to `packages/backend/`. Stage only the listed task changes, including both sides of moves. Leave historical release notes intact.

## Review Focus

1. A subscription job must never access the keyring, even when rechecking credentials after an answer. Task 1.
2. Switching between two connections owned by Anthropic must revoke the earlier maintenance grant. Task 1.
3. A redirected API call must never replay a key or prompt at the second destination. Task 2.
4. An internal run in a nested directory must be skipped while a sibling named `ai-notes` is captured. Task 3.
5. A launcher's environment overrides must never restore API billing variables after filtering. Task 4.

---

## File map and migration order

Audit baseline `a5a5032`. All 11 original files are accounted for below. The source folder names have no effect on the user's data directory.

```text
packages/backend/src/ai/
├── ask.ts                 dispatch and accounting
├── providers.ts           IDs, access methods, models and prices
├── types.ts               shared request and result shapes
├── keys.ts
├── limits.ts
├── outcome.ts
├── run-dir.ts             also used by session capture
├── shared.ts
├── upkeep.ts
├── api/
│   ├── anthropic.ts
│   ├── google.ts
│   ├── openai.ts
│   └── http.ts
└── subscriptions/
    ├── claude-code.ts     translates a Memento request
    ├── run-claude.ts      understands Claude login and output
    └── runner.ts          starts and stops a program
```

| Current file under `src/ai/` | Destination and decision |
| --- | --- |
| `types.ts` | Keep request, reply, task, usage, readiness and callable types here. Move runtime catalog values to `providers.ts`. |
| `ask.ts` | Keep dispatch, consent rechecks, reservations, logging, stale-result handling and the injectable provider map. Change imports and two key checks. |
| `keys.ts` | Keep the engine's keyring boundary. Update catalog import only. |
| `limits.ts` | Unchanged. Workers, job scheduling and dispatch share the same daily budget. |
| `upkeep.ts` | Unchanged. Retain grant IDs and queue synchronization. |
| `outcome.ts` | Unchanged. Four job handlers use `waitOrThrow` to distinguish waiting from spending a retry. |
| `shared.ts` | Keep common timeout, JSON parsing, numeric counts and dated waits. Extract API-specific HTTP and SDK handling. |
| `anthropic.ts` | `api/anthropic.ts`. Keep streaming for output over 8,000 tokens and cache accounting. |
| `google.ts` | `api/google.ts`. Preserve debug suppression, HTTP 400 key detection and thought-token accounting. |
| `openai.ts` | `api/openai.ts`. Preserve refusal detection and the difference between exhausted credit and temporary throttling. |
| `claude-code.ts` | `subscriptions/claude-code.ts`. Keep Claude arguments, cleanup and reply translation. Move its neutral folder helper to `run-dir.ts`. |

Additional files come from `src/summarize/run-claude.ts`. Tasks 3–4 move Claude-specific launch code beside its adapter and isolate the reusable process handling. `src/claude-paths.ts` remains shared with agent discovery. No forwarding files, folder-wide export modules or duplicate provider implementations.

### Task 1: Describe access explicitly and preserve existing settings

**Files**
- Create `src/ai/providers.ts`.
- Modify `src/ai/{types,ask,keys}.ts`, `src/config.ts`, `src/cli/import.ts`, `src/ops-app-only/ai.ts`, `src/host/protocol.ts`.
- Modify `apps/desktop/src/renderer/src/sheets/settings/AiSection.tsx` for types only.
- Test in `test/ai-settings.test.ts`.

**Interfaces**
- Consumes the current `ask(store: Store, input: AskInput, providers?: Record<Provider, AskProvider>): Promise<AskResult>`, `setAi(store: Store, raw: SetAiInput): AiSettings` and existing `setup()`, `providers()` fixtures.
- Produces `API_PROVIDERS = ["anthropic", "openai", "google"] as const`, `SUBSCRIPTION_PROVIDERS = ["claude-code"] as const`, `PROVIDERS = [...SUBSCRIPTION_PROVIDERS, ...API_PROVIDERS] as const`. Derive `Provider` and `KeyProvider` from the full and API tuples respectively. Export `isKeyProvider(id: Provider): id is KeyProvider` and the existing `PROVIDER_NAME`, `DEFAULT_MODEL`, `MODELS` from `providers.ts`. No runtime imports in this module.
- Keep type-only exports of both provider types in `types.ts` and `host/protocol.ts`. Preserve the existing `AiSettings` response shape.

- [ ] **1.** Import the catalog in `ai-settings.test.ts`. Add these cases inside the existing `describe("ask")` block.

```ts
it("only API routes can own keys", async () => {
  expect(PROVIDERS.filter(isKeyProvider)).toEqual(["anthropic", "openai", "google"])
  const { store, call } = setup()
  expect((await call("setAiKey", {provider:"claude-code", key:KEY})).ok).toBe(false)
  expect((await call("removeAiKey", {provider:"claude-code"})).ok).toBe(false)
  const get = vi.fn(() => null)
  setKeyStore({...memoryStore, get})
  const { map, called } = providers(ok({}))
  expect((await ask(store, {...input, task:"test"}, map)).kind).toBe("ok")
  expect(called).toEqual(["claude-code"])
  expect(get).not.toHaveBeenCalled()
})

it("a second Anthropic connection needs fresh consent", async () => {
  const { store, call } = setup()
  setUpkeep(store, true, true, true)
  expect((await call("setAi", {provider:"claude-code", model:"sonnet"})).ok).toBe(true)
  expect(readConfig(store.dataDir).ai.upkeep).toBe("claude-code")
  expect((await call("setAi", {provider:"anthropic", model:"claude-haiku-5-5"})).ok).toBe(true)
  expect(readConfig(store.dataDir).ai).toMatchObject({
    provider:"anthropic", upkeep:null, sorting:false, autonomous:false
  })
  const { map, called } = providers(ok({}))
  expect(await ask(store, input, map)).toMatchObject({why:"upkeep_off"})
  expect(called).toEqual([])
})
```

- [ ] **2.** Run `pnpm --filter @kepler/backend test ai-settings.test.ts`. Expect an unresolved `../src/ai/providers.js` import.
- [ ] **3.** Move catalog values verbatim, retaining model labels, prices and order. Implement the predicate by membership in the API tuple. Update imports, preserving Claude's legacy model fallback and current CLI wording. Keep the runtime adapter map in `ask.ts` to avoid a cycle through `config.ts`.
- [ ] **4.** Use the predicate before and after the call in `ask.ts` and for `needsKey` and short-circuited `hasKey` in `aiSettings()`. Use `z.enum(API_PROVIDERS)` for both key operations. Replace both renderer `Exclude<Provider, "claude-code">` types with the protocol's `KeyProvider`. Retain the existing `needsKey` guard.
- [ ] **5.** Run `pnpm --filter @kepler/backend test ai-settings.test.ts ai-review.test.ts config.test.ts cli-import.test.ts` and `pnpm typecheck`. Expect all green, including unknown configs, stale consent, custom models, late replies and concurrent reservations.
- [ ] **6.** Review `git diff --cached` after staging the listed files and the two new planning documents. Commit locally with `git commit -m "Define API access explicitly in the AI provider catalog"`.

### Task 2: Isolate API adapters and HTTP safeguards

**Files**
- Move `src/ai/{anthropic,google,openai}.ts` to `src/ai/api/`. Create `src/ai/api/http.ts`.
- Modify `src/ai/{ask,shared}.ts` and `test/{ai-providers,ai-review,skills-classify}.test.ts`.

**Interfaces**
- Consumes `AskProvider` and `AskResult` from `../types.js`, plus `DEFAULT_TIMEOUT_MS`, `notReadyAt`, `count` and `parseReply` from `../shared.js`.
- Produces the same three factories `anthropicProvider`, `googleProvider`, `openaiProvider`, each `(options?: ProviderOptions) => AskProvider`, and existing singleton exports. Move `ProviderOptions`, `SdkError`, `guardedFetch`, `fromError`, `notReady` and their private HTTP helpers to `api/http.ts`, preserving signatures.

- [ ] **1.** Point the imports in `ai-providers.test.ts` at the new paths. Add this check alongside the existing recorded-response tests. Retain the actual redirect test in `ai-review.test.ts`.

```ts
it("blocks a wrong origin before the transport sees the prompt or key", async () => {
  const send = vi.fn<typeof fetch>()
  const request = guardedFetch("https://api.openai.com", ["authorization", KEY], send)
  await expect(request("https://other.invalid/", {method:"POST", body:"PROMPT-TEXT"}))
    .rejects.toThrow("Unexpected address for the key.")
  expect(send).not.toHaveBeenCalled()
})
```

- [ ] **2.** Run `pnpm --filter @kepler/backend test ai-providers.test.ts`. Expect unresolved `ai/api/` imports.
- [ ] **3.** Move the adapters with `git mv`. Extract HTTP code, retaining redirect rejection, header allowlist, abort propagation, safe error messages and retry intervals. Use `./http.js` for API helpers. Keep each SDK import inside the call. Update dispatch and remaining test imports.
- [ ] **4.** Run `pnpm --filter @kepler/backend test ai-providers.test.ts ai-review.test.ts skills-classify.test.ts`. Expect all passed with recorded replies, including redirects, timeouts, streaming and environment overrides.
- [ ] **5.** Stage only Task 2 files. Commit with `git commit -m "Group API adapters and isolate HTTP request safeguards"`.

### Task 3: Move Claude Code and break the capture dependency

**Files**
- Move `src/ai/claude-code.ts` to `src/ai/subscriptions/claude-code.ts`. Create `src/ai/run-dir.ts`.
- Modify `src/ai/ask.ts`, `src/capture/own-runs.ts`, `docs/architecture/README.md`.
- Update `test/{ai-claude-code,ai-review,skills-classify,summary-coverage}.test.ts`.

**Interfaces**
- Consumes `isOwnRun(cwd: string | null | undefined, dataDir: string): boolean` and the existing Claude launcher in `src/summarize/run-claude.ts`.
- Produces `aiRunDir(dataDir: string): string` in `run-dir.ts` with only a `node:path` dependency. Keep `claudeCodeProvider(options?: ClaudeCodeOptions): AskProvider` and `claudeCode: AskProvider` in the adapter.

- [ ] **1.** In `summary-coverage.test.ts`, import `aiRunDir` from the new location and `isOwnRun` from `../src/capture/own-runs.js`. Add this case alongside the existing capture and queue test.

```ts
it("skips nested internal runs and keeps adjacent user folders", () => {
  const dir = freshDataDir()
  expect(aiRunDir(dir)).toBe(join(dir, "ai"))
  for (const root of ["ai", "summarizer", "skill-review"]) {
    expect(isOwnRun(join(dir, root, "nested"), dir)).toBe(true)
  }
  expect(isOwnRun(join(dir, "ai-notes"), dir)).toBe(false)
})
```

- [ ] **2.** Run `pnpm --filter @kepler/backend test summary-coverage.test.ts`. Expect missing `ai/run-dir.js`.
- [ ] **3.** Move the folder helper and its explanation. Import it from capture and the adapter. Keep normalization, legacy folder handling and the on-disk path unchanged. Leave `capture.ts`, `sweep.ts`, `summarize/coverage.ts` and `summarize/handler.ts` consuming `isOwnRun`.
- [ ] **4.** Move the adapter. Use `../../` for backend siblings and `../` for engine files. Update dispatch, tests and the architecture path. Keep the symlink check, private temporary files, cleanup in `finally`, schema handling and Claude flags unchanged.
- [ ] **5.** Run `pnpm --filter @kepler/backend test summary-coverage.test.ts ai-claude-code.test.ts ai-review.test.ts skills-classify.test.ts summarize.test.ts`. Expect passing capture, cleanup, refusal, timeout and no-persistence cases.
- [ ] **6.** Stage only Task 3 files. Commit with `git commit -m "Separate AI run detection from the Claude Code adapter"`.

### Task 4: Separate process handling from Claude-specific behavior

**Files**
- Split `src/summarize/run-claude.ts` into `src/ai/subscriptions/{run-claude,runner}.ts` and `src/kill-tree.ts`. Remove the original file.
- Modify `src/ai/subscriptions/claude-code.ts`, `src/connect/{apply,verify}.ts`, `src/ops-app-only/claude.ts`, `test/run-claude.test.ts` and `docs/architecture/README.md`.

**Interfaces**
- Consumes current `ClaudeBin`, `SpawnClaudeOptions`, `ClaudeProcessResult` and the fake program in `test/fixtures/fake-claude.mjs`.
- Preserve `childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv`, `spawnClaude(options: SpawnClaudeOptions): Promise<ClaudeProcessResult>`, `classifyOutput`, `parseResult`, `notInstalled`, `cmdShimRefusal` and their types in `subscriptions/run-claude.ts`.
- Produce `killTree(child: ChildProcess): void` in `src/kill-tree.ts`. This utility is also used by Connect.
- Produce `runCli(input: CliInput): Promise<CliResult>` in `subscriptions/runner.ts` with the following contract. Keep raw process output internal to the adapter.

```ts
type CliInput = {
  command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv,
  stdin: string, timeoutMs: number
}
type CliResult =
  | { kind: "closed", exitCode: number | null, stdout: string, stderr: string }
  | { kind: "timeout", exitCode: number | null }
  | { kind: "spawn_error", code?: string }
```

- [ ] **1.** In `run-claude.test.ts`, use the existing fixtures and original launcher import first. Add this regression test for the order of environment filtering. The current launcher merges `bin.env` last. Real resolvers currently supply runtime settings, so this is defensive coverage for future launchers.

```ts
it("filters credentials after combining the launcher's environment", async () => {
  const s = setup("noop")
  const bin = resolveClaudeBin(s.env, {})
  if (!bin) throw new Error("Missing test fixture")
  const result = await spawnClaude({
    bin: {...bin, env: {...bin.env, ANTHROPIC_API_KEY:"fake", OTHER_VAR_KEPT:"kept"}},
    args:["-p","--no-session-persistence"], cwd:s.cwd, env:s.env,
    stdin:"first\nsecond", timeoutMs:10000
  })
  expect(result.outcome.kind).toBe("ok")
  expect(logLines(s)[0]).toMatchObject({
    otherVar:"kept", stdin:"first\nsecond", summarizerEnv:"1"
  })
  expect(logLines(s)[0]?.credentialEnv).toEqual({})
})
```

- [ ] **2.** Run `pnpm --filter @kepler/backend test run-claude.test.ts`. Expect the fake key in `credentialEnv`.
- [ ] **3.** Move `killTree` unchanged, preserving Windows `taskkill /T /F` and current POSIX child termination. Update both Connect imports and the Claude status check. Do not promise descendant termination on POSIX without a separate process-group test.
- [ ] **4.** Extract the existing spawn and timer handling into `runCli`. Use the caller's final environment, no shell, hidden Windows child, UTF-8 pipes, 5,000,000 characters per stream, stdin closure, single settlement and 5,000 ms kill grace. Return bounded output on close and safe codes on spawn failure. No Claude parsing, environment inheritance, prompt logging or automatic retries here.
- [ ] **5.** Place the remaining Claude logic in `subscriptions/run-claude.ts`. Pass `childEnv({...options.env, ...bin.env})` and prepend `bin.prefixArgs` exactly once. Preserve the existing wait on ENOENT, timeout error wording, rate resets, offline classification and redacted exit/cost/turn details. Update adapter, status and test imports. Document the resulting split in the architecture guide.
- [ ] **6.** Run `pnpm --filter @kepler/backend test run-claude.test.ts ai-claude-code.test.ts claude-status.test.ts claude-code-resolver.test.ts connect-run.test.ts ai-review.test.ts`. Expect green, including fake login, missing executable, shim refusal, hang and prompt redaction.
- [ ] **7.** Run the completion checks below. Stage Task 4 files and commit with `git commit -m "Separate CLI process handling and filter Claude launch overrides"`.

## Completion checks

- [ ] Run `rg -n 'ai/(anthropic|google|openai|claude-code)\.js|summarize/run-claude\.js' packages/backend/src packages/backend/test` and expect no matches in source or tests. Run `git diff --check` and `git diff --cached --check` and expect no output.
- [ ] On this Mac check `node -p "process.version + ' ' + process.arch"` and `pnpm -v`. Follow [development](../../development.md) for redirected profiles. Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, then `pnpm --filter @kepler/desktop test:e2e` in order. Require exit 0 for each. Check the existing Settings tests and package-content checks remain green.
- [ ] Check `/Applications/UTM.app/Contents/MacOS/utmctl list` first for Windows. Leave running or suspended sessions alone. From stopped, use `utmctl start --hide --disposable Windows`. Via guest agent, transfer only intended source to a fresh directory, excluding Git, secrets, profiles, dependencies and outputs. Verify matching archive hashes, install locked dependencies with `pnpm install --frozen-lockfile` and repeat the ordered checks with x64 Node 24 and pnpm 12.
- [ ] Collect results, OS and process architectures and any skipped checks. For the disposable session started here, request `utmctl stop Windows --request` and verify stopped. Report emulation separately from native Windows x64 coverage. No push, tag or release.
- [ ] Inspect the final diff from the recorded starting commit. Verify no config, keyring or database migration, new SDK, user-visible selection change or unrelated edits. A failing task can be reverted in reverse commit order without rolling back user data.

## Follow-on work after the migration

Plan these as independent deliverables. The migration can ship with its four existing routes.

1. **Codex** in `src/ai/subscriptions/codex.ts`, then **Antigravity** in `src/ai/subscriptions/antigravity.ts`. Each should implement `AskProvider` through `runCli` with its own executable resolver, filtered environment and result parser. Verify supported authentication, structured replies, usage, output limits, sign-out, quota, timeout, malformed output and capture exclusion before registration. A read-only filesystem alone does not establish that a CLI cannot read additional private context. Use isolated synthetic accounts for live verification. If the required restrictions cannot be enforced, leave the route unavailable.
2. **Provider → Access** in `src/ops-app-only/ai.ts` and desktop `sheets/settings/AiSection.tsx`. Group by company using host metadata. Keep exact IDs for dispatch and consent. Update `settings-copy.ts`, `OutboundSection.tsx`, `SummariesSection.tsx`, `first-run/FirstRun.tsx`, `src/cli/import.ts`, `src/ops/sessions.ts` and connection-test errors before exposing new routes. Preserve pending-key cancellation. Test same-company switches, restart, failed login and no silent billing in `apps/desktop/test/ai-section.test.tsx` and the actual isolated app. Follow the repository's full platform, theme, zoom, accessibility and Linear comparison checklist. Update README and changelog for the user-visible feature.
