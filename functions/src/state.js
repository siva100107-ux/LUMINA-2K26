'use strict';

const { db, FieldValue } = require('./db');
const { DEFAULT_SETTINGS } = require('./constants');
const { fail, normalizePermissions, istParts } = require('./util');

// ---------------------------------------------------------------------------
// Actor resolution — role and permissions are ALWAYS read from Firestore on
// the server. Frontend-supplied roles, permissions or IDs are never trusted.
// ---------------------------------------------------------------------------
async function getActor(uid, token = null) {
  if (!uid) return null;
  const [adminSnap, judgeSnap] = await Promise.all([
    db.doc(`admins/${uid}`).get(),
    db.doc(`judges/${uid}`).get(),
  ]);
  if (adminSnap.exists && adminSnap.data().active !== false) {
    const data = adminSnap.data();
    return {
      uid,
      kind: 'admin',
      role: data.role === 'super' ? 'super' : 'admin',
      profile: {
        ...data,
        uid,
        fullName: data.fullName || data.name || '',
        loginId: data.loginId || data.adminId || '',
        permissions: normalizePermissions(data.permissions, {}) || {},
      },
    };
  }
  if (judgeSnap.exists && judgeSnap.data().active !== false) {
    const data = judgeSnap.data();
    // Judges authenticate only through a server-issued custom token obtained
    // after access-code verification. The token carries the judge's current
    // access version so resetting the access code / deactivating immediately
    // invalidates every previously issued Judge session.
    const currentVersion = Number.isInteger(data.accessVersion) ? data.accessVersion : 1;
    const tokenVersion = token && typeof token.judgeAccessVersion === 'number' ? token.judgeAccessVersion : null;
    if (!token || tokenVersion === null || tokenVersion !== currentVersion) {
      fail('unauthenticated', 'JUDGE_SESSION_EXPIRED', 'Your Judge session is no longer valid. Verify your access code again.');
    }
    return {
      uid,
      kind: 'judge',
      role: 'judge',
      profile: {
        ...data,
        uid,
        loginId: data.loginId || data.departmentId || data.judgeId || uid,
      },
    };
  }
  return null;
}

function actorLabel(actor) {
  if (!actor) return 'Unknown';
  return actor.profile.fullName || actor.profile.name || actor.profile.loginId || actor.uid;
}

function actorLoginId(actor) {
  if (!actor) return 'system';
  return actor.profile.adminId || actor.profile.departmentId || actor.profile.judgeId || actor.profile.loginId || actor.uid;
}

function hasPermission(actor, permission) {
  if (!actor || actor.kind !== 'admin') return false;
  if (actor.role === 'super') return true;
  return actor.profile.permissions[permission] === true;
}

async function requireActor(request) {
  if (!request.auth || !request.auth.uid) {
    fail('unauthenticated', 'AUTH_REQUIRED', 'Sign in is required');
  }
  const actor = await getActor(request.auth.uid, request.auth.token || null);
  if (!actor) {
    fail('permission-denied', 'ACCOUNT_DISABLED', 'This account is not active. Contact the Super Admin.');
  }
  return actor;
}

async function requireAdmin(request, permission = null) {
  const actor = await requireActor(request);
  if (actor.kind !== 'admin') {
    fail('permission-denied', 'FORBIDDEN', 'Admin access is required for this operation');
  }
  if (permission && !hasPermission(actor, permission)) {
    fail('permission-denied', 'FORBIDDEN', `Missing "${permission}" permission`, { permission });
  }
  return actor;
}

async function requireSuperAdmin(request) {
  const actor = await requireAdmin(request);
  if (actor.role !== 'super') {
    fail('permission-denied', 'SUPER_ADMIN_ONLY', 'Only the Super Admin can perform this operation');
  }
  return actor;
}

async function requireJudge(request) {
  const actor = await requireActor(request);
  if (actor.kind !== 'judge') {
    fail('permission-denied', 'JUDGE_ONLY', 'Judge access is required for this operation');
  }
  return actor;
}

// ---------------------------------------------------------------------------
// Competition settings & final-results state
// ---------------------------------------------------------------------------
async function getSettings() {
  const snap = await db.doc('settings/competition').get();
  return { ...DEFAULT_SETTINGS, ...(snap.exists ? snap.data() : {}) };
}

async function getResultsState() {
  const snap = await db.doc('finalResults/current').get();
  return snap.exists ? { ...snap.data(), exists: true } : null;
}

function assertNotLocked(resultsState) {
  if (resultsState && resultsState.locked === true) {
    fail('failed-precondition', 'RESULTS_LOCKED', 'Final results are locked. Unlock them before making changes.');
  }
}

// Marks published final results as needing a re-release after any change to the
// underlying data (score correction, team/event rename, new team, etc.).
async function markResultsDirty() {
  const ref = db.doc('finalResults/current');
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const data = snap.data();
      if (data.published !== true) return false;
      if (data.needsRepublish === true) return false;
      tx.update(ref, { needsRepublish: true, dirtyAt: FieldValue.serverTimestamp() });
      return true;
    });
  } catch (err) {
    console.error('markResultsDirty failed', err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Activity log helpers (append-only, never updated or deleted by the app)
// ---------------------------------------------------------------------------
function activityData(actor, { type, description, recordId = null, meta = null, date = new Date() }) {
  const stamp = istParts(date);
  return {
    type,
    description,
    recordId: recordId || null,
    meta: meta || null,
    actorUid: actor && actor.uid ? actor.uid : 'system',
    actorId: actor && actor.profile ? actorLoginId(actor) : 'system',
    actorRole: actor && actor.role ? actor.role : 'system',
    actorName: actor ? actorLabel(actor) : 'System',
    date: stamp.date,
    time: stamp.time,
    createdAt: FieldValue.serverTimestamp(),
  };
}

function newActivityRef() {
  return db.collection('activityLogs').doc();
}

async function logActivity(actor, details) {
  const ref = db.collection('activityLogs').doc();
  await ref.set(activityData(actor, details));
  return ref.id;
}

// ---------------------------------------------------------------------------
// Notification helpers
// ---------------------------------------------------------------------------
function notificationData(fields, date = new Date()) {
  const stamp = istParts(date);
  return {
    type: 'score_saved',
    title: '',
    message: '',
    readBy: [],
    date: stamp.date,
    time: stamp.time,
    createdAt: FieldValue.serverTimestamp(),
    ...fields,
  };
}

function newNotificationRef() {
  return db.collection('notifications').doc();
}

// ---------------------------------------------------------------------------
// Event completion (0..many teams scored). Queries scores/teams via
// aggregation counts so the logic stays cheap and accurate after team changes.
// ---------------------------------------------------------------------------
async function recomputeAllEvents() {
  const [teamsSnap, eventsSnap, scoresSnap] = await Promise.all([
    db.collection('teams').get(),
    db.collection('events').get(),
    db.collection('scores').select('eventId', 'teamId').get(),
  ]);
  if (eventsSnap.empty) return;
  const teamIds = new Set(teamsSnap.docs.map((d) => d.id));
  const teamCount = teamIds.size;
  const scoredByEvent = new Map();
  // Orphaned score documents (whose team no longer exists) are ignored.
  scoresSnap.forEach((doc) => {
    if (!teamIds.has(doc.get('teamId'))) return;
    const eventId = doc.get('eventId');
    scoredByEvent.set(eventId, (scoredByEvent.get(eventId) || 0) + 1);
  });
  const batch = db.batch();
  eventsSnap.forEach((doc) => {
    const scoredCount = scoredByEvent.get(doc.id) || 0;
    const completed = teamCount > 0 && scoredCount >= teamCount;
    const prev = doc.data();
    batch.update(doc.ref, {
      teamCount,
      scoredCount,
      completed,
      completedAt: completed
        ? (prev.completed && prev.completedAt ? prev.completedAt : FieldValue.serverTimestamp())
        : null,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  await batch.commit();
}

/** Recomputes one event after structural mutations (score cascade, restore). */
async function recomputeEvent(eventId) {
  const eventRef = db.doc(`events/${eventId}`);
  const eventSnap = await eventRef.get();
  if (!eventSnap.exists) return null;
  const [teamsSnap, scoresSnap] = await Promise.all([
    db.collection('teams').get(),
    db.collection('scores').where('eventId', '==', eventId).get(),
  ]);
  const teamIds = new Set(teamsSnap.docs.map((d) => d.id));
  const teamCount = teamIds.size;
  const scoredCount = scoresSnap.docs.filter((d) => teamIds.has(d.data().teamId)).length;
  const completed = teamCount > 0 && scoredCount >= teamCount;
  const prev = eventSnap.data();
  await eventRef.update({
    teamCount,
    scoredCount,
    completed,
    completedAt: completed
      ? (prev.completed && prev.completedAt ? prev.completedAt : FieldValue.serverTimestamp())
      : null,
    updatedAt: FieldValue.serverTimestamp(),
  });
  return { teamCount, scoredCount, completed };
}

module.exports = {
  getActor,
  actorLabel,
  actorLoginId,
  hasPermission,
  requireActor,
  requireAdmin,
  requireSuperAdmin,
  requireJudge,
  getSettings,
  getResultsState,
  assertNotLocked,
  markResultsDirty,
  activityData,
  newActivityRef,
  logActivity,
  notificationData,
  newNotificationRef,
  recomputeAllEvents,
  recomputeEvent,
};
