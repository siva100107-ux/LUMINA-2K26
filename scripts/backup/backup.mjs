// LUMINA 2K26 — local backup CLI.
// Usage:
//   node scripts/backup/backup.mjs emulator --mode manual|daily [--trigger manual|scheduled]
//   node scripts/backup/backup.mjs production --mode manual|daily
//   node scripts/backup/backup.mjs status
//   node scripts/backup/backup.mjs verify --backup <path>
//   node scripts/backup/backup.mjs retention --env emulator|production
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_BACKUP_ROOT,
  EMULATOR_PROJECT_ID,
  IST_TIMEZONE,
  MANIFEST_NAME,
  MANAGED_BY,
  PROJECT_ROOT,
  LockBusyError,
  acquireLock,
  appendLog,
  backupLayout,
  buildArtifacts,
  checkEmulatorHub,
  ensureBackupLayout,
  findFirebaseCli,
  istDate,
  istParts,
  istStamp,
  listFilesRecursive,
  loadProductionConfig,
  pruneDailyBackups,
  runCommand,
  sanitizeForLog,
  updateStatus,
  verifyBackupDir,
  verifyEmulatorExport,
  writeJsonAtomic,
} from './lib.mjs';
import { runProductionBackup } from './production.mjs';

export function uniqueFinalDir(parent, stamp) {
  for (let i = 0; i < 1000; i += 1) {
    const name = i === 0 ? stamp : `${stamp}-${i}`;
    const candidate = path.join(parent, name);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Could not allocate a unique backup timestamp directory.');
}

export async function defaultEmulatorExport(stagingDir) {
  const cli = findFirebaseCli();
  if (!cli) return { code: -1, stdout: '', stderr: 'Firebase CLI not found. Run npm install first.' };
  return runCommand(
    process.execPath,
    [cli, 'emulators:export', stagingDir, '--project', EMULATOR_PROJECT_ID],
    { cwd: PROJECT_ROOT, timeoutMs: 10 * 60 * 1000 }
  );
}

export async function runEmulatorBackup({
  root = DEFAULT_BACKUP_ROOT,
  mode = 'manual',
  trigger = 'manual',
  deps = {},
} = {}) {
  const safeMode = mode === 'daily' ? 'daily' : 'manual';
  const layout = ensureBackupLayout(root);
  const logBase = { environment: 'emulator', mode: safeMode, trigger, projectId: EMULATOR_PROJECT_ID };
  const startedAt = new Date();
  const stamp = istStamp(startedAt);
  const parent = layout.emulator[safeMode];
  const staging = path.join(parent, `.staging-${stamp}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
  const hubCheck = deps.checkHub || checkEmulatorHub;
  const exportRunner = deps.runExport || defaultEmulatorExport;
  let finalDir = null;

  let lock;
  try {
    lock = acquireLock(root, { target: 'emulator', mode: safeMode, trigger });
  } catch (err) {
    if (err instanceof LockBusyError) {
      appendLog(root, { level: 'warn', event: 'backup_duplicate_skipped', ...logBase, status: 'skipped', reason: err.message });
      console.log(`[backup] SKIPPED duplicate execution: ${err.message}`);
      return { status: 'skipped-duplicate', code: 0, created: false, reason: err.message };
    }
    throw err;
  }

  const fail = (reason, extra = {}) => {
    try {
      if (staging && fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
    } catch (_) {}
    if (finalDir && fs.existsSync(finalDir)) {
      try { fs.rmSync(finalDir, { recursive: true, force: true }); } catch (_) {}
    }
    const safeReason = sanitizeForLog(reason);
    appendLog(root, { level: 'error', event: 'emulator_backup_failed', ...logBase, status: 'failed', reason: safeReason, ...extra });
    updateStatus(root, {
      emulator: { status: 'failed', reason: safeReason, lastAttemptAt: startedAt.toISOString(), projectId: EMULATOR_PROJECT_ID },
    });
    return { status: 'failed', code: 1, created: false, reason: safeReason };
  };

  try {
    const hub = await hubCheck();
    if (!hub || !hub.running) {
      const reason = hub?.reason || 'Emulator is not running for demo-lumina-2k26.';
      appendLog(root, { level: 'warn', event: 'emulator_backup_skipped', ...logBase, status: 'skipped', reason });
      updateStatus(root, {
        emulator: {
          status: 'skipped',
          reason,
          lastAttemptAt: startedAt.toISOString(),
          projectId: EMULATOR_PROJECT_ID,
        },
      });
      console.log(`[backup] SKIPPED emulator backup: ${reason}`);
      return { status: 'skipped', code: 2, created: false, reason };
    }

    const exportResult = await exportRunner(staging);
    if (!exportResult || exportResult.code !== 0) {
      const tail = [exportResult?.stderr, exportResult?.stdout].filter(Boolean).join(' ').trim().slice(-500);
      return fail(`Firebase emulator export failed (code ${exportResult?.code ?? 'unknown'}). ${tail}`, { stage: 'export' });
    }

    const exportCheck = verifyEmulatorExport(staging);
    if (!exportCheck.ok) {
      return fail(`Export verification failed: ${exportCheck.errors.join('; ')}`, { stage: 'verify' });
    }

    const allFiles = listFilesRecursive(staging).map((f) => path.relative(staging, f).replace(/\\/g, '/'));
    const critical = [
      'firebase-export-metadata.json',
      'auth_export/accounts.json',
      exportCheck.metadata?.firestore?.metadata_file,
      'storage_export/buckets.json',
    ].filter(Boolean);
    const ordered = [...new Set([...critical, ...allFiles])].slice(0, 300);
    const artifacts = buildArtifacts(staging, ordered);
    const files = listFilesRecursive(staging);
    const totalBytes = files.reduce((sum, f) => sum + fs.statSync(f).size, 0);

    finalDir = uniqueFinalDir(parent, stamp);
    const manifest = {
      schemaVersion: 1,
      managedBy: MANAGED_BY,
      backupId: path.basename(finalDir),
      environment: 'emulator',
      mode: safeMode,
      trigger,
      projectId: EMULATOR_PROJECT_ID,
      createdAt: startedAt.toISOString(),
      createdAtIst: `${istDate(startedAt)} ${istParts(startedAt).hour}:${istParts(startedAt).minute}:${istParts(startedAt).second} IST`,
      timezone: IST_TIMEZONE,
      backupLocation: finalDir,
      source: 'running Firebase Emulator Suite (non-destructive hub export)',
      contents: {
        firestore: {
          path: exportCheck.metadata?.firestore?.path || 'firestore_export',
          fileCount: exportCheck.summary.firestoreFiles,
          bytes: exportCheck.summary.firestoreBytes,
        },
        auth: { path: exportCheck.metadata?.auth?.path || 'auth_export', userCount: exportCheck.summary.authUsers },
        storage: {
          path: exportCheck.metadata?.storage?.path || null,
          buckets: exportCheck.summary.storageBuckets,
        },
        totalFiles: files.length,
        totalBytes,
      },
      artifacts,
      verification: {
        status: 'verified',
        checkedAt: new Date().toISOString(),
        checks: exportCheck.checks,
      },
    };
    writeJsonAtomic(path.join(staging, MANIFEST_NAME), manifest);
    fs.renameSync(staging, finalDir);

    const postCheck = verifyBackupDir(finalDir, 'emulator');
    if (!postCheck.ok) {
      return fail(`Post-export backup verification failed: ${postCheck.errors.join('; ')}`, { stage: 'post-verify' });
    }

    let retention = null;
    if (safeMode === 'daily') {
      retention = pruneDailyBackups({
        root,
        environment: 'emulator',
        now: new Date(),
        logger: (entry) => appendLog(root, entry),
      });
    }

    const finishedAt = new Date();
    appendLog(root, {
      level: 'info',
      event: 'emulator_backup_success',
      ...logBase,
      status: 'success',
      backupId: path.basename(finalDir),
      backupPath: finalDir,
      authUsers: exportCheck.summary.authUsers,
      firestoreFiles: exportCheck.summary.firestoreFiles,
      firestoreBytes: exportCheck.summary.firestoreBytes,
      totalFiles: files.length,
      totalBytes,
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      retentionDeleted: retention?.deleted?.length || 0,
    });
    updateStatus(root, {
      emulator: {
        status: 'success',
        projectId: EMULATOR_PROJECT_ID,
        lastBackupAt: finishedAt.toISOString(),
        lastBackupTimeIst: `${istDate(finishedAt)} ${istParts(finishedAt).hour}:${istParts(finishedAt).minute}:${istParts(finishedAt).second} IST`,
        lastBackupPath: finalDir,
        lastBackupId: path.basename(finalDir),
        backupRoot: root,
        authUsers: exportCheck.summary.authUsers,
        firestoreFiles: exportCheck.summary.firestoreFiles,
        retentionDeleted: retention?.deleted?.length || 0,
      },
      production: {
        status: loadProductionConfig().enabled === true ? 'enabled-preflight-required' : 'disabled',
        reason: 'Production backup remains disabled until verified and configured.',
      },
    });
    console.log(`[backup] SUCCESS emulator (${safeMode}) -> ${finalDir}`);
    console.log(`[backup] Verified: Auth users=${exportCheck.summary.authUsers}, Firestore files=${exportCheck.summary.firestoreFiles}, catalog files=${files.length}.`);
    return { status: 'success', code: 0, created: true, backupDir: finalDir, manifest };
  } catch (err) {
    return fail(err?.message || String(err));
  } finally {
    if (lock) lock.release();
  }
}

export function getStatus(root = DEFAULT_BACKUP_ROOT) {
  const layout = ensureBackupLayout(root);
  const summarize = (env) => {
    const out = { projectId: env === 'emulator' ? EMULATOR_PROJECT_ID : null, latest: {}, recent: [] };
    for (const mode of ['daily', 'manual']) {
      const dir = layout[env][mode];
      const names = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('__'))
        .map((e) => e.name)
        .sort()
        .reverse();
      out.latest[mode] = names.length ? { id: names[0], path: path.join(dir, names[0]), count: names.length } : null;
      out.recent.push(...names.slice(0, 5).map((name) => ({ mode, id: name, path: path.join(dir, name) })));
    }
    return out;
  };
  let persisted = null;
  if (fs.existsSync(layout.status)) {
    try { persisted = JSON.parse(fs.readFileSync(layout.status, 'utf8')); } catch (_) {}
  }
  const config = loadProductionConfig();
  return {
    backupRoot: root,
    logsDir: layout.logs,
    emulator: summarize('emulator'),
    production: { ...summarize('production'), enabled: config.enabled === true },
    lastStatus: persisted,
  };
}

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
  const [commandRaw, ...rest] = process.argv.slice(2);
  const command = commandRaw || 'status';
  const flags = parseFlags(rest);
  const mode = flags.mode === 'daily' ? 'daily' : 'manual';
  const trigger = typeof flags.trigger === 'string' ? flags.trigger : 'manual';

  let result;
  if (command === 'emulator') {
    result = await runEmulatorBackup({ mode, trigger });
    process.exitCode = result.code;
    return;
  }
  if (command === 'production') {
    result = await runProductionBackup({ mode, trigger });
    if (result.status === 'disabled' || result.status === 'skipped') process.exitCode = 2;
    else process.exitCode = result.status === 'success' ? 0 : 1;
    console.log(`[backup] Production backup status: ${result.status}${result.reason ? ` — ${result.reason}` : ''}`);
    return;
  }
  if (command === 'status') {
    console.log(JSON.stringify(getStatus(), null, 2));
    return;
  }
  if (command === 'verify') {
    const backupDir = typeof flags.backup === 'string' ? path.resolve(flags.backup) : null;
    if (!backupDir) {
      console.error('Usage: backup.mjs verify --backup <path> [--env emulator|production]');
      process.exitCode = 1;
      return;
    }
    const env = flags.env === 'production' ? 'production' : flags.env === 'emulator' ? 'emulator' : null;
    const check = verifyBackupDir(backupDir, env);
    console.log(JSON.stringify({
      ok: check.ok,
      errors: check.errors,
      checks: check.checks,
      environment: check.manifest?.environment ?? null,
      projectId: check.manifest?.projectId ?? null,
      backupId: check.manifest?.backupId ?? null,
      contents: check.manifest?.contents ?? null,
    }, null, 2));
    process.exitCode = check.ok ? 0 : 1;
    return;
  }
  if (command === 'retention') {
    const environment = flags.env === 'production' ? 'production' : 'emulator';
    const result = pruneDailyBackups({ root: DEFAULT_BACKUP_ROOT, environment });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.error('Unknown command. Use emulator, production, status, verify, or retention.');
  process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error('[backup] FATAL:', sanitizeForLog(err?.message || err));
    process.exitCode = 1;
  });
}
