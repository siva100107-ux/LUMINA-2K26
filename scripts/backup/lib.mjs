// LUMINA 2K26 — shared local backup helpers.
// No secrets are written to logs. Backups contain Auth exports, so the
// backups/ tree is git-ignored and never should be committed.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
export const DEFAULT_BACKUP_ROOT = path.join(PROJECT_ROOT, 'backups');
export const EMULATOR_PROJECT_ID = 'demo-lumina-2k26';
export const LEGACY_PROJECT_ID = 'lumina-2k26';
export const IST_TIMEZONE = 'Asia/Kolkata';
export const DAILY_RETENTION_COUNT = 30;
export const RETENTION_MAX_AGE_DAYS = 30;
export const MANIFEST_NAME = 'backup-manifest.json';
export const MANAGED_BY = 'lumina-local-backup';
export const TIMESTAMP_DIR_RE = /^(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(\d{2})(?:-\d+)?$/;

export class LockBusyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LockBusyError';
  }
}

export function istParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const map = {};
  for (const part of parts) map[part.type] = part.value;
  return map;
}

/** YYYY-MM-DD_HHmmss in Asia/Kolkata (IST), independent of host timezone. */
export function istStamp(date = new Date()) {
  const p = istParts(date);
  return `${p.year}-${p.month}-${p.day}_${p.hour}${p.minute}${p.second}`;
}

export function istDate(date = new Date()) {
  return istStamp(date).slice(0, 10);
}

export function timestampToDate(name) {
  const m = TIMESTAMP_DIR_RE.exec(name);
  if (!m) return null;
  const date = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}+05:30`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function backupLayout(root = DEFAULT_BACKUP_ROOT) {
  const layout = { root };
  for (const env of ['emulator', 'production']) {
    layout[env] = { daily: path.join(root, env, 'daily'), manual: path.join(root, env, 'manual') };
  }
  layout.logs = path.join(root, 'logs');
  layout.lock = path.join(layout.logs, 'backup.lock');
  layout.status = path.join(layout.logs, 'status.json');
  return layout;
}

export function ensureBackupLayout(root = DEFAULT_BACKUP_ROOT) {
  const layout = backupLayout(root);
  fs.mkdirSync(layout.root, { recursive: true });
  for (const env of ['emulator', 'production']) {
    for (const mode of ['daily', 'manual']) {
      fs.mkdirSync(layout[env][mode], { recursive: true });
    }
  }
  fs.mkdirSync(layout.logs, { recursive: true });
  return layout;
}

export function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function safeRelative(root, relPath) {
  if (typeof relPath !== 'string' || !relPath) return null;
  const resolved = path.resolve(root, relPath);
  if (!isInside(root, resolved)) return null;
  return resolved;
}

export function sanitizeForLog(value) {
  return String(value ?? '')
    .replace(/("?(?:password|passwd|token|secret|private_key|serviceAccount|refreshToken|idToken)"?\s*[:=]\s*)"?[^"\s,}]+"?/gi, '$1"[REDACTED]"')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/ya29\.[A-Za-z0-9._-]+/g, '[REDACTED_TOKEN]')
    .slice(0, 2000);
}

export function appendLog(root, entry) {
  const layout = ensureBackupLayout(root);
  const now = new Date();
  const record = {
    loggedAt: now.toISOString(),
    loggedAtIst: `${istDate(now)} ${istParts(now).hour}:${istParts(now).minute}:${istParts(now).second} IST`,
    ...entry,
  };
  const line = `${JSON.stringify(record)}\n`;
  const file = path.join(layout.logs, `backup-${istDate(now)}.log`);
  fs.appendFileSync(file, line, 'utf8');
  return { file, record };
}

export function updateStatus(root, patch) {
  const layout = ensureBackupLayout(root);
  let current = {};
  try {
    if (fs.existsSync(layout.status)) current = JSON.parse(fs.readFileSync(layout.status, 'utf8'));
  } catch (_) {
    current = {};
  }
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  const tmp = `${layout.status}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, layout.status);
  return next;
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

/** Exclusive global backup lock. Stale locks from dead processes are recovered. */
export function acquireLock(root, meta = {}) {
  const layout = ensureBackupLayout(root);
  const payload = JSON.stringify({
    pid: process.pid,
    host: os.hostname(),
    startedAt: new Date().toISOString(),
    ...meta,
  });

  const tryCreate = () => {
    let fd;
    try {
      fd = fs.openSync(layout.lock, 'wx');
      fs.writeFileSync(fd, payload, 'utf8');
      return { path: layout.lock, acquired: true };
    } catch (err) {
      if (err && err.code === 'EEXIST') return null;
      throw err;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };

  let acquired = tryCreate();
  if (!acquired) {
    let existing = null;
    try {
      existing = JSON.parse(fs.readFileSync(layout.lock, 'utf8'));
    } catch (_) {
      existing = null;
    }
    const started = existing && existing.startedAt ? Date.parse(existing.startedAt) : NaN;
    const staleWithoutOwner = !existing || !isProcessAlive(existing.pid);
    const staleByAge = Number.isFinite(started) && Date.now() - started > 12 * 60 * 60 * 1000;
    if (staleWithoutOwner || staleByAge) {
      appendLog(root, {
        level: 'warn',
        event: 'stale_lock_recovered',
        previousPid: existing?.pid ?? null,
        previousStartedAt: existing?.startedAt ?? null,
      });
      try { fs.unlinkSync(layout.lock); } catch (_) {}
      acquired = tryCreate();
    }
  }
  if (!acquired) {
    let holder = null;
    try { holder = JSON.parse(fs.readFileSync(layout.lock, 'utf8')); } catch (_) {}
    throw new LockBusyError(`Another backup is already running (pid ${holder?.pid ?? 'unknown'}).`);
  }
  return {
    path: layout.lock,
    release() {
      try {
        const current = JSON.parse(fs.readFileSync(layout.lock, 'utf8'));
        if (current.pid === process.pid) fs.unlinkSync(layout.lock);
      } catch (_) {}
    },
  };
}

export function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let bytes;
    while ((bytes = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytes));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function runCommand(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd || PROJECT_ROOT,
        env: options.env || process.env,
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      return resolve({ code: -1, stdout: '', stderr: err.message, error: err.message });
    }
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      finish({ code: -2, stdout: sanitizeForLog(stdout), stderr: 'Command timed out' });
    }, timeoutMs);
    child.stdout?.on('data', (d) => { stdout += d.toString(); if (stdout.length > 2_000_000) stdout = stdout.slice(-1_000_000); });
    child.stderr?.on('data', (d) => { stderr += d.toString(); if (stderr.length > 2_000_000) stderr = stderr.slice(-1_000_000); });
    child.on('error', (err) => finish({ code: -1, stdout: sanitizeForLog(stdout), stderr: sanitizeForLog(err.message), error: err.message }));
    child.on('close', (code) => finish({ code: code ?? -1, stdout: sanitizeForLog(stdout), stderr: sanitizeForLog(stderr) }));
  });
}

export function findFirebaseCli() {
  const candidates = [];
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'));
  }
  candidates.push(path.join(PROJECT_ROOT, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'));
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

export function emulatorHubLocatorPath(projectId = EMULATOR_PROJECT_ID) {
  return path.join(os.tmpdir(), `hub-${projectId}.json`);
}

/** Checks the running hub for demo-lumina-2k26 only (never the legacy project). */
export async function checkEmulatorHub() {
  const locator = emulatorHubLocatorPath(EMULATOR_PROJECT_ID);
  if (!fs.existsSync(locator)) {
    return { running: false, reason: `No running emulator hub locator found for ${EMULATOR_PROJECT_ID}.` };
  }
  let info;
  try {
    info = JSON.parse(fs.readFileSync(locator, 'utf8'));
  } catch (err) {
    return { running: false, reason: `Could not read emulator hub locator: ${err.message}` };
  }
  const origins = Array.isArray(info.origins) ? info.origins : [];
  for (const origin of origins) {
    try {
      const res = await fetch(`${origin.replace(/\/$/, '')}/emulators`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) continue;
      const status = await res.json();
      const names = Object.keys(status || {});
      const hasFirestore = names.includes('firestore');
      const hasAuth = names.includes('auth');
      if (hasFirestore && hasAuth) {
        return { running: true, origin, pid: info.pid ?? null, services: names };
      }
      return { running: false, reason: 'Emulator hub is running but Firestore/Auth services are not available.' };
    } catch (_) {
      // try next origin
    }
  }
  return { running: false, reason: `Emulator hub for ${EMULATOR_PROJECT_ID} did not respond.` };
}

export function listFilesRecursive(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  return out.sort();
}

export function dirStats(dir) {
  const files = listFilesRecursive(dir);
  let bytes = 0;
  for (const file of files) bytes += fs.statSync(file).size;
  return { fileCount: files.length, bytes };
}

export function buildArtifacts(baseDir, relativePaths) {
  const artifacts = [];
  for (const rel of relativePaths) {
    const full = safeRelative(baseDir, rel);
    if (!full || !fs.existsSync(full)) continue;
    const stat = fs.statSync(full);
    if (!stat.isFile()) continue;
    artifacts.push({ path: rel.replace(/\\/g, '/'), size: stat.size, sha256: sha256File(full) });
  }
  return artifacts;
}

export function verifyEmulatorExport(exportDir) {
  const checks = [];
  const errors = [];
  const metaFile = path.join(exportDir, 'firebase-export-metadata.json');
  if (!fs.existsSync(metaFile)) {
    return { ok: false, checks, errors: ['firebase-export-metadata.json is missing'] };
  }
  let metadata;
  try {
    metadata = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    checks.push('metadata-json-valid');
  } catch (err) {
    return { ok: false, checks, errors: [`Invalid export metadata: ${err.message}`] };
  }
  if (!metadata || typeof metadata !== 'object') {
    return { ok: false, checks, errors: ['Export metadata is not an object'] };
  }

  const summary = { authUsers: null, storageBuckets: null, firestoreFiles: 0, firestoreBytes: 0 };
  const firestore = metadata.firestore;
  if (!firestore || typeof firestore !== 'object' || typeof firestore.path !== 'string') {
    errors.push('Firestore export metadata is missing');
  } else {
    const fsDir = safeRelative(exportDir, firestore.path);
    if (!fsDir || !fs.existsSync(fsDir) || !fs.statSync(fsDir).isDirectory()) {
      errors.push('Firestore export directory is missing');
    } else {
      const stats = dirStats(fsDir);
      summary.firestoreFiles = stats.fileCount;
      summary.firestoreBytes = stats.bytes;
      if (stats.fileCount === 0 || stats.bytes === 0) errors.push('Firestore export contains no data files');
      else checks.push('firestore-files-present');
      const metaRel = typeof firestore.metadata_file === 'string' ? firestore.metadata_file : null;
      const metaPath = metaRel ? safeRelative(exportDir, metaRel) : null;
      if (!metaPath || !fs.existsSync(metaPath) || fs.statSync(metaPath).size === 0) {
        errors.push('Firestore export metadata_file is missing or empty');
      } else {
        checks.push('firestore-metadata-file-present');
      }
    }
  }

  const auth = metadata.auth;
  if (!auth || typeof auth !== 'object' || typeof auth.path !== 'string') {
    errors.push('Auth export metadata is missing');
  } else {
    const authDir = safeRelative(exportDir, auth.path);
    const accountsFile = authDir ? been(authDir, 'accounts.json') : null;
    if (!accountsFile || !fs.existsSync(accountsFile)) {
      errors.push('Auth export accounts.json is missing');
    } else {
      try {
        const accounts = JSON.parse(fs.readFileSync(accountsFile, 'utf8'));
        if (!accounts || !Array.isArray(accounts.users)) errors.push('Auth accounts.json has no users array');
        else {
          summary.authUsers = accounts.users.length;
          checks.push('auth-accounts-valid');
        }
      } catch (err) {
        errors.push(`Auth accounts.json is not valid JSON: ${err.message}`);
      }
    }
  }

  if (metadata.storage && typeof metadata.storage === 'object' && typeof metadata.storage.path === 'string') {
    const storageDir = safeRelative(exportDir, metadata.storage.path);
    if (!storageDir || !fs.existsSync(storageDir)) {
      errors.push('Storage export directory is missing');
    } else {
      const bucketsFile = been(storageDir, 'buckets.json');
      if (bucketsFile && fs.existsSync(bucketsFile)) {
        try {
          const buckets = JSON.parse(fs.readFileSync(bucketsFile, 'utf8'));
          if (!buckets || !Array.isArray(buckets.buckets)) errors.push('Storage buckets.json has no buckets array');
          else {
            summary.storageBuckets = buckets.buckets.map((b) => b && b.id).filter(Boolean);
            checks.push('storage-buckets-valid');
          }
        } catch (err) {
          errors.push(`Storage buckets.json is not valid JSON: ${err.message}`);
        }
      } else {
        checks.push('storage-export-no-buckets-file');
      }
    }
  } else {
    checks.push('storage-export-not-configured');
  }

  return { ok: errors.length === 0, checks, errors, summary, metadata };
}

function been(dir, name) {
  return path.join(dir, name);
}

export function readManifest(backupDir) {
  const file = path.join(backupDir, MANIFEST_NAME);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function verifyBackupDir(backupDir, expectedEnvironment = null) {
  const errors = [];
  const checks = [];
  if (!fs.existsSync(backupDir) || !fs.statSync(backupDir).isDirectory()) {
    return { ok: false, errors: ['Backup directory does not exist'], checks, manifest: null };
  }
  let manifest = null;
  try {
    manifest = readManifest(backupDir);
    if (!manifest) return { ok: false, errors: [`${MANIFEST_NAME} is missing`], checks, manifest: null };
    checks.push('manifest-present');
  } catch (err) {
    return { ok: false, errors: [`Invalid manifest JSON: ${err.message}`], checks, manifest: null };
  }
  if (manifest.managedBy !== MANAGED_BY) errors.push('Manifest managedBy is not this backup system');
  if (manifest.schemaVersion !== 1) errors.push('Unsupported manifest schemaVersion');
  if (!['emulator', 'production'].includes(manifest.environment)) errors.push('Manifest environment is invalid');
  if (expectedEnvironment && manifest.environment !== expectedEnvironment) {
    errors.push(`Manifest environment ${manifest.environment} does not match expected ${expectedEnvironment}`);
  }
  if (!['daily', 'manual'].includes(manifest.mode)) errors.push('Manifest mode is invalid');
  if (!manifest.projectId) errors.push('Manifest projectId is missing');
  if (manifest.verification?.status !== 'verified') errors.push('Manifest is not marked verified');
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
    errors.push('Manifest has no artifact checksums');
  } else {
    for (const artifact of manifest.artifacts) {
      const full = safeRelative(backupDir, artifact.path);
      if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
        errors.push(`Artifact missing: ${artifact.path}`);
        continue;
      }
      const stat = fs.statSync(full);
      if (stat.size !== artifact.size) errors.push(`Artifact size mismatch: ${artifact.path}`);
      else if (artifact.sha256 && sha256File(full) !== artifact.sha256) errors.push(`Artifact checksum mismatch: ${artifact.path}`);
    }
    if (errors.length === 0) checks.push('artifacts-verified');
  }
  if (manifest.environment === 'emulator') {
    const exportCheck = verifyEmulatorExport(backupDir);
    if (!exportCheck.ok) errors.push(...exportCheck.errors);
    else checks.push('emulator-export-valid');
    if (manifest.environment === 'emulator' && manifest.projectId !== EMULATOR_PROJECT_ID) {
      errors.push(`Emulator backup projectId must be ${EMULATOR_PROJECT_ID}`);
    }
  }
  return { ok: errors.length === 0, errors, checks, manifest };
}

export function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function loadProductionConfig(root = PROJECT_ROOT) {
  const file = path.join(root, 'scripts', 'backup', 'production-config.json');
  if (!fs.existsSync(file)) return { enabled: false, missing: true, file };
  try {
    return { ...JSON.parse(fs.readFileSync(file, 'utf8')), file };
  } catch (err) {
    return { enabled: false, invalid: true, error: err.message, file };
  }
}

export function checkProductionPreflight(config, env = process.env) {
  if (!config || config.enabled !== true) {
    return { ok: false, code: 'DISABLED', reason: 'Production backup is disabled until production project, IAM, billing and hosting are verified.' };
  }
  if (env.LUMINA_CONFIRM_PRODUCTION_BACKUP !== 'I_HAVE_VERIFIED_PRODUCTION') {
    return { ok: false, code: 'CONFIRMATION_REQUIRED', reason: 'Set LUMINA_CONFIRM_PRODUCTION_BACKUP=I_HAVE_VERIFIED_PRODUCTION after completing production preflight checks.' };
  }
  const projectId = typeof config.projectId === 'string' ? config.projectId.trim() : '';
  if (!projectId) return { ok: false, code: 'CONFIG', reason: 'Production projectId is not configured.' };
  if (projectId === EMULATOR_PROJECT_ID || projectId.startsWith('demo-')) {
    return { ok: false, code: 'CONFIG', reason: 'Production projectId must not be the emulator/demo project.' };
  }
  for (const gate of ['hostingVerified', 'iamConfirmed', 'billingChecked']) {
    if (config.gates?.[gate] !== true) {
      return { ok: false, code: 'PREFLIGHT', reason: `Production gate ${gate} is not confirmed.` };
    }
  }
  if (!config.stagingBucket || !/^gs:\/\//.test(config.stagingBucket)) {
    return { ok: false, code: 'CONFIG', reason: 'A gs:// stagingBucket is required for Firestore export.' };
  }
  return { ok: true, projectId };
}

export function validateRestorePlan({ backupDir, backupRoot = DEFAULT_BACKUP_ROOT, target, projectId, productionConfig }) {
  const errors = [];
  const checks = [];
  const verified = verifyBackupDir(backupDir);
  if (!verified.ok) {
    return { ok: false, errors: [...verified.errors], checks, manifest: verified.manifest };
  }
  checks.push('backup-verified');
  const manifest = verified.manifest;
  if (!['emulator', 'production'].includes(target)) errors.push('Target must be emulator or production');
  if (!projectId) errors.push('Explicit target projectId is required');
  if (target === 'production' && manifest.environment === 'emulator') {
    errors.push('Refusing to restore an Emulator backup into Production');
  } else if (target === 'emulator' && manifest.environment === 'production') {
    errors.push('Refusing to restore a Production backup into the Emulator');
  } else if (manifest.environment !== target) {
    errors.push('Backup environment does not match target');
  }
  if (manifest.projectId !== projectId) errors.push('Selected backup project does not match the explicit target project');
  if (target === 'emulator') {
    if (projectId !== EMULATOR_PROJECT_ID) errors.push(`Emulator restore target must be ${EMULATOR_PROJECT_ID}`);
    if (manifest.environment === 'emulator' && manifest.projectId !== EMULATOR_PROJECT_ID) errors.push('Emulator backup is not for demo-lumina-2k26');
    if (projectId === LEGACY_PROJECT_ID) errors.push('Legacy project lumina-2k26 is forbidden for emulator backups');
  }
  if (target === 'production') {
    const cfg = productionConfig || {};
    if (cfg.enabled !== true) errors.push('Production restore is disabled until production is verified and enabled');
    if (projectId === EMULATOR_PROJECT_ID || projectId.startsWith('demo-')) errors.push('Demo project cannot be a production restore target');
    if (cfg.projectId && projectId !== cfg.projectId) errors.push('Production restore target does not match configured production project');
    if (manifest.environment === 'production' && manifest.projectId !== projectId) errors.push('Production backup was made from a different project');
  }
  if (errors.length === 0) checks.push('project-and-environment-identity-verified');
  return { ok: errors.length === 0, errors, checks, manifest, verified };
}

/**
 * Retention: only managed daily backup folders older than 30 days AND beyond
 * the latest 30 are deleted. Manual, unmanaged, invalid, and newest valid
 * backups are never deleted. Returns detailed actions for logging/tests.
 */
export function pruneDailyBackups({
  root = DEFAULT_BACKUP_ROOT,
  environment,
  now = new Date(),
  keep = DAILY_RETENTION_COUNT,
  maxAgeDays = RETENTION_MAX_AGE_DAYS,
  logger = null,
}) {
  if (!['emulator', 'production'].includes(environment)) throw new Error('Invalid environment for retention');
  const dailyDir = path.join(root, environment, 'daily');
  const result = { environment, kept: [], deleted: [], skipped: [], errors: [] };
  if (!fs.existsSync(dailyDir) || !fs.statSync(dailyDir).isDirectory()) return result;

  const entries = fs.readdirSync(dailyDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.isSymbolicLink() && TIMESTAMP_DIR_RE.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse();

  const managed = [];
  for (const name of entries) {
    const dir = path.join(dailyDir, name);
    let manifest = null;
    try {
      manifest = readManifest(dir);
    } catch (_) {
      manifest = null;
    }
    if (!manifest || manifest.managedBy !== MANAGED_BY || manifest.environment !== environment || manifest.mode !== 'daily') {
      result.skipped.push({ name, reason: 'unmanaged-or-not-daily' });
      continue;
    }
    managed.push({ name, dir, manifest });
  }

  const valid = [];
  for (const item of managed) {
    const check = verifyBackupDir(item.dir, environment);
    if (check.ok && check.manifest?.mode === 'daily') valid.push(item);
    else result.skipped.push({ name: item.name, reason: 'manifest-verification-failed' });
  }
  const newestValidName = valid[0]?.name || null;
  const keepNames = new Set(valid.slice(0, keep).map((v) => v.name));
  const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
  const nowMs = now.getTime();

  for (const item of valid) {
    if (keepNames.has(item.name)) {
      result.kept.push(item.name);
      continue;
    }
    if (item.name === newestValidName) {
      result.kept.push(item.name);
      continue;
    }
    const createdMs = Date.parse(item.manifest.createdAt || '');
    if (!Number.isFinite(createdMs)) {
      result.skipped.push({ name: item.name, reason: 'missing-created-at' });
      continue;
    }
    const ageMs = nowMs - createdMs;
    if (ageMs <= maxAgeMs) {
      result.kept.push(item.name);
      continue;
    }
    if (!isInside(dailyDir, item.dir)) {
      result.errors.push(`Refusing to delete outside daily dir: ${item.name}`);
      continue;
    }
    try {
      fs.rmSync(item.dir, { recursive: true, force: false });
      result.deleted.push(item.name);
      const log = logger || ((entry) => appendLog(root, entry));
      log({ level: 'info', event: 'retention_deleted', environment, backupId: item.name, ageDays: Math.floor(ageMs / 86400000) });
    } catch (err) {
      result.errors.push(`Failed to delete ${item.name}: ${err.message}`);
    }
  }
  return result;
}
