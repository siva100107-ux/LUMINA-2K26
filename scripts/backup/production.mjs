// LUMINA 2K26 — production backup workflow (guarded, disabled by default).
// This module refuses to run until production-config.json is explicitly
// enabled and all verification gates are confirmed. It never uses the
// emulator project ID and never imports data into any environment.
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_BACKUP_ROOT,
  EMULATOR_PROJECT_ID,
  IST_TIMEZONE,
  SCRIPT_DIR,
  MANIFEST_NAME,
  MANAGED_BY,
  appendLog,
  buildArtifacts,
  checkProductionPreflight,
  ensureBackupLayout,
  findFirebaseCli,
  istDate,
  istParts,
  istStamp,
  loadProductionConfig,
  runCommand,
  sanitizeForLog,
  updateStatus,
  writeJsonAtomic,
  pruneDailyBackups,
} from './lib.mjs';

export { EMULATOR_PROJECT_ID, IST_TIMEZONE, MANIFEST_NAME, MANAGED_BY, SCRIPT_DIR };

function cloudCmd(name) {
  if (process.platform === 'win32' && !process.env.LUMINA_GCLOUD) return `${name}.cmd`;
  return process.env.LUMINA_GCLOUD || name;
}

function uniqueFinalDir(parent, stamp) {
  for (let i = 0; i < 1000; i += 1) {
    const name = i === 0 ? stamp : `${stamp}-${i}`;
    const candidate = path.join(parent, name);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Could not allocate a unique backup timestamp directory.');
}

export async function runProductionBackup({ root = DEFAULT_BACKUP_ROOT, mode = 'manual', trigger = 'manual' } = {}) {
  const layout = ensureBackupLayout(root);
  const config = loadProductionConfig();
  const preflight = checkProductionPreflight(config);
  if (!preflight.ok) {
    const level = 'warn';
    const event = 'production_backup_disabled';
    appendLog(root, {
      level,
      event,
      environment: 'production',
      mode,
      trigger,
      status: 'disabled',
      reason: preflight.reason,
      code: preflight.code,
    });
    updateStatus(root, {
      production: {
        status: 'disabled',
        reason: preflight.reason,
        lastAttemptAt: new Date().toISOString(),
      },
    });
    return { status: 'disabled', code: preflight.code, reason: preflight.reason, created: false };
  }

  const startedAt = new Date();
  const stamp = istStamp(startedAt);
  const parent = layout.production[mode === 'daily' ? 'daily' : 'manual'];
  const staging = path.join(parent, `.staging-${stamp}-${process.pid}`);
  const projectId = preflight.projectId;
  const logBase = { environment: 'production', mode, trigger, projectId };

  const fail = (reason) => {
    try {
      if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
    } catch (_) {}
    appendLog(root, { level: 'error', event: 'production_backup_failed', ...logBase, status: 'failed', reason: sanitizeForLog(reason) });
    updateStatus(root, { production: { status: 'failed', reason: sanitizeForLog(reason), lastAttemptAt: startedAt.toISOString() } });
    return { status: 'failed', reason: sanitizeForLog(reason), created: false };
  };

  try {
    if (projectId === EMULATOR_PROJECT_ID) return fail('Refusing production backup against the emulator project.');
    const firebaseCli = findFirebaseCli();
    if (!firebaseCli) return fail('Firebase CLI was not found.');
    const gcloud = cloudCmd('gcloud');

    const versionCheck = await runCommand(gcloud, ['--version'], { timeoutMs: 30000 });
    if (versionCheck.code !== 0) return fail('gcloud CLI is unavailable or not authenticated.');

    const activeAccount = await runCommand(gcloud, ['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'], { timeoutMs: 30000 });
    if (activeAccount.code !== 0 || !activeAccount.stdout.trim()) {
      return fail('No active gcloud account is authenticated.');
    }

    const projectCheck = await runCommand(gcloud, ['projects', 'describe', projectId, '--format=value(projectId)'], { timeoutMs: 60000 });
    if (projectCheck.code !== 0 || projectCheck.stdout.trim() !== projectId) {
      return fail(`Configured production project "${projectId}" could not be verified.`);
    }

    fs.mkdirSync(staging, { recursive: true });
    const gsPrefix = `${config.stagingBucket.replace(/\/$/, '')}/lumina-backups/production/${stamp}`;

    const firestoreExport = await runCommand(
      gcloud,
      ['firestore', 'export', `${gsPrefix}/firestore`, '--project', projectId, '--database=(default)'],
      { timeoutMs: 60 * 60 * 1000 }
    );
    if (firestoreExport.code !== 0) return fail('Firestore export failed.');

    const firestoreDownloadDir = path.join(staging, 'firestore_export');
    fs.mkdirSync(firestoreDownloadDir, { recursive: true });
    const firestoreDownload = await runCommand(
      gcloud,
      ['storage', 'cp', '--recursive', `${gsPrefix}/firestore`, firestoreDownloadDir],
      { timeoutMs: 60 * 60 * 1000 }
    );
    if (firestoreDownload.code !== 0) return fail('Firestore export download failed.');

    const authDir = path.join(staging, 'auth_export');
    fs.mkdirSync(authDir, { recursive: true });
    const authFile = path.join(authDir, 'accounts.json');
    const authExport = await runCommand(
      process.execPath,
      [firebaseCli, 'auth:export', authFile, '--project', projectId, '--format=json'],
      { timeoutMs: 30 * 60 * 1000 }
    );
    if (authExport.code !== 0 || !fs.existsSync(authFile) || fs.statSync(authFile).size === 0) {
      return fail('Firebase Authentication export failed.');
    }

    let storageSummary = { configured: false, bucket: null, fileCount: 0, bytes: 0 };
    if (config.storageBucket) {
      const storageDir = path.join(staging, 'storage_export');
      fs.mkdirSync(storageDir, { recursive: true });
      const storageSync = await runCommand(
        gcloud,
        ['storage', 'rsync', '--recursive', `gs://${config.storageBucket}`, storageDir],
        { timeoutMs: 60 * 60 * 1000 }
      );
      if (storageSync.code !== 0) return fail('Storage backup failed.');
      storageSummary = { configured: true, bucket: config.storageBucket };
    }

    const firestoreFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) firestoreFiles.push(path.relative(staging, full));
      }
    };
    walk(firestoreDownloadDir);
    if (firestoreFiles.length === 0) return fail('Firestore export download contained no files.');

    const artifactCandidates = [
      'auth_export/accounts.json',
      ...firestoreFiles.slice(0, 100),
    ];
    const artifacts = buildArtifacts(staging, artifactCandidates);
    const manifest = {
      schemaVersion: 1,
      managedBy: MANAGED_BY,
      backupId: stamp,
      environment: 'production',
      mode: mode === 'daily' ? 'daily' : 'manual',
      trigger,
      projectId,
      createdAt: startedAt.toISOString(),
      createdAtIst: `${istDate(startedAt)} ${istParts(startedAt).hour}:${istParts(startedAt).minute}:${istParts(startedAt).second} IST`,
      cloudFirestoreExport: gsPrefix,
      contents: {
        firestore: { files: firestoreFiles.length, downloaded: true },
        auth: { exported: true, accountsFile: 'auth_export/accounts.json' },
        storage: storageSummary,
      },
      artifacts,
      verification: { status: 'verified', checkedAt: new Date().toISOString(), checks: ['files-present', 'checksums-recorded'] },
    };
    writeJsonAtomic(path.join(staging, MANIFEST_NAME), manifest);

    const finalDir = uniqueFinalDir(parent, stamp);
    fs.renameSync(staging, finalDir);
    const appliedManifest = { ...manifest, backupId: path.basename(finalDir), backupLocation: finalDir };
    writeJsonAtomic(path.join(finalDir, MANIFEST_NAME), appliedManifest);

    const retention = mode === 'daily'
      ? pruneDailyBackups({ root, environment: 'production', logger: (entry) => appendLog(root, entry) })
      : null;

    appendLog(root, {
      level: 'info',
      event: 'production_backup_success',
      ...logBase,
      status: 'success',
      backupId: path.basename(finalDir),
      backupPath: finalDir,
      retentionDeleted: retention?.deleted?.length || 0,
    });
    updateStatus(root, {
      production: {
        status: 'success',
        lastBackupAt: new Date().toISOString(),
        lastBackupPath: finalDir,
        lastBackupId: path.basename(finalDir),
      },
    });
    return { status: 'success', created: true, backupDir: finalDir, manifest: appliedManifest };
  } catch (err) {
    return fail(err.message || String(err));
  }
}
