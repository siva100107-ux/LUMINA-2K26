# LUMINA 2K26 — Local Backup System

Firebase remains the primary database. These tools create **local backups** on `D:\lumina\backups\` without changing Firestore Rules, Cloud Functions, Judge auth, scoring, or existing Firebase project IDs.

> Backups contain Firebase Authentication exports (including password hashes/tokens for the emulator) and full Firestore data. `/backups/` is git-ignored. Never commit, upload, or share a backup folder.

## Layout

```
D:\lumina\backups\
  emulator\
    daily\YYYY-MM-DD_HHmmss\
    manual\YYYY-MM-DD_HHmmss\
  production\
    daily\...
    manual\...
  logs\
    backup-YYYY-MM-DD.log
    wrapper-YYYY-MM-DD.log
    scheduler-install.log
    status.json
```

Every backup directory contains `backup-manifest.json` with environment, project ID, mode, timestamp, contents summary, SHA-256 checksums, and verification status. Timestamps are IST. Existing directories are never overwritten: collisions use `-1`, `-2`, etc.

## Emulator backups (`demo-lumina-2k26` only)

- Fixed project: `demo-lumina-2k26`. The legacy project `lumina-2k26` is refused.
- Uses the running Emulator Hub via `firebase emulators:export` into a staging folder, validates Auth/Firestore/Storage export metadata + files, writes the manifest, then atomically renames into `backups/emulator/<mode>/<timestamp>/`.
- Never starts/stops the emulator and never touches `.emulator-data` or any existing backup.
- If the emulator for `demo-lumina-2k26` is not running, it logs `emulator_backup_skipped` and exits with code `2`; it does **not** create an empty backup.
- Failed exports are logged as `emulator_backup_failed`; staging folders are removed and no final backup is published.

### Manual backup (PowerShell)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\lumina\scripts\backup\run-backup.ps1 -Target emulator -Mode manual -Trigger manual
```

Or via npm:

```powershell
npm run backup:emulator
```

### Scheduled daily backup (Windows Task Scheduler)

Install the task once from an elevated or normal PowerShell (current-user task):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\lumina\scripts\backup\install-scheduled-task.ps1
```

Configuration:

- Daily at **23:00 local time** (machine timezone is `India Standard Time`).
- `StartWhenAvailable=true` — if the PC is off/asleep at 23:00, Task Scheduler runs it at the next opportunity when the PC is on.
- `MultipleInstancesPolicy=IgnoreNew` — Task Scheduler will not start a second instance; the Node script also uses an exclusive `backups/logs/backup.lock` lock file (stale locks from dead processes are recovered and logged).
- Trigger: `run-backup.ps1 -Target emulator -Mode daily -Trigger scheduler`, which invokes `scripts/backup/backup.mjs`.
- Task Scheduler requires the PC to be running and the user session available (`InteractiveToken`); a local backup cannot run while the PC is switched off.

Inspect/manage:

```powershell
schtasks /Query /TN "LUMINA 2K26 Local Emulator Backup" /V /FO LIST
schtasks /Run /TN "LUMINA 2K26 Local Emulator Backup"
```

### Status and verification

```powershell
npm run backup:status
node scripts\backup\backup.mjs verify --backup "D:\lumina\backups\emulator\manual\YYYY-MM-DD_HHmmss" --env emulator
npm run backup:test
```

### Retention

After each successful **daily** backup, `pruneDailyBackups` runs separately for emulator and production:

- Keeps the latest **30 valid daily** backups.
- Deletes only managed daily folders with a verified manifest that are **older than 30 days** and beyond the latest 30.
- Never deletes manual backups, unmanaged/pre-existing folders, invalid backups, or the newest valid backup.
- Every cleanup action is logged in `backups/logs/backup-YYYY-MM-DD.log`.

## Production backup workflow (disabled by default)

`scripts/backup/production.mjs` and `scripts/backup/production-config.json` are prepared separately for the production Firebase project (`lumina-2k26` from `public/js/config.js` `PROD_FALLBACK.projectId`, not yet deployment-verified).

It stays **disabled** until:

1. Production hosting/project are actually verified and deployed.
2. IAM permissions for Firestore export, Auth export, Storage read, and GCS staging are confirmed.
3. Billing is checked for Firestore export.
4. `production-config.json` has `storageBucket`, `stagingBucket`, all `gates` set to `true`, and `enabled: true`.
5. The run explicitly sets `LUMINA_CONFIRM_PRODUCTION_BACKUP=I_HAVE_VERIFIED_PRODUCTION`.

When enabled, it uses authenticated `gcloud` / `firebase` CLI tools to export Firestore to a GCS staging prefix, download it to `D:\lumina\backups\production\...`, export Auth via `firebase auth:export`, sync Storage if configured, verify/create a manifest, and apply production-only retention. It never touches the emulator project or `.emulator-data`.

## Restore safety

`scripts/backup/restore.mjs` **never writes to Firebase or `.emulator-data`**. It validates the selected backup checksums, environment, and project identity and refuses Emulator↔Production mixing.

```powershell
# Validation only (no changes, no safety backup)
node scripts\backup\restore.mjs --backup "D:\lumina\backups\emulator\manual\YYYY-MM-DD_HHmmss" --target emulator --project demo-lumina-2k26

# Explicit confirmation: creates a fresh manual safety backup of the current running emulator, re-verifies, prints manual steps
node scripts\backup\restore.mjs --backup "D:\lumina\backups\emulator\manual\YYYY-MM-DD_HHmmss" --target emulator --project demo-lumina-2k26 --confirm
```

Manual emulator restore steps (after the above):

1. Stop the emulator with **Ctrl+C once** and wait for the graceful export to `.emulator-data` to finish.
2. Move (do not delete) `.emulator-data` to a safety name such as `.emulator-data.pre-restore-<timestamp>`.
3. Copy the verified backup contents (including `firebase-export-metadata.json`) into `.emulator-data`.
4. Start with `npm run emulators` and verify Events/Judges/Scores in Admin.
5. Remove safety folders only after verification.

Production restore is intentionally **not automated**: it must be an explicit authorized GCP/Firebase operation after production is verified and enabled, always creating a current production safety backup first. Never import an emulator snapshot into production.
