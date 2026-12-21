'use strict';

const { db, FieldValue } = require('./db');
const { ACTIVITY } = require('./constants');
const { fail, requireString, clampString, cleanColor, istParts } = require('./util');
const {
  requireAdmin,
  getResultsState,
  assertNotLocked,
  markResultsDirty,
  logActivity,
  recomputeAllEvents,
  activityData,
} = require('./state');
const { callable } = require('./http');
const { recycleEntry, newRecycleRef } = require('./recycleCore');

async function nextOrder(collection) {
  const snap = await db.collection(collection).orderBy('order', 'desc').limit(1).get();
  if (snap.empty) return 1;
  const current = snap.docs[0].data().order;
  return (Number.isFinite(current) ? current : 0) + 1;
}

async function deleteScoreDocs(refs) {
  for (let i = 0; i < refs.length; i += 400) {
    const batch = db.batch();
    refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

exports.createTeam = callable(async (request) => {
  const actor = await requireAdmin(request, 'teams');
  const data = request.data || {};
  const name = requireString(data.name, 'name', { min: 1, max: 60 });
  const nameLower = name.toLowerCase();
  const description = clampString(data.description, 240);
  const color = cleanColor(data.color);

  const results = await getResultsState();
  assertNotLocked(results);

  const duplicate = await db.collection('teams').where('nameLower', '==', nameLower).limit(1).get();
  if (!duplicate.empty) fail('already-exists', 'DUPLICATE_NAME', 'A team with this name already exists');

  const ref = db.collection('teams').doc();
  const order = await nextOrder('teams');
  const nowTs = FieldValue.serverTimestamp();
  const team = {
    id: ref.id,
    name,
    nameLower,
    description,
    color,
    order,
    createdAt: nowTs,
    updatedAt: nowTs,
    createdBy: actor.uid,
    version: 1,
  };
  await ref.set(team);
  await recomputeAllEvents();
  if (results && results.published) await markResultsDirty();
  await logActivity(actor, {
    type: ACTIVITY.TEAM_CREATE,
    description: `Created team "${name}"`,
    recordId: ref.id,
    meta: { name },
  });
  return { teamId: ref.id, name };
});

exports.updateTeam = callable(async (request) => {
  const actor = await requireAdmin(request, 'teams');
  const data = request.data || {};
  const teamId = requireString(data.teamId, 'teamId', { min: 1, max: 128 });
  const ref = db.doc(`teams/${teamId}`);
  const snap = await ref.get();
  if (!snap.exists) fail('not-found', 'NOT_FOUND', 'Team not found');
  const current = snap.data();

  const results = await getResultsState();
  assertNotLocked(results);

  const updates = {};
  const parts = [];
  if (data.name !== undefined) {
    const name = requireString(data.name, 'name', { min: 1, max: 60 });
    const nameLower = name.toLowerCase();
    if (nameLower !== current.nameLower) {
      const duplicate = await db.collection('teams').where('nameLower', '==', nameLower).limit(1).get();
      if (!duplicate.empty && duplicate.docs[0].id !== teamId) {
        fail('already-exists', 'DUPLICATE_NAME', 'A team with this name already exists');
      }
      updates.name = name;
      updates.nameLower = nameLower;
      parts.push(`name "${current.name}" -> "${name}"`);
    }
  }
  if (data.description !== undefined) {
    const description = clampString(data.description, 240);
    if (description !== (current.description || '')) {
      updates.description = description;
      parts.push('description updated');
    }
  }
  if (data.color !== undefined) {
    const color = cleanColor(data.color);
    if (color !== (current.color || null)) {
      updates.color = color;
      parts.push('colour updated');
    }
  }
  if (!Object.keys(updates).length) return { ok: true, changed: false };

  updates.updatedAt = FieldValue.serverTimestamp();
  updates.updatedBy = actor.uid;
  updates.version = (current.version || 1) + 1;
  await ref.update(updates);
  if (results && results.published) await markResultsDirty();
  await logActivity(actor, {
    type: ACTIVITY.TEAM_EDIT,
    description: `Edited team "${current.name}": ${parts.join('; ')}`,
    recordId: teamId,
    meta: { changes: parts },
  });
  return { ok: true, changed: true };
});

exports.deleteTeam = callable(async (request) => {
  const actor = await requireAdmin(request, 'teams');
  const teamId = requireString((request.data || {}).teamId, 'teamId', { min: 1, max: 128 });
  const ref = db.doc(`teams/${teamId}`);
  const snap = await ref.get();
  if (!snap.exists) fail('not-found', 'NOT_FOUND', 'Team not found');
  const team = snap.data();

  const results = await getResultsState();
  assertNotLocked(results);

  const scoresSnap = await db.collection('scores').where('teamId', '==', teamId).get();
  const cascade = { scores: scoresSnap.docs.map((d) => ({ id: d.id, ...d.data() })) };

  const now = new Date();
  const recycleRef = newRecycleRef();
  const batch = db.batch();
  batch.set(recycleRef, recycleEntry({
    type: 'team',
    name: team.name,
    data: team,
    cascade,
    actor,
    now,
  }));
  batch.delete(ref);
  batch.set(db.collection('activityLogs').doc(), activityData(actor, {
    type: ACTIVITY.TEAM_DELETE,
    description: `Deleted team "${team.name}" (moved to Recycle Bin with ${cascade.scores.length} score record(s))`,
    recordId: teamId,
    meta: { scoresRemoved: cascade.scores.length },
  }));
  await batch.commit();

  await deleteScoreDocs(scoresSnap.docs.map((d) => d.ref));
  await recomputeAllEvents();
  if (results && results.published) await markResultsDirty();
  return { ok: true, recycleId: recycleRef.id, recycleExpiresAt: recycleEntry({ type: 'team', name: team.name, data: team, cascade, actor, now }).expiresAtIso };
});
