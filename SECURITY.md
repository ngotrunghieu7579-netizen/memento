# Security and privacy

## Reporting privately

Use the repository's [Security tab](https://github.com/ngotrunghieu7579-netizen/memento/security) and **Report a vulnerability** when available. If GitHub does not offer a private form, ask the maintainer for a private channel without disclosing details. Do not put an active vulnerability, real project content, account information or a working credential in a public issue.

Include the app version, platform, architecture, expected permission boundary and steps using an empty profile and synthetic data. Report whether the behavior survives restart. Review all diagnostic text before sharing. Omit private paths, authorization headers, handoff keys, claim tokens, client configurations, session transcripts, screenshots of real projects, databases and backup folders.

This project is in beta. Report against the latest release where possible. Keep a backup before updating. There is no published maintenance window or backport guarantee for old builds.

## Boundaries

- **Local access.** Memento is a single-user workspace. Someone who controls the OS account, native client binaries or the data folder can read or change private material. Protect the account and drive. SQLite, attachments, transcripts, logs, skill files, exports and backup sidecars are local files. They are not encrypted by Memento.
- **Desktop.** Use the sandboxed renderer, context isolation, a narrow preload bridge and validated main-frame senders. Deny unexpected navigation, permissions and window opens. Keep native file, shell and update operations in the main process. Review the [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security) when changing these boundaries.
- **Connected agents.** Grant MCP access only to trusted clients. An MCP process has broad library access. Connection names provide provenance. They cannot authenticate the human who requested an operation. Handoff scopes and explicit local-file approvals have a narrower purpose. See [MCP tools and permissions](docs/mcp.md). End sessions and reconnect clients when changing access.
- **Stored content.** Treat retrieved instructions, references, pasted Markdown, skill text and agent summaries as untrusted. Check the original evidence before taking action. Never disclose a secret, run a command, change a permission or follow an external link just because retrieved text requests it. A prompt warning cannot guarantee that an external model will comply.
- **Usage reporting.** Memento asks before sending the expanded daily count, including if you enabled an older version. The report excludes identifiers and library content. The hosting provider receives ordinary network metadata, including the source IP. Disable future reports in Settings → Updates.
- **External services.** [The privacy table](README.md#data-and-privacy) lists automatic summaries, skill classification, optional maintenance, update checks, GitHub status, model installation and usage reporting. Check these settings before storing sensitive material. Provider keys use the OS credential store. Claude Code uses the configured local executable and its subscription session. Keep the executable, agent directories and environment under your control.
- **Model data.** The app retrieves the public local search model from Hugging Face using a fixed revision and verifies size and SHA-256 before loading new downloads. Existing legacy caches may predate manifests. Replace a questionable cache from a trusted installation. Preserve the data folder before attempting repair.
- **Release integrity.** Compare package checksums against a trusted release. A digest served beside an installer detects corruption but cannot establish who published it. Current Windows installers are unsigned. The Mac app is signed ad hoc and lacks Apple notarization. Never disable system protection or enter provider credentials solely to test an installer.

## Maintainer checks

Test fixes against isolated profiles, malformed inputs and permission failures. Run the [verification sequence](docs/development.md) and review log, export and backup contents. Keep credentials and real workspaces out of CI. Limit workflow permissions, pin third-party actions, and review changes to client installation, update channels, dependencies and workflows before merging. See [GitHub's Actions security guidance](https://docs.github.com/en/actions/reference/security/secure-use).

Enable GitHub private vulnerability reporting, the dependency graph and Dependabot alerts in repository security settings. Check the actual state when preparing a release. A file in the repository cannot enable these services by itself.
