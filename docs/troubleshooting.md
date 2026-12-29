# Troubleshooting Memento

Start with the app version, operating system, CPU architecture and affected agent. Reproduce with a test project if possible. Before changing a library, read [Backups and recovery](backup-recovery.md). Keep the original data directory and any matching backup files together.

## The library is missing, locked or read-only

1. Confirm which folder the app and clients use. The defaults are `~/Kepler` on macOS and `%USERPROFILE%\Kepler` on Windows. The desktop profile, `kepler` command, MCP server name and `KEPLER_*` environment names are intentional. A development checkout normally uses `.dev-data`. An explicit `KEPLER_DATA_DIR` must be absolute.
2. Quit Memento and stop client sessions connected to its MCP server. Allow pending writes to finish. Check free space and permission to create ordinary local files in the data directory. A database or journal that is a link needs investigation. Do not remove a journal, edit a schema version or copy one database over another.
3. Reopen with the latest compatible version. A read-only message after an upgrade can come from an older client process. Restart that client and reconnect it. Preserve all `kepler-unreadable-*` files if a previous recovery could not put them back.
4. An old Loom library can be copied into an unoccupied Kepler directory on first launch. If the destination contains a project checkout, a linked directory or other unrelated files, keep both folders and inspect the conflict first. Leftover `Kepler.migrating-*` folders are never proof that deleting their contents is safe.

## Backup or restore failed

- **Insufficient space or missing assets.** Free space on the same volume. Check for an unavailable attachment, a moved document or missing transcript. A failed normal backup leaves older backups in place. Copy an older backup and its matching sidecar to separate storage before attempting repairs.
- **The library changed.** Stop all writers, including other MCP clients, and retry. A successful live restore makes a safety copy first. A safety copy may record a file that was already missing.
- **Files disagree.** Keep both versions separately. A conflicting managed attachment stops recovery. A newer existing transcript or document stays in place. To inspect the older contents, restore a copy into an empty, isolated data directory with fresh agent profiles and AI work disabled.
- **A claim no longer works.** Read the current handoff revision. Use the owning connection or the normal takeover flow after the inactivity period. A backup does not restore authority held by a previous claim token.

## Agent tools or skills are missing

- Open **Settings → Connected agents** and check the intended profile and configuration changes. Fully quit and reopen the affected client. Start a new session and check its tool list. A standalone server answering over stdio does not establish that the client loaded the same configuration. See the [MCP reference](mcp.md).
- For Claude Code, distinguish the generated local plugin from the copy Claude caches. Review the plugin and marketplace in Claude Code after reconnecting. For Claude Desktop, check its own settings and restart the desktop client. For Codex, check the selected home and the personal skill directories. Avoid running two installed copies of the same integration.
- If a configuration changed during connection, review it and reconnect with a fresh preview. Preserve the client’s independent settings and any backup copies. Never paste the configuration, authorization keys or claim tokens into an issue.
- **Duplicate skill.** Compare `~/.agents/skills/<name>` and `~/.codex/skills/<name>`. One can be a link or junction to the other. Compare their resolved locations before editing. Two independently edited folders require review. Keep a copy of both before choosing a source. Disabling scheduled sync stops propagation and leaves the installed files and existing links in place.
- **Delayed or absent session.** Check that capture is supported by this client. The backstop scan normally runs at most once every 15 minutes while a worker has work. Archived rollouts, imports and agent sessions without readable transcripts can behave differently. A busy provider, offline connection or daily call limit can delay the summary independently of capture.

## Codex says handoff approval is disabled

If Codex reports “MCP tool call requires approval, but approval policy is never”, the client stopped the call before Memento could process it. This can affect both `handoff_get` and `handoff_update`. The message alone says nothing about the handoff's content or whether a claim is valid.

Keep a local Markdown checkpoint. If the client later permits the tool, read the same handoff again before updating it. Use the current revision and the owning connection's private claim token. Keep that token out of the checkpoint. If the original claim is unavailable, follow the normal release or takeover process. Creating a second handoff can leave two conflicting records of the work.

## Gemini CLI shows disconnected

Gemini CLI blocks the environment setting that launches a packaged Electron app as Node. Install an official Node.js 24 build matching Memento (Windows x64 or macOS Arm64) and restart Memento. Check that the Node executable is on the app's `PATH`. On macOS, Memento also checks `/opt/homebrew/bin` and `/usr/local/bin`. An explicit `KEPLER_NODE_EXE` must point to a trusted absolute executable. Fix or unset a stale override before retrying.

In **Settings → Connected agents**, reconnect Gemini CLI. Open a new Gemini session in a project you already trust and run `gemini mcp list`. Check that `kepler` is connected. Keep normal folder trust and environment restrictions enabled. If the project is untrusted, Gemini may keep its servers disabled. Close Gemini sessions before installing a Windows update so Node can release the library's native modules.

## Search results or AI checks are missing

Keyword search works offline. On a fresh installation, semantic retrieval waits for a verified model download and indexing. Check access to Hugging Face and free space. In a development checkout after building, use `node packages/backend/dist/kepler.js model status` to check the selected development directory. Allow the app to retry an interrupted download.

Review **Settings → AI** before retrying any job. Confirm which provider will receive the data. A malformed provider selection, missing key, invalid model, offline provider or usage limit can pause work. Memento does not silently switch providers. Recheck maintenance and sorting consent after changing provider. [Conflicting memories](app/conflicting-memories.md) explains what requires human review.

## The updater or installer cannot finish

Use [official releases](https://github.com/ngotrunghieu7579-netizen/memento/releases). Keep a verified backup. Select an installer for the right architecture, verify its digest against the trusted release, and close Memento and the connected clients before retrying. On Windows, check that an old MCP process is no longer using that installation. Keep unrelated Node, Electron and agent processes running. On macOS, move Memento to Applications. Respect system trust warnings and your organization's installation policy.

For a downloaded file, compare the hexadecimal digest with the matching `.sha256` file. Substitute the actual filename below.

| Platform | Command |
| --- | --- |
| Windows PowerShell | `Get-FileHash -Algorithm SHA256 -LiteralPath '.\Memento-Setup-VERSION.exe'` |
| macOS Terminal | `shasum -a 256 Memento-VERSION-mac-arm64.dmg` |

Older Kepler builds may need manual installation. A connection error or an unavailable update feed does not establish that the installed build is current.

## Asking for help

Include the failing step, visible error, whether the problem persists after a restart and whether a fresh test workspace reproduces it. Remove personal content, credentials, paths and identifiers from every log excerpt and screenshot. Use the [security policy](../SECURITY.md) for private reports.
