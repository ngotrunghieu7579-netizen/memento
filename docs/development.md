# Developing Memento

Build in the checkout for the intended revision. For PR work, check the actual head SHA first and preserve unrelated edits. Use Windows 11 x64 or an Apple silicon Mac, Node 24 and the exact pnpm 12 version in [package.json](../package.json). On Mac, install Apple's command line tools with the macOS 26 SDK or later for the native Swift materials. The deployment target remains macOS 13.

## Local verification

Run the following from the repository root in order. Leave `SHOW_TEST_WINDOWS` unset. The test harness uses temporary data and client profiles, disables real credential storage and keeps Electron windows transparent, click-through and unfocused. On Mac the native menu and alert helpers answer interactions in the test. The tests exercise many actual Electron flows, but this cannot prove how a system alert or screen reader sounds or looks to a person.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:essential
```

- `pnpm test` runs the workflow and package verifier tests and both packages' unit and integration suites. Set `COVERAGE=true` to collect V8 summaries and LCOV in each package's `coverage` directory. Scope it to the test process.
- `pnpm --filter @kepler/desktop test:e2e` runs all desktop scenarios. The essential subset is for short verification. Use `pnpm test:audit` for additional layout, keyboard, first-run, recovery and large-library tests.
- `pnpm test:stress` runs the extended concurrency, migration, backup, sweep and retrieval checks. Allow at least 1 GiB of temporary space for the 5,000-memory backup and restore benchmark. On macOS it also mounts a temporary 40 MiB HFS+ image without opening Finder and tests backup and restore with insufficient free space on that image. Finish backend tests before starting Electron or packaging. The test setup replaces the bundled CLI and its chunks. Do not run these commands against a live development process.
- To include real local embeddings, run `node scripts/ci/retrieval-model.mjs <absolute-cache-directory>` with a dedicated cache and set `KEPLER_PASSAGE_TEST_MODELS` to that absolute path. The script downloads the pinned public model, checks file sizes and digests, and reuses a complete cache. With the variable unset, the benchmark can report only the keyword baseline. Use `MEMENTO_BENCHMARK_NOTES=5000` for a larger library. Reports go to each package's `benchmark-results` directory.
- To add real client checks to `skill-discovery.spec.ts`, pass absolute executable paths in `KEPLER_TEST_CODEX_BIN` and/or `KEPLER_TEST_CLAUDE_BIN`. On macOS, use `command -v codex` and `command -v claude` to locate them. Only use trusted binaries. The harness provisions temporary homes and an empty project. It uses Codex's app server and Claude Code's MCP commands without starting a model conversation. Ordinary CI exercises the isolated app and protocol fixtures without requiring a subscription.
- Use `pnpm dev` for interactive development. The default library in a checkout is `.dev-data`. Clear any inherited production `KEPLER_DATA_DIR` before starting. Redirect client profiles before changing agent connections. A checkout can install a local development model via `node packages/backend/dist/kepler.js model install` after building.

### Testing both platforms locally

Follow [AGENTS.md](../AGENTS.md#local-cross-platform-checks). Run the Mac checks in the existing checkout. Use a hidden disposable UTM boot for Windows. Do not interrupt a running or suspended VM. Verify the archive of intended project sources before extraction. Include new test files and lockfiles. Exclude credentials, Git history, local settings, profiles, installed dependencies and build output. Install and build inside Windows with x64 Node and confirm `node -p process.arch` reports `x64`. Keep temporary files, app data and client homes inside the guest. Record OS and process architecture separately. Windows on Arm running x64 binaries under emulation supplements the hosted Windows x64 check.

For an installer rehearsal on this setup use an otherwise clean disposable QEMU guest with `C:\MementoVerify\src` as the working directory and `C:\MementoVerify\tmp` as `TEMP` and `TMP`. The external marker `C:\MementoVerify\.disposable` identifies this boot with the text `Memento temporary UTM test session`. Create it only in a freshly started disposable session. Run the package smoke script there with `--disposable-utm`. It can install, replace and silently uninstall Memento. Collect results before shutting down the session. The manufacturer check and marker only detect some mistakes. Starting UTM with `--disposable` is what protects the saved VM.

### Isolate manual checks

The [desktop harness](../apps/desktop/test/e2e/seed.ts) creates a fresh profile for each run. For additional CLI checks use a separate shell with no provider credentials and create an empty temporary directory outside the checkout. Point Memento at that directory as follows. Keep the redirects in effect for the entire check, including the worker, any reconnect and cleanup.

| Environment variable | Value for a temporary directory called `root` |
| --- | --- |
| `KEPLER_DATA_DIR` | `root/data` |
| `KEPLER_AGENTS_HOME` | `root/home` |
| `KEPLER_CODEX_HOME` | `root/home/.codex` |
| `KEPLER_CLAUDE_HOME` | `root/home/.claude` |
| `KEPLER_DESKTOP_CONFIG` | `root/desktop/claude_desktop_config.json` |
| `KEPLER_CLAUDE_BIN` | A nonexistent absolute file under `root` to prevent automatic CLI discovery |
| `KEPLER_NO_KEYRING` | `1` |
| `KEPLER_UPDATES` | `off` |
| `KEPLER_AUTO_MODELS` | `0` |

Replace `root` with the absolute path. Memento's overrides do not redirect independent programs. For real client checks use the [client fixture](../apps/desktop/test/e2e/skill-discovery.spec.ts), which starts the programs with their own temporary homes. Keep hooks, logs and transcripts synthetic. Close the processes before discarding the profiles. Keep `KEPLER_AUDIT_EXE` and `KEPLER_AUDIT_SHOTS` unset for ordinary development tests.

In PowerShell use `pnpm.cmd` for the same commands above. Run one step at a time and stop on a nonzero exit code. This example shows how to scope coverage to the unit and integration test step after lint and typecheck. Use a fresh shell in the disposable Windows guest.

```powershell
$env:SHOW_TEST_WINDOWS = $null
$env:COVERAGE = 'true'
try {
  pnpm.cmd test
  if ($LASTEXITCODE -ne 0) { throw 'Tests failed' }
} finally {
  $env:COVERAGE = $null
}
node.exe scripts/ci/coverage.mjs
if ($LASTEXITCODE -ne 0) { throw 'Coverage report failed' }
```

For the full local run set `$env:KEPLER_PASSAGE_TEST_MODELS` to the prepared cache before testing. Set `$env:MEMENTO_BENCHMARK_NOTES = '5000'` before the stress step. Use `$env:NAME = $null` to clear each override when finished. Save `apps/desktop/benchmark-results/desktop.json` after each audit. Development and packaged measurements share this filename.

### Check the packaged desktop without showing windows

Use the unpacked test build from the [package checks](#packaging-and-updates) and leave `SHOW_TEST_WINDOWS` unset. Set `KEPLER_AUDIT_EXE` to the absolute path of `release/win-unpacked/Memento.exe` or `release/mac-arm64/Memento.app/Contents/MacOS/Memento` under `apps/desktop`. Set `KEPLER_UPDATES=off` for this process. Keep the profile redirects in place.

```sh
pnpm test:audit privacy-recovery.spec.ts a11y-shots.spec.ts
```

The four cases cover keyboard navigation in normal and forced colours, provider cancellation, restart and backup recovery. The [launcher](../apps/desktop/test/quiet-package.ts) checks the package identity and prepares one private temporary copy in Playwright’s global setup. The runner owns it until the test workers exit. Deleting the copied executable inside a worker's exit handler could hang Windows after an intentional renderer crash. The harness verifies the bootstrap and preload, then requires an invisible, unfocused packaged window. Only the test copy is signed again on Mac. If setup fails, inspect the package layout and signature before retrying. Launching the packaged executable directly with the development preload can show a window.

To exercise a worker restart after each intentional crash, run `pnpm test:audit recovery.spec.ts --grep "shows the crash screen" --repeat-each=4`. Check the process exit code and confirm the runner removed its temporary copy. A passing test line alone does not establish that the worker exited.

Clear `KEPLER_AUDIT_EXE` before the development suites. Verify the original package hashes again. The packaged UI checks supplement the separate installation and upgrade tests on unmodified files.

When testing the packaged CLI's `connect` command, copy the complete unpacked app to an isolated directory **outside** the checkout first. Verify the copy against the original. The CLI looks for `pnpm-workspace.yaml` and `packages/backend` above its own script. Running from the build directory selects the development deployment path even when the working directory is elsewhere. Keep the agent home, user profile and data folder redirected throughout the check.

## Verification on GitHub

| Workflow | Scope |
| --- | --- |
| [CI](../.github/workflows/ci.yml) | Pushes to main, PRs, merge groups and manual runs. Lint, typecheck, unit and integration tests, builds and essential Playwright scenarios on both architectures. Windows collects coverage. An Ubuntu job audits the whole lockfile at high severity and reviews dependency changes on PRs. |
| [Nightly](../.github/workflows/nightly.yml) | Scheduled or manual. Both platforms run full desktop tests, coverage, pinned-model stress and retrieval checks, recovery and UI audits. Additional jobs run CodeQL and an audit at moderate severity. |
| [Release](../.github/workflows/release.yml) | Release branches, manual builds and pushed version tags. Verifies both installers, upgrade behavior, update manifests, block maps and the combined artifact set. Only an approved tag push should reach publication. |

Workflow jobs pin external actions to commits, use read-only checkout credentials and cache the locked pnpm store. Failed desktop checks retain isolated screenshots and error contexts for five days. Coverage and nightly results are retained for seven days, packages for fourteen. Inspect the failed step and compare against a clean run of the same revision. Keep production workspaces, credentials and client logs out of uploaded artifacts.

**Merge protection.** After the CI workflow is on GitHub and `Merge gate` has reported on a current revision, an administrator can import [the branch ruleset](../.github/rulesets/merge-gate.json). Review existing protection first. Confirm the required GitHub Actions check on the default branch and on a test PR. It requires both platform jobs and the dependency checks. Activating it before that check exists can block merges. Follow the [security policy](../SECURITY.md) for private reporting, dependency graph and Dependabot settings.

## Packaging and updates

1. Preserve existing local packages. `pnpm dist` on Windows and `pnpm dist:mac` on Mac write to `apps/desktop/release` and stage the backend. Both include package checks. The Windows build is unsigned. The Mac app is signed ad hoc and lacks notarization.
2. Run `node scripts/ci/release.mjs windows apps/desktop/release candidate` or replace `windows` with `mac`. Start with a fresh output directory. The verifier checks the expected version, filenames, sizes, SHA-512 update hashes and individual block checksums and generates SHA-256 sidecars. Keep the candidate files together. Copy both sets to an empty folder and run `node scripts/ci/release.mjs combined <folder>` there from the repo root, passing the folder as an argument.
3. Put the official Beta 4.1 ZIP or installer for that platform in a separate `previous` folder. Run `node apps/desktop/scripts/smoke-upgrade.mjs previous candidate` on a Mac or disposable hosted Windows runner. The local disposable Windows guest requires the additional flag above. Use `--beta-4` with the older published Beta 4 asset for a second baseline. The script checks the previous package against its pinned hash, writes through its packaged MCP server, then reads and writes using the candidate. A Mac rehearsal extracts the ZIP and mounts the DMG read-only. Windows checks a live MCP lock, executable aliases and data retention on uninstall.
4. Check GitHub Releases, tags and the changes since the last shipped build, including side-branch fixes. Keep historical [changelog](../CHANGELOG.md) entries intact. The maintainer chooses the next version. Use a stable version or a dotted beta suffix (`-beta.N`). A beta after `0.1.0-beta-4.1` needs a higher base version. For example, `0.1.1-beta.1` sorts higher while `0.1.0-beta.5` sorts lower. Keep the original Beta 4.1 release and its `0.1.0-beta.4.1` compatibility entry so Beta 4 users can find the files.
5. The desktop version, dated release notes and tag must agree. Check discovery in `apps/desktop/test/release-feed.test.ts` for both platforms. A manual Release run on a branch produces artifacts without publishing. Test the final versioned candidate again before approval. **Pushing a matching version tag triggers publication automatically after verification.** Wait for explicit release approval. A same-version rehearsal cannot prove update discovery for a future version.

## Compatibility and source layout

Keep the existing `Kepler` data folder, `kepler.db`, Electron profile, `app.kepler.desktop` ID, MCP name and `kepler` CLI, `@kepler/*` packages and `KEPLER_*` environment names. A newer database opens read-only. Never lower the schema version. See [recovery](backup-recovery.md) before downgrading or restoring.

- [Backend](../packages/backend) contains SQLite, search, capture, jobs, MCP and the CLI.
- [Desktop](../apps/desktop) contains Electron main and preload, React and the native Mac module.
- [Architecture](architecture/README.md), [MCP reference](mcp.md) and [troubleshooting](troubleshooting.md) describe the runtime boundaries.
- [Release readiness](release-readiness.md) records the local checks, open issues and remaining release decisions. See [evaluation results](evaluation/stabilization.md) for retrieval, maintenance and responsiveness.
