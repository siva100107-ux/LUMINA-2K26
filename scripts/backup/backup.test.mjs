// Self-contained tests for the local backup system. All test data lives in
// an isolated temporary directory and never touches D:\lumina\backups,
// .emulator-data, Firebase emulators, or production services.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  LockBusyError,
  MANAGED_BY,
  MANIFEST_NAME,
  acquireLock,
  buildArtifacts,
  checkProductionPreflight,
  istStamp,
  loadProductionConfig,
  pruneDailyBackups,
  validateRestorePlan,
  verifyBackupDir,
  writeJsonAtomic,
} from './lib.mjs';
import { runEmulatorBackup, uniqueFinalDir } from './backup.mjs';
import { runProductionBackup } from './production.mjs';

function tmpRoot(prefix = 'lumina-backup-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function createSyntheticExport(exportDir, { users = 1 } = {}) {
  writeFile(path.join(exportDir, 'firebase-export-metadata.json'), JSON.stringify({
    version: '16.0.1',
    firestore: {
      version: '1.23.0',
      path: 'firestore_export',
      metadata_file: 'firestore_export/firestore_export.overall_export_metadata',
    },
    auth: { version: '16.0.1', path: 'auth_export' },
    storage: { version: '16.0.1', path: 'storage_export' },
  }, null, 2));
  writeFile(path.join(exportDir, 'firestore_export', 'firestore_export.overall_export_metadata'), 'export-metadata');
  writeFile(path.join(exportDir, 'firestore_export', 'all_namespaces', 'all_kinds', 'output-0'), Buffer.from([1, 2, 3, 4]));
  writeFile(path.join(exportDir, 'auth_export', 'accounts.json'), JSON.stringify({
    kind: 'identitytoolkit#DownloadAccountResponse',
    users: Array.from({ length: users }, (_, i) => ({ localId: `uid-${i}` })),
  }));
  writeFile(path.join(exportDir, 'auth_export', 'config.json'), '{}');
  writeFile(path.join(exportDir, 'storage_export', 'buckets.json'), JSON.stringify({
    buckets: [{ id: 'demo-lumina-2k26.appspot.com' }],
  }));
}

async function makeSyntheticBackup(dir, {
  environment = 'emulator',
  mode = 'daily',
  createdAt = new Date(),
  projectId = environment === 'emulator' ? 'demo-lumina-2k26' : 'lumina-2k26',
} = {}) {
  fs.mkdirSync(dir, { recursive: true });
  if (environment === 'emulator') {
    createSyntheticExport(dir);
  } else {
    writeFile(path.join(dir, 'auth_export', 'accounts.json'), JSON.stringify({ users: [] }));
    writeFile(path.join(dir, 'firestore_export', 'meta'), 'meta');
  }
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name !== MANIFEST_NAME) files.push(path.relative(dir, full).replace(/\\/g, '/'));
    }
  };
  walk(dir);
  const manifest = {
    schemaVersion: 1,
    managedBy: MANAGED_BY,
    backupId: path.basename(dir),
    environment,
    mode,
    trigger: 'test',
    projectId,
    createdAt: createdAt.toISOString(),
    backupLocation: dir,
    artifacts: buildArtifacts(dir, files),
    verification: { status: 'verified', checkedAt: createdAt.toISOString(), checks: ['test'] },
  };
  writeJsonAtomic(path.join(dir, MANIFEST_NAME), manifest);
  return manifest;
}

test('IST timestamp naming and unique directory allocation never overwrite', () => {
  const stamp = istStamp(new Date('2026-12-23T17:30:00.000Z'));
  assert.equal(stamp, '2026-12-23_230000');
  const root = tmpRoot();
  try {
    const first = uniqueFinalDir(root, stamp);
    assert.equal(path.basename(first), '2026-12-23_230000');
    fs.mkdirSync(first);
    const second = uniqueFinalDir(root, stamp);
    assert.equal(path.basename(second), '2026-12-23_230000-1');
    assert.notEqual(first, second);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('manual emulator backup creates manifest, unique folder, and verifies; lock blocks duplicates', async () => {
  const root = tmpRoot();
  try {
    const deps = {
      checkHub: async () => ({ running: true, services: ['firestore', 'auth', 'storage'] }),
      runExport: async (staging) => {
        createSyntheticExport(staging, { users: 2 });
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    const first = await runEmulatorBackup({ root, mode: 'manual', trigger: 'test', deps });
    assert.equal(first.status, 'success');
    assert.equal(first.created, true);
    assert.equal(fs.existsSync(first.backupDir), true);
    assert.equal(first.manifest.projectId, 'demo-lumina-2k26');
    assert.equal(first.manifest.environment, 'emulator');
    const check = verifyBackupDir(first.backupDir, 'emulator');
    assert.equal(check.ok, true);
    assert.equal(check.manifest.contents.auth.userCount, 2);

    const second = await runEmulatorBackup({ root, mode: 'manual', trigger: 'test', deps });
    assert.equal(second.status, 'success');
    assert.notEqual(second.backupDir, first.backupDir);
    assert.equal(fs.existsSync(first.backupDir), true);

    const lock = acquireLock(root, { target: 'test' });
    try {
      assert.throws(() => acquireLock(root, { target: 'test' }), LockBusyError);
      const duplicate = await runEmulatorBackup({ root, mode: 'manual', trigger: 'test', deps });
      assert.equal(duplicate.status, 'skipped-duplicate');
      assert.equal(duplicate.created, false);
    } finally {
      lock.release();
    }
    const afterRelease = acquireLock(root, { target: 'test' });
    afterRelease.release();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('failed and skipped emulator backups log clearly and never publish an empty backup', async () => {
  const root = tmpRoot();
  try {
    const skipped = await runEmulatorBackup({
      root, mode: 'daily', trigger: 'scheduler',
      deps: { checkHub: async () => ({ running: false, reason: 'not running' }) },
    });
    assert.equal(skipped.status, 'skipped');
    assert.equal(skipped.created, false);
    assert.equal(fs.readdirSync(path.join(root, 'emulator', 'daily')).length, 0);

    const failed = await runEmulatorBackup({
      root, mode: 'daily', trigger: 'scheduler',
      deps: {
        checkHub: async () => ({ running: true }),
        runExport: async () => ({ code: 1, stdout: '', stderr: 'simulated export failure password=supersecret' }),
      },
    });
    assert.equal(failed.status, 'failed');
    assert.equal(failed.created, false);
    assert.equal(fs.readdirSync(path.join(root, 'emulator', 'daily')).length, 0);
    const logFiles = fs.readdirSync(path.join(root, 'logs')).filter((f) => f.startsWith('backup-') && f.endsWith('.log'));
    assert.equal(logFiles.length > 0, true);
    const logText = fs.readFileSync(path.join(root, 'logs', logFiles[0]), 'utf8');
    assert.match(logText, /emulator_backup_skipped/);
    assert.match(logText, /emulator_backup_failed/);
    assert.doesNotMatch(logText, /supersecret/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('retention keeps latest 30 daily, keeps manual/unmanaged/invalid/newest, deletes only old managed', async () => {
  const root = tmpRoot();
  try {
    const now = new Date('2026-12-23T17:30:00.000Z');
    const dailyDir = path.join(root, 'emulator', 'daily');
    const manualDir = path.join(root, 'emulator', 'manual');
    fs.mkdirSync(dailyDir, { recursive: true });
    fs.mkdirSync(manualDir, { recursive: true });

    const dayMs = 24 * 60 * 60 * 1000;
    // Latest 30 are within 30 days: keep.
    for (let i = 29; i >= 0; i -= 1) {
      const created = new Date(now.getTime() - i * dayMs);
      const name = istStamp(created);
      await makeSyntheticBackup(path.join(dailyDir, name), { createdAt: created, mode: 'daily' });
    }
    // 5 older than 30 days and beyond latest 30: should be deleted.
    const oldNames = [];
    for (let i = 35; i < 40; i += 1) {
      const created = new Date(now.getTime() - i * dayMs);
      const name = istStamp(created);
      oldNames.push(name);
      await makeSyntheticBackup(path.join(dailyDir, name), { createdAt: created, mode: 'daily' });
    }
    // Manual old backup: never deleted.
    const manualName = istStamp(new Date(now.getTime() - 90 * dayMs));
    await makeSyntheticBackup(path.join(manualDir, manualName), { createdAt: new Date(now.getTime() - 90 * dayMs), mode: 'manual' });
    // Unmanaged old timestamp folder: never deleted.
    const unmanagedName = '2026-01-01_000000';
    fs.mkdirSync(path.join(dailyDir, unmanagedName), { recursive: true });
    // Invalid managed old folder: never deleted.
    const invalidName = '2026-01-02_000000';
    writeFile(path.join(dailyDir, invalidName, MANIFEST_NAME), JSON.stringify({ managedBy: MANAGED_BY, environment: 'emulator', mode: 'daily' }));

    const result = pruneDailyBackups({ root, environment: 'emulator', now, logger: () => {} });
    assert.equal(result.deleted.length, 5);
    assert.equal(result.kept.length, 30);
    for (const name of oldNames) assert.equal(fs.existsSync(path.join(dailyDir, name)), false);
    assert.equal(fs.existsSync(path.join(dailyDir, unmanagedName)), true);
    assert.equal(fs.existsSync(path.join(dailyDir, invalidName)), true);
    assert.equal(fs.existsSync(path.join(manualDir, manualName)), true);

    // Newest valid is never deleted even with keep=0.
    const root2 = tmpRoot();
    try {
      const d2 = path.join(root2, 'emulator', 'daily');
      fs.mkdirSync(d2, { recursive: true });
      const a = istStamp(new Date(now.getTime() - 50 * dayMs));
      const b = istStamp(new Date(now.getTime() - 60 * dayMs));
      await makeSyntheticBackup(path.join(d2, a), { createdAt: new Date(now.getTime() - 50 * dayMs) });
      await makeSyntheticBackup(path.join(d2, b), { createdAt: new Date(now.getTime() - 60 * dayMs) });
      const r2 = pruneDailyBackups({ root: root2, environment: 'emulator', now, keep: 0, logger: () => {} });
      assert.equal(fs.existsSync(path.join(d2, b)), false);
      assert.equal(fs.existsSync(path.join(d2, a)), true);
      assert.equal(r2.deleted.length, 1);
    } finally {
      fs.rmSync(root2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('production backup remains disabled and never writes a backup', async () => {
  const root = tmpRoot();
  try {
    const config = loadProductionConfig();
    assert.equal(config.enabled, false);
    const preflight = checkProductionPreflight(config);
    assert.equal(preflight.ok, false);
    assert.equal(preflight.code, 'DISABLED');
    const result = await runProductionBackup({ root, mode: 'manual', trigger: 'test' });
    assert.equal(result.status, 'disabled');
    assert.equal(result.created, false);
    assert.equal(fs.readdirSync(path.join(root, 'production', 'manual')).length, 0);
    assert.equal(fs.readdirSync(path.join(root, 'production', 'daily')).length, 0);
    const logText = fs.readFileSync(path.join(root, 'logs', fs.readdirSync(path.join(root, 'logs')).find((f) => f.startsWith('backup-'))), 'utf8');
    assert.match(logText, /production_backup_disabled/);

    const enabledConfig = { enabled: true, projectId: 'lumina-2k26', stagingBucket: 'gs://bucket', gates: { hostingVerified: true, iamConfirmed: true, billingChecked: true } };
    assert.equal(checkProductionPreflight(enabledConfig, {}).ok, false);
    assert.equal(checkProductionPreflight({ ...enabledConfig, projectId: 'demo-lumina-2k26' }, { LUMINA_CONFIRM_PRODUCTION_BACKUP: 'I_HAVE_VERIFIED_PRODUCTION' }).ok, false);
    assert.equal(checkProductionPreflight(enabledConfig, { LUMINA_CONFIRM_PRODUCTION_BACKUP: 'I_HAVE_VERIFIED_PRODUCTION' }).ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('restore safety checks verify backup, environment, project identity and block mixing', async () => {
  const root = tmpRoot();
  try {
    const backupDir = path.join(root, 'emulator', 'manual', '2026-12-23_230000');
    await makeSyntheticBackup(backupDir, { environment: 'emulator', mode: 'manual', projectId: 'demo-lumina-2k26' });
    const productionConfig = { enabled: false, projectId: 'lumina-2k26' };

    const ok = validateRestorePlan({ backupDir, target: 'emulator', projectId: 'demo-lumina-2k26', productionConfig });
    assert.equal(ok.ok, true);

    const emulatorToProduction = validateRestorePlan({ backupDir, target: 'production', projectId: 'lumina-2k26', productionConfig });
    assert.equal(emulatorToProduction.ok, false);
    assert.match(emulatorToProduction.errors.join(' '), /Emulator backup into Production/);

    const wrongProject = validateRestorePlan({ backupDir, target: 'emulator', projectId: 'lumina-2k26', productionConfig });
    assert.equal(wrongProject.ok, false);

    const legacy = validateRestorePlan({ backupDir, target: 'emulator', projectId: 'demo-lumina-2k26', productionConfig: { ...productionConfig, projectId: 'lumina-2k26' } });
    assert.equal(legacy.ok, true);
    assert.match(legacy.checks.join(' '), /project-and-environment-identity-verified/);

    const accountsPath = path.join(backupDir, 'auth_export', 'accounts.json');
    fs.writeFileSync(accountsPath, fs.readFileSync(accountsPath, 'utf8').replace('uid-0', 'uid-X'));
    const tampered = validateRestorePlan({ backupDir, target: 'emulator', projectId: 'demo-lumina-2k26', productionConfig });
    assert.equal(tampered.ok, false);
    assert.match(tampered.errors.join(' '), /checksum mismatch/);

    const prodDisabled = validateRestorePlan({
      backupDir,
      target: 'production',
      projectId: 'lumina-2k26',
      productionConfig,
    });
    assert.equal(prodDisabled.ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
