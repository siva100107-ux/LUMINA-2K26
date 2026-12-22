'use strict';

const { db, auth, FieldValue, Timestamp } = require('./db');
const {
  ACTIVITY,
  ALL_PERMISSIONS,
  NO_PERMISSIONS,
  DEFAULT_SETTINGS,
  INITIAL_TEAMS,
  INITIAL_EVENTS,
  EVENT_CATEGORIES,
  EVENT_TEMPLATES,
  MAX_MARKS,
  MIN_MARKS,
  RECYCLE_RETENTION_DAYS,
  adminEmail,
} = require('./constants');
const { fail, requireString, normalizeLoginId, validatePassword, normalizeEmail, normalizePermissions, istParts, publicAdmin, publicSafeSettings } = require('./util');
const {
  getActor,
  requireSuperAdmin,
  getSettings,
  logActivity,
  activityData,
} = require('./state');
const { callable } = require('./http');
const { recycleEntry, newRecycleRef } = require('./recycleCore');

async function createAuthAccount({ email, password, displayName, takenCode = 'LOGIN_ID_TAKEN' }) {
  try {
    const user = await auth.createUser({ email, password, displayName });
    return user.uid;
  } catch (err) {
    if (err && (err.code === 'auth/email-already-exists' || err.code === 'auth/uid-already-exists')) {
      fail('already-exists', takenCode, 'This Login ID is already in use');
    }
    if (err && err.code === 'auth/invalid-password') {
      fail('invalid-argument', 'WEAK_PASSWORD', 'Password must be at least 8 characters');
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Session - returns the caller's verified role + profile + safe competition
// settings. Also supports Gmail-based Super Admin recovery: if the verified
// Google identity e-mail matches an existing Super Admin, the account is
// re-linked to the Google UID on the server.
exports.session = callable(async (request) => {
  const uid = request.auth.uid;
  let adminSnap = await db.doc(`admins/${uid}`).get();
  let judgeSnap = await db.doc(`judges/${uid}`).get();

  if (!adminSnap.exists && !judgeSnap.exists) {
    const token = request.auth.token || {};
    const provider = token.firebase && token.firebase.sign_in_provider;
    const email = token.email ? String(token.email).toLowerCase() : '';
    if (provider === 'google.com' && token.email_verified === true && email) {
      const matches = await db.collection('admins').where('email', '==', email).limit(1).get();
      if (!matches.empty) {
        const oldDoc = matches.docs[0];
        const oldData = oldDoc.data();
        if (oldData.role === 'super' && oldData.active !== false) {
          const newRef = db.doc(`admins/${uid}`);
          const logRef = db.collection('activityLogs').doc();
          const logActor = { uid, role: 'super', profile: { ...oldData, uid, fullName: oldData.fullName || oldData.name } };
          const logData = activityData(logActor, {
            type: ACTIVITY.LOGIN,
            description: 'Super Admin signed in with Google (Gmail recovery)',
            recordId: uid,
          });
          await db.runTransaction(async (tx) => {
            const existing = await tx.get(newRef);
            const freshOld = await tx.get(oldDoc.ref);
            if (existing.exists || !freshOld.exists) return;
            tx.set(newRef, {
              ...freshOld.data(),
              uid,
              recoveredFrom: oldDoc.id,
              recoveredAt: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            });
            tx.delete(oldDoc.ref);
            tx.set(logRef, logData);
          });
          adminSnap = await db.doc(`admins/${uid}`).get();
          judgeSnap = await db.doc(`judges/${uid}`).get();
        }
      }
    }
  }

  if (!adminSnap.exists && !judgeSnap.exists) {
    // Keep this distinct from a disabled profile so the client can direct the
    // signed-in user to support without implying their password was wrong.
    fail('permission-denied', 'PROFILE_MISSING', 'This authenticated account has no application profile');
  }

  const actor = await getActor(uid, request.auth.token || null);
  if (!actor) {
    fail('permission-denied', 'ACCOUNT_DISABLED', 'This account is not active. Contact the Super Admin.');
  }
  const settings = publicSafeSettings(await getSettings());
  // Event taxonomy + template suggestions (server constants) for the Admin
  // UI pickers. Event records themselves always come from Firestore.
  const eventTaxonomy = {
    eventCategories: [...EVENT_CATEGORIES],
    eventTemplates: EVENT_TEMPLATES.map((t) => ({ name: t.name, category: t.category })),
  };
  if (actor.kind === 'admin') {
    return { role: actor.role, profile: publicAdmin(uid, actor.profile), settings, ...eventTaxonomy };
  }
  const data = actor.profile;
  return {
    role: 'judge',
    profile: {
      uid,
      judgeId: data.judgeId || '',
      departmentId: data.departmentId || '',
      loginId: data.loginId || data.judgeId || data.departmentId || '',
      name: data.name || '',
      contactEmail: data.contactEmail || '',
      email: data.email || '',
      active: data.active !== false,
    },
    settings,
    ...eventTaxonomy,
  };
});

// ---------------------------------------------------------------------------
// Auth event logging (login / logout / failed login / own password change)
// ---------------------------------------------------------------------------
const failedLoginBuckets = new Map();
function allowFailedLogin(key) {
  const now = Date.now();
  const bucket = failedLoginBuckets.get(key);
  if (!bucket || now - bucket.start > 60 * 1000) {
    failedLoginBuckets.set(key, { start: now, count: 1 });
    if (failedLoginBuckets.size > 5000) {
      for (const [k, v] of failedLoginBuckets) {
        if (now - v.start > 60 * 1000) failedLoginBuckets.delete(k);
      }
    }
    return true;
  }
  bucket.count += 1;
  return bucket.count <= 12;
}

exports.recordAuthEvent = callable(async (request) => {
  const type = request.data && request.data.type;
  if (!['LOGIN', 'LOGOUT', 'FAILED_LOGIN', 'PASSWORD_CHANGE'].includes(type)) {
    fail('invalid-argument', 'VALIDATION', 'Unknown auth event type');
  }

  if (request.auth && request.auth.uid) {
    let actor = null;
    try {
      actor = await getActor(request.auth.uid, request.auth.token || null);
    } catch (_) {
      actor = null;
    }
    if (!actor) return { ok: true };
    if (type === 'LOGIN') {
      await db.doc(actor.kind === 'admin' ? `admins/${actor.uid}` : `judges/${actor.uid}`).update({ lastLoginAt: FieldValue.serverTimestamp() });
      await logActivity(actor, {
        type: ACTIVITY.LOGIN,
        description: `${actor.kind === 'admin' ? 'Admin' : 'Judge'} signed in`,
        recordId: actor.uid,
      });
    } else if (type === 'LOGOUT') {
      await logActivity(actor, { type: ACTIVITY.LOGOUT, description: `${actor.kind === 'admin' ? 'Admin' : 'Judge'} signed out`, recordId: actor.uid });
    } else if (type === 'PASSWORD_CHANGE') {
      await logActivity(actor, { type: ACTIVITY.PASSWORD_CHANGE, description: 'Changed own password', recordId: actor.uid });
    }
    return { ok: true };
  }

  if (type === 'FAILED_LOGIN') {
    const loginId = String((request.data && request.data.loginId) || 'unknown').trim().slice(0, 60) || 'unknown';
    const roleHint = String((request.data && request.data.role) || 'unknown').slice(0, 20);
    const rawIp = (request.rawRequest && (request.rawRequest.ip || request.rawRequest.headers?.['x-forwarded-for'])) || 'unknown';
    const ip = String(rawIp).split(',')[0].trim();
    if (!allowFailedLogin(ip)) return { ok: true, throttled: true };
    const actor = { uid: 'anonymous', role: 'anonymous', profile: { loginId, name: loginId } };
    await logActivity(actor, {
      type: ACTIVITY.FAILED_LOGIN,
      description: `Failed login attempt for "${loginId}" (${roleHint})`,
      recordId: null,
      meta: { loginId, roleHint },
    });
    return { ok: true };
  }
  fail('unauthenticated', 'AUTH_REQUIRED', 'Sign in is required');
}, { auth: false });

// ---------------------------------------------------------------------------
// First-run bootstrap: creates the single Super Admin and the initial 8 teams.
// Disabled permanently once setup is complete.
// ---------------------------------------------------------------------------
/**
 * Repairs only the Auth half of an already-completed bootstrap.
 *
 * An Auth Emulator started without the persisted import can lose users while a
 * correctly imported Firestore database still contains the Super Admin
 * profile. Recreating a new setup in that situation would either duplicate an
 * identity or break the UID/profile relationship. This server-only path is
 * deliberately narrow: it accepts the existing Super Admin document as the
 * source of truth and recreates Auth only at that document's UID.
 */
async function repairBootstrapAuthAccount({ loginId, password, fullName, email }) {
  const profiles = await db.collection('admins').where('loginId', '==', loginId).limit(2).get();
  if (profiles.size !== 1) {
    fail('failed-precondition', 'SETUP_COMPLETE', 'Initial setup has already been completed');
  }
  const profile = profiles.docs[0];
  const data = profile.data();
  if (
    data.role !== 'super' ||
    data.active === false ||
    data.uid !== profile.id ||
    String(data.email || '').toLowerCase() !== email
  ) {
    fail('failed-precondition', 'SETUP_COMPLETE', 'Existing Super Admin profile cannot be repaired automatically');
  }

  try {
    const existing = await auth.getUserByEmail(email);
    if (existing.uid !== profile.id) {
      fail('already-exists', 'LOGIN_ID_TAKEN', 'The existing login identity belongs to another account');
    }
    return { uid: profile.id, adminId: loginId, email, repairedAuth: false };
  } catch (err) {
    // Keep deliberate HttpsErrors intact; only a missing Auth user is safe to
    // repair. Any other Admin SDK failure must be surfaced to the operator.
    if (err && err.code !== 'auth/user-not-found') throw err;
  }

  try {
    const existingUid = await auth.getUser(profile.id);
    if (String(existingUid.email || '').toLowerCase() !== email) {
      fail('already-exists', 'LOGIN_ID_TAKEN', 'The existing UID belongs to another account');
    }
    return { uid: profile.id, adminId: loginId, email, repairedAuth: false };
  } catch (err) {
    if (err && err.code !== 'auth/user-not-found') throw err;
  }

  await auth.createUser({ uid: profile.id, email, password, displayName: fullName, disabled: false });
  return { uid: profile.id, adminId: loginId, email, repairedAuth: true };
}

/** Server-only first-run setup; never expose this as a browser callable. */
async function bootstrapInitialSuperAdmin({ adminId, password, fullName = 'LUMINA Super Admin' } = {}) {
  const loginId = normalizeLoginId(adminId, 'adminId');
  const safeName = requireString(fullName, 'fullName', { min: 2, max: 80 });
  const safePassword = validatePassword(password);
  const email = adminEmail(loginId);

  const setupRef = db.doc('system/setup');
  const setup = await setupRef.get();
  if (setup.exists && setup.data().status === 'completed') {
    return repairBootstrapAuthAccount({ loginId, password: safePassword, fullName: safeName, email });
  }
  const startedAtMs = Date.now();
  const DAY_MS = 86400000;

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(setupRef);
    if (snap.exists) {
      const s = snap.data();
      if (s.status === 'in_progress' && startedAtMs - (s.startedAtMs || 0) < 5 * 60 * 1000) {
        fail('failed-precondition', 'SETUP_IN_PROGRESS', 'Setup is already in progress. Try again in a few minutes.');
      }
    }
    tx.set(setupRef, { status: 'in_progress', startedAtMs, startedAt: FieldValue.serverTimestamp() });
  });

  let uid = null;
  try {
    const existingAdmins = await db.collection('admins').limit(1).get();
    if (!existingAdmins.empty) {
      fail('failed-precondition', 'SETUP_COMPLETE', 'Initial setup has already been completed');
    }
    uid = await createAuthAccount({ email, password: safePassword, displayName: safeName });
    const now = new Date();
    const expiry = Timestamp.fromMillis(now.getTime() + RECYCLE_RETENTION_DAYS * DAY_MS);
    void expiry;

    const batch = db.batch();
    const nowTs = FieldValue.serverTimestamp();
    batch.set(db.doc(`admins/${uid}`), {
      uid,
      adminId: loginId,
      loginId,
      fullName: safeName,
      name: safeName,
      email,
      recoveryEmail: '',
      role: 'super',
      permissions: ALL_PERMISSIONS,
      active: true,
      createdAt: nowTs,
      updatedAt: nowTs,
      createdBy: 'bootstrap',
      version: 1,
    });
    batch.set(db.doc('settings/competition'), {
      ...DEFAULT_SETTINGS,
      createdAt: nowTs,
      updatedAt: nowTs,
      updatedBy: 'bootstrap',
      version: 1,
    });
    // Official initial teams (single source: constants.INITIAL_TEAMS). These
    // documents are created exactly once, during first-run bootstrap; later
    // restarts hit the setup-completed guard above and never re-seed.
    INITIAL_TEAMS.forEach((name, index) => {
      const ref = db.collection('teams').doc();
      batch.set(ref, {
        id: ref.id,
        name,
        nameLower: name.toLowerCase(),
        description: '',
        color: null,
        order: index + 1,
        createdAt: nowTs,
        updatedAt: nowTs,
        createdBy: uid,
        version: 1,
      });
    });
    // Official initial events (single source: constants.INITIAL_EVENTS),
    // created exactly once with the bootstrap. Other template events are
    // created only when an Admin picks them in Event Management.
    INITIAL_EVENTS.forEach((tpl, index) => {
      const ref = db.collection('events').doc();
      batch.set(ref, {
        id: ref.id,
        name: tpl.name,
        nameLower: tpl.name.toLowerCase(),
        description: '',
        category: tpl.category,
        active: true,
        maxMarks: MAX_MARKS,
        minMarks: MIN_MARKS,
        judgeId: null,
        order: index + 1,
        teamCount: INITIAL_TEAMS.length,
        scoredCount: 0,
        completed: false,
        completedAt: null,
        createdAt: nowTs,
        updatedAt: nowTs,
        createdBy: uid,
        version: 1,
      });
    });
    batch.set(db.doc('publicMeta/app'), {
      setupComplete: true,
      competitionName: DEFAULT_SETTINGS.competitionName,
      updatedAt: nowTs,
    });
    batch.set(setupRef, { status: 'completed', completedAt: nowTs, startedAtMs });
    const actor = { uid, role: 'super', profile: { fullName: safeName, adminId: loginId } };
    batch.set(db.collection('activityLogs').doc(), activityData(actor, {
      type: ACTIVITY.SETTINGS_CHANGE,
      description: `Initial platform setup completed (Super Admin account + ${INITIAL_TEAMS.length} teams + ${INITIAL_EVENTS.length} events)`,
      recordId: uid,
    }));
    await batch.commit();
    return { uid, adminId: loginId, email, teamCount: INITIAL_TEAMS.length, eventCount: INITIAL_EVENTS.length };
  } catch (err) {
    if (uid) {
      try { await auth.deleteUser(uid); } catch (_) { /* ignore */ }
    }
    try {
      const snap = await setupRef.get();
      if (snap.exists && snap.data().startedAtMs === startedAtMs) await setupRef.delete();
    } catch (_) { /* ignore */ }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Super Admin â†’ Normal Admin management
// ---------------------------------------------------------------------------
exports.createAdmin = callable(async (request) => {
  const actor = await requireSuperAdmin(request);
  const data = request.data || {};
  const adminId = normalizeLoginId(data.adminId, 'adminId');
  const fullName = requireString(data.fullName, 'fullName', { min: 2, max: 80 });
  const password = validatePassword(data.password);
  const recoveryEmail = normalizeEmail(data.recoveryEmail, 'recoveryEmail', { optional: true });
  const permissions = normalizePermissions(data.permissions, NO_PERMISSIONS);
  const email = `${adminId}@admin.lumina2k26.app`;

  const uid = await createAuthAccount({ email, password, displayName: fullName });
  try {
    const nowTs = FieldValue.serverTimestamp();
    await db.doc(`admins/${uid}`).set({
      uid,
      adminId,
      loginId: adminId,
      fullName,
      name: fullName,
      email,
      recoveryEmail,
      role: 'admin',
      permissions,
      active: true,
      createdAt: nowTs,
      updatedAt: nowTs,
      createdBy: actor.uid,
      version: 1,
    });
    await logActivity(actor, {
      type: ACTIVITY.ADMIN_CREATE,
      description: `Created Normal Admin "${adminId}" (${fullName}) with permissions: ${Object.keys(permissions).filter((k) => permissions[k]).join(', ') || 'none'}`,
      recordId: uid,
      meta: { adminId, permissions },
    });
  } catch (err) {
    try { await auth.deleteUser(uid); } catch (_) { /* ignore */ }
    throw err;
  }
  return { uid, adminId };
});

exports.updateAdmin = callable(async (request) => {
  const actor = await requireSuperAdmin(request);
  const data = request.data || {};
  const uid = requireString(data.uid, 'uid', { min: 1, max: 128 });
  const targetRef = db.doc(`admins/${uid}`);
  const targetSnap = await targetRef.get();
  if (!targetSnap.exists) fail('not-found', 'NOT_FOUND', 'Admin account not found');
  const target = targetSnap.data();
  if (target.role !== 'admin') fail('failed-precondition', 'FORBIDDEN', 'Super Admin accounts cannot be modified from here');

  const updates = {};
  const meta = {};
  let description = [];

  if (data.fullName !== undefined) {
    const fullName = requireString(data.fullName, 'fullName', { min: 2, max: 80 });
    updates.fullName = fullName;
    updates.name = fullName;
    description.push(`name â†’ "${fullName}"`);
  }
  if (data.recoveryEmail !== undefined) {
    const recoveryEmail = normalizeEmail(data.recoveryEmail, 'recoveryEmail', { optional: true });
    updates.recoveryEmail = recoveryEmail;
    description.push('recovery e-mail updated');
  }
  let permissionsChanged = false;
  if (data.permissions !== undefined) {
    const permissions = normalizePermissions(data.permissions, target.permissions || {});
    updates.permissions = permissions;
    permissionsChanged = true;
    meta.permissions = permissions;
    description.push(`permissions â†’ ${Object.keys(permissions).filter((k) => permissions[k]).join(', ') || 'none'}`);
  }
  if (!Object.keys(updates).length) fail('invalid-argument', 'VALIDATION', 'Nothing to update');

  updates.updatedAt = FieldValue.serverTimestamp();
  updates.version = (target.version || 1) + 1;
  updates.updatedBy = actor.uid;
  await targetRef.update(updates);
  await logActivity(actor, {
    type: permissionsChanged ? ACTIVITY.ADMIN_PERMISSIONS : ACTIVITY.ADMIN_EDIT,
    description: `${permissionsChanged ? 'Updated permissions of' : 'Updated'} Normal Admin "${target.adminId}": ${description.join('; ')}`,
    recordId: uid,
    meta,
  });
  return { ok: true };
});

exports.resetAdminPassword = callable(async (request) => {
  const actor = await requireSuperAdmin(request);
  const data = request.data || {};
  const uid = requireString(data.uid, 'uid', { min: 1, max: 128 });
  const password = validatePassword(data.password);
  const targetSnap = await db.doc(`admins/${uid}`).get();
  if (!targetSnap.exists) fail('not-found', 'NOT_FOUND', 'Admin account not found');
  const target = targetSnap.data();
  if (target.role !== 'admin') fail('failed-precondition', 'FORBIDDEN', 'Use account recovery to change the Super Admin password');
  try {
    await auth.updateUser(uid, { password });
  } catch (err) {
    if (err && err.code === 'auth/invalid-password') fail('invalid-argument', 'WEAK_PASSWORD', 'Password must be at least 8 characters');
    if (err && err.code === 'auth/user-not-found') fail('not-found', 'NOT_FOUND', 'Account no longer exists');
    throw err;
  }
  await db.doc(`admins/${uid}`).update({ updatedAt: FieldValue.serverTimestamp(), updatedBy: actor.uid });
  await logActivity(actor, {
    type: ACTIVITY.ADMIN_PASSWORD_RESET,
    description: `Reset password for Normal Admin "${target.adminId}"`,
    recordId: uid,
  });
  return { ok: true };
});

exports.deleteAdmin = callable(async (request) => {
  const actor = await requireSuperAdmin(request);
  const uid = requireString((request.data || {}).uid, 'uid', { min: 1, max: 128 });
  if (uid === actor.uid) fail('failed-precondition', 'FORBIDDEN', 'You cannot delete your own account');
  const targetRef = db.doc(`admins/${uid}`);
  const targetSnap = await targetRef.get();
  if (!targetSnap.exists) fail('not-found', 'NOT_FOUND', 'Admin account not found');
  const target = targetSnap.data();
  if (target.role !== 'admin') fail('failed-precondition', 'FORBIDDEN', 'The Super Admin account cannot be deleted');

  const now = new Date();
  const recycleRef = newRecycleRef();
  const batch = db.batch();
  batch.set(recycleRef, recycleEntry({
    type: 'admin',
    name: `${target.fullName || target.adminId} (${target.adminId})`,
    data: target,
    cascade: null,
    actor,
    now,
  }));
  batch.delete(targetRef);
  batch.set(db.collection('activityLogs').doc(), activityData(actor, {
    type: ACTIVITY.ADMIN_DELETE,
    description: `Deleted Normal Admin "${target.adminId}" (moved to Recycle Bin)`,
    recordId: uid,
  }));
  await batch.commit();
  try { await auth.updateUser(uid, { disabled: true }); } catch (_) { /* doc removal already blocks access */ }
  return { ok: true, recycleId: recycleRef.id };
});

exports.bootstrapInitialSuperAdmin = bootstrapInitialSuperAdmin;
