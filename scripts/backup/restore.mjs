// LUMINA 2K26 — safe restore validation/preparation tool.
// It NEVER writes into Firestore, Auth, Storage or .emulator-data.
// --confirm creates a fresh safety backup of the running emulator, re-verifies
// the selected backup/project identity, and prints the manual restore steps.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_BACKUP_ROOT,
  EMULATOR_PROJECT_ID,
  loadProductionConfig,
  sanitizeForLog,
  validateRestorePlan,
} from './lib.mjs';
import { runEmulatorBackup } from './backup.mjs';

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) flags[key] = true;
      else { flags[key] = next; i += 1; }
    }
  }
  return flags;
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const backupDir = typeof flags.backup === 'string' ? path.resolve(flags.backup) : null;
  const target = typeof flags.target === 'string' ? flags.target : null;
  const projectId = typeof flags.project === 'string' ? flags.project : null;
  if (!backupDir || !target || !projectId) {
    console.error('Usage: node scripts/backup/restore.mjs --backup <verified-backup-dir> --target emulator|production --project <projectId> [--confirm]');
    console.error('Without --confirm this tool only validates the backup, environment and project identity. It never restores automatically.');
    process.exitCode = 1;
    return;
  }

  const productionConfig = loadProductionConfig();
  const check = validateRestorePlan({ backupDir, target, projectId, productionConfig });
  console.log(JSON.stringify({
    ok: check.ok,
    target,
    projectId,
    checks: check.checks,
    errors: check.errors,
    backupId: check.manifest?.backupId ?? null,
    backupEnvironment: check.manifest?.environment ?? null,
    backupProjectId: check.manifest?.projectId ?? null,
    backupVerified: check.verified?.ok === true,
  }, null, 2));

  if (!check.ok) {
    process.exitCode = 1;
    return;
  }

  if (flags.confirm !== true) {
    console.log('\nValidation passed. No data was changed and no safety backup was created.');
    console.log('Re-run with --confirm to create a safety backup of current emulator data and print the manual restore procedure.');
    return;
  }

  if (target === 'production') {
    console.error('\nRefusing automated production restore. Production restore must be an explicit authorized GCP/Firebase operation after production verification, and it is not implemented while production backup/restore remains disabled.');
    process.exitCode = 2;
    return;
  }

  if (projectId !== EMULATOR_PROJECT_ID) {
    console.error('Refusing restore: target project is not demo-lumina-2k26.');
    process.exitCode = 1;
    return;
  }

  console.log('\nCreating a safety backup of the current running emulator before any manual restore...');
  const safety = await runEmulatorBackup({ mode: 'manual', trigger: 'pre-restore-safety' });
  if (safety.status !== 'success') {
    console.error(`Refusing to prepare restore because the safety backup failed/skipped: ${sanitizeForLog(safety.reason || safety.status)}`);
    process.exitCode = 1;
    return;
  }

  const recheck = validateRestorePlan({ backupDir, target, projectId, productionConfig });
  if (!recheck.ok) {
    console.error('Refusing to prepare restore: backup/project re-verification failed after safety backup.');
    process.exitCode = 1;
    return;
  }

  console.log(`\nSafety backup: ${safety.backupDir}`);
  console.log('Selected backup re-verified for project demo-lumina-2k26.');
  console.log('\nManual restore procedure (nothing has been overwritten):');
  console.log('1. Stop the emulator with Ctrl+C ONCE and wait for the graceful export to .emulator-data to finish.');
  console.log('2. Move (do not delete) the current .emulator-data folder to a safety name, e.g. .emulator-data.pre-restore-<timestamp>.');
  console.log(`3. Copy the verified backup contents from:\n   ${backupDir}\n   into D:\\lumina\\.emulator-data (including firebase-export-metadata.json).`);
  console.log('4. Start the existing emulator wrapper with: npm run emulators');
  console.log('5. Verify in Admin that Events/Judges/Scores match the restored backup before deleting any safety folder.');
  console.log('Never restore an emulator snapshot into a production Firebase project.');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error('[restore] FAILED:', sanitizeForLog(err?.message || err));
    process.exitCode = 1;
  });
}
