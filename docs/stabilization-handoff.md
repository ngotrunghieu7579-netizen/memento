# Memento stabilization handoff

## Stable release plan

Follow the [stable release checklist](release-readiness.md#before-approving-a-release) after PR #101 merges. Start with Nightly on `main`. The [higher-version rehearsal](release-readiness.md#update-to-a-higher-version) used a temporary build from `a5377ec`. Repeat it on the versioned candidate.

## Local checks complete on 28 December 2026

**Both platforms have passed the local checks for the 28 December snapshot.** The disposable Windows guest was shut down at 15:46 CET and UTM confirmed it stopped. It was still running about two minutes after `utmctl stop --request`, so `shutdown /s /t 0` was run inside the guest. Nothing was committed, pushed or published. The remaining work is in [Before approving a release](release-readiness.md#before-approving-a-release).

- The Windows run passed the ordered gate, essential, stress, both 45-case audits, package contents, six recovery cases, four crash repeats, the 2,000-query search and the post-build desktop coverage repeat. The packaged Codex, Claude Code and Gemini probes also passed. All 98 desktop outputs and 58 backend files matched the build.
- The evidence is in `candidate/stabilization-20261226/reports/windows/final/` (`summary.json`, `implementation.json`, `latest/`) and `windows/soak-gc.json`. The transferred archive's SHA-256 is `783b29aff5e74060a08e47a17b277d71aa3097eb580cc6f1c7e9262b85e5db75`. `verify-local.mjs` exits 0 for both platforms.
- An earlier attempt that day failed on one desktop test, `installer-mcp.test.ts`, which exceeded its 20-second limit while Windows Update was installing KB5127690. The record is in `windows/interim-20261228/attempt1`. No test or product code was changed. In a new guest, wait for Windows servicing to settle before testing.
- To repeat the run, use the scripts in `windows/interim-20261228/guest-scripts/`. `utmctl start --hide` can fail while exiting 0. Hide UTM separately and check that no window is visible.

The sections below record the earlier state and the procedures.

## Earlier checkpoint on 27 December 2026

**The final Mac packaged run passed.** The new parent process cleaned up after four consecutive renderer crash tests and the full 45-case audit. The original signature and content checks passed. None of the 339 frames from that audit were blank. A previous 09:10 UTC interruption remains recorded separately.

**Paused at the user's request on 27 December, shortly after 23:02 UTC.** UTM confirmed Windows stopped. No test commands remain active. The disposable guest stopped before its latest reports could be exported. The observations below come from live output. Keep the older saved Windows results separate.

In the fresh guest all 1,031 archived files matched. Lint, type checking, 7 workflow tests and the build passed. Backend passed 2,030 with 4 skips. Desktop passed 1,331 with 15 skips, including one check requiring build output. Development E2E passed 25 and the essential subset passed 11, each with 5 Mac-only skips. Codex found one skill and 62 tools and saved and read a synthetic record. Claude Code reconnected. Stress passed 83 with 2 skips. All 2,500 writes, 312 restored file hashes and 10,055 indexing jobs were accounted for. The last observed development audit result was case 20 of 45 passing. Treat the suite as interrupted.

### Windows rerun steps, completed on 28 December

1. Preserve all local edits. Mac verification is complete for this source. Check UTM status first and follow [AGENTS.md](../AGENTS.md#local-cross-platform-checks). Start a new hidden disposable boot only from stopped. The previous guest directory cannot be assumed to exist.
2. Follow the clean Windows rerun instructions in `candidate/stabilization-20261226/reports/replay/README.md`. Compare the saved `windows/pending-source` archive against the checkout first. Use the same isolated profiles, pinned tools and model. Repeat the ordered gates, essential tests and stress to regenerate the missing reports. Export interim results to the Mac at milestones.
3. Restart the entire 45-case development audit. Check package contents and compare the 98 desktop outputs and 58 backend JavaScript files. Run six packaged recovery and privacy cases, four crash repeats and the full 45-case packaged audit. Verify normal exit, no temporary copies and unchanged package hashes. Compare the development and packaged screenshots.
4. Finish the 2,000-query Windows diagnostic with the packaged override cleared. Repeat desktop unit tests with coverage after building to exercise the deferred check. Collect and hash-check the reports before shutting down the guest. Compare implementation manifests, run the private verifier and refresh the [release report](release-readiness.md) and [evaluation](evaluation/stabilization.md). Keep beta status and experimental defaults unchanged.

The first Windows four-repeat packaged test stalled after two workers passed their assertions and began deleting temporary application copies. Separate processes removed the files in under half a second once the workers exited. The Playwright parent now prepares and removes one quiet copy per suite. The four changes since that comparison are in `apps/desktop/playwright.audit.config.ts`, `apps/desktop/test/quiet-package.ts`, `apps/desktop/test/quiet-package.test.ts` and `apps/desktop/test/audit/harness.ts`. Production code is unchanged by that fix.

The Markdown handoff is the current record. The earlier Codex approval policy blocked the in-app calls. The matching General handoff became readable again, but still belonged to the previous session. Update that existing item when the owning session is available. Keep private claim keys out of notes and respect the active claim.

The working branch is `stabilization/desktop-readiness` based on `06efe6f0ce851e15f1e4a24ddcff7d5c0cc9c128`. Local changes include new files. Do not reset, clean or switch away from them. The candidate uses the same version and filenames as the published Beta 4.1. **Do not publish it.**

## What matters first

1. Read [AGENTS.md](../AGENTS.md), check `git status --short --branch`, `git diff --stat`, `git ls-files -o --exclude-standard` and the current GitHub PR head if one now exists. Preserve all unrelated local work. No open PR existed at the last review.
2. Keep the work local. The user prefers the Mac and local UTM to public CI. No public push, PR, tag, version change, publication or repository settings change was made. A matching pushed version tag publishes automatically. Leave the version choice to the maintainer. Keep the Kepler directory, Electron profile, app ID, MCP name, command and environment variables.
3. Use the [quiet packaged launcher](development.md#check-the-packaged-desktop-without-showing-windows) for packaged UI checks. Packaged Electron ignores the development preload. The earlier bare launch briefly showed a window and was stopped. An invisible test copy preserves the normal Windows interface and native Mac materials in the original app.
4. Work with isolated data, redirected client homes, no credentials and no paid AI. Leave `SHOW_TEST_WINDOWS` unset. Do not touch the user's live Memento, installed clients or an already-running Windows session. Never print raw client settings, secrets, claim tokens or diagnostic dumps.

## Local evidence

Read the [release report](release-readiness.md), [performance and evaluation tables](evaluation/stabilization.md), [recovery contract](backup-recovery.md), [troubleshooting](troubleshooting.md), [MCP reference](mcp.md), [security policy](../SECURITY.md), [development guide](development.md) and [unreleased notes](../CHANGELOG.md). The tables distinguish local simulation from actual clients.

The ignored local directory `candidate/stabilization-20261226/` contains the following evidence. It does not travel with a Git commit.

- `packages/` contains 11 files including the Mac ZIP and DMG, Windows installer, SHA-256 sidecars, block maps and two update manifests. The Windows build is unsigned. The Mac build has an ad hoc signature. Preserve existing `apps/desktop/release` and `stage` before rebuilding. To recover the unpacked Mac app, check the ZIP sidecar first, unpack into a fresh private directory with `ditto -x -k` and check its signature.
- `reports/{mac,windows}/` holds the earlier performance, recovery, live-load, historical upgrade and 500-search results. The `final/` subfolders hold the repeat measurements. Keep development and instrumented package timings separate. The completed longer Mac cache trial is in `mac/soak-gc.json`. The Windows repeat was interrupted.
- `reports/implementation.json` describes the earlier state. `reports/verified-implementation.json` covers the tested source files, scripts, workflows and tests. The recorded differences since the package comparison are confined to tests and test helpers. The implementation manifests exclude docs and root Markdown. The original shutdown guide is preserved privately in `reports/handoff-20261226.md`.
- `reports/replay/README.md` covers the historical builds, crash and cross-platform recovery, real clients, live desktop load, cache eviction and captured release feed. Running `node candidate/stabilization-20261226/reports/replay/verify-local.mjs` from the repository root checks the recorded results and compares file hashes. A mismatch after further development means the evidence needs review. Keep the originals and rerun affected checks.

## Repeating the checks

Use Node 24 and pnpm 12.25.1 from the root package. The previous host default pnpm was older. Verify versions explicitly. Run these steps sequentially on each machine in the existing checkout or its disposable guest copy.

```sh
unset SHOW_TEST_WINDOWS
export KEPLER_NO_KEYRING=1
export KEPLER_PASSAGE_TEST_MODELS="$(mktemp -d)"
pnpm install --frozen-lockfile
node scripts/ci/retrieval-model.mjs "$KEPLER_PASSAGE_TEST_MODELS"
pnpm lint
pnpm typecheck
COVERAGE=true pnpm test
node scripts/ci/coverage.mjs
pnpm build
pnpm --filter @kepler/desktop test:e2e
pnpm test:essential
MEMENTO_BENCHMARK_NOTES=5000 pnpm test:stress
pnpm test:audit
```

Follow the [development guide](development.md) for all profile redirects and PowerShell equivalents. Set `KEPLER_TEST_CODEX_BIN` and `KEPLER_TEST_CLAUDE_BIN` to the actual CLI binaries on each system to include real discovery checks. Include Git Bash in PATH on Windows. **Never overlap a backend Vitest run with Electron, a package build or a CLI using the same dist folder.** The backend global setup rebuilds and replaces chunks.

### Quiet packaged tests

Set `KEPLER_AUDIT_EXE` to the absolute unpacked Memento executable, `KEPLER_UPDATES=off` and `KEPLER_AUDIT_SHOTS` to a new temporary directory. Follow the [packaged check instructions](development.md#check-the-packaged-desktop-without-showing-windows). Run the six recovery and privacy cases with `pnpm test:audit recovery.spec.ts`. Repeat the renderer failure with `pnpm test:audit recovery.spec.ts --grep "shows the crash screen" --repeat-each=4`. Check normal exit and removal of the temporary application after each command, then run the full audit. Save the development measurement before starting a packaged run because both use the same report path. Inspect test output and screenshots. Clear the override afterwards.

The launcher verifies the package identity and copies the original archive into a temporary bootstrap. On Mac only that copy is signed again. Check opacity and focus in the running test, wait for the test process to exit before discarding profiles and compare the original hashes again. Do not use a visible fallback. Original ZIP, disk image, installer and server verification remain separate.

The extended search diagnostic takes 2,000 distinct queries. Follow the private replay instructions to copy the helper under the desktop benchmark directory. With the package override removed, set `MEMENTO_LOCAL_SOAK=2000`. Under Windows emulation use `pnpm.cmd --filter @kepler/desktop exec playwright test -c benchmark-results/stabilization-soak/playwright.gc.config.ts --timeout=1800000`. This allows 30 minutes for the entire diagnostic. All individual checks and repository timeouts stay in place. Use only a synthetic library. Check that the first key disappears beyond the cache lifetime, the main element counts stay bounded and the windows stay hidden. Report the working set separately from the heap after forced garbage collection. Never take a heap snapshot of a personal workspace.

### Windows and package checks

Follow the local UTM section of AGENTS.md. Start a **fresh hidden disposable** boot only from stopped. The Windows 11 build 26100 guest used six virtual CPUs, 8 GiB and x64 Node 24.24.0 on Arm. Recreate the isolated `C:\MementoVerify` tree, redirected homes, x64 Node, Git Bash, pnpm and frozen install. Copy the working sources including new files, without .git, credentials, profiles, dependencies or build outputs. Compare SHA-256. Keep a process-scoped awake request while tests run. Do not change the user's sleep settings.

For packaged trials, verify the external disposable marker and guest manufacturer as described in the development guide. Download the two official Windows installer assets from the Beta 4 and 4.1 releases into the guest's `previous` folder. Check both pinned SHA-256 values in `apps/desktop/scripts/smoke-upgrade.mjs`. Start from a clean installation state. Never run these installer commands on a normal PC.

```powershell
pnpm.cmd dist
node.exe scripts/ci/release.mjs windows apps/desktop/release ..\candidate-check
node.exe apps/desktop/scripts/smoke-upgrade.mjs ..\previous ..\candidate-check --disposable-utm --beta-4
node.exe apps/desktop/scripts/smoke-upgrade.mjs ..\previous ..\candidate-check --disposable-utm
```

Ensure the output directory does not already exist. Preserve every result. Run Windows packaged UI and Gemini checks, transfer the four Windows assets and reports back to the Mac and verify the transfer hash. Combine only the matching Mac and Windows files. Run `node scripts/ci/release.mjs combined candidate/stabilization-20261226/packages` and `shasum -a 256 -c *.sha256` inside the packages directory for the second command. Expect 11 files including manifests and block maps. If product code changes, rebuild both packages. Request shutdown of the disposable guest and verify it stopped.

Mac Beta 4 to local Beta 4.1 and Beta 4.1 to same-version tests passed using real published ZIPs and the new local ZIP and mounted read-only DMG. Signatures, checksums and retained content were verified. A same-version reinstall does not test discovery of a future version. The current version must not be published again.

## Findings to preserve

- Backups now verify a complete managed file inventory before pruning. Keep the database and matching `.db.assets` together. Restore refuses an active backup journal, checks for intervening writes and stages a migration. Do not assume credentials, external working trees or untracked files are backed up. Both machines passed 14 historical server replays, real interruption during backup and restore, and a Mac to Windows to Mac transfer. The historical harness uses original source with current dependencies. All 32 migration prefixes were exercised. Mac also used a real full disk image.
- A 119 MB backup workload reduced the worst observed host pause from 1,619 to 127 ms on Mac and 3,383 to 267 ms in UTM. Three synthetic clients plus a real desktop backup and worker produced 330 of 330 memories and vectors on each system. Each stress run also retained 2,500 writes. See the evaluation tables for tail latency, memory, CPU and retrieval limitations.
- The 62-tool contract, handshake validation, stored-text distrust, sensitive log handling, file boundaries, provider consent, Windows installer scoping, session refresh, Skill Sync, native Mac search and Settings focus have regression coverage. Keep the retrieval experiments off. Whole-note search found 18 of 24 target records within five and passage search found 20. Passages missed six of twelve conflict candidates and increased compatible candidates. A provider and human review evaluation remains separate.
- Both local systems exercised the actual Codex, Claude Code and Gemini CLIs. Run the packaged CLI connection check from an identical copy outside the checkout. The development checkout path triggers a frozen deployment. A standalone protocol or configuration check does not establish a signed-in client's discovery. See [client-specific results](release-readiness.md#clients-and-stored-knowledge).
- The Windows Gemini replay helper is `reports/replay/windows-gemini.mjs`. It expects the verified official Gemini CLI 0.74.1 npm tarball unpacked to `C:\MementoVerify\gemini-cli\package`, the packaged app in the normal Windows release location and x64 Node. Tarball SHA-256 is `12d15ca4ec5e94022ef7a82ea18328beb3c785d3cdb5fc1c42504f84bf2ae412`. Review the script, copy it to the guest root and run from `src`. Use only the temporary empty trusted project. Never disable client security controls or use a personal login.

## Next release decision

Follow the [remaining release checklist](release-readiness.md#before-approving-a-release). After a version is chosen, compare against **every** published tag. The original hyphenated beta sorts above the dotted beta at the same base. Retain the dotted compatibility tag. Run the non-publishing release verification on the exact candidate before considering publication.

Review the [open issues](release-readiness.md#github-review) again when work resumes. Keep experimental retrieval and maintenance options off. Confirm installation with a real signed-in client and native Windows x64, manual prompts, high DPI and physical accessibility. Confirm GitHub protections separately. Choosing a version, obtaining credentials, publishing or changing repository settings remains outside this local pass.
