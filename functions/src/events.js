'use strict';

const { db, FieldValue } = require('./db');
const { ACTIVITY, MAX_MARKS, MIN_MARKS } = require('./constants');
const { fail, requireString, clampString } = require('./util');
const {
  requireAdmin,
  hasPermission,
  getResultsState,
  assertNotLocked,
  markResultsDirty,
  logActivity,
  recomputeAllEvents,
  activityData,
} = require('./state');
const { callable } = require('./http');
const { recycleEntry, newRecycleRef } = require('./recycleCore');

async function nextOrder() {
  const snap = await db.collection('events').orderBy('order', 'desc').limit(1).get();
  if (snap.empty) return 1;
  const current = snap.docs[0].data().order;
  return (Number.isFinite(current) ? current : 0) + 1;
}

async function judgeName(judgeId) {
  if (!judgeId) return null;
  const snap = await db.doc(`judges/${judgeId}`).get();
  return snap.exists ? snap.data().name : null;
}

async function deleteScoreDocs(refs) {
  for (let i = 0; i < refs.length; i += 400) {
    const batch = db.batch();
    refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

exports.createEvent = callable(async (request) => {
  const actor = await requireAdmin(request, 'events');
  const data = request.data || {};
  const name = requireString(data.name, 'name', { min: 1, max: 80 });
  const nameLower = name.toLowerCase();
  const description = clampString(data.description, 300);

  const results = await getResultsState();
  assertNotLocked(results);

  const duplicate = await db.collection('events').where('nameLower', '==', nameLower).limit(1).get();
  if (!duplicate.empty) fail('already-exists', 'DUPLICATE_NAME', 'An event with this name already exists');

  const teamCount = (await db.collection('teams').count().get()).data().count;
  const ref = db.collection('events').doc();
  const order = await nextOrder();
  const nowTs = FieldValue.serverTimestamp();
  await ref.set({
    id: ref.id,
    name,
    nameLower,
    description,
    maxMarks: MAX_MARKS,
    minMarks: MIN_MARKS,
    judgeId: null,
    order,
    teamCount,
    scoredCount: 0,
    completed: false,
    completedAt: null,
    createdAt: nowTs,
    updatedAt: nowTs,
    createdBy: actor.uid,
    version: 1,
  });
  if (results && results.published) await markResultsDirty();
  await logActivity(actor, {
    type: ACTIVITY.EVENT_CREATE,
    description: `Created event "${name}" (max ${MAX_MARKS} marks)`,
    recordId: ref.id,
    meta: { name, maxMarks: MAX_MARKS, minMarks: MIN_MARKS },
  });
  return { eventId: ref.id, name };
});

exports.updateEvent = callable(async (request) => {
  const actor = await requireAdmin(request, 'events');
  const data = request.data || {};
  const eventId = requireString(data.eventId, 'eventId', { min: 1, max: 128 });
  const ref = db.doc(`events/${eventId}`);
  const snap = await ref.get();
  if (!snap.exists) fail('not-found', 'NOT_FOUND', 'Event not found');
  const current = snap.data();

  const results = await getResultsState();
  assertNotLocked(results);

  const updates = {};
  const parts = [];
  if (data.name !== undefined) {
    const name = requireString(data.name, 'name', { min: 1, max: 80 });
    const nameLower = name.toLowerCase();
    if (nameLower !== current.nameLower) {
      const duplicate = await db.collection('events').where('nameLower', '==', nameLower).limit(1).get();
      if (!duplicate.empty && duplicate.docs[0].id !== eventId) {
        fail('already-exists', 'DUPLICATE_NAME', 'An event with this name already exists');
      }
      updates.name = name;
      updates.nameLower = nameLower;
      parts.push(`name "${current.name}" -> "${name}"`);
    }
  }
  if (data.description !== undefined) {
    const description = clampString(data.description, 300);
    if (description !== (current.description || '')) {
      updates.description = description;
      parts.push('description updated');
    }
  }
  if (!Object.keys(updates).length) return { ok: true, changed: false };

  updates.updatedAt = FieldValue.serverTimestamp();
  updates.updatedBy = actor.uid;
  updates.version = (current.version || 1) + 1;
  await ref.update(updates);
  if (results && results.published) await markResultsDirty();
  await logActivity(actor, {
    type: ACTIVITY.EVENT_EDIT,
    description: `Edited event "${current.name}": ${parts.join('; ')}`,
    recordId: eventId,
    meta: { changes: parts },
  });
  return { ok: true, changed: true };
});

exports.deleteEvent = callable(async (request) => {
  const actor = await requireAdmin(request, 'events');
  const eventId = requireString((request.data || {}).eventId, 'eventId', { min: 1, max: 128 });
  const ref = db.doc(`events/${eventId}`);
  const snap = await ref.get();
  if (!snap.exists) fail('not-found', 'NOT_FOUND', 'Event not found');
  const event = snap.data();

  const results = await getResultsState();
  assertNotLocked(results);

  const scoresSnap = await db.collection('scores').where('eventId', '==', eventId).get();
  const cascade = { scores: scoresSnap.docs.map((d) => ({ id: d.id, ...d.data() })) };

  const now = new Date();
  const recycleRef = newRecycleRef();
  const entry = recycleEntry({ type: 'event', name: event.name, data: event, cascade, actor, now });
  const batch = db.batch();
  batch.set(recycleRef, entry);
  batch.delete(ref);
  batch.set(db.collection('activityLogs').doc(), activityData(actor, {
    type: ACTIVITY.EVENT_DELETE,
    description: `Deleted event "${event.name}" (moved to Recycle Bin with ${cascade.scores.length} score record(s))`,
    recordId: eventId,
    meta: { scoresRemoved: cascade.scores.length },
  }));
  await batch.commit();

  await deleteScoreDocs(scoresSnap.docs.map((d) => d.ref));
  await recomputeAllEvents();
  if (results && results.published) await markResultsDirty();
  return { ok: true, recycleId: recycleRef.id, recycleExpiresAt: entry.expiresAtIso };
});

exports.assignJudge = callable(async (request) => {
  const actor = await requireAdmin(request);
  if (!hasPermission(actor, 'events') && !hasPermission(actor, 'judges')) {
    fail('permission-denied', 'FORBIDDEN', 'Missing "events" or "judges" permission');
  }
  const data = request.data || {};
  const eventId = requireString(data.eventId, 'eventId', { min: 1, max: 128 });
  const judgeId = data.judgeId === null || data.judgeId === undefined || data.judgeId === ''
    ? null
    : requireString(data.judgeId, 'judgeId', { min: 1, max: 128 });

  const eventRef = db.doc(`events/${eventId}`);
  const eventSnap = await eventRef.get();
  if (!eventSnap.exists) fail('not-found', 'NOT_FOUND', 'Event not found');
  const event = eventSnap.data();

  const results = await getResultsState();
  assertNotLocked(results);

  let newJudgeName = null;
  if (judgeId) {
    const judgeSnap = await db.doc(`judges/${judgeId}`).get();
    if (!judgeSnap.exists) fail('not-found', 'JUDGE_NOT_FOUND', 'Judge not found');
    if (judgeSnap.data().active === false) {
      fail('failed-precondition', 'JUDGE_INACTIVE', 'This Judge is inactive. Activate the Judge before assigning events.');
    }
    newJudgeName = judgeSnap.data().name;
  }
  // An event has exactly one Judge. Re-assigning the same Judge is a safe
  // no-op (prevents duplicate assignment records / audit noise).
  if ((event.judgeId || null) === judgeId) {
    return { ok: true, eventId, judgeId, judgeName: newJudgeName, unchanged: true };
  }
  const oldJudgeName = await judgeName(event.judgeId);

  await eventRef.update({
    judgeId,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid,
    version: (event.version || 1) + 1,
  });
  await logActivity(actor, {
    type: ACTIVITY.JUDGE_ASSIGN,
    description: judgeId
      ? `Assigned Judge "${newJudgeName}" to event "${event.name}"${oldJudgeName ? ` (previously "${oldJudgeName}")` : ''}`
      : `Unassigned Judge "${oldJudgeName || '-'}" from event "${event.name}"`,
    recordId: eventId,
    meta: { eventId, eventName: event.name, previousJudgeId: event.judgeId || null, judgeId, previousJudgeName: oldJudgeName, judgeName: newJudgeName },
  });
  return { ok: true, eventId, judgeId, judgeName: newJudgeName };
});
