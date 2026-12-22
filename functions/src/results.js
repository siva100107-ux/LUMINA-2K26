'use strict';

const { db, FieldValue, Timestamp } = require('./db');
const { ACTIVITY } = require('./constants');
const { fail, istParts, buildResultsSnapshot, compareTeamsForDisplay } = require('./util');
const {
  requireActor,
  requireAdmin,
  hasPermission,
  activityData,
} = require('./state');
const { callable } = require('./http');

// ---------------------------------------------------------------------------
// RELEASE FINAL RESULTS
//  - Any active Judge or any Admin with "finalResults" permission (or Super
//    Admin) may release.
//  - Refused until EVERY event has an assigned Judge and EVERY team has a
//    saved score for EVERY event (counted from the actual score records, not
//    from cached counters).
//  - Refused while results are locked, or when the current version is already
//    published with no pending changes.
//  - After a correction (needsRepublish = true) calling this again publishes a
//    NEW version and preserves the previous version in finalResults/current/versions.
// ---------------------------------------------------------------------------
exports.releaseFinalResults = callable(async (request) => {
  const actor = await requireActor(request);
  if (actor.kind === 'admin' && !hasPermission(actor, 'finalResults')) {
    fail('permission-denied', 'FORBIDDEN', 'Missing "finalResults" permission', { permission: 'finalResults' });
  }

  const now = new Date();
  const stamp = istParts(now);
  const currentRef = db.doc('finalResults/current');
  const actorName = actor.profile.fullName || actor.profile.name || '';
  const actorLogin = actor.profile.adminId || actor.profile.departmentId || actor.profile.judgeId || actor.uid;

  const outcome = await db.runTransaction(async (tx) => {
    const currentSnap = await tx.get(currentRef);
    const settingsSnap = await tx.get(db.doc('settings/competition'));
    const teamsSnap = await tx.get(db.collection('teams'));
    const eventsSnap = await tx.get(db.collection('events'));
    const scoresSnap = await tx.get(db.collection('scores'));

    const teams = teamsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const events = eventsSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(compareTeamsForDisplay);
    const scores = scoresSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const settings = settingsSnap.exists ? settingsSnap.data() : {};
    const current = currentSnap.exists ? currentSnap.data() : null;

    if (current && current.locked === true) {
      fail('failed-precondition', 'RESULTS_LOCKED', 'Final results are locked. Unlock them before releasing again.');
    }
    if (current && current.published === true && current.needsRepublish !== true) {
      fail('failed-precondition', 'RESULTS_ALREADY_RELEASED', 'Final Results are already released. Corrections must be made before re-releasing.');
    }
    if (teams.length === 0) fail('failed-precondition', 'NO_TEAMS', 'Add at least one team before releasing results');
    if (events.length === 0) fail('failed-precondition', 'NO_EVENTS', 'Create at least one event before releasing results');

    // Only active events take part in a release; inactive events (and their
    // stored scores) are preserved but excluded until re-activated.
    const activeEvents = events.filter((ev) => ev.active !== false);
    if (activeEvents.length === 0) fail('failed-precondition', 'NO_EVENTS', 'Activate at least one event before releasing results');
    const unassigned = activeEvents.filter((ev) => !ev.judgeId).map((ev) => ev.name);
    if (unassigned.length) {
      fail('failed-precondition', 'EVENTS_UNASSIGNED', 'Every event must have an assigned Judge before releasing results', { eventNames: unassigned });
    }

    const teamIds = new Set(teams.map((t) => t.id));
    const eventIds = new Set(activeEvents.map((e) => e.id));
    const scoredPairs = new Set();
    for (const s of scores) {
      if (teamIds.has(s.teamId) && eventIds.has(s.eventId) && typeof s.marks === 'number') {
        scoredPairs.add(`${s.eventId}::${s.teamId}`);
      }
    }
    const incomplete = [];
    let pendingCount = 0;
    for (const ev of activeEvents) {
      const missing = teams.filter((t) => !scoredPairs.has(`${ev.id}::${t.id}`));
      if (missing.length) {
        pendingCount += missing.length;
        incomplete.push({ eventId: ev.id, eventName: ev.name, missing: missing.length });
      }
    }
    if (incomplete.length) {
      fail('failed-precondition', 'RESULTS_INCOMPLETE', 'All events must be fully scored before Final Results can be released', {
        incomplete,
        pendingCount,
      });
    }

    const snapshot = buildResultsSnapshot({
      competitionName: settings.competitionName || 'LUMINA 2K26',
      teams,
      events: activeEvents,
      scores,
      generatedAt: now,
    });
    if (!snapshot.complete) {
      fail('failed-precondition', 'RESULTS_INCOMPLETE', 'All events must be fully scored before Final Results can be released');
    }

    const previousVersion = current && Number.isInteger(current.version) ? current.version : 0;
    const version = previousVersion + 1;
    const releaseAt = Timestamp.fromMillis(now.getTime());
    const meta = {
      version,
      published: true,
      previousVersion: previousVersion || null,
      releasedByUid: actor.uid,
      releasedByName: actorName,
      releasedById: actorLogin,
      releasedByRole: actor.role,
      releasedAt: releaseAt,
      releasedAtIso: now.toISOString(),
      releaseDate: stamp.date,
      releaseTime: stamp.time,
      locked: false,
      lockedAt: null,
      lockedAtIso: null,
      lockedByUid: null,
      lockedByName: null,
      needsRepublish: false,
      correctionsSinceRelease: 0,
      snapshot,
    };

    const versionRef = db.doc(`finalResults/current/versions/${version}`);
    tx.set(versionRef, {
      ...meta,
      createdAt: FieldValue.serverTimestamp(),
    });
    tx.set(currentRef, {
      ...meta,
      publishedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(db.collection('activityLogs').doc(), activityData(actor, {
      type: ACTIVITY.FINAL_RESULTS_RELEASE,
      description: `${version > 1 ? 'Re-released' : 'Released'} Final Results v${version} (${actor.role}: ${actorLogin})${previousVersion ? `, superseding v${previousVersion}` : ''}`,
      recordId: `finalResults/current`,
      meta: { version, previousVersion: previousVersion || null, releasedByRole: actor.role, releasedByUid: actor.uid },
      date: now,
    }));

    return { ok: true, version, previousVersion: previousVersion || null, snapshot };
  });

  return outcome;
});

// ---------------------------------------------------------------------------
// LOCK / UNLOCK FINAL RESULTS (authorized Admin only: Super Admin or Normal
// Admin with "finalResults" permission). Judges can never lock or unlock.
// ---------------------------------------------------------------------------
exports.setFinalResultsLock = callable(async (request) => {
  const actor = await requireAdmin(request, 'finalResults');
  const data = request.data || {};
  if (typeof data.locked !== 'boolean') {
    fail('invalid-argument', 'VALIDATION', 'locked must be true or false');
  }
  const locked = data.locked;
  const now = new Date();
  const actorName = actor.profile.fullName || actor.profile.name || '';
  const actorLogin = actor.profile.adminId || actor.uid;
  const currentRef = db.doc('finalResults/current');

  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(currentRef);
    if (!snap.exists || snap.data().published !== true) {
      fail('failed-precondition', 'RESULTS_NOT_RELEASED', 'Final Results have not been released yet');
    }
    const current = snap.data();

    if (locked) {
      if (current.locked === true) return { ok: true, locked: true, unchanged: true };
      if (current.needsRepublish === true) {
        fail('failed-precondition', 'CORRECTIONS_PENDING', 'Final Results have pending corrections. Re-release them before locking.');
      }
      tx.update(currentRef, {
        locked: true,
        lockedAt: FieldValue.serverTimestamp(),
        lockedAtIso: now.toISOString(),
        lockedDate: istParts(now).date,
        lockedTime: istParts(now).time,
        lockedByUid: actor.uid,
        lockedByName: actorName,
        lockedById: actorLogin,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(db.collection('activityLogs').doc(), activityData(actor, {
        type: ACTIVITY.FINAL_RESULTS_LOCK,
        description: `Locked Final Results v${current.version} (${actorLogin})`,
        recordId: 'finalResults/current',
        meta: { version: current.version },
        date: now,
      }));
      return { ok: true, locked: true, unchanged: false };
    }

    if (current.locked !== true) return { ok: true, locked: false, unchanged: true };
    tx.update(currentRef, {
      locked: false,
      lockedAt: null,
      lockedAtIso: null,
      lockedByUid: null,
      lockedByName: null,
      lockedById: null,
      unlockedAt: FieldValue.serverTimestamp(),
      unlockedAtIso: now.toISOString(),
      unlockedByUid: actor.uid,
      unlockedByName: actorName,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(db.collection('activityLogs').doc(), activityData(actor, {
      type: ACTIVITY.FINAL_RESULTS_UNLOCK,
      description: `Unlocked Final Results v${current.version} (${actorLogin})`,
      recordId: 'finalResults/current',
      meta: { version: current.version },
      date: now,
    }));
    return { ok: true, locked: false, unchanged: false };
  });

  return outcome;
});
