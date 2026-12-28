# Backing up and recovering Memento

Use **Settings → Backup and export → Back up now** before upgrading, moving a library or changing machines. Wait for **Backed up**. Close Memento and pause the connected clients before copying a backup off this computer. Keep at least one separate, access-controlled copy on another disk. The backups on the same drive cannot protect against loss of that drive.

## What to copy

The default data folder is `~/Kepler` on macOS and `%USERPROFILE%\Kepler` on Windows. An absolute `KEPLER_DATA_DIR` can select another folder. In its `backups` directory, copy a completed pair **together, with the original names**. A typical pair looks like this.

```text
backups/
  kepler-20261226-124501-123.db
  kepler-20261226-124501-123.db.assets/
```

The list in Settings shows the **database** size. Allow additional space for the matching folder and for a pre-restore safety copy. A library with no saved files may have just the database. Disregard partial, staging and restoring files. Keep them for diagnosis if the last attempt was interrupted. The database, exports and sidecars contain private information in readable form. Store copies securely.

| Included in a new backup | What to keep separately |
| --- | --- |
| The SQLite library, including project records, memory history, session records, handoffs, knowledge, jobs and indexed skill data | Working trees, external file and web targets, originals in agent profiles and actual installed skill folders |
| Managed attachment bytes, saved transcript copies and indexed project documents, including recycled files where available | Files still being uploaded, changes Memento has yet to discover, original agent transcripts outside the data folder |
| An internal inventory of managed paths, states and SHA-256 digests | App settings, provider consent, account credentials, client connection files and grants, local model cache, Electron profile and logs |

The backup is a database snapshot plus the named files copied during the operation. File edits across multiple programs cannot share one SQLite transaction. Allow capture and document indexing to finish, then leave the files alone during the backup. For an exact machine transfer, also take a private copy of the complete data directory **after closing all writers**, including any SQLite companion files. Keep the old machine and your agent configurations available until the recovery has been checked.

## Recovery

1. Set aside the current data directory. Close agents, worker processes and extra app instances. Free enough space for the incoming library, its files and a copy of the current database. Use a local disk with normal file permissions and hard link support.
2. On the destination, put the completed pair in the data folder's `backups` directory. Do not copy the backup over `kepler.db`. Use a Memento version at least as recent as the one that created the backup.
3. Start Memento. Select the backup under **Settings → Backup and export** and confirm. If the library cannot open, choose the restore option on the recovery screen. Restore only your own trusted backups.
4. Check a project, a recent memory and its history, a document, an older transcript and a handoff attachment. Verify folder paths and file permissions on the new machine. Reconnect trusted clients and review the AI settings before resuming background work. Existing in-progress handoff claim tokens cannot authorize writes to the restored library.
5. Keep the old copy until a new full backup has succeeded. If you need the exact older text of a document or transcript that has since changed, recover into a **separate, empty data directory**. Existing local documents and transcript copies are preserved.

## Checks and boundaries

- A normal backup requires a completed SQLite online copy of the expected schema, readable library tables, a successful quick integrity check and no foreign key errors. Each included file must be a regular, unlinked file in the managed tree. Memento checks the copied bytes and any recorded attachment digest. A missing, damaged, linked or unreadable file is left out and recorded, and the rest is backed up. Until a backup has every file again, the newest one that does is kept in addition to the retention count. Insufficient space or a validation error stops publication and pruning. Integrity checks detect accidental damage. They do not authenticate an untrusted backup.
- By default a daily backup is due after 24 hours, when Memento or its worker gets an opportunity to run. The default retention is seven. The count is applied after a successful normal backup. A locked older file can delay cleanup. Interrupted copies are never offered for restore.
- A live restore checks and migrates a private staging copy first. Memento makes a safety snapshot without pruning before replacing the live database. This snapshot can record files already missing at that point. A concurrent database change or an active write lock can stop the restore. Retry after closing other writers. The restore recovers missing files, replaces a damaged managed attachment, keeping the damaged bytes beside it as `<id>.damaged-<random>` until that attachment is purged, and leaves newer documents and transcripts untouched. The database and all sidecar operations are not a single crash-atomic filesystem action.
- A recovery-screen restore keeps the unreadable original as `kepler-unreadable-*.db` with its corresponding companion files. If a repair or write changes those files while the screen is open, close the other writers and reopen Memento. The check compares file metadata. It cannot provide an exclusive lock over another program's filesystem operations.
- If moving the original back fails, stop and preserve the entire directory. Follow the specific recovery message. A lone `-wal`, `-shm` or `-journal` is never a replacement for `kepler.db`. Never mix companion files from different databases. Do not start a fresh library in place of a stranded original.
- Earlier Kepler and Memento snapshots may be database-only. They can still be selected. They cannot recreate missing external files. Keep the original data folder. A database made with a newer schema requires an update. Never edit `user_version`.
- Permanent attachment purge removes the retained managed bytes from local managed backup sidecars too. It leaves deletion markers to prevent resurrection. Memento cannot erase an independent archive, a copy already sent to another computer, an agent's original or an export.
- **Export everything** writes readable Markdown and `kepler-export.json` for portability. It omits transcript and attachment bytes and does not provide a restorable SQLite library. Use a clean, private destination.

See [troubleshooting](troubleshooting.md) and [the security policy](../SECURITY.md) for what to preserve or withhold when asking for help.
