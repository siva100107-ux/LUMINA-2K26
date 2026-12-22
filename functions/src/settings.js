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
  const previous = {};
  const changes = [];

  if (data.competitionName !== undefined) {
    const competitionName = requireString(data.competitionName, 'competitionName', { min: 2, max: 60 });
    const previousName = current.competitionName || DEFAULT_SETTINGS.competitionName;
    if (competitionName !== previousName) {
      updates.competitionName = competitionName;
      previous.competitionName = previousName;
      changes.push(`competition name "${previousName}" -> "${competitionName}"`);
    }
  }
  for (const key of ['allowDecimals', 'judgingOpen', 'backupEnabled', 'leaderboardVisible']) {
    if (data[key] !== undefined) {
      if (typeof data[key] !== 'boolean') fail('invalid-argument', 'VALIDATION', `${key} must be true or false`);
      if (data[key] !== current[key]) {
        updates[key] = data[key];
        previous[key] = current[key];
        changes.push(`${key} ${current[key]} -> ${data[key]}`);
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

  const updatedKeys = Object.keys(updates);
  const onlyVisibility = updatedKeys.length === 1 && updatedKeys[0] === 'leaderboardVisible';
  const onlyJudging = updatedKeys.length === 1 && updatedKeys[0] === 'judgingOpen';
  let type = ACTIVITY.SETTINGS_CHANGE;
  let description = `Updated competition settings: ${changes.join('; ')}`;
  if (onlyVisibility) {
    type = ACTIVITY.LEADERBOARD_VISIBILITY;
    description = `Public leaderboard visibility set to ${updates.leaderboardVisible ? 'VISIBLE' : 'HIDDEN'}`;
  } else if (onlyJudging) {
    description = `Judging ${updates.judgingOpen ? 'opened' : 'closed'} (${previous.judgingOpen} -> ${updates.judgingOpen})`;
  }
  await logActivity(actor, {
    type,
    description,
    recordId: 'settings/competition',
    meta: { changes, updates, previous },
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
