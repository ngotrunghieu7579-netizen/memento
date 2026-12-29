# Memento desktop

The product is Memento. Keep the existing Kepler data folder, Electron profile, app ID, kepler command and KEPLER_* variables for compatibility.

Use the existing checkout for development, builds, tests and previews. Preserve unrelated edits before switching branches. Keep development data and agent profiles isolated from the installed app. Check the actual pull request head before building.

Keep Electron test windows hidden and unfocused. Use the existing quiet-window Playwright setup with `SHOW_TEST_WINDOWS` unset. Do not show test windows unless the user explicitly asks to watch a run.

## Local cross-platform checks

Test both platforms locally on this Mac before relying on hosted CI. Run the macOS ARM64 checks in the existing checkout. Use the local UTM Windows VM for the Windows x64 checks. Keep the branch local unless the user asks to share it.

- Use `/Applications/UTM.app/Contents/MacOS/utmctl list` to check the VM first. Leave any running or suspended user session alone. From a stopped VM, start a hidden, disposable session with `utmctl start --hide --disposable Windows`. Run guest commands through the UTM guest agent.
- Copy only the project source and intended changes from this checkout into a fresh guest directory. Exclude Git history, credentials, local profiles, installed dependencies and build output. Verify the transferred archive, install the locked dependencies in the guest and use x64 Node 24 and pnpm 12.
- Run the ordered checks below on both platforms. Finish backend tests before starting desktop E2E because test setup rebuilds the CLI. Keep `SHOW_TEST_WINDOWS` unset on both systems. The test harness keeps windows transparent, click-through and unfocused. Preserve the normal Windows interface and macOS materials.
- Use synthetic workspaces and redirected agent profiles. Test Windows installers and upgrades only in a clean disposable session. Collect results before requesting shutdown with `utmctl stop Windows --request`. Verify that the session you started stopped.
- Report the guest OS and process architectures. Windows ARM64 running x64 binaries under emulation still needs separate native Windows x64 CI coverage. Record any checks that could not run.

For caller and impact questions you may use [Graphify](https://github.com/Graphify-Labs/graphify) if the `graphify` command is installed (`graphify callers NAME`, `graphify tests NAME`). Build its local graph with `graphify extract . --code-only`. Searching and reading files directly is just as good.

## Desktop interface

Follow this checklist for every desktop UI change. Aim for **99% visual similarity to Linear’s desktop UI** across Memento. Treat this as a design target. Verify each change in the actual app before claiming parity.

- Start with the corresponding Linear screen or interaction. Match hierarchy, density, type, spacing, contrast, icon scale, selection, and motion. Preserve Memento’s identity, terminology and workflows.
- Use compact, left-aligned lists. Keep the title readable and secondary details quiet. Align disclosure arrows in a leading gutter. Use indentation for nested sessions, with each child arrow under its parent’s icon and full-width selection backgrounds.
- Use the shared theme tokens, restrained surface changes, thin dividers, small corner radii and compact controls. Avoid decorative cards, heavy shadows and rows of pill buttons.
- Keep hover, active, selected and keyboard focus states distinct. Respect reduced motion and high contrast. Preserve keyboard navigation and accessible names.
- Check narrow and wide layouts with long titles, nested items, empty states and real interactions. Keep shared components consistent across views.

## Workspace and appearance

See [Appearance](docs/specs/2026-12-20-appearance-design.md) for theme and zoom behaviour.

- Start at All projects. Keep Favorites and project sections accessible from the sidebar. Project icons and colours follow the saved project across the table, sidebar and menus.
- Use the [desktop design system](apps/desktop/DESIGN.md) and shared renderer tokens. Check Dark, Light and System, including changes to the system preference while the window is open.
- Verify 80%, 100% and 150% interface size. At 820 × 560, confirm the active Settings tab stays visible. Check Ctrl + wheel, Ctrl+0, ordinary scrolling and persistence across a restart.
- Keep the Memento name in user-facing copy. Preserve the existing data folder, Electron identity, MCP server name, CLI and environment variables unless a migration is explicitly approved.

## macOS

Follow "On a Mac" in the [desktop design system](apps/desktop/DESIGN.md). Menus and alerts are the system's, and materials, Liquid Glass included, come from the Swift module in `apps/desktop/native/mac`, never from CSS. Gate renderer changes behind `currentPlatform() === "darwin"` and preserve Windows appearance, behaviour and defaults exactly.

## Branch cleanup

Finish every merged pull request by cleaning up its source branch locally and on GitHub without waiting for a separate request.

1. Confirm GitHub reports the PR as merged. Fetch the target branch, preserve local edits and fast-forward the local target branch when safe.
2. Check both source branch tips against the PR's final head. Delete matching copies, protecting the remote deletion with a lease on that exact commit. Skip copies already deleted. Never delete the default branch, a protected branch or a branch still in use by another PR or worktree.
3. Prune stale remote-tracking refs. Verify the branch is gone locally and on GitHub, then report any remaining work or skipped cleanup.

If a branch has extra commits, preserve it and flag the difference. Closing a PR alone does not authorize discarding unmerged work. When explicitly retiring an abandoned branch, back up unpublished commits in a verified Git bundle outside the checkout before deletion.

## Checks and release notes

Use Node 24 and pnpm 12. Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, then `pnpm build` before desktop end-to-end tests. Use isolated data and redirect agent profiles. See [development](docs/development.md) for package checks and GitHub publishing.

Update the changelog for user-visible changes. Keep previous release notes historical. Compare against the last shipped tag, including side-branch fixes. The maintainer chooses the version. A matching version tag publishes automatically, so wait for explicit release approval.
