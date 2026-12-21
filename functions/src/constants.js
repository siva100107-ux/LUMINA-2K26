'use strict';

const REGION = 'asia-south1';
const TIMEZONE = 'Asia/Kolkata';

const MAX_MARKS = 50;
const MIN_MARKS = 0;
const MAX_DECIMALS = 2;

const ADMIN_EMAIL_DOMAIN = 'admin.lumina2k26.app';
const JUDGE_EMAIL_DOMAIN = 'judge.lumina2k26.app';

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
const INITIAL_TEAM_COUNT = 8;

const DEFAULT_SETTINGS = {
  competitionName: 'LUMINA 2K26',
  allowDecimals: false,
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
  PERMISSION_KEYS,
  ALL_PERMISSIONS,
  NO_PERMISSIONS,
  RECYCLE_RETENTION_DAYS,
  BACKUP_MAX_INLINE_BYTES,
  INITIAL_TEAM_COUNT,
  DEFAULT_SETTINGS,
  RECYCLE_TYPES,
  ACTIVITY,
  scoreId,
  adminEmail,
  judgeEmail,
};
