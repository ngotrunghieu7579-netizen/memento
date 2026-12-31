# Codex, Antigravity and AI Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let people choose OpenAI, Anthropic or Google, then an existing subscription or API credits, for every Memento AI feature.

**Architecture:** Each installed program implements the existing `AskProvider` contract through `runCli`. Keep company grouping in Settings separate from the exact connection stored in configuration. Validate each adapter independently before enabling it.

**Tech Stack:** Node 24, pnpm 12, TypeScript, Zod, Vitest, Electron, React and Playwright.

**Spec:** [AI provider layout, especially Where the layout leads](../../specs/2026-12-31-ai-provider-layout.md) and [repository instructions](../../../AGENTS.md). Follow-on work after the migration at `f89e86c`. This document does not enable any new provider.

## Global Constraints

- Use the existing checkout on a separate local feature branch after migration review. Check PR head if applicable. No push or release. Preserve unrelated edits.
- One active connection and model. Keep existing identifiers, custom models, OS keyring accounts, daily limits and consent resets. No implicit switching or automatic API charges.
- Only use unmodified official programs and their supported sign-ins. Never read or copy tokens. Never log raw CLI output, prompt text or environment values. Use isolated synthetic accounts and fixtures. Live usage requires an authorized test account.
- Only register an adapter once its complete safety checks pass. An unavailable route must never default to another route. Keep a previously selected unavailable connection paused.
- Paths below use `src/` and `test/` relative to `packages/backend/`, `ui/` relative to `apps/desktop/src/renderer/src/`. Run commands from the repository root.

## Review Focus

1. A saved API login or environment key could unexpectedly pay for a subscription job. Reject before sending. Tasks 1–2.
2. A CLI might read files, invoke tools, run hooks or create a session Memento captures. Verify isolation even for adversarial input. Tasks 1–2.
3. A success exit code could conceal an incomplete stream or denied tool. Require a valid final result. Tasks 1–2.
4. Switching payment methods within one company must invalidate a pending maintenance answer. Task 3.
5. Opening a company menu, cancelling a switch or saving a key unsuccessfully must leave the working connection active. Task 4.

---

## File map

Keep program-specific discovery, sign-in checks, arguments and parsing in `src/ai/subscriptions/{codex,antigravity}.ts`. Reuse `runner.ts`, `../run-dir.ts`, `../shared.ts` and `../types.ts`. Add shared logic only when both integrations demonstrate the same need. Keep connection metadata in `src/ai/providers.ts`, dispatch in `src/ai/ask.ts` and renderer data in `src/ops-app-only/ai.ts`. Preserve the existing agent connection and transcript import paths.

### Task 1: Verify Codex before registration

**Files** Create `src/ai/subscriptions/codex.ts`, `test/ai-codex.test.ts`, `test/fixtures/fake-codex.mjs` and `docs/architecture/subscription-verification.md`.

**Interfaces** Consume `runCli(input: CliInput): Promise<CliResult>`. Export `codexProvider(options?: { command?: string, env?: NodeJS.ProcessEnv }): AskProvider` and `codex: AskProvider`. The optional executable path is an internal test seam. Use the same options for Task 2.

- [ ] Recheck [Codex authentication](https://developers.openai.com/codex/auth/) and [non-interactive execution](https://developers.openai.com/codex/noninteractive/) against the installed versions on both systems. Record tested versions, executable paths, authentication modes and supported switches in the verification document. Determine one supported model ID with the test account. Do not copy the existing OpenAI API model list.
- [ ] Build a fake executable that records only synthetic stdin, arguments and whether forbidden variables were present. In the test file define `runCase(mode: string): Promise<{result: AskResult, sends: number}>` using a fresh data folder and fake program. Count inference launches separately from status probes. Pin these outcomes in both adapter suites.

```ts
it.each(["signed-out","api-login","unknown-auth"])("blocks %s", async mode => {
  expect(await runCase(mode)).toMatchObject({sends:0,result:{kind:"not_ready",why:"signed_out"}})
})
it.each(["partial","tool-event","missing-final"])("rejects %s", async mode => {
  expect(await runCase(mode)).toMatchObject({sends:1,result:{kind:"failed"}})
})
it("counts usage once", async () => {
  expect(await runCase("ok")).toEqual({sends:1,result:{
    kind:"ok",reply:{ok:true},usage:{input:100,output:10}
  }})
})
```

- [ ] Run `pnpm --filter @kepler/backend test ai-codex.test.ts`. Expect missing adapter.
- [ ] Implement the factory. Resolve a trusted executable without a shell. Confirm ChatGPT authentication and enforce it for the actual invocation. Disable environment overrides, project settings, hooks, MCP, tools, web, subagents and persistence. Use `codex exec` with ephemeral execution, a private schema file, structured events and prompt on stdin. Reject any unsupported isolation mode before sending. Clean up the schema in `finally`. Parse the final assistant reply and usage only after successful turn completion.
- [ ] Run the same suite again. Require green. Perform the live acceptance checks below and record pass or blocked per platform. Commit only the verified changes locally with `git commit -m "Verify isolated Codex subscription requests"`. If blocked, commit evidence and safe tests only, leaving the connection unregistered.

### Task 2: Verify Antigravity independently

**Files** Create `src/ai/subscriptions/antigravity.ts`, `test/ai-antigravity.test.ts`, `test/fixtures/fake-agy.mjs`. Update `docs/architecture/subscription-verification.md`.

**Interfaces** Export `antigravityProvider(options?: { command?: string, env?: NodeJS.ProcessEnv }): AskProvider` and `antigravity: AskProvider`. Consume the same runner and test contract as Task 1.

- [ ] Recheck [Google's permitted use](https://antigravity.google/docs/faq/), [authentication](https://antigravity.google/docs/install/?tab=cli) and [headless mode](https://antigravity.google/docs/cli/headless/). Verify the intended bounded jobs, account mode, Google-hosted model selection and supported input/schema combination. Record exact versions and a tested Gemini model ID. Never expose a raw model proxy or pool accounts.
- [ ] Implement the same fixture cases with Antigravity event shapes. Include `expect((await runCase("soft-denial-exit-zero")).result.kind).toBe("failed")` in a dedicated test. Run `pnpm --filter @kepler/backend test ai-antigravity.test.ts` and expect missing adapter.
- [ ] Implement the factory using official headless `agy` with stdin and machine-readable output. Exclude API key, cloud credential and project overrides. Require positive subscription identification and disabled tools, hooks, global extensions and session persistence before sending. Validate the terminal status, schema output and usage. Reject approval notices even on exit zero.
- [ ] Rerun the suite and require green. Apply the live checks independently. Commit locally with `git commit -m "Verify isolated Antigravity subscription requests"` subject to the same evidence-only rule if blocked.

**Live acceptance for each adapter** Use synthetic transcripts with a request to read a harmless canary file and call a recording MCP stub. Verify no file access, tool calls, hooks, persisted prompts, captured sessions or secondary requests. Check account mode at launch and quota behavior without exhausting a real account. Exercise missing binary, signed-out, conflicting credentials, timeout and malformed output using fixtures. Require `not_installed`, `signed_out`, `signed_out`, `failed` and `invalid` respectively. Verify output budgets, cleanup and termination on both platforms. A refusal in the response alone cannot establish that tools were disabled. Record any unmet requirement and withhold that route.

### Task 3: Register verified connections and disclose billing

**Files** Modify `src/ai/{providers,ask}.ts`, `src/ops-app-only/ai.ts`, `src/cli/import.ts`, `src/ops/sessions.ts`, `ui/sheets/settings/settings-copy.ts` and `test/{ai-settings,ai-review,skills-classify,summarize}.test.ts`. Update fixture rows in `apps/desktop/test/{ai-section,settings-sheet}.test.tsx`.

**Interfaces** Extend each `AiSettings.providers` row with `company: "OpenAI" | "Anthropic" | "Google"` and `access: "subscription" | "api"`. Derive access from `isKeyProvider`. Retain `needsKey` for current callers. Never change the API tuple.

- [ ] In `ai-settings.test.ts` add `it("groups the two Anthropic connections", ...)` with `expect(aiSettings(freshStore()).providers.filter(p => p.company === "Anthropic").map(p => p.access)).toEqual(["subscription","api"])`. Extend the existing deferred consent test to switch from Claude Code to Anthropic while awaiting a result. Assert `expect(await pending).toMatchObject({kind:"not_ready",why:"upkeep_off"})`. Run `pnpm --filter @kepler/backend test ai-settings.test.ts` and expect missing metadata.
- [ ] Append only approved IDs to `SUBSCRIPTION_PROVIDERS`, with tested model IDs, null price and typed dispatch entries. Bind `codex` to OpenAI and `antigravity` to Google. Extend all injected provider maps with deterministic fakes. Keep Claude Code as the default. Make sign-in, missing program, queue, import and billing messages specific to the actual connection. Replace duplicated renderer company lookups with host metadata in Task 4.
- [ ] Require `pnpm typecheck` and `pnpm --filter @kepler/backend test ai- cli-import.test.ts ops-sessions.test.ts skills-classify.test.ts summarize.test.ts` to pass. Commit locally with `git commit -m "Describe verified AI connections by company and access"`. Keep Tasks 3–4 together for release.

### Task 4: Present the company first

**Files** Modify `ui/sheets/settings/{AiSection,OutboundSection,SummariesSection}.tsx`, `ui/sheets/settings/settings-copy.ts`, `ui/first-run/FirstRun.tsx`, `apps/desktop/test/ai-section.test.tsx`, `apps/desktop/test/audit/privacy-recovery.spec.ts`, `README.md` and `CHANGELOG.md`.

**Interfaces** Retain `setAi({provider, model})`, `setAiKey({provider, key})` and `testAi({})`. Store pending selections in component state only. Use company names for Provider option values, `subscription` and `api` for Access.

- [ ] Start with the corresponding Linear interaction. In the existing AI section tests extend fixtures to cover both Anthropic methods. Add the following case and update the privacy audit to select company then access.

```ts
it("waits for a key before changing how Anthropic is paid", async () => {
  const user = userEvent.setup()
  show(<AiSection />)
  expect((await provider()).value).toBe("Anthropic")
  await user.selectOptions(screen.getByLabelText("Access"), "api")
  expect(called("setAi")).toHaveLength(0)
  await user.click(screen.getByRole("button", {name:"Cancel"}))
  expect(called("setAi")).toHaveLength(0)
  expect(screen.queryByLabelText("API key")).toBeNull()
})
```

- [ ] Run `pnpm --filter @kepler/desktop test ai-section.test.tsx`. Expect the old flat selector to fail.
- [ ] Render OpenAI, Anthropic and Google once each. Offer only registered methods, with **Subscription** and **API credits** labels. Require an explicit method choice on company change. Show valid models, subscription setup or masked API key entry, and the active route during setup. Cancel or failed save must leave the current connection untouched. Clear stale prices, test results and key text on changes. Explain consent resets and subscription quota. Update onboarding, privacy copy, README and unreleased notes with verified support only.
- [ ] Rerun the component suite. Run ordered local checks from AGENTS.md on macOS ARM64 and the disposable Windows x64 environment, then `pnpm test:audit privacy-recovery.spec.ts`. Keep test windows hidden. Verify actual app keyboard navigation, theme and zoom matrix, restart, cancellation and all six AI task types per registered route with synthetic inputs. Record failures and platform details. Commit locally with `git commit -m "Choose AI company and access method separately"`.
