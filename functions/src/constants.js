'use strict';

const REGION = 'asia-south1';
const TIMEZONE = 'Asia/Kolkata';

const MAX_MARKS = 50;
const MIN_MARKS = 0;
const MAX_DECIMALS = 2;

const ADMIN_EMAIL_DOMAIN = 'admin.lumina2k26.app';
const JUDGE_EMAIL_DOMAIN = 'judge.lumina2k26.app';

// Single server-side switch for the Judge Portal login flow.
// false (current): Judges pick their profile from the active-Judge dropdown
//   and the server issues a custom token after validating the profile.
// true: the legacy 6-digit access-code flow is required and the dropdown
//   sign-in callable is disabled. The access-code code paths stay in place so
//   the flow can be re-enabled by changing this one flag.
const requireJudgeAccessCode = false;

const PERMISSION_KEYS = [
  'teams',
  'events',
  'judges',
  'scores',
  'reports',
  'leaderboard',
  'finalResults',
  'backups',
];

const ALL_PERMISSIONS = PERMISSION_KEYS.reduce((acc, key) => {
  acc[key] = true;
  return acc;
}, {});

const NO_PERMISSIONS = PERMISSION_KEYS.reduce((acc, key) => {
  acc[key] = false;
  return acc;
}, {});

const RECYCLE_RETENTION_DAYS = 30;
const BACKUP_MAX_INLINE_BYTES = 6 * 1024 * 1024; // 6 MB returned to browser for download

// Official initial teams, in seeding order. This list is used only by the
// one-time bootstrap (and the idempotent official-names migration script);
// afterwards the Firestore `teams` collection is the single source of truth
// and Admins may add or rename teams. Never maintained per-frontend-module.
const INITIAL_TEAMS = Object.freeze([
  'Code Blood',
  'Team Avoid',
  'Web Warriors',
  'Soul Hackers',
  'Nexus Falcon',
  'Titan Force',
  'Cyber Ghost',
  'Shadow Phoenix',
]);
const INITIAL_TEAM_COUNT = INITIAL_TEAMS.length;

// Event categories (stored on each event document as `category`) and the
// suggested template catalogue offered in the Admin UI. Templates are
// suggestions only — they are NOT event records. Event records live in the
// Firestore `events` collection (single source of truth) and Admins may
// create unlimited custom events in any category. The Admin session payload
// carries these lists to the frontend so no template list is hard-coded there.
const EVENT_CATEGORIES = Object.freeze(['Cultural', 'Technical', 'Creative', 'Literary']);
const DEFAULT_EVENT_CATEGORY = 'Cultural';
const EVENT_TEMPLATES = Object.freeze([
  // Cultural
  { name: 'Dance', category: 'Cultural' },
  { name: 'Solo Dance', category: 'Cultural' },
  { name: 'Group Dance', category: 'Cultural' },
  { name: 'Solo Singing', category: 'Cultural' },
  { name: 'Group Singing', category: 'Cultural' },
  { name: 'Mime', category: 'Cultural' },
  { name: 'Drama', category: 'Cultural' },
  { name: 'Skit', category: 'Cultural' },
  { name: 'Mimicry', category: 'Cultural' },
  { name: 'Instrumental Music', category: 'Cultural' },
  // Technical
  { name: 'PPT Presentation', category: 'Technical' },
  { name: 'Coding Competition', category: 'Technical' },
  { name: 'Debugging', category: 'Technical' },
  { name: 'Web Designing', category: 'Technical' },
  { name: 'Technical Quiz', category: 'Technical' },
  { name: 'Project Presentation', category: 'Technical' },
  { name: 'App Development', category: 'Technical' },
  // Creative
  { name: 'Short Film', category: 'Creative' },
  { name: 'Photography', category: 'Creative' },
  { name: 'Poster Designing', category: 'Creative' },
  { name: 'Digital Art', category: 'Creative' },
  { name: 'Logo Designing', category: 'Creative' },
  { name: 'Ad Making', category: 'Creative' },
  // Literary
  { name: 'Debate', category: 'Literary' },
  { name: 'Quiz', category: 'Literary' },
  { name: 'Essay Writing', category: 'Literary' },
  { name: 'Speech', category: 'Literary' },
  { name: 'Poetry', category: 'Literary' },
].map((t) => Object.freeze(t)));

// The six initial events seeded at bootstrap / by the idempotent migration,
// in seeding order. Every other template above is created only when an
// Admin chooses it in the UI.
const INITIAL_EVENTS = Object.freeze([
  Object.freeze({ name: 'Dance', category: 'Cultural' }),
  Object.freeze({ name: 'Group Dance', category: 'Cultural' }),
  Object.freeze({ name: 'Group Singing', category: 'Cultural' }),
  Object.freeze({ name: 'Solo Singing', category: 'Cultural' }),
  Object.freeze({ name: 'PPT Presentation', category: 'Technical' }),
  Object.freeze({ name: 'Short Film', category: 'Creative' }),
]);

// Canonical category for a (case-insensitive) category value, or null.
function canonicalEventCategory(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return null;
  return EVENT_CATEGORIES.find((c) => c.toLowerCase() === raw) || null;
}

function eventCategoryForName(name) {
  const lower = String(name || '').trim().toLowerCase();
  const found = EVENT_TEMPLATES.find((t) => t.name.toLowerCase() === lower);
  return found ? found.category : null;
}

const DEFAULT_SETTINGS = {
  competitionName: 'LUMINA 2K26',
  allowDecimals: false,
  judgingOpen: false,
  leaderboardVisible: true,
  backupEnabled: true,
  backupRetentionDays: 30,
  timezone: TIMEZONE,
};

const RECYCLE_TYPES = ['team', 'event', 'judge', 'admin'];

// Activity log types
const ACTIVITY = {
  LOGIN: 'LOGIN',
  LOGOUT: 'LOGOUT',
  FAILED_LOGIN: 'FAILED_LOGIN',
  PASSWORD_CHANGE: 'PASSWORD_CHANGE',
  TEAM_CREATE: 'TEAM_CREATE',
  TEAM_EDIT: 'TEAM_EDIT',
  TEAM_DELETE: 'TEAM_DELETE',
  EVENT_CREATE: 'EVENT_CREATE',
  EVENT_EDIT: 'EVENT_EDIT',
  EVENT_DELETE: 'EVENT_DELETE',
  EVENT_ACTIVATE: 'EVENT_ACTIVATE',
  EVENT_DEACTIVATE: 'EVENT_DEACTIVATE',
  JUDGE_CREATE: 'JUDGE_CREATE',
  JUDGE_EDIT: 'JUDGE_EDIT',
  JUDGE_DELETE: 'JUDGE_DELETE',
  JUDGE_ASSIGN: 'JUDGE_ASSIGN',
  ADMIN_CREATE: 'ADMIN_CREATE',
  ADMIN_EDIT: 'ADMIN_EDIT',
  ADMIN_PERMISSIONS: 'ADMIN_PERMISSIONS',
  ADMIN_DELETE: 'ADMIN_DELETE',
  ADMIN_PASSWORD_RESET: 'ADMIN_PASSWORD_RESET',
  JUDGE_PASSWORD_RESET: 'JUDGE_PASSWORD_RESET',
  JUDGE_ACCESS_RESET: 'JUDGE_ACCESS_RESET',
  JUDGE_ACTIVATE: 'JUDGE_ACTIVATE',
  JUDGE_DEACTIVATE: 'JUDGE_DEACTIVATE',
  JUDGE_SESSION: 'JUDGE_SESSION',
  SCORE_EDIT: 'SCORE_EDIT',
  SETTINGS_CHANGE: 'SETTINGS_CHANGE',
  LEADERBOARD_VISIBILITY: 'LEADERBOARD_VISIBILITY',
  FINAL_RESULTS_RELEASE: 'FINAL_RESULTS_RELEASE',
  FINAL_RESULTS_CORRECTION: 'FINAL_RESULTS_CORRECTION',
  FINAL_RESULTS_LOCK: 'FINAL_RESULTS_LOCK',
  FINAL_RESULTS_UNLOCK: 'FINAL_RESULTS_UNLOCK',
  RECYCLE_RESTORE: 'RECYCLE_RESTORE',
  RECYCLE_PERMANENT_DELETE: 'RECYCLE_PERMANENT_DELETE',
  RECYCLE_PURGE: 'RECYCLE_PURGE',
  BACKUP_RUN: 'BACKUP_RUN',
  BACKUP_FAILED: 'BACKUP_FAILED',
};

// Deterministic IDs prevent duplicate scores for the same event/team pair.
function scoreId(eventId, teamId) {
  return `${eventId}__${teamId}`;
}

// Stable synthetic e-mails used as Firebase Auth identities for Login IDs.
function adminEmail(loginId) {
  return `${String(loginId).trim().toLowerCase()}@${ADMIN_EMAIL_DOMAIN}`;
}

function judgeEmail(loginId) {
  return `${String(loginId).trim().toLowerCase()}@${JUDGE_EMAIL_DOMAIN}`;
}

module.exports = {
  REGION,
  TIMEZONE,
  MAX_MARKS,
  MIN_MARKS,
  MAX_DECIMALS,
  ADMIN_EMAIL_DOMAIN,
  JUDGE_EMAIL_DOMAIN,
  requireJudgeAccessCode,
  PERMISSION_KEYS,
  ALL_PERMISSIONS,
  NO_PERMISSIONS,
  RECYCLE_RETENTION_DAYS,
  BACKUP_MAX_INLINE_BYTES,
  INITIAL_TEAMS,
  INITIAL_TEAM_COUNT,
  EVENT_CATEGORIES,
  DEFAULT_EVENT_CATEGORY,
  EVENT_TEMPLATES,
  INITIAL_EVENTS,
  canonicalEventCategory,
  eventCategoryForName,
  DEFAULT_SETTINGS,
  RECYCLE_TYPES,
  ACTIVITY,
  scoreId,
  adminEmail,
  judgeEmail,
};
