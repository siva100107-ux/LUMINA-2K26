'use strict';

const { db, FieldValue } = require('./db');
const { ACTIVITY, scoreId: makeScoreId } = require('./constants');
const { fail, requireString, clampString, validateMarks, istParts } = require('./util');
const {
  requireActor,
  requireAdmin,
  hasPermission,
  getSettings,
  logActivity,
  notificationData,
  recomputeEvent,
} = require('./state');
const { callable } = require('./http');

// ---------------------------------------------------------------------------
// Judge: save a score for a team in an event assigned to them.
// - Only the assigned Judge may score the event.
// - Saved scores are immutable for judges (duplicate submission is rejected).
// - Every save is atomic: score + history + notification + event progress.
// ---------------------------------------------------------------------------
exports.saveScore = callable(async (request) => {
  const actor = await requireActor(request);
  if (actor.kind !== 'judge') {
    fail('permission-denied', 'JUDGE_ONLY', 'Only the assigned Judge can enter scores');
  }
  const data = request.data || {};
  const eventId = requireString(data.eventId, 'eventId', { min: 1, max: 128 });
  const teamId = requireString(data.teamId, 'teamId', { min: 1, max: 128 });
  const settings = await getSettings();
  if (settings.judgingOpen !== true) {
    fail('failed-precondition', 'JUDGING_CLOSED', 'Judging is currently closed. Please wait until the Admin opens judging.');
  }
  const marks = validateMarks(data.marks, settings.allowDecimals === true);

  const uid = actor.uid;
  const judgeName = actor.profile.name || '';
  const judgeDepartmentId = actor.profile.departmentId || '';
  const judgeLoginId = judgeDepartmentId || actor.profile.judgeId || '';
  const now = new Date();
  const stamp = istParts(now);

  const scoreRef = db.doc(`scores/${makeScoreId(eventId, teamId)}`);
  const eventRef = db.doc(`events/${eventId}`);
  const teamRef = db.doc(`teams/${teamId}`);
  const resultsRef = db.doc(`finalResults/current`);

  const result = await db.runTransaction(async (tx) => {
    const [eventSnap, teamSnap, existingSnap, resultsSnap] = await tx.getAll(eventRef, teamRef, scoreRef, resultsRef);
    if (!eventSnap.exists) fail('not-found', 'NOT_FOUND', 'Event not found');
    if (!teamSnap.exists) fail('not-found', 'NOT_FOUND', 'Team not found');
    const event = eventSnap.data();
    if (event.judgeId !== uid) {
      fail('permission-denied', 'EVENT_NOT_ASSIGNED', 'You are not the assigned Judge for this event');
    }
    if (event.active === false) {
      fail('failed-precondition', 'EVENT_INACTIVE', 'This event is inactive and cannot accept scores');
    }
    if (existingSnap.exists) {
      fail('already-exists', 'ALREADY_SCORED', 'This team already has a saved score for this event. Judges cannot edit saved scores.');
    }
    const results = resultsSnap.exists ? resultsSnap.data() : null;
    if (results && results.locked === true) {
      fail('failed-precondition', 'RESULTS_LOCKED', 'Final results are locked. Scoring is frozen.');
    }

    const teamCount = Number.isFinite(event.teamCount) ? event.teamCount : 0;
    const prevScored = Number.isFinite(event.scoredCount) ? event.scoredCount : 0;
    const scoredCount = prevScored + 1;
    const completed = teamCount > 0 && scoredCount >= teamCount;
    const teamName = teamSnap.data().name;

    tx.set(scoreRef, {
      id: scoreRef.id,
      eventId,
      teamId,
      marks,
      judgeId: uid,
      judgeName,
      judgeDepartmentId,
      judgeLoginId,
      version: 1,
      createdBy: uid,
      createdByName: judgeName,
      updatedBy: uid,
      updatedByName: judgeName,
      updatedByRole: 'judge',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    tx.update(eventRef, {
      scoredCount,
      completed,
      completedAt: completed ? FieldValue.serverTimestamp() : null,
      updatedAt: FieldValue.serverTimestamp(),
    });

    tx.set(db.collection('scoreHistory').doc(), {
      scoreId: scoreRef.id,
      eventId,
      eventName: event.name,
      teamId,
      teamName,
      previousMarks: null,
      newMarks: marks,
      action: 'judge_save',
      actorUid: uid,
      actorId: judgeLoginId,
      actorName: judgeName,
      actorRole: 'judge',
      reason: '',
      scoreVersionBefore: 0,
      scoreVersionAfter: 1,
      releaseVersion: results && results.published ? results.version : null,
      date: stamp.date,
      time: stamp.time,
      createdAt: FieldValue.serverTimestamp(),
    });

    tx.set(db.collection('notifications').doc(), notificationData({
      type: 'score_saved',
      judgeId: judgeLoginId,
      judgeUid: uid,
      judgeName,
      judgeDepartmentId,
      eventId,
      eventName: event.name,
      teamId,
      teamName,
      marks,
      scoreId: scoreRef.id,
      title: 'Score saved',
      message: `${judgeName}${judgeLoginId ? ` (${judgeLoginId})` : ''} saved ${marks} marks for ${teamName} in ${event.name}`,
    }, now));

    if (results && results.published === true) {
      tx.update(resultsRef, { needsRepublish: true, dirtyAt: FieldValue.serverTimestamp() });
    }

    return {
      ok: true,
      scoreId: scoreRef.id,
      marks,
      eventCompleted: completed,
      scoredCount,
      teamCount,
    };
  });

  // Recompute the event counters from the actual team and score documents so
  // completion can never drift because of cached counters or orphaned scores.
  let progress = null;
  try {
    progress = await recomputeEvent(eventId);
  } catch (err) {
    console.warn('saveScore: event progress recompute skipped:', err && err.message);
  }
  if (progress) {
    result.eventCompleted = progress.completed;
    result.scoredCount = progress.scoredCount;
    result.teamCount = progress.teamCount;
  }
  return result;
});

// ---------------------------------------------------------------------------
// Edit a saved score.
//  * Before Final Results are released: an Admin with "scores" permission may
//    edit any saved score (Super Admin always). Judges may never edit.
//  * After Final Results are released: ONLY the Admin who released the current
//    version or the Super Admin may correct scores. Each correction marks the
//    results as needing re-release.
//  * Locked results reject every edit.
//  * Optimistic concurrency: if `expectedVersion` is stale and
//    `confirmOverwrite` is not true, the transaction aborts with a conflict
//    payload containing the latest saved score. No silent overwrites.
// ---------------------------------------------------------------------------
exports.editScore = callable(async (request) => {
  const actor = await requireActor(request);
  const data = request.data || {};
  const scoreIdInput = requireString(data.scoreId, 'scoreId', { min: 1, max: 200 });
  const reason = clampString(data.reason, 240);
  const confirmOverwrite = data.confirmOverwrite === true;
  if (!Number.isInteger(data.expectedVersion) || data.expectedVersion < 1) {
    fail('invalid-argument', 'VALIDATION', 'expectedVersion is required for conflict-safe editing');
  }
  const expectedVersion = data.expectedVersion;
  const settings = await getSettings();
  const marks = validateMarks(data.marks, settings.allowDecimals === true);

  const scoreRef = db.doc(`scores/${scoreIdInput}`);
  const resultsRef = db.doc(`finalResults/current`);
  const now = new Date();
  const stamp = istParts(now);

  const outcome = await db.runTransaction(async (tx) => {
    const [scoreSnap, resultsSnap] = await tx.getAll(scoreRef, resultsRef);
    if (!scoreSnap.exists) fail('not-found', 'SCORE_NOT_FOUND', 'Score record not found');
    const currentScore = scoreSnap.data();
    const results = resultsSnap.exists ? resultsSnap.data() : null;
    const postRelease = !!(results && results.published === true);

    if (results && results.locked === true) {
      fail('failed-precondition', 'RESULTS_LOCKED', 'Final results are locked. Unlock them before correcting scores.');
    }

    // Judges can never edit a saved score. Only an authorized Admin can edit
    // (before release) or the releasing Admin / Super Admin (after release).
    if (actor.kind !== 'admin') {
      fail('permission-denied', 'FORBIDDEN', 'Judges cannot edit saved scores');
    }
    if (postRelease) {
      if (results.releasedByUid !== actor.uid && actor.role !== 'super') {
        fail('permission-denied', 'ONLY_RELEASER', 'Only the Admin who released the Final Results (or the Super Admin) can correct scores');
      }
    } else if (!hasPermission(actor, 'scores')) {
      fail('permission-denied', 'FORBIDDEN', 'Missing "scores" permission', { permission: 'scores' });
    }

    const latestVersion = Number.isInteger(currentScore.version) ? currentScore.version : 1;
    if (latestVersion !== expectedVersion && confirmOverwrite !== true) {
      return {
        conflict: true,
        latest: {
          scoreId: scoreIdInput,
          marks: currentScore.marks,
          version: latestVersion,
          updatedAt: currentScore.updatedAt || null,
          updatedByName: currentScore.updatedByName || '',
          updatedByRole: currentScore.updatedByRole || '',
        },
      };
    }

    // The event and team may have been renamed since the score was saved.
    const eventSnap = await tx.get(db.doc(`events/${currentScore.eventId}`));
    const teamSnap = await tx.get(db.doc(`teams/${currentScore.teamId}`));

    const newVersion = latestVersion + 1;
    const action = postRelease ? 'correction' : 'admin_edit';
    const actorName = actor.profile.fullName || actor.profile.name || '';
    const actorLogin = actor.profile.adminId || actor.profile.departmentId || actor.profile.judgeId || actor.uid;
    const eventName = eventSnap.exists ? eventSnap.data().name : (currentScore.eventName || '');
    const teamName = teamSnap.exists ? teamSnap.data().name : (currentScore.teamName || '');

    tx.update(scoreRef, {
      marks,
      version: newVersion,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
      updatedByName: actorName,
      updatedByRole: actor.role,
    });

    tx.set(db.collection('scoreHistory').doc(), {
      scoreId: scoreIdInput,
      eventId: currentScore.eventId,
      eventName,
      teamId: currentScore.teamId,
      teamName,
      previousMarks: currentScore.marks,
      newMarks: marks,
      action,
      actorUid: actor.uid,
      actorId: actorLogin,
      actorName,
      actorRole: actor.role,
      reason,
      scoreVersionBefore: latestVersion,
      scoreVersionAfter: newVersion,
      releaseVersion: postRelease ? results.version : null,
      date: stamp.date,
      time: stamp.time,
      createdAt: FieldValue.serverTimestamp(),
    });

    tx.set(db.collection('activityLogs').doc(), {
      type: postRelease ? ACTIVITY.FINAL_RESULTS_CORRECTION : ACTIVITY.SCORE_EDIT,
      description: postRelease
        ? `Corrected score for ${teamName} in ${eventName}: ${currentScore.marks} -> ${marks} (${actorLogin})`
        : `Edited score for ${teamName} in ${eventName}: ${currentScore.marks} -> ${marks}`,
      recordId: scoreIdInput,
      meta: { eventId: currentScore.eventId, teamId: currentScore.teamId, previousMarks: currentScore.marks, newMarks: marks, reason, releaseVersion: postRelease ? results.version : null },
      actorUid: actor.uid,
      actorId: actorLogin,
      actorRole: actor.role,
      actorName,
      date: stamp.date,
      time: stamp.time,
      createdAt: FieldValue.serverTimestamp(),
    });

    if (postRelease) {
      tx.update(resultsRef, {
        needsRepublish: true,
        correctionsSinceRelease: (results.correctionsSinceRelease || 0) + 1,
        dirtyAt: FieldValue.serverTimestamp(),
      });
    }

    return {
      conflict: false,
      ok: true,
      scoreId: scoreIdInput,
      marks,
      previousMarks: currentScore.marks,
      version: newVersion,
      action,
      needsReapproval: postRelease,
    };
  });

  return outcome;
});

// ---------------------------------------------------------------------------
// Notification read-state (per Admin, stored as a readBy array on the doc)
// ---------------------------------------------------------------------------
exports.markNotificationRead = callable(async (request) => {
  const actor = await requireAdmin(request);
  const id = requireString((request.data || {}).id, 'id', { min: 1, max: 200 });
  try {
    await db.doc(`notifications/${id}`).update({ readBy: FieldValue.arrayUnion(actor.uid) });
  } catch (err) {
    if (err && err.code === 5) fail('not-found', 'NOT_FOUND', 'Notification not found');
    throw err;
  }
  return { ok: true };
});

exports.markAllNotificationsRead = callable(async (request) => {
  const actor = await requireAdmin(request);
  const snap = await db.collection('notifications').orderBy('createdAt', 'desc').limit(200).get();
  const unread = snap.docs.filter((d) => !(d.data().readBy || []).includes(actor.uid));
  if (!unread.length) return { ok: true, updated: 0 };
  for (let i = 0; i < unread.length; i += 400) {
    const batch = db.batch();
    unread.slice(i, i + 400).forEach((d) => batch.update(d.ref, { readBy: FieldValue.arrayUnion(actor.uid) }));
    await batch.commit();
  }
  return { ok: true, updated: unread.length };
});

// Exposed for tests / other modules
exports._makeScoreId = makeScoreId;
