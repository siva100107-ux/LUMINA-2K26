'use strict';

const { db, auth, FieldValue } = require('./db');
const { ACTIVITY, requireJudgeAccessCode } = require('./constants');
const { fail, compareTeamsForDisplay, publicSafeSettings, verifyAccessCode, isValidAccessCodeFormat } = require('./util');
const { getActor, getSettings, logActivity } = require('./state');
const { callable } = require('./http');
const { projections } = require('./mirrors');

const {
  publicTeamData,
  publicJudgeData,
  publicEventData,
  publicScoreData,
  publicSettingsData,
  publicResultsData,
} = projections;

// ---------------------------------------------------------------------------
// Public mirror repair.
// Mirrors are normally kept up to date by Firestore triggers. Rebuilding them
// from the source collections when the Judge Portal loads guarantees the
// portal (and public pages) never show stale or missing projections even after
// a cold import/migration.
// ---------------------------------------------------------------------------
async function commitWrites(writes) {
  for (let i = 0; i < writes.length; i += 400) {
    const batch = db.batch();
    for (const w of writes.slice(i, i + 400)) {
      if (w.remove) batch.delete(w.ref);
      else batch.set(w.ref, w.data);
    }
    await batch.commit();
  }
}

async function syncPublicMirrors() {
  const [
    teamsSnap,
    eventsSnap,
    scoresSnap,
    judgesSnap,
    settingsSnap,
    resultsSnap,
    existingTeams,
    existingEvents,
    existingScores,
    existingJudges,
  ] = await Promise.all([
    db.collection('teams').get(),
    db.collection('events').get(),
    db.collection('scores').get(),
    db.collection('judges').get(),
    db.doc('settings/competition').get(),
    db.doc('finalResults/current').get(),
    db.collection('publicTeams').listDocuments(),
    db.collection('publicEvents').listDocuments(),
    db.collection('publicScores').listDocuments(),
    db.collection('publicJudges').listDocuments(),
  ]);

  const writes = [];
  const syncCollection = (name, sourceDocs, builder, existingRefs) => {
    const ids = new Set();
    for (const doc of sourceDocs) {
      ids.add(doc.id);
      writes.push({ ref: db.doc(`${name}/${doc.id}`), data: builder(doc.id, doc.data()) });
    }
    for (const ref of existingRefs) {
      if (!ids.has(ref.id)) writes.push({ ref, remove: true });
    }
  };

  syncCollection('publicTeams', teamsSnap.docs, publicTeamData, existingTeams);
  syncCollection('publicEvents', eventsSnap.docs, publicEventData, existingEvents);
  syncCollection('publicScores', scoresSnap.docs, publicScoreData, existingScores);
  syncCollection('publicJudges', judgesSnap.docs, publicJudgeData, existingJudges);

  writes.push({
    ref: db.doc('publicSettings/app'),
    data: publicSettingsData(settingsSnap.exists ? settingsSnap.data() : {}),
  });

  if (resultsSnap.exists && resultsSnap.data().published === true) {
    writes.push({ ref: db.doc('publicFinalResults/current'), data: publicResultsData(resultsSnap.data()) });
  } else {
    writes.push({ ref: db.doc('publicFinalResults/current'), remove: true });
  }

  await commitWrites(writes);
}

function stripUpdatedAt(obj) {
  const { updatedAt, ...rest } = obj;
  return rest;
}

// ---------------------------------------------------------------------------
// Judge Portal bootstrap (public, read-only safe projection + optional viewer).
// If a verified Judge session token is supplied, the response also reports
// whether that Judge is the releaser of the current Final Results.
// ---------------------------------------------------------------------------
exports.getJudgePortal = callable(async (request) => {
  await syncPublicMirrors();

  const [settingsSnap, teamsSnap, eventsSnap, scoresSnap, judgesSnap, resultsSnap] = await Promise.all([
    db.doc('settings/competition').get(),
    db.collection('teams').get(),
    db.collection('events').get(),
    db.collection('scores').get(),
    db.collection('judges').get(),
    db.doc('finalResults/current').get(),
  ]);

  const settings = publicSafeSettings(settingsSnap.exists ? settingsSnap.data() : {});
  const teams = teamsSnap.docs
    .map((d) => stripUpdatedAt(publicTeamData(d.id, d.data())))
    .sort(compareTeamsForDisplay);
  const events = eventsSnap.docs
    .map((d) => stripUpdatedAt(publicEventData(d.id, d.data())))
    .filter((e) => e.active !== false)
    .sort(compareTeamsForDisplay);
  const judges = judgesSnap.docs
    .map((d) => stripUpdatedAt(publicJudgeData(d.id, d.data())))
    .map((j) => ({ ...j, uid: j.id }))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' }));
  const scores = scoresSnap.docs.map((d) => {
    const s = d.data();
    return {
      id: d.id,
      eventId: s.eventId,
      teamId: s.teamId,
      marks: s.marks,
      version: Number.isInteger(s.version) ? s.version : 1,
    };
  });

  const rd = resultsSnap.exists ? resultsSnap.data() : null;
  const finalResults = rd && rd.published === true
    ? {
        published: true,
        version: rd.version || 1,
        releasedAtIso: rd.releasedAtIso || null,
        releasedByRole: rd.releasedByRole || null,
        releasedByName: rd.releasedByName || null,
        locked: rd.locked === true,
        needsRepublish: rd.needsRepublish === true,
        correctionsSinceRelease: Number.isInteger(rd.correctionsSinceRelease) ? rd.correctionsSinceRelease : 0,
      }
    : null;

  let viewer = null;
  if (request.auth && request.auth.uid) {
    try {
      const actor = await getActor(request.auth.uid, request.auth.token || null);
      if (actor && actor.kind === 'judge') {
        viewer = {
          kind: 'judge',
          uid: actor.uid,
          judgeId: actor.profile.judgeId || '',
          departmentId: actor.profile.departmentId || '',
          name: actor.profile.name || '',
          isReleaser: Boolean(rd && rd.releasedByUid === actor.uid),
          canCorrect: false,
        };
      }
    } catch (_) {
      viewer = null;
    }
  }

  return {
    settings,
    teams,
    events,
    judges,
    scores,
    finalResults,
    viewer,
    authMode: {
      requireJudgeAccessCode,
      judgingOpen: settings.judgingOpen === true,
    },
  };
}, { auth: false });

async function ensureJudgeAuthUser(uid, judge) {
  // Make sure a passwordless Firebase Auth user exists and is enabled for the
  // Judge so custom-token sign-in works even for legacy/migrated records.
  try {
    const user = await auth.getUser(uid);
    if (user.disabled) await auth.updateUser(uid, { disabled: false });
  } catch (err) {
    if (err && err.code === 'auth/user-not-found') {
      try {
        await auth.createUser({ uid, displayName: judge.name || '' });
      } catch (e2) {
        if (!e2 || e2.code !== 'auth/uid-already-exists') throw e2;
      }
    } else {
      throw err;
    }
  }
}

async function mintJudgeSessionToken(uid, judge) {
  const accessVersion = Number.isInteger(judge.accessVersion) ? judge.accessVersion : 1;
  // Persist the access version as a custom claim so refreshed ID tokens keep
  // it, then mint a short-lived custom token bound to that version.
  await auth.setCustomUserClaims(uid, { judgeAccessVersion: accessVersion });
  return auth.createCustomToken(uid, { judgeAccessVersion: accessVersion });
}

function judgeProfile(uid, judge) {
  return {
    uid,
    judgeId: judge.judgeId || '',
    departmentId: judge.departmentId || '',
    name: judge.name || '',
  };
}

function assertJudgingOpen(settings) {
  if (settings.judgingOpen !== true) {
    fail('failed-precondition', 'JUDGING_CLOSED', 'Judging is currently closed. Please wait until the Admin opens judging.');
  }
}

// ---------------------------------------------------------------------------
// Judge sign-in by profile selection (current flow).
// Gated by the single server-side `requireJudgeAccessCode` flag in constants:
// when false, an active Judge is selected from the Judge Portal dropdown and
// this callable returns a custom auth token for that Judge's UID. Judging must
// be open ("Judging Open" Admin setting, default OFF); saveScore enforces the
// same setting and all assignment/active/duplicate checks still run there.
// ---------------------------------------------------------------------------
exports.judgeSignIn = callable(async (request) => {
  if (requireJudgeAccessCode) {
    fail('failed-precondition', 'ACCESS_CODE_REQUIRED', 'Access-code sign-in is required. Open your personal Judge access link.');
  }
  const settings = await getSettings();
  assertJudgingOpen(settings);

  const data = request.data || {};
  const uid = typeof data.uid === 'string' ? data.uid.trim() : '';
  if (!uid || uid.length > 128 || !/^[A-Za-z0-9._-]+$/.test(uid)) {
    fail('not-found', 'JUDGE_NOT_FOUND', 'Judge not found.');
  }
  const judgeRef = db.doc(`judges/${uid}`);
  const judgeSnap = await judgeRef.get();
  if (!judgeSnap.exists) {
    fail('not-found', 'JUDGE_NOT_FOUND', 'Judge not found.');
  }
  const judge = judgeSnap.data();
  if (judge.active === false) {
    fail('permission-denied', 'ACCOUNT_DISABLED', 'This Judge profile is inactive. Please contact the Admin.');
  }

  await ensureJudgeAuthUser(uid, judge);
  const token = await mintJudgeSessionToken(uid, judge);

  // Audit + last-login timestamp (never blocks the sign-in result).
  try {
    await judgeRef.update({ lastLoginAt: FieldValue.serverTimestamp() });
    await logActivity({ uid, role: 'judge', profile: { ...judge, uid } }, {
      type: ACTIVITY.JUDGE_SESSION,
      description: `Judge "${judge.name}" (${judge.departmentId || judge.judgeId || uid}) signed in to the Judge Portal`,
      recordId: uid,
    });
  } catch (err) {
    console.warn('Judge session audit write failed:', err && err.message);
  }

  return { token, judge: judgeProfile(uid, judge) };
}, { auth: false });

// ---------------------------------------------------------------------------
// Passwordless Judge verification (legacy access-code flow).
// Kept behind the single server-side `requireJudgeAccessCode` flag so it can
// be turned back on later. The Judge picks their profile and enters the
// 6-digit access code issued by the Admin. A correct code returns a short-lived
// Firebase custom token bound to the judge's uid + access version. The
// frontend exchanges it for a normal Firebase ID token; every scoring callable
// verifies that token server-side and re-checks assignment + active status.
// Brute-force attempts are throttled.
// ---------------------------------------------------------------------------
const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILS_PER_JUDGE = 8;
const MAX_FAILS_PER_IP = 30;
const attempts = new Map();

function windowStart(now) {
  return Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
}

function bucketCount(key, now) {
  const b = attempts.get(key);
  if (!b || b.start !== windowStart(now)) return 0;
  return b.count;
}

function bumpBucket(key, now) {
  const start = windowStart(now);
  const b = attempts.get(key);
  if (!b || b.start !== start) attempts.set(key, { start, count: 1 });
  else b.count += 1;
  if (attempts.size > 5000) {
    for (const [k, v] of attempts) {
      if (v.start !== start) attempts.delete(k);
    }
  }
}

exports.verifyJudgeAccess = callable(async (request) => {
  if (!requireJudgeAccessCode) {
    fail('failed-precondition', 'ACCESS_CODE_DISABLED', 'Access-code sign-in is disabled. Select your name in the Judge Portal.');
  }
  const settings = await getSettings();
  assertJudgingOpen(settings);
  const data = request.data || {};
  // `judgeId` is the identifier carried by the access link. New links use the
  // internal Judge UID (judges/{uid}); legacy links use the stored judgeId.
  const rawIdentifier = typeof data.judgeId === 'string'
    ? data.judgeId.trim()
    : (typeof data.identifier === 'string' ? data.identifier.trim() : '');
  const identifierKey = rawIdentifier.toLowerCase();
  const accessCode = data.accessCode === undefined || data.accessCode === null ? '' : String(data.accessCode).trim();
  const rawIp = (request.rawRequest && (request.rawRequest.ip || (request.rawRequest.headers && request.rawRequest.headers['x-forwarded-for']))) || 'unknown';
  const ip = String(rawIp).split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const judgeKey = `judge:${identifierKey}|${ip}`;
  const ipKey = `ip:${ip}`;

  if (bucketCount(judgeKey, now) >= MAX_FAILS_PER_JUDGE || bucketCount(ipKey, now) >= MAX_FAILS_PER_IP) {
    fail('resource-exhausted', 'TOO_MANY_REQUESTS', 'Too many attempts. Please wait a moment and try again.');
  }

  if (!rawIdentifier || rawIdentifier.length > 128 || !/^[A-Za-z0-9._-]+$/.test(rawIdentifier) || !isValidAccessCodeFormat(accessCode)) {
    bumpBucket(judgeKey, now);
    bumpBucket(ipKey, now);
    fail('permission-denied', 'INVALID_ACCESS_CODE', 'Incorrect Judge ID or access code.');
  }

  let judgeDoc = null;
  const directSnap = await db.doc(`judges/${rawIdentifier}`).get();
  if (directSnap.exists) {
    judgeDoc = directSnap;
  } else {
    // Backward compatibility for previously generated access links.
    const legacySnap = await db.collection('judges').where('judgeId', '==', identifierKey).limit(1).get();
    if (!legacySnap.empty) judgeDoc = legacySnap.docs[0];
  }
  if (!judgeDoc) {
    bumpBucket(judgeKey, now);
    bumpBucket(ipKey, now);
    fail('permission-denied', 'INVALID_ACCESS_CODE', 'Incorrect Judge ID or access code.');
  }
  const judgeRef = judgeDoc.ref;
  const uid = judgeDoc.id;
  const judge = judgeDoc.data();
  if (judge.active === false) {
    bumpBucket(judgeKey, now);
    bumpBucket(ipKey, now);
    fail('permission-denied', 'ACCOUNT_DISABLED', 'This Judge profile is inactive. Please contact the Admin.');
  }
  const ok = verifyAccessCode(accessCode, judge.accessSalt, judge.accessHash);
  if (!ok) {
    bumpBucket(judgeKey, now);
    bumpBucket(ipKey, now);
    fail('permission-denied', 'INVALID_ACCESS_CODE', 'Incorrect Judge ID or access code.');
  }
  attempts.delete(judgeKey);

  await ensureJudgeAuthUser(uid, judge);
  const token = await mintJudgeSessionToken(uid, judge);

  // Audit + last-login timestamp (never blocks the verification result).
  try {
    await judgeRef.update({ lastLoginAt: FieldValue.serverTimestamp() });
    await logActivity({ uid, role: 'judge', profile: { ...judge, uid } }, {
      type: ACTIVITY.JUDGE_SESSION,
      description: `Judge "${judge.name}" (${judge.departmentId || judge.judgeId || uid}) verified their access code and opened the Judge Portal`,
      recordId: uid,
    });
  } catch (err) {
    console.warn('Judge session audit write failed:', err && err.message);
  }

  return { token, judge: judgeProfile(uid, judge) };
}, { auth: false });

exports.syncPublicMirrors = syncPublicMirrors;
