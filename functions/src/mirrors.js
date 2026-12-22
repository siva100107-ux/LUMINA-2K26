'use strict';

const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { db, FieldValue } = require('./db');
const { REGION, MAX_MARKS, MIN_MARKS, DEFAULT_EVENT_CATEGORY, canonicalEventCategory } = require('./constants');

const TRIGGER_OPTS = { region: REGION, retry: false };

// ---------------------------------------------------------------------------
// Public read models.
// Internal collections are never readable by anonymous visitors. These safe
// projections are maintained by trusted triggers; browsers only read `public*`.
// Projection builders are shared with the Judge Portal bootstrap (`portal.js`)
// so mirrors can also be repaired from the source collections when needed.
// ---------------------------------------------------------------------------
function publicTeamData(id, d) {
  return {
    id,
    name: d.name || '',
    order: Number.isFinite(d.order) ? d.order : 0,
    color: d.color || null,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

function publicJudgeData(id, d) {
  return {
    id,
    judgeId: d.judgeId || '',
    departmentId: d.departmentId || '',
    name: d.name || '',
    active: d.active !== false,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

function publicEventData(id, d) {
  return {
    id,
    name: d.name || '',
    description: d.description || '',
    category: canonicalEventCategory(d.category) || DEFAULT_EVENT_CATEGORY,
    active: d.active !== false,
    order: Number.isFinite(d.order) ? d.order : 0,
    maxMarks: Number.isFinite(d.maxMarks) ? d.maxMarks : MAX_MARKS,
    minMarks: Number.isFinite(d.minMarks) ? d.minMarks : MIN_MARKS,
    completed: d.completed === true,
    scoredCount: Number.isFinite(d.scoredCount) ? d.scoredCount : 0,
    teamCount: Number.isFinite(d.teamCount) ? d.teamCount : 0,
    judgeId: d.judgeId || null,
    judgeAssigned: Boolean(d.judgeId),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

function publicScoreData(id, d) {
  return {
    id,
    eventId: d.eventId,
    teamId: d.teamId,
    marks: d.marks,
    version: Number.isInteger(d.version) ? d.version : 1,
    savedAt: d.updatedAt || d.createdAt || null,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

function publicSettingsData(d) {
  const competitionName = d.competitionName || 'LUMINA 2K26';
  return {
    competitionName,
    allowDecimals: d.allowDecimals === true,
    judgingOpen: d.judgingOpen === true,
    leaderboardVisible: d.leaderboardVisible !== false,
    backupEnabled: d.backupEnabled !== false,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

function publicResultsData(d) {
  return {
    published: true,
    version: d.version || 1,
    releasedAtIso: d.releasedAtIso || null,
    releasedByRole: d.releasedByRole || null,
    releasedByName: d.releasedByName || null,
    locked: d.locked === true,
    needsRepublish: d.needsRepublish === true,
    correctionsSinceRelease: Number.isInteger(d.correctionsSinceRelease) ? d.correctionsSinceRelease : 0,
    snapshot: d.snapshot || null,
    updatedAt: FieldValue.serverTimestamp(),
  };
}

exports.mirrorTeam = onDocumentWritten({ ...TRIGGER_OPTS, document: 'teams/{teamId}' }, async (event) => {
  const after = event.data ? event.data.after : null;
  const id = event.params.teamId;
  const ref = db.doc(`publicTeams/${id}`);
  if (!after || !after.exists) {
    await ref.delete();
    return;
  }
  await ref.set(publicTeamData(id, after.data()));
});

exports.mirrorJudge = onDocumentWritten({ ...TRIGGER_OPTS, document: 'judges/{uid}' }, async (event) => {
  const after = event.data ? event.data.after : null;
  const id = event.params.uid;
  const ref = db.doc(`publicJudges/${id}`);
  if (!after || !after.exists) {
    await ref.delete();
    return;
  }
  // Only safe public profile fields are mirrored; access hashes/salts are
  // never exposed to any public read model.
  await ref.set(publicJudgeData(id, after.data()));
});

exports.mirrorEvent = onDocumentWritten({ ...TRIGGER_OPTS, document: 'events/{eventId}' }, async (event) => {
  const after = event.data ? event.data.after : null;
  const id = event.params.eventId;
  const ref = db.doc(`publicEvents/${id}`);
  if (!after || !after.exists) {
    await ref.delete();
    return;
  }
  await ref.set(publicEventData(id, after.data()));
});

exports.mirrorScore = onDocumentWritten({ ...TRIGGER_OPTS, document: 'scores/{scoreId}' }, async (event) => {
  const after = event.data ? event.data.after : null;
  const id = event.params.scoreId;
  const ref = db.doc(`publicScores/${id}`);
  if (!after || !after.exists) {
    await ref.delete();
    return;
  }
  await ref.set(publicScoreData(id, after.data()));
});

exports.mirrorSettings = onDocumentWritten({ ...TRIGGER_OPTS, document: 'settings/competition' }, async (event) => {
  const after = event.data ? event.data.after : null;
  const d = after && after.exists ? after.data() : {};
  const competitionName = d.competitionName || 'LUMINA 2K26';
  await db.doc('publicSettings/app').set(publicSettingsData(d));
  // Public bootstrap status mirrors (setupComplete is never cleared here).
  const metaSnap = await db.doc('publicMeta/app').get();
  const meta = metaSnap.exists ? metaSnap.data() : {};
  await db.doc('publicMeta/app').set({
    ...meta,
    competitionName,
    setupComplete: meta.setupComplete === true,
    updatedAt: FieldValue.serverTimestamp(),
  });
});

exports.mirrorFinalResults = onDocumentWritten({ ...TRIGGER_OPTS, document: 'finalResults/current' }, async (event) => {
  const after = event.data ? event.data.after : null;
  const ref = db.doc('publicFinalResults/current');
  if (!after || !after.exists || after.data().published !== true) {
    await ref.delete();
    return;
  }
  const d = after.data();
  // Public projection deliberately omits user IDs and e-mail addresses; it
  // exposes the published snapshot plus the display metadata the public pages
  // and Judge Portal need (lock / correction state, releaser display name).
  await ref.set(publicResultsData(d));
});

exports.projections = {
  publicTeamData,
  publicJudgeData,
  publicEventData,
  publicScoreData,
  publicSettingsData,
  publicResultsData,
};
