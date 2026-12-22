'use strict';

// Server-only, idempotent migration: renames the eight initial teams (by
// their display order) to the official names in constants.INITIAL_TEAMS.
//
// Safety properties:
//  - Updates team documents in place: document IDs, score/event references,
//    colors, descriptions and creation data are preserved; scores are never
//    touched. Teams beyond the initial eight (added by Admins) are untouched.
//  - Creates a team only when an initial slot is missing entirely.
//  - Aborts without writing anything if team names already conflict (a
//    duplicate nameLower, or an official name owned by a non-initial team).
//  - Public mirrors (publicTeams) and the *current* published Final Results
//    snapshot display names are aligned by team ID. Archived result versions,
//    score history, notifications, activity logs and backups are historical
//    records and are deliberately not rewritten.
//  - Re-running after completion is a no-op (verified by a read-back plan).
//
// Usage (with the Emulator Suite running, e.g. via `npm.cmd run emulators`):
//   node functions/scripts/apply-official-team-names.js [--dry-run]

const fs = require('fs');
const path = require('path');

const { INITIAL_TEAMS } = require('../src/constants');

// --- Emulator target (same pattern as bootstrap-super-admin.js) ------------
const projectId = process.env.GCLOUD_PROJECT || process.env.LUMINA_PROJECT_ID || 'demo-lumina-2k26';
const ports = { auth: 9099, firestore: 8080 };
try {
  const cfg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'firebase.json'), 'utf8'));
  if (cfg.emulators && cfg.emulators.auth && cfg.emulators.auth.port) ports.auth = cfg.emulators.auth.port;
  if (cfg.emulators && cfg.emulators.firestore && cfg.emulators.firestore.port) ports.firestore = cfg.emulators.firestore.port;
} catch (_) {
  /* fall back to default emulator ports */
}
const useEmulators = projectId.startsWith('demo-') || process.env.LUMINA_USE_EMULATORS === '1';
if (useEmulators) {
  if (!process.env.FIRESTORE_EMULATOR_HOST) process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${ports.firestore}`;
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) process.env.FIREBASE_AUTH_EMULATOR_HOST = `127.0.0.1:${ports.auth}`;
}

const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId });
const { db, FieldValue } = require('../src/db');

// --- Pure planning helpers (exported for one-off verification) -------------
function toMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.seconds === 'number') return value.seconds * 1000 + (value.nanoseconds || 0) / 1e6;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function lowerName(team) {
  return String((team && team.nameLower) || (team && team.name) || '').trim().toLowerCase();
}

// Initial teams were seeded with order 1..8, so display order identifies the
// initial slots even when generic placeholder names were used.
function compareTeamsForInitialSlot(a, b) {
  const orderA = Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER;
  const orderB = Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
  if (orderA !== orderB) return orderA - orderB;
  const createdDiff = toMillis(a.createdAt) - toMillis(b.createdAt);
  if (createdDiff !== 0) return createdDiff;
  return String(a.id || '').localeCompare(String(b.id || ''));
}

/**
 * Plans in-place renames for the initial slots. Throws (before any write)
 * on duplicate names or when an official name already belongs to a document
 * outside its initial slot, so the migration never creates duplicates.
 */
function planOfficialTeamRenames(teams) {
  const sorted = [...teams].sort(compareTeamsForInitialSlot);
  const byLower = new Map();
  for (const team of sorted) {
    const lower = lowerName(team);
    if (!lower) continue;
    if (byLower.has(lower)) {
      throw new Error(`Duplicate team name "${lower}" (teams ${byLower.get(lower).id} and ${team.id}); refusing to migrate.`);
    }
    byLower.set(lower, team);
  }

  const actions = [];
  INITIAL_TEAMS.forEach((targetName, slot) => {
    const targetLower = targetName.toLowerCase();
    const atSlot = sorted[slot] || null;
    const byName = byLower.get(targetLower) || null;
    if (byName && atSlot && byName.id === atSlot.id) return; // already correct
    if (byName) {
      throw new Error(
        `Official team "${targetName}" already belongs to team ${byName.id}, which is not initial slot ${slot + 1}; refusing to duplicate or overwrite. Resolve manually, then re-run.`
      );
    }
    if (atSlot) {
      actions.push({ type: 'rename', slot: slot + 1, teamId: atSlot.id, fromName: atSlot.name || '', toName: targetName });
    } else {
      actions.push({ type: 'create', slot: slot + 1, toName: targetName });
    }
  });
  return { sorted, actions };
}

// --- Firestore apply --------------------------------------------------------
async function commitWrites(writes) {
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    for (const w of writes.slice(i, i + 400)) {
      if (w.update) batch.update(w.ref, w.data);
      else batch.set(w.ref, w.data);
    }
    await batch.commit();
  }
}

function snapshotWithOfficialNames(snapshot, nameByTeamId) {
  if (!snapshot || !Array.isArray(snapshot.teams)) return { snapshot, updated: 0 };
  let updated = 0;
  const teams = snapshot.teams.map((row) => {
    const nextName = nameByTeamId.get(row.id);
    if (nextName && row.name !== nextName) {
      updated += 1;
      return { ...row, name: nextName };
    }
    return row;
  });
  return { snapshot: updated ? { ...snapshot, teams } : snapshot, updated };
}

async function applyOfficialTeamNames({ dryRun = false } = {}) {
  const teamsSnap = await db.collection('teams').get();
  const teams = teamsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const plan = planOfficialTeamRenames(teams);
  const byId = new Map(plan.sorted.map((t) => [t.id, t]));

  // Audit label only; falls back to 'system' when no Super Admin exists yet.
  let actorUid = 'system';
  try {
    const adminsSnap = await db.collection('admins').where('role', '==', 'super').limit(1).get();
    if (!adminsSnap.empty) actorUid = adminsSnap.docs[0].id;
  } catch (_) {
    /* keep the fallback label */
  }

  const nameByTeamId = new Map();
  const writes = [];
  const renamed = [];
  const created = [];

  for (const action of plan.actions) {
    if (action.type === 'rename') {
      const team = byId.get(action.teamId);
      nameByTeamId.set(team.id, action.toName);
      renamed.push({ teamId: team.id, fromName: action.fromName, toName: action.toName });
      if (dryRun) continue;
      writes.push({
        ref: db.doc(`teams/${team.id}`),
        update: true,
        data: {
          name: action.toName,
          nameLower: action.toName.toLowerCase(),
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: actorUid,
          version: (Number.isInteger(team.version) ? team.version : 1) + 1,
        },
      });
      writes.push({
        ref: db.doc(`publicTeams/${team.id}`),
        data: {
          id: team.id,
          name: action.toName,
          order: Number.isFinite(team.order) ? team.order : action.slot,
          color: team.color || null,
          updatedAt: FieldValue.serverTimestamp(),
        },
      });
    } else {
      const ref = db.collection('teams').doc();
      nameByTeamId.set(ref.id, action.toName);
      created.push({ teamId: ref.id, toName: action.toName });
      if (dryRun) continue;
      writes.push({
        ref,
        data: {
          id: ref.id,
          name: action.toName,
          nameLower: action.toName.toLowerCase(),
          description: '',
          color: null,
          order: action.slot,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          createdBy: actorUid,
          version: 1,
        },
      });
      writes.push({
        ref: db.doc(`publicTeams/${ref.id}`),
        data: {
          id: ref.id,
          name: action.toName,
          order: action.slot,
          color: null,
          updatedAt: FieldValue.serverTimestamp(),
        },
      });
    }
  }

  let snapshotNamesUpdated = 0;
  let publicSnapshotNamesUpdated = 0;
  if (!dryRun) {
    // Align only the current published snapshot's display names (by team ID;
    // marks/ranks/version untouched). Archived versions stay historical.
    const currentRef = db.doc('finalResults/current');
    const currentSnap = await currentRef.get();
    if (currentSnap.exists && currentSnap.data().published === true) {
      const result = snapshotWithOfficialNames(currentSnap.data().snapshot, nameByTeamId);
      if (result.updated) {
        snapshotNamesUpdated = result.updated;
        writes.push({ ref: currentRef, update: true, data: { snapshot: result.snapshot, updatedAt: FieldValue.serverTimestamp() } });
      }
    }
    const publicRef = db.doc('publicFinalResults/current');
    const publicSnap = await publicRef.get();
    if (publicSnap.exists && publicSnap.data().published === true) {
      const result = snapshotWithOfficialNames(publicSnap.data().snapshot, nameByTeamId);
      if (result.updated) {
        publicSnapshotNamesUpdated = result.updated;
        writes.push({ ref: publicRef, update: true, data: { snapshot: result.snapshot, updatedAt: FieldValue.serverTimestamp() } });
      }
    }
    await commitWrites(writes);
  }

  // Read-back verification: the first eight initial slots must now carry the
  // official names exactly, with no duplicate nameLower values anywhere.
  let verified = false;
  let initialNames = [];
  if (!dryRun) {
    const afterSnap = await db.collection('teams').get();
    const after = afterSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const afterPlan = planOfficialTeamRenames(after);
    initialNames = afterPlan.sorted.slice(0, INITIAL_TEAMS.length).map((t) => t.name);
    verified =
      afterPlan.actions.length === 0 &&
      initialNames.length === INITIAL_TEAMS.length &&
      initialNames.every((name, i) => name === INITIAL_TEAMS[i]);
  } else {
    initialNames = plan.sorted.slice(0, INITIAL_TEAMS.length).map((t) => t.name);
  }

  return {
    ok: true,
    dryRun,
    projectId,
    target: useEmulators ? 'Firebase Emulators' : 'Production',
    totalTeams: teams.length,
    initialTeamIds: plan.sorted.slice(0, INITIAL_TEAMS.length).map((t) => t.id),
    initialNames,
    renamed,
    created,
    snapshotNamesUpdated,
    publicSnapshotNamesUpdated,
    verified,
  };
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run');
  console.error(
    `[official-teams] Target: ${useEmulators ? 'Firebase Emulators' : 'Production'} | project: ${projectId}` +
      (useEmulators ? ` | firestore: ${process.env.FIRESTORE_EMULATOR_HOST}` : '') +
      (dryRun ? ' | dry-run (no writes)' : '')
  );
  applyOfficialTeamNames({ dryRun })
    .then(async (result) => {
      console.log(JSON.stringify(result, null, 2));
      await Promise.all(admin.apps.map((app) => app.delete()));
    })
    .catch(async (error) => {
      console.error(error && error.message ? error.message : error);
      try {
        await Promise.all(admin.apps.map((app) => app.delete()));
      } catch (_) {}
      process.exitCode = 1;
    });
}

module.exports = {
  INITIAL_TEAMS,
  toMillis,
  compareTeamsForInitialSlot,
  planOfficialTeamRenames,
  snapshotWithOfficialNames,
  applyOfficialTeamNames,
};
