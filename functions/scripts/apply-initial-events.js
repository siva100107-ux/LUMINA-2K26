'use strict';

// Server-only, idempotent migration: ensures the six official initial events
// (constants.INITIAL_EVENTS) exist as Firestore `events` records.
//
// Safety properties:
//  - Existing events are updated in place: document IDs, Judge assignments,
//    scores/counters, descriptions and creation data are preserved. The
//    official name casing/category is applied; an explicitly deactivated
//    event stays deactivated (active is only backfilled when undefined).
//  - A missing initial event is created once, after the current maximum
//    `order`. Other template events are NOT created here — they remain
//    Admin-selectable suggestions in Event Management.
//  - Aborts without writing anything on duplicate event names.
//  - Legacy events missing category/active get schema defaults backfilled;
//    public mirrors (`publicEvents`) are aligned for every touched event,
//    and current published snapshot event display names are aligned by ID
//    (archived versions/history are deliberately not rewritten).
//  - Re-running after completion is a no-op (verified by a read-back plan).
//
// Usage (with the Emulator Suite running, e.g. via `npm.cmd run emulators`):
//   node functions/scripts/apply-initial-events.js [--dry-run]

const fs = require('fs');
const path = require('path');

const {
  INITIAL_EVENTS,
  EVENT_TEMPLATES,
  MAX_MARKS,
  MIN_MARKS,
  DEFAULT_EVENT_CATEGORY,
  canonicalEventCategory,
  eventCategoryForName,
} = require('../src/constants');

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

function lowerName(doc) {
  return String((doc && doc.nameLower) || (doc && doc.name) || '').trim().toLowerCase();
}

function compareForOrder(a, b) {
  const orderA = Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER;
  const orderB = Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
  if (orderA !== orderB) return orderA - orderB;
  const createdDiff = toMillis(a.createdAt) - toMillis(b.createdAt);
  if (createdDiff !== 0) return createdDiff;
  return String(a.id || '').localeCompare(String(b.id || ''));
}

/**
 * Plans in-place updates/creates for the initial events plus schema-default
 * backfills (`category`/`active`) for any other legacy events. Throws before
 * any write on duplicate names. Update entries carry only changed fields.
 */
function planInitialEvents(existingEvents) {
  const sorted = [...existingEvents].sort(compareForOrder);
  const byLower = new Map();
  for (const ev of sorted) {
    const lower = lowerName(ev);
    if (!lower) continue;
    if (byLower.has(lower)) {
      throw new Error(`Duplicate event name "${lower}" (events ${byLower.get(lower).id} and ${ev.id}); refusing to migrate.`);
    }
    byLower.set(lower, ev);
  }

  const maxOrder = sorted.reduce((max, ev) => (Number.isFinite(ev.order) ? Math.max(max, ev.order) : max), 0);
  const updates = []; // {eventId, fromName, toName, category, fields:{...changed}}
  const creates = []; // {name, category, order}
  const plannedIds = new Set();

  INITIAL_EVENTS.forEach((tpl) => {
    const existing = byLower.get(tpl.name.toLowerCase()) || null;
    if (!existing) {
      creates.push({ name: tpl.name, category: tpl.category, order: maxOrder + creates.length + 1 });
      return;
    }
    plannedIds.add(existing.id);
    const fields = {};
    if (existing.name !== tpl.name) fields.name = tpl.name;
    if (lowerName(existing) !== tpl.name.toLowerCase()) fields.nameLower = tpl.name.toLowerCase();
    if ((existing.category || null) !== tpl.category) fields.category = tpl.category;
    if (existing.active === undefined) fields.active = true;
    if (!Number.isFinite(existing.maxMarks)) fields.maxMarks = MAX_MARKS;
    if (!Number.isFinite(existing.minMarks)) fields.minMarks = MIN_MARKS;
    if (Object.keys(fields).length) {
      updates.push({ eventId: existing.id, fromName: existing.name || '', toName: tpl.name, category: tpl.category, fields });
    }
  });

  // Backfill schema defaults on any other legacy events (preserving data).
  for (const ev of sorted) {
    if (plannedIds.has(ev.id)) continue;
    const fields = {};
    if (!canonicalEventCategory(ev.category)) {
      fields.category = eventCategoryForName(ev.name) || DEFAULT_EVENT_CATEGORY;
    }
    if (ev.active === undefined) fields.active = true;
    if (Object.keys(fields).length) {
      updates.push({ eventId: ev.id, fromName: ev.name || '', toName: ev.name || '', category: fields.category || ev.category, fields });
    }
  }

  return { sorted, updates, creates, maxOrder };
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

// Mirrors functions/src/mirrors.js publicEventData (kept local so this
// server-only script never loads the Functions runtime).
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

function snapshotWithOfficialEvents(snapshot, nameByEventId, categoryByEventId) {
  if (!snapshot || !Array.isArray(snapshot.events)) return { snapshot, updated: 0 };
  let updated = 0;
  const events = snapshot.events.map((row) => {
    const nextName = nameByEventId.get(row.id);
    const nextCategory = categoryByEventId.get(row.id);
    if ((nextName && row.name !== nextName) || (nextCategory && row.category !== nextCategory)) {
      updated += 1;
      return { ...row, name: nextName || row.name, category: nextCategory || row.category };
    }
    return row;
  });
  return { snapshot: updated ? { ...snapshot, events } : snapshot, updated };
}

async function applyInitialEvents({ dryRun = false } = {}) {
  const eventsSnap = await db.collection('events').get();
  const existing = eventsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const plan = planInitialEvents(existing);
  const byId = new Map(plan.sorted.map((e) => [e.id, e]));
  const teamCount = (await db.collection('teams').count().get()).data().count;

  let actorUid = 'system';
  try {
    const adminsSnap = await db.collection('admins').where('role', '==', 'super').limit(1).get();
    if (!adminsSnap.empty) actorUid = adminsSnap.docs[0].id;
  } catch (_) {
    /* keep the fallback label */
  }

  const writes = [];
  const created = [];
  const updated = [];
  const nameByEventId = new Map();
  const categoryByEventId = new Map();

  for (const upd of plan.updates) {
    const ev = byId.get(upd.eventId);
    updated.push({ eventId: upd.eventId, fromName: upd.fromName, toName: upd.toName, category: upd.category, changedFields: Object.keys(upd.fields) });
    if (upd.toName) nameByEventId.set(upd.eventId, upd.toName);
    if (upd.category) categoryByEventId.set(upd.eventId, upd.category);
    if (dryRun) continue;
    const merged = { ...ev, ...upd.fields };
    writes.push({
      ref: db.doc(`events/${upd.eventId}`),
      update: true,
      data: {
        ...upd.fields,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: actorUid,
        version: (Number.isInteger(ev.version) ? ev.version : 1) + 1,
      },
    });
    writes.push({ ref: db.doc(`publicEvents/${upd.eventId}`), data: publicEventData(upd.eventId, merged) });
  }

  for (const create of plan.creates) {
    const ref = db.collection('events').doc();
    created.push({ eventId: ref.id, name: create.name, category: create.category, order: create.order });
    if (dryRun) continue;
    const doc = {
      id: ref.id,
      name: create.name,
      nameLower: create.name.toLowerCase(),
      description: '',
      category: create.category,
      active: true,
      maxMarks: MAX_MARKS,
      minMarks: MIN_MARKS,
      judgeId: null,
      order: create.order,
      teamCount,
      scoredCount: 0,
      completed: false,
      completedAt: null,
      createdBy: actorUid,
      version: 1,
    };
    writes.push({ ref, data: { ...doc, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() } });
    writes.push({ ref: db.doc(`publicEvents/${ref.id}`), data: publicEventData(ref.id, doc) });
  }

  let snapshotNamesUpdated = 0;
  let publicSnapshotNamesUpdated = 0;
  if (!dryRun) {
    const currentRef = db.doc('finalResults/current');
    const currentSnap = await currentRef.get();
    if (currentSnap.exists && currentSnap.data().published === true) {
      const result = snapshotWithOfficialEvents(currentSnap.data().snapshot, nameByEventId, categoryByEventId);
      if (result.updated) {
        snapshotNamesUpdated = result.updated;
        writes.push({ ref: currentRef, update: true, data: { snapshot: result.snapshot, updatedAt: FieldValue.serverTimestamp() } });
      }
    }
    const publicRef = db.doc('publicFinalResults/current');
    const publicSnap = await publicRef.get();
    if (publicSnap.exists && publicSnap.data().published === true) {
      const result = snapshotWithOfficialEvents(publicSnap.data().snapshot, nameByEventId, categoryByEventId);
      if (result.updated) {
        publicSnapshotNamesUpdated = result.updated;
        writes.push({ ref: publicRef, update: true, data: { snapshot: result.snapshot, updatedAt: FieldValue.serverTimestamp() } });
      }
    }
    await commitWrites(writes);
  }

  let verified = false;
  let initialEvents = [];
  if (!dryRun) {
    const afterSnap = await db.collection('events').get();
    const after = afterSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const afterPlan = planInitialEvents(after);
    const byLowerAfter = new Map(after.map((e) => [lowerName(e), e]));
    initialEvents = INITIAL_EVENTS.map((tpl) => {
      const doc = byLowerAfter.get(tpl.name.toLowerCase());
      return doc ? { id: doc.id, name: doc.name, category: doc.category, order: doc.order, active: doc.active !== false } : null;
    });
    verified =
      afterPlan.updates.length === 0 &&
      afterPlan.creates.length === 0 &&
      initialEvents.every((e, i) => e && e.name === INITIAL_EVENTS[i].name && e.category === INITIAL_EVENTS[i].category);
  } else {
    initialEvents = INITIAL_EVENTS.map((tpl) => {
      const doc = plan.sorted.find((e) => lowerName(e) === tpl.name.toLowerCase());
      return doc ? { id: doc.id, name: doc.name, category: doc.category || null, order: doc.order, active: doc.active !== false } : null;
    });
  }

  return {
    ok: true,
    dryRun,
    projectId,
    target: useEmulators ? 'Firebase Emulators' : 'Production',
    totalEventsBefore: existing.length,
    initialEvents,
    created,
    updated,
    snapshotNamesUpdated,
    publicSnapshotNamesUpdated,
    templateCount: EVENT_TEMPLATES.length,
    verified,
  };
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run');
  console.error(
    `[initial-events] Target: ${useEmulators ? 'Firebase Emulators' : 'Production'} | project: ${projectId}` +
      (useEmulators ? ` | firestore: ${process.env.FIRESTORE_EMULATOR_HOST}` : '') +
      (dryRun ? ' | dry-run (no writes)' : '')
  );
  applyInitialEvents({ dryRun })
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
  INITIAL_EVENTS,
  EVENT_TEMPLATES,
  toMillis,
  compareForOrder,
  planInitialEvents,
  snapshotWithOfficialEvents,
  applyInitialEvents,
};
