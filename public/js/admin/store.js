// LUMINA 2K26 — real-time Admin Console data store.
// Subscribes only to collections the signed-in Admin is allowed to read.

import { db } from '../firebase.js';
import {
  collection,
  doc,
  onSnapshot,
  query,
  orderBy,
  limit,
  getDocs,
  where,
} from '/vendor/firebase/firebase-firestore.js';
import { compareTeams, round2 } from '../lib/scoring.js';

export const store = {
  session: null,
  uid: '',
  role: '',
  profile: {},
  settings: {},
  settingsDoc: null,
  teams: [],
  events: [],
  judges: [],
  admins: [],
  scores: [],
  notifications: [],
  backups: [],
  recycle: [],
  logs: [],
  scoreHistory: [],
  finalResults: null,
  versions: [],
  ready: {},
  errors: {},
};

let unsubs = [];
const listeners = new Set();

export function can(permission) {
  if (!store.session) return false;
  if (store.role === 'super') return true;
  if (store.role !== 'admin') return false;
  return !!(store.profile.permissions && store.profile.permissions[permission] === true);
}

export function isSuper() {
  return store.role === 'super';
}

export function onStore(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(name) {
  for (const fn of [...listeners]) {
    try {
      fn(name);
    } catch (err) {
      console.error('[store listener]', err);
    }
  }
}

function byCreatedDesc(a, b) {
  const ta = a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : 0;
  const tb = b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : 0;
  return tb - ta;
}

export function destroyStore() {
  unsubs.forEach((u) => {
    try {
      u();
    } catch (_) {}
  });
  unsubs = [];
}

/**
 * Starts real-time listeners for the admin console. Returns a cleanup fn.
 * `session` is the verified payload from the `session` callable.
 */
export function initStore(session) {
  destroyStore();
  store.session = session;
  store.role = session.role || '';
  store.profile = session.profile || {};
  store.uid = store.profile.uid || '';
  store.settings = session.settings || {};
  store.settingsDoc = null;
  store.teams = [];
  store.events = [];
  store.judges = [];
  store.admins = [];
  store.scores = [];
  store.notifications = [];
  store.backups = [];
  store.recycle = [];
  store.logs = [];
  store.scoreHistory = [];
  store.finalResults = null;
  store.versions = [];
  store.ready = {};
  store.errors = {};

  const sub = (name, ref, handler) => {
    const unsub = onSnapshot(
      ref,
      (snap) => {
        try {
          handler(snap);
        } catch (err) {
          console.error(`[store] handler ${name}`, err);
        }
        store.ready[name] = true;
        emit(name);
      },
      (err) => {
        console.error(`[store] ${name} subscription error`, err);
        store.ready[name] = true;
        store.errors[name] = err;
        emit(name);
      }
    );
    unsubs.push(unsub);
  };

  sub('teams', collection(db, 'teams'), (snap) => {
    store.teams = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(compareTeams);
  });

  sub('events', collection(db, 'events'), (snap) => {
    store.events = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(compareTeams);
  });

  sub('judges', collection(db, 'judges'), (snap) => {
    store.judges = snap.docs
      .map((d) => ({ uid: d.id, id: d.id, ...d.data() }))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' }));
  });

  sub('admins', collection(db, 'admins'), (snap) => {
    store.admins = snap.docs
      .map((d) => ({ uid: d.id, ...d.data() }))
      .sort((a, b) => {
        if (a.role !== b.role) return a.role === 'super' ? -1 : 1;
        return String(a.fullName || a.adminId || '').localeCompare(String(b.fullName || b.adminId || ''), 'en', { sensitivity: 'base' });
      });
  });

  sub('scores', collection(db, 'scores'), (snap) => {
    store.scores = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  });

  sub('notifications', query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(100)), (snap) => {
    store.notifications = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  });

  sub('settings', doc(db, 'settings/competition'), (snap) => {
    store.settingsDoc = snap.exists() ? { id: snap.id, ...snap.data() } : null;
    if (store.settingsDoc) {
      store.settings = {
        ...store.settings,
        competitionName: store.settingsDoc.competitionName || 'LUMINA 2K26',
        allowDecimals: store.settingsDoc.allowDecimals === true,
        judgingOpen: store.settingsDoc.judgingOpen === true,
        leaderboardVisible: store.settingsDoc.leaderboardVisible !== false,
        backupEnabled: store.settingsDoc.backupEnabled !== false,
        timezone: store.settingsDoc.timezone || 'Asia/Kolkata',
      };
    }
  });

  if (can('scores')) {
    sub('scoreHistory', query(collection(db, 'scoreHistory'), orderBy('createdAt', 'desc'), limit(300)), (snap) => {
      store.scoreHistory = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    });
  }

  if (can('finalResults')) {
    sub('finalResults', doc(db, 'finalResults/current'), (snap) => {
      store.finalResults = snap.exists() ? { id: snap.id, ...snap.data() } : null;
    });
    sub('versions', query(collection(db, 'finalResults/current/versions'), orderBy('version', 'desc'), limit(100)), (snap) => {
      store.versions = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    });
  }

  if (isSuper()) {
    sub('logs', query(collection(db, 'activityLogs'), orderBy('createdAt', 'desc'), limit(500)), (snap) => {
      store.logs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    });
    sub('recycle', collection(db, 'recycleBin'), (snap) => {
      store.recycle = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const ea = a.expiresAt && a.expiresAt.toMillis ? a.expiresAt.toMillis() : 0;
          const eb = b.expiresAt && b.expiresAt.toMillis ? b.expiresAt.toMillis() : 0;
          return ea - eb;
        });
    });
  }

  if (can('backups')) {
    sub('backups', query(collection(db, 'backups'), orderBy('createdAt', 'desc'), limit(80)), (snap) => {
      store.backups = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    });
  }

  return destroyStore;
}

// ---------------------------------------------------------------------------
// Derived lookups
// ---------------------------------------------------------------------------
export function scoreKey(eventId, teamId) {
  return `${eventId}__${teamId}`;
}

export function getScore(eventId, teamId) {
  const id = scoreKey(eventId, teamId);
  return store.scores.find((s) => s.id === id) || null;
}

export function getScoreById(scoreId) {
  return store.scores.find((s) => s.id === scoreId) || null;
}

export function scoresForEvent(eventId) {
  return store.scores.filter((s) => s.eventId === eventId);
}

export function scoresForTeam(teamId) {
  return store.scores.filter((s) => s.teamId === teamId);
}

export function getEvent(eventId) {
  return store.events.find((e) => e.id === eventId) || null;
}

export function getTeam(teamId) {
  return store.teams.find((t) => t.id === teamId) || null;
}

export function getJudge(uid) {
  return store.judges.find((j) => j.uid === uid) || null;
}

export function judgeLabel(uid) {
  if (!uid) return '';
  const j = getJudge(uid);
  if (!j) return '';
  const dept = j.departmentId || j.judgeId || '';
  return dept ? `${j.name || ''} (${dept})` : (j.name || '');
}

export function getAdmin(uid) {
  return store.admins.find((a) => a.uid === uid) || null;
}

export function adminLabel(uid) {
  const a = getAdmin(uid);
  return a ? a.fullName || a.adminId || '' : '';
}

/** Maps of scores by event / team for efficient computed views. */
export function scoresByEventMap() {
  const map = new Map();
  for (const s of store.scores) {
    if (!map.has(s.eventId)) map.set(s.eventId, []);
    map.get(s.eventId).push(s);
  }
  return map;
}

export function totalsByTeam(teams, events, scores) {
  const eventIds = new Set(events.map((e) => e.id));
  const totals = new Map(teams.map((t) => [t.id, 0]));
  for (const s of scores) {
    if (!eventIds.has(s.eventId) || !totals.has(s.teamId)) continue;
    if (typeof s.marks === 'number') totals.set(s.teamId, round2(totals.get(s.teamId) + s.marks));
  }
  return totals;
}

// ---------------------------------------------------------------------------
// On-demand reads (score history audit)
// ---------------------------------------------------------------------------
export async function fetchScoreHistory({ scoreId = null, eventId = null, teamId = null, max = 50 } = {}) {
  const col = collection(db, 'scoreHistory');
  let q;
  if (scoreId) {
    q = query(col, where('scoreId', '==', scoreId), orderBy('createdAt', 'desc'), limit(max));
  } else if (eventId && teamId) {
    q = query(col, where('eventId', '==', eventId), where('teamId', '==', teamId), orderBy('createdAt', 'desc'), limit(max));
  } else {
    q = query(col, orderBy('createdAt', 'desc'), limit(max));
  }
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function fetchScoreHistoryForEvent(eventId, max = 100) {
  const snap = await getDocs(query(collection(db, 'scoreHistory'), where('eventId', '==', eventId), orderBy('createdAt', 'desc'), limit(max)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
