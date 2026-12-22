'use strict';

const { db, auth, FieldValue } = require('./db');
const { ACTIVITY } = require('./constants');
const {
  fail,
  requireString,
  normalizeDepartmentId,
  departmentIdKey,
  publicJudge,
  generateAccessCode,
  hashAccessCode,
} = require('./util');
const { requireAdmin, getResultsState, assertNotLocked, logActivity, markResultsDirty, activityData } = require('./state');
const { callable } = require('./http');
const { recycleEntry, newRecycleRef } = require('./recycleCore');

// Passwordless Judge identities: judges never sign in with an e-mail/password.
// Each profile is keyed by an internal Firebase UID (the judges/{uid} document
// ID) and has a 6-digit access code hashed with scrypt. Admins only enter the
// Judge's Name and Department ID; the plaintext access code is returned ONCE
// and never stored.

function judgeIdentifier(judge) {
  return (judge && (judge.departmentId || judge.judgeId)) || '';
}

async function assertDepartmentIdUnique(departmentId, excludeUid = null) {
  const wanted = departmentIdKey(departmentId);
  const snap = await db.collection('judges').get();
  for (const doc of snap.docs) {
    if (doc.id === excludeUid) continue;
    const d = doc.data() || {};
    const existing = departmentIdKey(d.departmentIdLower || d.departmentId || '');
    if (existing && existing === wanted) {
      fail('already-exists', 'DEPARTMENT_ID_TAKEN', 'This Department ID is already in use');
    }
  }
}

async function createJudgeAuthUser(uid, displayName) {
  try {
    await auth.createUser({ uid, displayName });
  } catch (err) {
    if (err && (err.code === 'auth/uid-already-exists' || err.code === 'auth/email-already-exists')) {
      return;
    }
    throw err;
  }
}

async function tryUpdateAuthUser(uid, properties) {
  try {
    await auth.updateUser(uid, properties);
  } catch (err) {
    if (err && err.code === 'auth/user-not-found') return;
    console.warn('Judge auth user update skipped:', err && err.code);
  }
}

async function tryRevokeJudgeTokens(uid) {
  try {
    await auth.revokeRefreshTokens(uid);
  } catch (_) {
    /* non-fatal: access version + active flag enforce revocation server-side */
  }
}

exports.createJudge = callable(async (request) => {
  const actor = await requireAdmin(request, 'judges');
  const data = request.data || {};
  const name = requireString(data.name, 'name', { min: 2, max: 80 });
  const departmentId = normalizeDepartmentId(data.departmentId, 'departmentId');

  await assertDepartmentIdUnique(departmentId);

  const judgeRef = db.collection('judges').doc();
  const uid = judgeRef.id;
  await createJudgeAuthUser(uid, name);

  const accessCode = generateAccessCode();
  const { accessSalt, accessHash } = hashAccessCode(accessCode);

  try {
    const nowTs = FieldValue.serverTimestamp();
    await judgeRef.set({
      uid,
      name,
      departmentId,
      departmentIdLower: departmentIdKey(departmentId),
      active: true,
      accessSalt,
      accessHash,
      accessVersion: 1,
      createdAt: nowTs,
      updatedAt: nowTs,
      createdBy: actor.uid,
      version: 1,
    });
    await logActivity(actor, {
      type: ACTIVITY.JUDGE_CREATE,
      description: `Created Judge "${name}" (${departmentId}) with a one-time access code`,
      recordId: uid,
      meta: { uid, departmentId, name },
    });
  } catch (err) {
    try { await judgeRef.delete(); } catch (_) { /* ignore */ }
    try { await auth.deleteUser(uid); } catch (_) { /* ignore */ }
    throw err;
  }
  // The plaintext code is shown to the Admin once and stored only as a hash.
  return { uid, name, departmentId, accessCode };
});

exports.updateJudge = callable(async (request) => {
  const actor = await requireAdmin(request, 'judges');
  const data = request.data || {};
  const uid = requireString(data.uid, 'uid', { min: 1, max: 128 });
  const snap = await db.doc(`judges/${uid}`).get();
  if (!snap.exists) fail('not-found', 'NOT_FOUND', 'Judge not found');
  const current = snap.data();
  const updates = {};
  const parts = [];
  let activityType = ACTIVITY.JUDGE_EDIT;

  if (data.name !== undefined) {
    const name = requireString(data.name, 'name', { min: 2, max: 80 });
    if (name !== current.name) {
      updates.name = name;
      parts.push(`name -> "${name}"`);
      await tryUpdateAuthUser(uid, { displayName: name });
    }
  }
  if (data.departmentId !== undefined) {
    const departmentId = normalizeDepartmentId(data.departmentId, 'departmentId');
    if (departmentId !== (current.departmentId || '')) {
      await assertDepartmentIdUnique(departmentId, uid);
      updates.departmentId = departmentId;
      updates.departmentIdLower = departmentIdKey(departmentId);
      parts.push(`Department ID "${judgeIdentifier(current) || '-'}" -> "${departmentId}"`);
    }
  }
  if (data.active !== undefined) {
    if (typeof data.active !== 'boolean') fail('invalid-argument', 'VALIDATION', 'active must be true or false');
    const wasActive = current.active !== false;
    if (data.active !== wasActive) {
      updates.active = data.active;
      if (data.active === false) {
        // Invalidate every existing Judge session immediately.
        updates.accessVersion = (Number.isInteger(current.accessVersion) ? current.accessVersion : 1) + 1;
        activityType = ACTIVITY.JUDGE_DEACTIVATE;
        parts.push('deactivated');
        await tryUpdateAuthUser(uid, { disabled: true });
        await tryRevokeJudgeTokens(uid);
      } else {
        activityType = ACTIVITY.JUDGE_ACTIVATE;
        parts.push('activated');
        await tryUpdateAuthUser(uid, { disabled: false });
      }
    }
  }
  if (!parts.length) {
    return {
      ok: true,
      changed: false,
      uid,
      name: current.name || '',
      departmentId: current.departmentId || '',
      judgeId: current.judgeId || '',
      active: current.active !== false,
    };
  }
  updates.updatedAt = FieldValue.serverTimestamp();
  updates.updatedBy = actor.uid;
  updates.version = (current.version || 1) + 1;
  await db.doc(`judges/${uid}`).update(updates);
  await logActivity(actor, {
    type: activityType,
    description: `Updated Judge "${current.name}" (${judgeIdentifier(current) || '-'}): ${parts.join('; ')}`,
    recordId: uid,
    meta: { changes: parts },
  });
  return {
    ok: true,
    changed: true,
    uid,
    name: updates.name || current.name || '',
    departmentId: updates.departmentId || current.departmentId || '',
    judgeId: current.judgeId || '',
    active: updates.active !== undefined ? updates.active : current.active !== false,
  };
});

// Generates a fresh access code for the Judge. The previous code stops working
// and all existing Judge sessions are invalidated immediately.
exports.resetJudgeAccessCode = callable(async (request) => {
  const actor = await requireAdmin(request, 'judges');
  const data = request.data || {};
  const uid = requireString(data.uid, 'uid', { min: 1, max: 128 });
  const snap = await db.doc(`judges/${uid}`).get();
  if (!snap.exists) fail('not-found', 'NOT_FOUND', 'Judge not found');
  const current = snap.data();
  const accessCode = generateAccessCode();
  const { accessSalt, accessHash } = hashAccessCode(accessCode);
  const nextVersion = (Number.isInteger(current.accessVersion) ? current.accessVersion : 1) + 1;
  await db.doc(`judges/${uid}`).update({
    accessSalt,
    accessHash,
    accessVersion: nextVersion,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid,
  });
  await tryRevokeJudgeTokens(uid);
  await logActivity(actor, {
    type: ACTIVITY.JUDGE_ACCESS_RESET,
    description: `Generated a new access code for Judge "${current.name}" (${judgeIdentifier(current) || '-'}); previous sessions invalidated`,
    recordId: uid,
  });
  return {
    ok: true,
    uid,
    name: current.name || '',
    departmentId: current.departmentId || '',
    judgeId: current.judgeId || '',
    accessCode,
  };
});

exports.deleteJudge = callable(async (request) => {
  const actor = await requireAdmin(request, 'judges');
  const uid = requireString((request.data || {}).uid, 'uid', { min: 1, max: 128 });
  const judgeRef = db.doc(`judges/${uid}`);
  const judgeSnap = await judgeRef.get();
  if (!judgeSnap.exists) fail('not-found', 'NOT_FOUND', 'Judge not found');
  const judge = judgeSnap.data();

  const results = await getResultsState();
  assertNotLocked(results);

  const assignedSnap = await db.collection('events').where('judgeId', '==', uid).get();
  const eventIds = assignedSnap.docs.map((d) => d.id);
  const now = new Date();
  const recycleRef = newRecycleRef();
  const batch = db.batch();
  batch.set(recycleRef, recycleEntry({
    type: 'judge',
    name: `${judge.name} (${judgeIdentifier(judge) || uid})`,
    data: judge,
    cascade: { eventIds },
    actor,
    now,
  }));
  batch.delete(judgeRef);
  for (const evDoc of assignedSnap.docs) {
    batch.update(evDoc.ref, { judgeId: null, updatedAt: FieldValue.serverTimestamp(), version: (evDoc.data().version || 1) + 1 });
  }
  batch.set(db.collection('activityLogs').doc(), activityData(actor, {
    type: ACTIVITY.JUDGE_DELETE,
    description: `Deleted Judge "${judge.name}" (${judgeIdentifier(judge) || uid}); unassigned from ${eventIds.length} event(s); moved to Recycle Bin`,
    recordId: uid,
    meta: { eventIds, departmentId: judge.departmentId || '' },
  }));
  await batch.commit();
  await tryUpdateAuthUser(uid, { disabled: true });
  await tryRevokeJudgeTokens(uid);
  if (results && results.published) await markResultsDirty();
  return { ok: true, recycleId: recycleRef.id, unassignedEvents: eventIds.length };
});

// Helper used by other modules to serialize a judge profile safely.
exports.toPublicJudge = publicJudge;
