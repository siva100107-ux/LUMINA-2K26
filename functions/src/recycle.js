'use strict';

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { db, auth, FieldValue, Timestamp } = require('./db');
const { ACTIVITY, TIMEZONE, REGION } = require('./constants');
const { fail, requireString, istParts, generateAccessCode, hashAccessCode } = require('./util');
const {
  requireSuperAdmin,
  getResultsState,
  assertNotLocked,
  markResultsDirty,
  recomputeAllEvents,
  logActivity,
  activityData,
  notificationData,
} = require('./state');
const { callable } = require('./http');

async function ensureNameFree(collection, nameLower, id, label) {
  const dup = await db.collection(collection).where('nameLower', '==', nameLower).limit(1).get();
  if (!dup.empty && dup.docs[0].id !== id) {
    fail('already-exists', 'DUPLICATE_NAME', `A ${label} named "${dup.docs[0].data().name}" already exists. Rename it before restoring.`);
  }
}

async function requireAuthUser(uid) {
  try {
    return await auth.getUser(uid);
  } catch (err) {
    if (err && err.code === 'auth/user-not-found') {
      fail('failed-precondition', 'AUTH_ACCOUNT_MISSING', 'The sign-in account for this record no longer exists, so it cannot be restored');
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// RESTORE FROM RECYCLE BIN (Super Admin only)
// ---------------------------------------------------------------------------
exports.restoreRecycleItem = callable(async (request) => {
  const actor = await requireSuperAdmin(request);
  const id = requireString((request.data || {}).id, 'id', { min: 1, max: 200 });
  const recycleRef = db.doc(`recycleBin/${id}`);
  const recycleSnap = await recycleRef.get();
  if (!recycleSnap.exists) fail('not-found', 'NOT_FOUND', 'Recycle Bin record not found');
  const item = recycleSnap.data();
  const data = item.data || {};
  const cascade = item.cascade || {};
  const targetId = data.id || data.uid;
  if (!targetId) fail('failed-precondition', 'VALIDATION', 'Recycle Bin record is incomplete');
  const now = new Date();
  const stamp = istParts(now);

  if (item.type === 'team') {
    const results = await getResultsState();
    assertNotLocked(results);
    const existingTeam = await db.doc(`teams/${targetId}`).get();
    if (existingTeam.exists) fail('already-exists', 'ALREADY_EXISTS', 'A team with this ID already exists');
    await ensureNameFree('teams', data.nameLower || String(data.name).toLowerCase(), targetId, 'team');
    const eventRefs = (cascade.scores || []).map((s) => db.doc(`events/${s.eventId}`));
    const eventSnaps = eventRefs.length ? await db.getAll(...eventRefs) : [];
    const eventIds = new Set(eventSnaps.filter((s) => s.exists).map((s) => s.id));
    const restorableScores = (cascade.scores || []).filter((s) => eventIds.has(s.eventId));

    const batch = db.batch();
    batch.set(db.doc(`teams/${targetId}`), {
      ...data,
      nameLower: data.nameLower || String(data.name).toLowerCase(),
      updatedAt: FieldValue.serverTimestamp(),
      restoredAt: FieldValue.serverTimestamp(),
      restoredBy: actor.uid,
    });
    for (const score of restorableScores) {
      const { id: scoreDocId, ...scoreData } = score;
      batch.set(db.doc(`scores/${scoreDocId}`), {
        ...scoreData,
        id: scoreDocId,
        updatedAt: FieldValue.serverTimestamp(),
        restoredAt: FieldValue.serverTimestamp(),
      });
    }
    batch.delete(recycleRef);
    batch.set(db.collection('activityLogs').doc(), activityData(actor, {
      type: ACTIVITY.RECYCLE_RESTORE,
      description: `Restored team "${data.name}" from Recycle Bin (${restorableScores.length} score record(s) restored)`,
      recordId: targetId,
      meta: { recycleId: id, type: 'team', scoresRestored: restorableScores.length },
      date: now,
    }));
    await batch.commit();
    await recomputeAllEvents();
    if (results && results.published) await markResultsDirty();
    return { ok: true, type: 'team', id: targetId };
  }

  if (item.type === 'event') {
    const results = await getResultsState();
    assertNotLocked(results);
    const existingEvent = await db.doc(`events/${targetId}`).get();
    if (existingEvent.exists) fail('already-exists', 'ALREADY_EXISTS', 'An event with this ID already exists');
    await ensureNameFree('events', data.nameLower || String(data.name).toLowerCase(), targetId, 'event');
    const teamRefs = (cascade.scores || []).map((s) => db.doc(`teams/${s.teamId}`));
    const teamSnaps = teamRefs.length ? await db.getAll(...teamRefs) : [];
    const teamIds = new Set(teamSnaps.filter((s) => s.exists).map((s) => s.id));
    const restorableScores = (cascade.scores || []).filter((s) => teamIds.has(s.teamId));

    const existingJudge = data.judgeId ? await db.doc(`judges/${data.judgeId}`).get() : null;
    const batch = db.batch();
    batch.set(db.doc(`events/${targetId}`), {
      ...data,
      nameLower: data.nameLower || String(data.name).toLowerCase(),
      judgeId: existingJudge && existingJudge.exists ? data.judgeId : null,
      updatedAt: FieldValue.serverTimestamp(),
      restoredAt: FieldValue.serverTimestamp(),
      restoredBy: actor.uid,
    });
    for (const score of restorableScores) {
      const { id: scoreDocId, ...scoreData } = score;
      batch.set(db.doc(`scores/${scoreDocId}`), {
        ...scoreData,
        id: scoreDocId,
        updatedAt: FieldValue.serverTimestamp(),
        restoredAt: FieldValue.serverTimestamp(),
      });
    }
    batch.delete(recycleRef);
    batch.set(db.collection('activityLogs').doc(), activityData(actor, {
      type: ACTIVITY.RECYCLE_RESTORE,
      description: `Restored event "${data.name}" from Recycle Bin (${restorableScores.length} score record(s) restored)`,
      recordId: targetId,
      meta: { recycleId: id, type: 'event', scoresRestored: restorableScores.length },
      date: now,
    }));
    await batch.commit();
    await recomputeAllEvents();
    if (results && results.published) await markResultsDirty();
    return { ok: true, type: 'event', id: targetId };
  }

  if (item.type === 'judge') {
    const results = await getResultsState();
    assertNotLocked(results);
    const existingJudge = await db.doc(`judges/${targetId}`).get();
    if (existingJudge.exists) fail('already-exists', 'ALREADY_EXISTS', 'A judge with this ID already exists');
    // Passwordless judges only need an Auth user for server-issued custom
    // tokens; recreate it when missing instead of blocking the restore.
    try {
      const user = await auth.getUser(targetId);
      if (user.disabled) await auth.updateUser(targetId, { disabled: false });
    } catch (err) {
      if (err && err.code === 'auth/user-not-found') {
        try {
          await auth.createUser({ uid: targetId, displayName: data.name || '' });
        } catch (e2) {
          if (!e2 || e2.code !== 'auth/uid-already-exists') throw e2;
        }
      } else {
        throw err;
      }
    }

    // Bump the access version so every previously issued Judge session stays
    // invalid after restore. Legacy records without an access hash receive a
    // fresh one-time code returned to the Super Admin.
    let accessCode = null;
    let accessSalt = data.accessSalt || null;
    let accessHash = data.accessHash || null;
    if (!accessSalt || !accessHash) {
      accessCode = generateAccessCode();
      const hashed = hashAccessCode(accessCode);
      accessSalt = hashed.accessSalt;
      accessHash = hashed.accessHash;
    }
    const accessVersion = (Number.isInteger(data.accessVersion) ? data.accessVersion : 1) + 1;

    const eventIds = Array.isArray(cascade.eventIds) ? cascade.eventIds : [];
    const eventSnaps = eventIds.length ? await db.getAll(...eventIds.map((eid) => db.doc(`events/${eid}`))) : [];
    const batch = db.batch();
    batch.set(db.doc(`judges/${targetId}`), {
      ...data,
      active: true,
      accessSalt,
      accessHash,
      accessVersion,
      updatedAt: FieldValue.serverTimestamp(),
      restoredAt: FieldValue.serverTimestamp(),
      restoredBy: actor.uid,
    });
    let reassigned = 0;
    for (const evSnap of eventSnaps) {
      if (evSnap.exists && !evSnap.data().judgeId) {
        batch.update(evSnap.ref, { judgeId: targetId, updatedAt: FieldValue.serverTimestamp(), version: (evSnap.data().version || 1) + 1 });
        reassigned += 1;
      }
    }
    batch.delete(recycleRef);
    batch.set(db.collection('activityLogs').doc(), activityData(actor, {
      type: ACTIVITY.RECYCLE_RESTORE,
      description: `Restored Judge "${data.name}" (${data.departmentId || data.judgeId || targetId}) from Recycle Bin; re-assigned to ${reassigned} event(s)`,
      recordId: targetId,
      meta: { recycleId: id, type: 'judge', reassignedEvents: reassigned },
      date: now,
    }));
    await batch.commit();
    return {
      ok: true,
      type: 'judge',
      id: targetId,
      reassignedEvents: reassigned,
      ...(accessCode ? {
        accessCode,
        judgeId: data.judgeId || '',
        departmentId: data.departmentId || '',
        name: data.name || '',
      } : {}),
    };
  }

  if (item.type === 'admin') {
    const existingAdmin = await db.doc(`admins/${targetId}`).get();
    if (existingAdmin.exists) fail('already-exists', 'ALREADY_EXISTS', 'An admin with this ID already exists');
    await requireAuthUser(targetId);
    await auth.updateUser(targetId, { disabled: false });

    const batch = db.batch();
    batch.set(db.doc(`admins/${targetId}`), {
      ...data,
      active: true,
      updatedAt: FieldValue.serverTimestamp(),
      restoredAt: FieldValue.serverTimestamp(),
      restoredBy: actor.uid,
    });
    batch.delete(recycleRef);
    batch.set(db.collection('activityLogs').doc(), activityData(actor, {
      type: ACTIVITY.RECYCLE_RESTORE,
      description: `Restored Normal Admin "${data.adminId}" (${data.fullName || data.name || ''}) from Recycle Bin`,
      recordId: targetId,
      meta: { recycleId: id, type: 'admin' },
      date: now,
    }));
    await batch.commit();
    return { ok: true, type: 'admin', id: targetId };
  }

  fail('invalid-argument', 'VALIDATION', 'Unsupported Recycle Bin record type');
});

// ---------------------------------------------------------------------------
// PERMANENT DELETE (Super Admin only). Removes the Recycle Bin record and the
// associated sign-in account for judges/admins. Audit history is preserved.
// ---------------------------------------------------------------------------
exports.permanentDeleteRecycleItem = callable(async (request) => {
  const actor = await requireSuperAdmin(request);
  const id = requireString((request.data || {}).id, 'id', { min: 1, max: 200 });
  const recycleRef = db.doc(`recycleBin/${id}`);
  const recycleSnap = await recycleRef.get();
  if (!recycleSnap.exists) fail('not-found', 'NOT_FOUND', 'Recycle Bin record not found');
  const item = recycleSnap.data();
  const data = item.data || {};
  const targetId = data.id || data.uid || '';

  if (item.type === 'judge' || item.type === 'admin') {
    if (targetId) {
      try {
        await auth.deleteUser(targetId);
      } catch (err) {
        if (!err || err.code !== 'auth/user-not-found') throw err;
      }
    }
  }
  const now = new Date();
  await recycleRef.delete();
  await logActivity(actor, {
    type: ACTIVITY.RECYCLE_PERMANENT_DELETE,
    description: `Permanently deleted ${item.type} "${item.name}" from Recycle Bin`,
    recordId: targetId || id,
    meta: { recycleId: id, type: item.type, name: item.name },
    date: now,
  });
  return { ok: true, id, type: item.type };
});

// ---------------------------------------------------------------------------
// AUTOMATIC PURGE of expired Recycle Bin records (after 30 days).
// Safeguard: a record is only purged if a successful backup was created AFTER
// it was deleted. Otherwise it is retained and the skip is logged.
// ---------------------------------------------------------------------------
exports.purgeExpiredRecycleBin = onSchedule(
  { schedule: 'every day 03:15', timeZone: TIMEZONE, region: REGION, retryCount: 1 },
  async () => {
    const now = new Date();
    const expiredSnap = await db
      .collection('recycleBin')
      .where('expiresAt', '<=', Timestamp.fromMillis(now.getTime()))
      .limit(100)
      .get();
    if (expiredSnap.empty) return;

    // Find the most recent successful backup.
    const recentBackups = await db.collection('backups').orderBy('createdAt', 'desc').limit(30).get();
    let lastSuccessMs = 0;
    recentBackups.forEach((doc) => {
      const b = doc.data();
      if (!lastSuccessMs && b.status === 'success' && b.createdAt && b.createdAt.toMillis) {
        lastSuccessMs = b.createdAt.toMillis();
      }
    });

    let purged = 0;
    let skipped = 0;
    const stamp = istParts(now);
    for (const doc of expiredSnap.docs) {
      const item = doc.data();
      const deletedAtMs = item.deletedAt && item.deletedAt.toMillis ? item.deletedAt.toMillis() : 0;
      if (!(lastSuccessMs > deletedAtMs)) {
        skipped += 1;
        continue;
      }
      if (item.type === 'judge' || item.type === 'admin') {
        const uid = (item.data || {}).uid;
        if (uid) {
          try {
            await auth.deleteUser(uid);
          } catch (err) {
            if (!err || err.code !== 'auth/user-not-found') {
              skipped += 1;
              continue;
            }
          }
        }
      }
      await doc.ref.delete();
      purged += 1;
      await db.collection('activityLogs').add({
        type: ACTIVITY.RECYCLE_PURGE,
        description: `Auto-purged expired ${item.type} "${item.name}" from Recycle Bin after retention period`,
        recordId: (item.data || {}).id || (item.data || {}).uid || doc.id,
        meta: { recycleId: doc.id, type: item.type, name: item.name },
        actorUid: 'system',
        actorId: 'system',
        actorRole: 'system',
        actorName: 'Scheduled cleanup',
        date: stamp.date,
        time: stamp.time,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    if (skipped > 0) {
      await db.collection('activityLogs').add({
        type: ACTIVITY.RECYCLE_PURGE,
        description: `Skipped auto-purge of ${skipped} expired Recycle Bin record(s): no successful backup newer than their deletion. Run a backup to allow cleanup.`,
        recordId: null,
        meta: { purged, skipped, lastSuccessfulBackupAt: lastSuccessMs || null },
        actorUid: 'system',
        actorId: 'system',
        actorRole: 'system',
        actorName: 'Scheduled cleanup',
        date: stamp.date,
        time: stamp.time,
        createdAt: FieldValue.serverTimestamp(),
      });
      await db.collection('notifications').add(notificationData({
        type: 'recycle_purge_skipped',
        title: 'Recycle Bin cleanup skipped',
        message: `${skipped} expired record(s) were kept because no newer successful backup exists.`,
        skipped,
        purged,
      }, now));
    }
  }
);
