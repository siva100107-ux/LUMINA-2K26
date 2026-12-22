'use strict';

const { db, FieldValue } = require('./db');
const { ACTIVITY, DEFAULT_SETTINGS } = require('./constants');
const { fail, requireString } = require('./util');
const {
  requireAdmin,
  requireSuperAdmin,
  getSettings,
  markResultsDirty,
  logActivity,
} = require('./state');
const { callable } = require('./http');

// ---------------------------------------------------------------------------
// Competition-wide settings — ONLY the Super Admin may change these.
// ---------------------------------------------------------------------------
exports.updateSettings = callable(async (request) => {
  const actor = await requireSuperAdmin(request);
  const data = request.data || {};
  const current = await getSettings();
  const updates = {};
  const changes = [];

  if (data.competitionName !== undefined) {
    const competitionName = requireString(data.competitionName, 'competitionName', { min: 2, max: 60 });
    if (competitionName !== (current.competitionName || DEFAULT_SETTINGS.competitionName)) {
      updates.competitionName = competitionName;
      changes.push(`competition name "${current.competitionName}" -> "${competitionName}"`);
    }
  }
  for (const key of ['allowDecimals', 'judgingOpen', 'backupEnabled', 'leaderboardVisible']) {
    if (data[key] !== undefined) {
      if (typeof data[key] !== 'boolean') fail('invalid-argument', 'VALIDATION', `${key} must be true or false`);
      if (data[key] !== current[key]) {
        updates[key] = data[key];
        changes.push(`${key} -> ${data[key]}`);
      }
    }
  }
  if (!Object.keys(updates).length) {
    return { ok: true, changed: false, settings: current };
  }

  const settingsRef = db.doc('settings/competition');
  const snap = await settingsRef.get();
  const nextVersion = ((snap.exists && snap.data().version) || 1) + 1;
  const next = { ...current, ...updates };
  await settingsRef.set({
    ...DEFAULT_SETTINGS,
    ...next,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid,
    updatedByName: actor.profile.fullName || actor.profile.name || actor.profile.adminId || '',
    version: nextVersion,
  }, { merge: true });

  const onlyVisibility = Object.keys(updates).every((k) => k === 'leaderboardVisible');
  await logActivity(actor, {
    type: onlyVisibility ? ACTIVITY.LEADERBOARD_VISIBILITY : ACTIVITY.SETTINGS_CHANGE,
    description: onlyVisibility
      ? `Public leaderboard visibility set to ${updates.leaderboardVisible ? 'VISIBLE' : 'HIDDEN'}`
      : `Updated competition settings: ${changes.join('; ')}`,
    recordId: 'settings/competition',
    meta: { changes, updates },
  });

  if (updates.competitionName !== undefined) {
    await markResultsDirty();
  }
  return { ok: true, changed: true, settings: { ...next, version: nextVersion } };
});

// ---------------------------------------------------------------------------
// Public leaderboard visibility — Super Admin OR an Admin with the
// "leaderboard" permission (Public Leaderboard Management).
// ---------------------------------------------------------------------------
exports.setLeaderboardVisibility = callable(async (request) => {
  const actor = await requireAdmin(request, 'leaderboard');
  const visible = (request.data || {}).visible;
  if (typeof visible !== 'boolean') fail('invalid-argument', 'VALIDATION', 'visible must be true or false');
  const current = await getSettings();
  if (current.leaderboardVisible === visible) {
    return { ok: true, changed: false, leaderboardVisible: visible };
  }
  const settingsRef = db.doc('settings/competition');
  const snap = await settingsRef.get();
  const nextVersion = ((snap.exists && snap.data().version) || 1) + 1;
  await settingsRef.set({
    ...DEFAULT_SETTINGS,
    ...current,
    leaderboardVisible: visible,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid,
    updatedByName: actor.profile.fullName || actor.profile.name || '',
    version: nextVersion,
  }, { merge: true });
  await logActivity(actor, {
    type: ACTIVITY.LEADERBOARD_VISIBILITY,
    description: `Public leaderboard visibility set to ${visible ? 'VISIBLE' : 'HIDDEN'}`,
    recordId: 'settings/competition',
    meta: { leaderboardVisible: visible },
  });
  return { ok: true, changed: true, leaderboardVisible: visible };
});
