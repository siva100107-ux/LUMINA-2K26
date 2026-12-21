'use strict';

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { admin, db, FieldValue } = require('./db');
const { ACTIVITY, TIMEZONE, REGION, BACKUP_MAX_INLINE_BYTES } = require('./constants');
const { fail, requireString, istParts } = require('./util');
const {
  requireAdmin,
  getSettings,
  logActivity,
  notificationData,
  actorLabel,
} = require('./state');
const { callable } = require('./http');

function isTimestampLike(value) {
  return value && typeof value === 'object' && typeof value.toDate === 'function' && typeof value.seconds === 'number';
}

/** Converts Firestore values into a JSON-safe representation for backups. */
function toPlain(value) {
  if (value === null || value === undefined) return null;
  if (isTimestampLike(value)) return { __type: 'timestamp', value: value.toDate().toISOString() };
  if (value instanceof Date) return { __type: 'date', value: value.toISOString() };
  if (Array.isArray(value)) return value.map(toPlain);
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = toPlain(value[key]);
    return out;
  }
  return value;
}

function docsToPlain(snapshot) {
  return snapshot.docs.map((doc) => ({ id: doc.id, ...toPlain(doc.data()) }));
}

const BACKUP_COLLECTIONS = [
  ['admins', 'admins'],
  ['judges', 'judges'],
  ['teams', 'teams'],
  ['events', 'events'],
  ['scores', 'scores'],
  ['scoreHistory', 'scoreHistory'],
  ['activityLogs', 'activityLogs'],
  ['notifications', 'notifications'],
  ['recycleBin', 'recycleBin'],
  ['finalResultVersions', 'finalResults/current/versions'],
];

async function collectBackup(now) {
  const data = {};
  const counts = {};

  const [
    settingsSnap,
    finalCurrentSnap,
    ...collectionSnaps
  ] = await Promise.all([
    db.doc('settings/competition').get(),
    db.doc('finalResults/current').get(),
    ...BACKUP_COLLECTIONS.map(([, path]) => db.collection(path).get()),
  ]);

  data.settings = settingsSnap.exists ? { id: settingsSnap.id, ...toPlain(settingsSnap.data()) } : null;
  data.finalResultsCurrent = finalCurrentSnap.exists ? { id: finalCurrentSnap.id, ...toPlain(finalCurrentSnap.data()) } : null;

  BACKUP_COLLECTIONS.forEach(([key], index) => {
    const snap = collectionSnaps[index];
    data[key] = docsToPlain(snap);
    counts[key] = snap.size;
  });

  const payload = {
    format: 'lumina-2k26-backup',
    schemaVersion: 1,
    createdAt: now.toISOString(),
    projectId: process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '',
    counts,
    data,
    note: 'Backups never contain passwords. Sign-in credentials are managed exclusively by Firebase Authentication.',
  };
  return { payload, counts };
}

async function getBucket() {
  const bucketName = (admin.app().options && admin.app().options.storageBucket) || process.env.STORAGE_BUCKET || undefined;
  return bucketName ? admin.storage().bucket(bucketName) : admin.storage().bucket();
}

/**
 * Creates a complete backup archive in Cloud Storage and records its metadata
 * in the `backups` collection. Every success and failure is logged; failures
 * are also reported to Admins through an in-app notification.
 */
async function performBackup({ type, actor, throwOnError = false }) {
  const now = new Date();
  const stamp = istParts(now);
  const backupRef = db.collection('backups').doc();
  const fileName = `lumina-backup-${stamp.date.replace(/-/g, '')}-${stamp.time.replace(/:/g, '')}.json`;
  const storagePath = `backups/${fileName}`;
  const actorName = actor ? actorLabel(actor) : 'Scheduled backup';

  try {
    const { payload, counts } = await collectBackup(now);
    const buffer = Buffer.from(JSON.stringify(payload), 'utf8');
    const bucket = await getBucket();
    const file = bucket.file(storagePath);
    await file.save(buffer, {
      contentType: 'application/json; charset=utf-8',
      resumable: false,
      metadata: { metadata: { app: 'lumina-2k26', backupType: type } },
    });

    await backupRef.set({
      id: backupRef.id,
      type,
      status: 'success',
      fileName,
      storagePath,
      sizeBytes: buffer.length,
      counts,
      error: null,
      createdAt: FieldValue.serverTimestamp(),
      createdAtIso: now.toISOString(),
      date: stamp.date,
      time: stamp.time,
      createdBy: actor ? actor.uid : 'system',
      createdByRole: actor ? actor.role : 'system',
      createdByName: actorName,
    });
    await logActivity(actor || null, {
      type: ACTIVITY.BACKUP_RUN,
      description: `Backup completed (${type}): ${counts.teams} teams, ${counts.events} events, ${counts.judges} judges, ${counts.scores} scores, ${counts.scoreHistory} history entries`,
      recordId: backupRef.id,
      meta: { backupId: backupRef.id, fileName, sizeBytes: buffer.length, counts },
      date: now,
    });
    return { ok: true, backupId: backupRef.id, fileName, storagePath, sizeBytes: buffer.length, counts };
  } catch (err) {
    const message = err && err.message ? String(err.message).slice(0, 500) : 'Unknown backup error';
    console.error('Backup failed:', err);
    try {
      await backupRef.set({
        id: backupRef.id,
        type,
        status: 'failed',
        fileName,
        storagePath,
        sizeBytes: 0,
        counts: null,
        error: message,
        createdAt: FieldValue.serverTimestamp(),
        createdAtIso: now.toISOString(),
        date: stamp.date,
        time: stamp.time,
        createdBy: actor ? actor.uid : 'system',
        createdByRole: actor ? actor.role : 'system',
        createdByName: actorName,
      });
    } catch (metadataErr) {
      console.error('Could not write backup failure metadata:', metadataErr);
    }
    try {
      await logActivity(actor || null, {
        type: ACTIVITY.BACKUP_FAILED,
        description: `Backup failed (${type}): ${message}`,
        recordId: backupRef.id,
        meta: { backupId: backupRef.id, error: message },
        date: now,
      });
      await db.collection('notifications').add(notificationData({
        type: 'backup_failed',
        title: 'Backup failed',
        message: `Backup (${type}) failed: ${message}`,
        error: message,
        backupId: backupRef.id,
      }, now));
    } catch (logErr) {
      console.error('Could not log backup failure:', logErr);
    }
    if (throwOnError) {
      fail('internal', 'BACKUP_FAILED', `Backup failed: ${message}`, { backupId: backupRef.id });
    }
    return { ok: false, backupId: backupRef.id, error: message };
  }
}

// Daily automatic backup at 02:30 IST.
exports.dailyBackup = onSchedule(
  { schedule: 'every day 02:30', timeZone: TIMEZONE, region: REGION, retryCount: 1 },
  async () => {
    const settings = await getSettings();
    if (settings.backupEnabled === false) {
      console.log('Automatic backup is disabled in competition settings.');
      return;
    }
    await performBackup({ type: 'scheduled', actor: null });
  }
);

// Manual "Backup now" — Super Admin or an Admin with the "backups" permission.
exports.runBackupNow = callable(async (request) => {
  const actor = await requireAdmin(request, 'backups');
  const outcome = await performBackup({ type: 'manual', actor, throwOnError: true });
  return outcome;
});

// Secure download of a backup archive through the server (never exposes the
// storage bucket to browsers). Returns inline JSON for small archives or a
// short-lived signed URL for large ones.
exports.getBackupDownload = callable(async (request) => {
  const actor = await requireAdmin(request, 'backups');
  const backupId = requireString((request.data || {}).backupId, 'backupId', { min: 1, max: 200 });
  const snap = await db.doc(`backups/${backupId}`).get();
  if (!snap.exists) fail('not-found', 'NOT_FOUND', 'Backup not found');
  const meta = snap.data();
  if (meta.status !== 'success') fail('failed-precondition', 'BACKUP_NOT_AVAILABLE', 'This backup did not complete successfully');

  const bucket = await getBucket();
  const file = bucket.file(meta.storagePath);

  // Small archives are streamed inline through the server (simple, secure and
  // works everywhere, including the emulator). Large archives use a
  // short-lived signed URL so the response stays below callable limits.
  if ((meta.sizeBytes || 0) <= BACKUP_MAX_INLINE_BYTES) {
    try {
      const [buffer] = await file.download();
      if (buffer.length <= BACKUP_MAX_INLINE_BYTES) {
        return { ok: true, fileName: meta.fileName, sizeBytes: buffer.length, content: buffer.toString('utf8'), url: null, requestedBy: actor.uid };
      }
    } catch (err) {
      console.error('Backup download failed:', err);
      fail('internal', 'BACKUP_DOWNLOAD_FAILED', 'Could not read the backup archive from storage');
    }
  }

  try {
    const [url] = await file.getSignedUrl({
      action: 'read',
      expires: Date.now() + 10 * 60 * 1000,
      responseType: 'application/json',
    });
    return { ok: true, fileName: meta.fileName, sizeBytes: meta.sizeBytes || 0, url, requestedBy: actor.uid, inline: false };
  } catch (signErr) {
    console.error('Signed URL generation failed:', signErr);
    fail('resource-exhausted', 'BACKUP_TOO_LARGE', 'This backup is too large for in-browser download and a signed link could not be created.');
  }
  return { ok: false };
});

exports._toPlain = toPlain;
